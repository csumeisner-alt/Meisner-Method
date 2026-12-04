import { randomUUID } from "node:crypto";
import type {
  AfterburnerSignalLedgerInsert,
} from "./afterburnerSignalLedger.ts";

type QueryResult = { rows: Array<Record<string, any>>; rowCount?: number | null };
type Queryable = {
  query: (text: string, values?: any[]) => Promise<QueryResult>;
};
type PoolLike = Queryable & {
  connect: () => Promise<Queryable & { release: () => void }>;
};

export interface AfterburnerNotificationPreferences {
  signalsEnabled: boolean;
  healthEnabled: boolean;
}

export type AfterburnerNotificationDeliveryStatus = {
  status: "failed" | "uncertain";
  category: "signal" | "health";
  eventType: string;
  title: string;
  body: string;
  attemptCount: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export async function readAfterburnerNotificationDeliveryStatus(
  db: Queryable,
  installationId: string,
): Promise<{ items: AfterburnerNotificationDeliveryStatus[]; hasMore: boolean }> {
  const result = await db.query(
    `SELECT status, category, event_type, title, body, attempt_count,
            last_error, created_at, updated_at
       FROM afterburner_notification_outbox
      WHERE installation_id = $1
        AND status IN ('uncertain', 'failed')
      ORDER BY updated_at DESC, created_at DESC
      LIMIT 101`,
    [installationId],
  );
  const hasMore = result.rows.length > 100;
  return {
    items: result.rows.slice(0, 100).map((row) => {
      const status = row["status"];
      const category = row["category"];
      if (status !== "failed" && status !== "uncertain") {
        throw new Error("AFTERBURNER delivery status query returned an unsupported status.");
      }
      if (category !== "signal" && category !== "health") {
        throw new Error("AFTERBURNER delivery status query returned an unsupported category.");
      }
      return {
        status,
        category,
        eventType: String(row["event_type"]),
        title: String(row["title"]),
        body: String(row["body"]),
        attemptCount: Number(row["attempt_count"]),
        lastError: row["last_error"] == null ? null : String(row["last_error"]).slice(0, 500),
        createdAt: toIsoTimestamp(row["created_at"]),
        updatedAt: toIsoTimestamp(row["updated_at"]),
      };
    }),
    hasMore,
  };
}

function toIsoTimestamp(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    throw new Error("AFTERBURNER delivery status query returned an invalid timestamp.");
  }
  return date.toISOString();
}

export type AfterburnerHealthIssue =
  | "stale_data"
  | "market_data_unavailable"
  | "evaluation_failure"
  | "worker_unavailable";

export const AFTERBURNER_HEALTH_ALERT_DELAY_MS = 5 * 60_000;

const DEFAULT_PREFERENCES: AfterburnerNotificationPreferences = {
  signalsEnabled: false,
  healthEnabled: false,
};

const HEALTH_COPY: Record<AfterburnerHealthIssue, { title: string; body: string }> = {
  stale_data: {
    title: "AFTERBURNER 1 · Stale data",
    body: "VOO daily history did not pass freshness checks. AFTERBURNER signals are paused until validated data returns.",
  },
  market_data_unavailable: {
    title: "AFTERBURNER 1 · Data unavailable",
    body: "Completed daily VOO data is unavailable. AFTERBURNER is not generating signals.",
  },
  evaluation_failure: {
    title: "AFTERBURNER 1 · Evaluation issue",
    body: "The background strategy evaluation could not complete. No trade was placed; the worker will retry.",
  },
  worker_unavailable: {
    title: "AFTERBURNER 1 · Worker unavailable",
    body: "The AFTERBURNER background worker is not responding. New signals cannot be generated until it recovers.",
  },
};

export async function readAfterburnerNotificationPreferences(
  db: Queryable,
  installationId: string,
): Promise<AfterburnerNotificationPreferences> {
  const { rows } = await db.query(
    `SELECT signals_enabled, health_enabled
       FROM afterburner_notification_preferences
      WHERE installation_id = $1`,
    [installationId],
  );
  const row = rows[0];
  return row
    ? {
      signalsEnabled: row["signals_enabled"] === true,
      healthEnabled: row["health_enabled"] === true,
    }
    : { ...DEFAULT_PREFERENCES };
}

export async function readActiveAfterburnerHealthIssueOpenedAt(
  db: Queryable,
): Promise<string | null> {
  const { rows } = await db.query(
    `SELECT MIN(opened_at) AS opened_at
       FROM afterburner_notification_health
      WHERE active = TRUE`,
  );
  const openedAt = rows[0]?.["opened_at"];
  return openedAt == null ? null : toIsoTimestamp(openedAt);
}

export async function saveAfterburnerNotificationPreferences(
  db: Queryable,
  installationId: string,
  preferences: AfterburnerNotificationPreferences,
): Promise<AfterburnerNotificationPreferences> {
  const { rows } = await db.query(
    `INSERT INTO afterburner_notification_preferences
       (installation_id, signals_enabled, health_enabled, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (installation_id) DO UPDATE
       SET signals_enabled = EXCLUDED.signals_enabled,
           health_enabled = EXCLUDED.health_enabled,
           updated_at = NOW()
     RETURNING signals_enabled, health_enabled`,
    [installationId, preferences.signalsEnabled, preferences.healthEnabled],
  );
  if (!rows[0]) throw new Error("AFTERBURNER notification preferences were not saved.");
  return {
    signalsEnabled: rows[0]["signals_enabled"] === true,
    healthEnabled: rows[0]["health_enabled"] === true,
  };
}

/**
 * Snapshot opted-in anonymous installations in the same transaction as the
 * confirmed live signal. Reconstructed audit rows never enter this path.
 */
export async function enqueueAfterburnerSignalNotifications(
  db: Queryable,
  signalId: number,
  signal: AfterburnerSignalLedgerInsert,
): Promise<void> {
  if (signal.source !== "live_worker") return;
  const title = signal.type === "BUY"
    ? "AFTERBURNER 1 · BUY confirmed"
    : "AFTERBURNER 1 · SELL confirmed";
  const body = signal.type === "BUY"
    ? `Confirmed ${signal.confirmationSession}: SELL 100% VOO; BUY 100% SPXL. Suggested execution: ${signal.executionSession} open. Recommendation only; no trade executed.`
    : `Confirmed ${signal.confirmationSession}: SELL 100% SPXL; BUY 100% VOO. Suggested execution: ${signal.executionSession} open. Recommendation only; no trade executed.`;
  await db.query(
    `INSERT INTO afterburner_notification_outbox
       (notification_id, installation_id, category, event_type, signal_id,
        title, body, source, status, next_attempt_at, created_at, updated_at)
     SELECT 'signal:' || ($1::integer)::text || ':' || preferences.installation_id,
            preferences.installation_id, 'signal', $2, $1::integer,
            $3, $4, 'live_worker', 'pending', NOW(), NOW(), NOW()
       FROM afterburner_notification_preferences AS preferences
      WHERE preferences.signals_enabled = TRUE
        AND EXISTS (
          SELECT 1 FROM afterburner_signal_history AS signal
           WHERE signal.signal_id = $1::integer
             AND signal.source = 'live_worker'
             AND signal.signal_type = $2
        )
     ON CONFLICT DO NOTHING`,
    [signalId, signal.type, title, body],
  );
}

/**
 * Opens one durable incident per unresolved condition. Repeated worker cycles
 * update neither the incident ID nor its notification recipients.
 */
export async function recordAfterburnerHealthIssue(
  pool: PoolLike,
  issue: AfterburnerHealthIssue,
  now: () => Date = () => new Date(),
): Promise<{ incidentId: string | null; opened: boolean }> {
  const incidentId = randomUUID();
  const summary = HEALTH_COPY[issue];
  const openedAt = now();
  const alertAt = new Date(openedAt.getTime() + AFTERBURNER_HEALTH_ALERT_DELAY_MS);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const opened = await client.query(
      `INSERT INTO afterburner_notification_health
         (incident_type, incident_id, active, summary, opened_at, resolved_at, updated_at)
       VALUES ($1, $2, TRUE, $3, $4::timestamptz, NULL, $4::timestamptz)
       ON CONFLICT (incident_type) DO UPDATE
         SET incident_id = EXCLUDED.incident_id,
             active = TRUE,
             summary = EXCLUDED.summary,
             opened_at = EXCLUDED.opened_at,
             resolved_at = NULL,
             updated_at = EXCLUDED.updated_at
         WHERE afterburner_notification_health.active = FALSE
       RETURNING incident_id`,
       [issue, incidentId, summary.body, openedAt.toISOString()],
    );
    if (!opened.rows[0]) {
      await client.query("COMMIT");
      return { incidentId: null, opened: false };
    }

    const activeIncidentId = String(opened.rows[0]["incident_id"]);
    await client.query(
      `INSERT INTO afterburner_notification_outbox
         (notification_id, installation_id, category, event_type, incident_id,
          title, body, source, status, next_attempt_at, created_at, updated_at)
       SELECT 'health:' || $1 || ':' || preferences.installation_id,
              preferences.installation_id, 'health', $2, $1,
               $3, $4, 'health_monitor', 'pending', $5::timestamptz, NOW(), NOW()
         FROM afterburner_notification_preferences AS preferences
        WHERE preferences.health_enabled = TRUE
       ON CONFLICT DO NOTHING`,
       [activeIncidentId, issue, summary.title, summary.body, alertAt.toISOString()],
    );
    await client.query("COMMIT");
    return { incidentId: activeIncidentId, opened: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function resolveAfterburnerHealthIssue(
  db: Queryable,
  issue: AfterburnerHealthIssue,
  now: () => Date = () => new Date(),
): Promise<boolean> {
  const result = await db.query(
    `UPDATE afterburner_notification_health
        SET active = FALSE,
            resolved_at = $2::timestamptz,
            updated_at = $2::timestamptz
      WHERE incident_type = $1
        AND active = TRUE`,
    [issue, now().toISOString()],
  );
  return result.rowCount === 1;
}

export function afterburnerHealthIssues(): AfterburnerHealthIssue[] {
  return ["stale_data", "market_data_unavailable", "evaluation_failure"];
}

export type AfterburnerNotificationDelivery = {
  notificationId: string;
  claimToken: string;
  installationId: string;
  eventType: string;
  title: string;
  body: string;
  pushToken: string;
  platform: string;
  attemptCount: number;
  expoTicketId: string | null;
};

export type AfterburnerPushOutcome =
  | { kind: "accepted"; ticketId: string }
  | { kind: "retryable"; reason: string }
  | { kind: "permanent"; reason: string; tokenInvalid?: boolean }
  | { kind: "uncertain"; reason: string };

export type AfterburnerReceiptOutcome =
  | { kind: "delivered" }
  | { kind: "retryable"; reason: string }
  | { kind: "permanent"; reason: string; tokenInvalid?: boolean }
  | { kind: "pending" };

export function classifyAfterburnerPushTicket(
  responseOk: boolean,
  body: any,
  httpStatus = 0,
): AfterburnerPushOutcome {
  if (!responseOk && httpStatus === 429) {
    return { kind: "retryable", reason: "Expo rejected the request because its rate limit was exceeded." };
  }
  if (!responseOk) {
    return {
      kind: "uncertain",
      reason: `Expo returned HTTP ${httpStatus || "error"} without a per-message ticket.`,
    };
  }
  const ticket = Array.isArray(body?.data) ? body.data[0] : body?.data;
  if (!ticket || typeof ticket !== "object") {
    return { kind: "uncertain", reason: "Expo did not return a per-message push ticket." };
  }
  if (ticket.status === "ok" && typeof ticket.id === "string" && ticket.id.length > 0) {
    return { kind: "accepted", ticketId: ticket.id };
  }
  const code = ticket.details?.error;
  const reason = typeof ticket.message === "string" ? ticket.message : "Expo rejected the push ticket.";
  if (code === "DeviceNotRegistered") {
    return { kind: "permanent", reason, tokenInvalid: true };
  }
  if (code === "MessageRateExceeded" || code === "ServiceUnavailable" || code === "InvalidCredentials") {
    return { kind: "retryable", reason };
  }
  if (ticket.status === "error") return { kind: "permanent", reason };
  return { kind: "uncertain", reason: "Expo returned an unrecognized push-ticket response." };
}

export function classifyAfterburnerPushReceipt(receipt: any): AfterburnerReceiptOutcome {
  if (!receipt || typeof receipt !== "object") return { kind: "pending" };
  if (receipt.status === "ok") return { kind: "delivered" };
  if (receipt.status !== "error") return { kind: "pending" };
  const code = receipt.details?.error;
  const reason = typeof receipt.message === "string" ? receipt.message : "Expo reported a delivery error.";
  if (code === "DeviceNotRegistered") {
    return { kind: "permanent", reason, tokenInvalid: true };
  }
  if (code === "MessageRateExceeded" || code === "ServiceUnavailable" || code === "InvalidCredentials") {
    return { kind: "retryable", reason };
  }
  return { kind: "permanent", reason };
}

export interface AfterburnerOutboxRepository {
  releaseAbandonedClaims(): Promise<void>;
  suppressDisabledPreferences(): Promise<number>;
  claimDue(limit: number): Promise<AfterburnerNotificationDelivery[]>;
  markDeliveryStarted(notificationId: string, claimToken: string): Promise<boolean>;
  completeAttempt(
    notificationId: string,
    claimToken: string,
    outcome: AfterburnerPushOutcome,
    nextAttemptAt: Date,
  ): Promise<void>;
  dueReceipts(limit: number): Promise<Array<{
    notificationId: string;
    ticketId: string;
    attemptCount: number;
  }>>;
  applyReceipt(
    notificationId: string,
    ticketId: string,
    outcome: AfterburnerReceiptOutcome,
    nextAttemptAt: Date,
  ): Promise<void>;
}

export interface AfterburnerNotificationCycleStats {
  claimed: number;
  accepted: number;
  retried: number;
  failed: number;
  uncertain: number;
  delivered: number;
  receiptsPending: number;
  suppressed: number;
}

function retryDelayMs(attemptCount: number): number {
  return Math.min(6 * 60 * 60_000, 30_000 * 2 ** Math.max(0, Math.min(attemptCount - 1, 10)));
}

export async function runAfterburnerNotificationDeliveryCycle(
  repository: AfterburnerOutboxRepository,
  send: (delivery: AfterburnerNotificationDelivery) => Promise<AfterburnerPushOutcome>,
  checkReceipt: (ticketId: string) => Promise<AfterburnerReceiptOutcome>,
  now: () => Date = () => new Date(),
): Promise<AfterburnerNotificationCycleStats> {
  const stats: AfterburnerNotificationCycleStats = {
    claimed: 0,
    accepted: 0,
    retried: 0,
    failed: 0,
    uncertain: 0,
    delivered: 0,
    receiptsPending: 0,
    suppressed: 0,
  };
  await repository.releaseAbandonedClaims();
  stats.suppressed = await repository.suppressDisabledPreferences();

  const receipts = await repository.dueReceipts(100);
  for (const receipt of receipts) {
    let outcome: AfterburnerReceiptOutcome;
    try {
      outcome = await checkReceipt(receipt.ticketId);
    } catch {
      outcome = { kind: "pending" };
    }
    const nextAttemptAt = new Date(now().getTime() + retryDelayMs(receipt.attemptCount));
    await repository.applyReceipt(receipt.notificationId, receipt.ticketId, outcome, nextAttemptAt);
    if (outcome.kind === "delivered") stats.delivered += 1;
    else if (outcome.kind === "pending") stats.receiptsPending += 1;
    else if (outcome.kind === "retryable") stats.retried += 1;
    else stats.failed += 1;
  }

  const deliveries = await repository.claimDue(100);
  stats.claimed = deliveries.length;
  for (const delivery of deliveries) {
    const claimToken = delivery.claimToken;
    if (!(await repository.markDeliveryStarted(delivery.notificationId, claimToken))) continue;
    let outcome: AfterburnerPushOutcome;
    try {
      outcome = await send(delivery);
    } catch (error) {
      // A timeout may happen after Expo accepted the request. Never resend an
      // ambiguous submission automatically; that could create a duplicate.
      outcome = {
        kind: "uncertain",
        reason: error instanceof Error ? error.message : "Push request outcome is unknown.",
      };
    }
    const nextAttemptAt = new Date(now().getTime() + retryDelayMs(delivery.attemptCount + 1));
    await repository.completeAttempt(delivery.notificationId, claimToken, outcome, nextAttemptAt);
    if (outcome.kind === "accepted") stats.accepted += 1;
    else if (outcome.kind === "retryable") stats.retried += 1;
    else if (outcome.kind === "uncertain") stats.uncertain += 1;
    else stats.failed += 1;
  }
  return stats;
}

export class PostgresAfterburnerOutboxRepository implements AfterburnerOutboxRepository {
  private readonly db: Queryable;

  constructor(db: Queryable) {
    this.db = db;
  }

  async releaseAbandonedClaims() {
    await this.db.query(
      `UPDATE afterburner_notification_outbox
          SET status = 'pending',
              claim_token = NULL,
              claimed_at = NULL,
              updated_at = NOW()
        WHERE status = 'sending'
          AND delivery_started_at IS NULL
          AND claimed_at < NOW() - INTERVAL '10 minutes'`,
    );
    await this.db.query(
      `UPDATE afterburner_notification_outbox
          SET status = 'uncertain',
              claim_token = NULL,
              claimed_at = NULL,
              last_error = 'Worker stopped after the push request boundary; outcome was not recorded.',
              updated_at = NOW()
        WHERE status = 'sending'
          AND delivery_started_at IS NOT NULL
          AND delivery_started_at < NOW() - INTERVAL '10 minutes'`,
    );
  }

  async suppressDisabledPreferences(): Promise<number> {
    const result = await this.db.query(
      `UPDATE afterburner_notification_outbox AS outbox
          SET status = 'suppressed',
              updated_at = NOW()
        WHERE (outbox.status = 'pending'
          OR (outbox.status = 'sending' AND outbox.delivery_started_at IS NULL))
          AND (
            (outbox.category = 'signal' AND NOT EXISTS (
              SELECT 1 FROM afterburner_notification_preferences AS preferences
               WHERE preferences.installation_id = outbox.installation_id
                 AND preferences.signals_enabled = TRUE
            ))
            OR (outbox.category = 'health' AND NOT EXISTS (
              SELECT 1 FROM afterburner_notification_preferences AS preferences
               WHERE preferences.installation_id = outbox.installation_id
                 AND preferences.health_enabled = TRUE
            ))
            OR (outbox.category = 'health' AND NOT EXISTS (
              SELECT 1 FROM afterburner_notification_health AS health
               WHERE health.incident_id = outbox.incident_id AND health.active = TRUE
            ))
          )`,
    );
    return Number(result.rowCount ?? 0);
  }

  async claimDue(limit: number): Promise<AfterburnerNotificationDelivery[]> {
    const claimToken = randomUUID();
    const result = await this.db.query(
      `WITH candidates AS (
         SELECT outbox.notification_id
           FROM afterburner_notification_outbox AS outbox
           JOIN afterburner_notification_preferences AS preferences
             ON preferences.installation_id = outbox.installation_id
           JOIN push_devices AS device
             ON device.installation_id = outbox.installation_id
          WHERE outbox.status = 'pending'
            AND outbox.next_attempt_at <= NOW()
            AND device.enabled = TRUE
            AND device.expo_push_token IS NOT NULL
             AND (outbox.category <> 'health' OR EXISTS (
               SELECT 1 FROM afterburner_notification_health AS health
                WHERE health.incident_id = outbox.incident_id AND health.active = TRUE
             ))
            AND (
              (outbox.category = 'signal' AND preferences.signals_enabled = TRUE)
              OR (outbox.category = 'health' AND preferences.health_enabled = TRUE)
            )
          ORDER BY outbox.next_attempt_at, outbox.created_at
          FOR UPDATE OF outbox SKIP LOCKED
          LIMIT $1
       )
       UPDATE afterburner_notification_outbox AS outbox
          SET status = 'sending',
              attempt_count = outbox.attempt_count + 1,
              claim_token = $2,
              claimed_at = NOW(),
              delivery_started_at = NULL,
              attempted_push_token = device.expo_push_token,
              updated_at = NOW()
         FROM candidates, push_devices AS device
        WHERE outbox.notification_id = candidates.notification_id
          AND device.installation_id = outbox.installation_id
          AND device.enabled = TRUE
          AND device.expo_push_token IS NOT NULL
       RETURNING outbox.notification_id, outbox.installation_id, outbox.event_type,
                 outbox.title, outbox.body, outbox.attempt_count, outbox.expo_ticket_id,
                 outbox.claim_token, device.expo_push_token, device.platform`,
      [limit, claimToken],
    );
    return result.rows.map((row) => ({
      notificationId: String(row["notification_id"]),
      claimToken: String(row["claim_token"]),
      installationId: String(row["installation_id"]),
      eventType: String(row["event_type"]),
      title: String(row["title"]),
      body: String(row["body"]),
      pushToken: String(row["expo_push_token"]),
      platform: String(row["platform"]),
      attemptCount: Number(row["attempt_count"]),
      expoTicketId: row["expo_ticket_id"] == null ? null : String(row["expo_ticket_id"]),
    }));
  }

  async markDeliveryStarted(notificationId: string, claimToken: string): Promise<boolean> {
    const result = await this.db.query(
      `UPDATE afterburner_notification_outbox AS outbox
          SET delivery_started_at = NOW(), updated_at = NOW()
        WHERE notification_id = $1
          AND claim_token = $2
          AND status = 'sending'
          AND delivery_started_at IS NULL
          AND EXISTS (
            SELECT 1 FROM push_devices AS device
             WHERE device.installation_id = outbox.installation_id AND device.enabled = TRUE
          )
          AND EXISTS (
            SELECT 1 FROM afterburner_notification_preferences AS preferences
             WHERE preferences.installation_id = outbox.installation_id
               AND ((outbox.category = 'signal' AND preferences.signals_enabled = TRUE)
                 OR (outbox.category = 'health' AND preferences.health_enabled = TRUE))
          )
          AND (outbox.category <> 'health' OR EXISTS (
            SELECT 1 FROM afterburner_notification_health AS health
             WHERE health.incident_id = outbox.incident_id AND health.active = TRUE
          ))`,
      [notificationId, claimToken],
    );
    return result.rowCount === 1;
  }

  async completeAttempt(
    notificationId: string,
    claimToken: string,
    outcome: AfterburnerPushOutcome,
    nextAttemptAt: Date,
  ): Promise<void> {
    const status = outcome.kind === "accepted"
      ? "accepted"
      : outcome.kind === "retryable"
        ? "pending"
        : outcome.kind === "permanent"
          ? outcome.tokenInvalid ? "pending" : "failed"
          : "uncertain";
    const ticketId = outcome.kind === "accepted" ? outcome.ticketId : null;
    const keepStarted = outcome.kind === "uncertain";
    await this.db.query(
      `UPDATE afterburner_notification_outbox
          SET status = $3,
              expo_ticket_id = $4,
              accepted_at = CASE WHEN $3 = 'accepted' THEN NOW() ELSE accepted_at END,
              next_receipt_check_at = CASE WHEN $3 = 'accepted' THEN NOW() + INTERVAL '30 seconds' ELSE NULL END,
              next_attempt_at = $5::timestamptz,
              claim_token = NULL,
              claimed_at = NULL,
              delivery_started_at = CASE WHEN $6 THEN delivery_started_at ELSE NULL END,
              last_error = $7,
              updated_at = NOW()
        WHERE notification_id = $1
          AND claim_token = $2
          AND status = 'sending'`,
      [
        notificationId,
        claimToken,
        status,
        ticketId,
        nextAttemptAt.toISOString(),
        keepStarted,
        outcome.kind === "accepted" ? null : outcome.reason,
      ],
    );
    if (outcome.kind === "permanent" && outcome.tokenInvalid) {
      await this.db.query(
        `UPDATE push_devices
            SET enabled = FALSE, updated_at = NOW()
          WHERE installation_id = (
            SELECT installation_id FROM afterburner_notification_outbox WHERE notification_id = $1
          )
            AND expo_push_token = (
              SELECT attempted_push_token FROM afterburner_notification_outbox WHERE notification_id = $1
            )`,
        [notificationId],
      );
    }
  }

  async dueReceipts(limit: number) {
    const result = await this.db.query(
      `SELECT notification_id, expo_ticket_id, attempt_count
         FROM afterburner_notification_outbox
        WHERE status = 'accepted'
          AND expo_ticket_id IS NOT NULL
          AND next_receipt_check_at <= NOW()
        ORDER BY next_receipt_check_at
        LIMIT $1`,
      [limit],
    );
    return result.rows.map((row) => ({
      notificationId: String(row["notification_id"]),
      ticketId: String(row["expo_ticket_id"]),
      attemptCount: Number(row["attempt_count"]),
    }));
  }

  async applyReceipt(
    notificationId: string,
    ticketId: string,
    outcome: AfterburnerReceiptOutcome,
    nextAttemptAt: Date,
  ): Promise<void> {
    if (outcome.kind === "delivered") {
      await this.db.query(
        `UPDATE afterburner_notification_outbox
            SET status = 'delivered',
                delivered_at = NOW(),
                next_receipt_check_at = NULL,
                last_error = NULL,
                updated_at = NOW()
          WHERE notification_id = $1 AND expo_ticket_id = $2 AND status = 'accepted'`,
        [notificationId, ticketId],
      );
      return;
    }
    if (outcome.kind === "pending") {
      await this.db.query(
        `UPDATE afterburner_notification_outbox
            SET next_receipt_check_at = $3::timestamptz,
                updated_at = NOW()
          WHERE notification_id = $1 AND expo_ticket_id = $2 AND status = 'accepted'`,
        [notificationId, ticketId, nextAttemptAt.toISOString()],
      );
      return;
    }
    if (outcome.kind === "retryable") {
      await this.db.query(
        `UPDATE afterburner_notification_outbox
            SET status = 'pending',
                expo_ticket_id = NULL,
                accepted_at = NULL,
                delivery_started_at = NULL,
                next_receipt_check_at = NULL,
                next_attempt_at = $3::timestamptz,
                last_error = $4,
                updated_at = NOW()
          WHERE notification_id = $1 AND expo_ticket_id = $2 AND status = 'accepted'`,
        [notificationId, ticketId, nextAttemptAt.toISOString(), outcome.reason],
      );
      return;
    }
    await this.db.query(
      `UPDATE afterburner_notification_outbox
          SET status = $4,
              next_receipt_check_at = NULL,
              expo_ticket_id = NULL,
              delivery_started_at = NULL,
              next_attempt_at = $5::timestamptz,
              last_error = $3,
              updated_at = NOW()
        WHERE notification_id = $1 AND expo_ticket_id = $2 AND status = 'accepted'`,
      [notificationId, ticketId, outcome.reason, outcome.tokenInvalid ? "pending" : "failed", nextAttemptAt.toISOString()],
    );
    if (outcome.tokenInvalid) {
      await this.db.query(
        `UPDATE push_devices
            SET enabled = FALSE, updated_at = NOW()
          WHERE installation_id = (
            SELECT installation_id FROM afterburner_notification_outbox WHERE notification_id = $1
          )
            AND expo_push_token = (
              SELECT attempted_push_token FROM afterburner_notification_outbox WHERE notification_id = $1
            )`,
        [notificationId],
      );
    }
  }
}
