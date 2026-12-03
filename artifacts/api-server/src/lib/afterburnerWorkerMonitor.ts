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
  onConfirmedFailure = async () => {},
  onRecovery = async () => {},
}: {
  checkHealth: () => Promise<boolean | null>;
  openIncident: () => Promise<void>;
  resolveIncident: () => Promise<void>;
  requiredFailures?: number;
  requiredSuccesses?: number;
  onConfirmedFailure?: () => Promise<void>;
  onRecovery?: () => Promise<void>;
}) {
  let failureCount = 0;
  let successCount = 0;
  let outageRecorded = false;
  let recoveryApplied = false;

  return {
    async check(): Promise<MonitorOutcome> {
      let healthy: boolean | null = false;
      try {
        healthy = await checkHealth();
      } catch {
        healthy = false;
      }
      // A responsive worker in its bounded startup grace is neither an outage
      // nor a verified recovery. Do not close an existing incident prematurely.
      if (healthy === null) {
        successCount = 0;
        return "waiting";
      }

      if (!healthy) {
        failureCount += 1;
        successCount = 0;
        recoveryApplied = false;
        if (failureCount < requiredFailures) return "waiting";
        // Recovery must not depend on PostgreSQL being reachable.
        await onConfirmedFailure();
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
      await onRecovery();
      outageRecorded = false;
      recoveryApplied = true;
      return "recovered";
    },
  };
}

export async function checkAfterburnerWorkerHealth(
  healthUrl = HEALTH_URL,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean | null> {
  const response = await fetchImpl(healthUrl, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { Accept: "application/json" },
  });
  if (!response.ok) return false;
  const body = await response.json().catch(() => null) as any;
  if (body?.ok !== true || body?.service !== "alert-worker") return false;
  if (body.lastCycleCompletedAt === null) return null;
  return typeof body.lastCycleCompletedAt === "number" && Number.isFinite(body.lastCycleCompletedAt);
}

export function startAfterburnerWorkerMonitor(
  db: PoolLike,
  monitorLogger: MonitorLogger = defaultLogger,
  recovery: { requestRestart: () => void; markRecovered: () => void } | undefined = undefined,
): () => void {
  let pollRunning = false;
  const monitor = createAfterburnerWorkerLivenessMonitor({
    checkHealth: () => checkAfterburnerWorkerHealth(),
    onConfirmedFailure: async () => { recovery?.requestRestart(); },
    onRecovery: async () => { recovery?.markRecovered(); },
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
