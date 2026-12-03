import {
  recordAfterburnerHealthIssue,
  resolveAfterburnerHealthIssue,
  type AfterburnerHealthIssue,
} from "./afterburnerNotificationStore.ts";
import { deliverAfterburnerNotifications } from "./afterburnerNotificationDelivery.ts";
import { logger as defaultLogger } from "./logger.ts";

const ISSUE: AfterburnerHealthIssue = "worker_unavailable";
const WORKER_HEALTH_PORT = process.env.AFTERBURNER_WORKER_HEALTH_PORT ?? "8098";
const HEALTH_URL = process.env.AFTERBURNER_WORKER_HEALTH_URL
  ?? `http://127.0.0.1:${WORKER_HEALTH_PORT}/healthz`;
const POLL_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
const REQUIRED_CONSECUTIVE_FAILURES = 2;
const REQUIRED_CONSECUTIVE_SUCCESSES = 2;

type Queryable = {
  query: (text: string, values?: any[]) => Promise<{ rows: Array<Record<string, any>> }>;
};
type PoolLike = Queryable & {
  connect: () => Promise<Queryable & { release: () => void }>;
};
type MonitorLogger = Pick<typeof defaultLogger, "info" | "warn" | "error">;

type MonitorOutcome = "waiting" | "outage_opened" | "outage_confirmed" | "recovered";

export function createAfterburnerWorkerLivenessMonitor({
  checkHealth,
  openIncident,
  resolveIncident,
  requiredFailures = REQUIRED_CONSECUTIVE_FAILURES,
  requiredSuccesses = REQUIRED_CONSECUTIVE_SUCCESSES,
}: {
  checkHealth: () => Promise<boolean>;
  openIncident: () => Promise<void>;
  resolveIncident: () => Promise<void>;
  requiredFailures?: number;
  requiredSuccesses?: number;
}) {
  let failureCount = 0;
  let successCount = 0;
  let outageRecorded = false;
  let recoveryApplied = false;

  return {
    async check(): Promise<MonitorOutcome> {
      let healthy = false;
      try {
        healthy = await checkHealth();
      } catch {
        healthy = false;
      }

      if (!healthy) {
        failureCount += 1;
        successCount = 0;
        recoveryApplied = false;
        if (failureCount < requiredFailures) return "waiting";
        if (outageRecorded) return "outage_confirmed";
        await openIncident();
        outageRecorded = true;
        return "outage_opened";
      }

      failureCount = 0;
      successCount += 1;
      if (successCount < requiredSuccesses || recoveryApplied) return "waiting";
      // Resolve even after this monitor process restarts: the active incident
      // may have been opened by an earlier API instance.
      await resolveIncident();
      outageRecorded = false;
      recoveryApplied = true;
      return "recovered";
    },
  };
}

export async function checkAfterburnerWorkerHealth(
  healthUrl = HEALTH_URL,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const response = await fetchImpl(healthUrl, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { Accept: "application/json" },
  });
  if (!response.ok) return false;
  const body = await response.json().catch(() => null) as any;
  return body?.ok === true && body?.service === "alert-worker";
}

const schemaPromises = new WeakMap<object, Promise<void>>();

/**
 * Expand the existing check constraints without requiring a manual schema
 * push. Serialize concurrent API replicas and retry after a failed migration.
 */
export function ensureAfterburnerWorkerMonitorSchema(db: PoolLike): Promise<void> {
  const key = db as object;
  const existing = schemaPromises.get(key);
  if (existing) return existing;

  const migration = (async () => {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('afterburner-worker-monitor-schema-v1'))",
      );
      await client.query(`
        ALTER TABLE afterburner_notification_health
          DROP CONSTRAINT IF EXISTS afterburner_notification_health_type_check
      `);
      await client.query(`
        ALTER TABLE afterburner_notification_health
          ADD CONSTRAINT afterburner_notification_health_type_check
          CHECK (incident_type IN (
            'stale_data', 'market_data_unavailable', 'evaluation_failure',
            'worker_unavailable'
          ))
      `);
      await client.query(`
        ALTER TABLE afterburner_notification_outbox
          DROP CONSTRAINT IF EXISTS afterburner_notification_event_check
      `);
      await client.query(`
        ALTER TABLE afterburner_notification_outbox
          ADD CONSTRAINT afterburner_notification_event_check
          CHECK (event_type IN (
            'BUY', 'SELL', 'stale_data', 'market_data_unavailable',
            'evaluation_failure', 'worker_unavailable'
          ))
      `);
      await client.query(`
        ALTER TABLE afterburner_notification_outbox
          DROP CONSTRAINT IF EXISTS afterburner_notification_source_check
      `);
      await client.query(`
        ALTER TABLE afterburner_notification_outbox
          ADD CONSTRAINT afterburner_notification_source_check
          CHECK (
            (category = 'signal' AND source = 'live_worker'
              AND signal_id IS NOT NULL AND incident_id IS NULL
              AND event_type IN ('BUY', 'SELL'))
            OR (category = 'health' AND source = 'health_monitor'
              AND signal_id IS NULL AND incident_id IS NOT NULL
              AND event_type IN (
                'stale_data', 'market_data_unavailable', 'evaluation_failure',
                'worker_unavailable'
              ))
          )
      `);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  })();
  schemaPromises.set(key, migration);
  migration.catch(() => schemaPromises.delete(key));
  return migration;
}

export function startAfterburnerWorkerMonitor(
  db: PoolLike,
  monitorLogger: MonitorLogger = defaultLogger,
): () => void {
  let pollRunning = false;
  const monitor = createAfterburnerWorkerLivenessMonitor({
    checkHealth: () => checkAfterburnerWorkerHealth(),
    openIncident: async () => {
      const result = await recordAfterburnerHealthIssue(db, ISSUE);
      if (result.opened) {
        monitorLogger.warn(
          { issue: ISSUE, incidentId: result.incidentId },
          "[afterburner-monitor] worker outage incident opened",
        );
      }
    },
    resolveIncident: async () => {
      const recovered = await resolveAfterburnerHealthIssue(db, ISSUE);
      if (recovered) {
        monitorLogger.info("[afterburner-monitor] worker recovery confirmed");
      }
    },
  });

  const poll = async () => {
    if (pollRunning) return;
    pollRunning = true;
    try {
      await ensureAfterburnerWorkerMonitorSchema(db);
      const outcome = await monitor.check();
      if (outcome === "outage_confirmed" || outcome === "outage_opened") {
        const stats = await deliverAfterburnerNotifications(db);
        if (stats.claimed || stats.delivered || stats.retried || stats.failed || stats.uncertain) {
          monitorLogger.info({ ...stats }, "[afterburner-monitor] health notifications processed");
        }
      }
    } catch (error) {
      monitorLogger.error(
        { err: error },
        "[afterburner-monitor] liveness check failed; it will retry",
      );
    } finally {
      pollRunning = false;
    }
  };

  monitorLogger.info(
    { healthUrl: HEALTH_URL, pollIntervalMs: POLL_INTERVAL_MS },
    "[afterburner-monitor] starting independent worker liveness checks",
  );
  const timer = setInterval(() => void poll(), POLL_INTERVAL_MS);
  timer.unref();
  void poll();
  return () => clearInterval(timer);
}
