import { randomUUID } from "node:crypto";
import {
  classifyAfterburnerPushReceipt,
  classifyAfterburnerPushTicket,
  runAfterburnerNotificationDeliveryCycle,
  type AfterburnerNotificationDelivery,
  type AfterburnerNotificationPreferences,
  type AfterburnerNotificationCycleStats,
  type AfterburnerOutboxRepository,
  type AfterburnerPushOutcome,
  type AfterburnerReceiptOutcome,
} from "./afterburnerNotificationStore.ts";
import { sendExpoPushReceiptRequest, sendExpoPushRequest } from "./expoPushRequest.ts";
import type { Moon1Signal } from "./moon1Strategy.ts";

type QueryResult = { rows: Array<Record<string, any>>; rowCount?: number | null };
type Queryable = { query: (text: string, values?: any[]) => Promise<QueryResult> };
type TransactionClient = Queryable & { release: () => void };
type PoolLike = Queryable & { connect: () => Promise<TransactionClient> };

export const MOON1_HEALTH_ALERT_DELAY_MS = 5 * 60_000;

export type Moon1HealthIssue =
  | "stale_data"
  | "market_data_unavailable"
  | "evaluation_failure"
  | "worker_unavailable";

const DEFAULT_PREFERENCES: AfterburnerNotificationPreferences = {
  signalsEnabled: false,
  healthEnabled: false,
};

const HEALTH_COPY: Record<Moon1HealthIssue, { title: string; body: string }> = {
  stale_data: {
    title: "MOON 1 · Stale data",
    body: "MOON 1 daily VOO or SPXL history did not pass freshness checks. New MOON 1 signals are paused until validated daily data returns.",
  },
  market_data_unavailable: {
    title: "MOON 1 · Data unavailable",
    body: "Completed daily VOO and SPXL data is unavailable. MOON 1 is not generating signals.",
  },
  evaluation_failure: {
    title: "MOON 1 · Evaluation issue",
    body: "MOON 1 could not complete its independent strategy evaluation. No trade was placed; the worker will retry.",
  },
  worker_unavailable: {
    title: "MOON 1 · Worker unavailable",
    body: "The MOON 1 background worker is not responding. New signals cannot be generated until it recovers.",
  },
};

export async function readMoon1NotificationPreferences(
  db: Queryable,
  installationId: string,
): Promise<AfterburnerNotificationPreferences> {
  const result = await db.query(
    `SELECT signals_enabled, health_enabled
       FROM moon1_notification_preferences
      WHERE installation_id = $1`,
    [installationId],
  );
  const row = result.rows[0];
  return row
    ? { signalsEnabled: row["signals_enabled"] === true, healthEnabled: row["health_enabled"] === true }
    : { ...DEFAULT_PREFERENCES };
}

async function enqueueActiveHealthForInstallation(
  db: Queryable,
  installationId: string,
): Promise<void> {
  await db.query(
    `INSERT INTO moon1_notification_outbox
       (notification_id, installation_id, category, event_type, incident_id,
        title, body, source, status, next_attempt_at, created_at, updated_at)
     SELECT 'moon1:health:' || health.incident_id || ':' || $1,
            $1, 'health', health.incident_type, health.incident_id,
            copy.title, health.summary, 'health_monitor', 'pending',
            GREATEST(health.opened_at + INTERVAL '5 minutes', NOW()), NOW(), NOW()
       FROM moon1_notification_health AS health
       JOIN moon1_notification_preferences AS preferences
         ON preferences.installation_id = $1 AND preferences.health_enabled = TRUE
       JOIN LATERAL (
         SELECT CASE health.incident_type
           WHEN 'stale_data' THEN 'MOON 1 · Stale data'
           WHEN 'market_data_unavailable' THEN 'MOON 1 · Data unavailable'
           WHEN 'evaluation_failure' THEN 'MOON 1 · Evaluation issue'
           ELSE 'MOON 1 · Worker unavailable'
         END AS title
       ) AS copy ON TRUE
      WHERE health.active = TRUE
     ON CONFLICT DO NOTHING`,
    [installationId],
  );
}

export async function saveMoon1NotificationPreferences(
  db: Queryable,
  installationId: string,
  preferences: AfterburnerNotificationPreferences,
): Promise<AfterburnerNotificationPreferences> {
  const result = await db.query(
    `INSERT INTO moon1_notification_preferences
       (installation_id, signals_enabled, health_enabled, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (installation_id) DO UPDATE
       SET signals_enabled = EXCLUDED.signals_enabled,
           health_enabled = EXCLUDED.health_enabled,
           updated_at = NOW()
     RETURNING signals_enabled, health_enabled`,
    [installationId, preferences.signalsEnabled, preferences.healthEnabled],
  );
  const row = result.rows[0];
  if (!row) throw new Error("MOON 1 notification preferences were not saved.");
  const saved = { signalsEnabled: row["signals_enabled"] === true, healthEnabled: row["health_enabled"] === true };
  if (saved.healthEnabled) await enqueueActiveHealthForInstallation(db, installationId);
  return saved;
}

export async function readMoon1NotificationDeliveryStatus(
  db: Queryable,
  installationId: string,
): Promise<{ items: Array<Record<string, unknown>>; hasMore: boolean }> {
  const result = await db.query(
    `SELECT status, category, event_type, title, body, attempt_count,
            last_error, created_at, updated_at
       FROM moon1_notification_outbox
      WHERE installation_id = $1
        AND status IN ('uncertain', 'failed')
      ORDER BY updated_at DESC, created_at DESC
      LIMIT 101`,
    [installationId],
  );
  return {
    items: result.rows.slice(0, 100).map((row) => ({
      status: row["status"],
      category: row["category"],
      eventType: row["event_type"],
      title: row["title"],
      body: row["body"],
      attemptCount: Number(row["attempt_count"]),
      lastError: row["last_error"] == null ? null : String(row["last_error"]).slice(0, 500),
      createdAt: new Date(row["created_at"]).toISOString(),
      updatedAt: new Date(row["updated_at"]).toISOString(),
    })),
    hasMore: result.rows.length > 100,
  };
}

export async function readMoon1ActiveHealthIssue(db: Queryable): Promise<Record<string, unknown> | null> {
  const result = await db.query(
    `SELECT incident_type, summary, opened_at
       FROM moon1_notification_health
      WHERE active = TRUE
      ORDER BY opened_at ASC
      LIMIT 1`,
  );
  const row = result.rows[0];
  return row ? {
    type: row["incident_type"],
    summary: row["summary"],
    openedAt: new Date(row["opened_at"]).toISOString(),
  } : null;
}

export async function recordMoon1HealthIssue(
  pool: PoolLike,
  issue: Moon1HealthIssue,
  now: () => Date = () => new Date(),
): Promise<{ incidentId: string | null; opened: boolean }> {
  const incidentId = randomUUID();
  const copy = HEALTH_COPY[issue];
  const openedAt = now();
  const alertAt = new Date(openedAt.getTime() + MOON1_HEALTH_ALERT_DELAY_MS);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const opened = await client.query(
      `INSERT INTO moon1_notification_health
         (incident_type, incident_id, active, summary, opened_at, resolved_at, updated_at)
       VALUES ($1, $2, TRUE, $3, $4::timestamptz, NULL, $4::timestamptz)
       ON CONFLICT (incident_type) DO UPDATE
         SET incident_id = EXCLUDED.incident_id,
             active = TRUE,
             summary = EXCLUDED.summary,
             opened_at = EXCLUDED.opened_at,
             resolved_at = NULL,
             updated_at = EXCLUDED.updated_at
         WHERE moon1_notification_health.active = FALSE
       RETURNING incident_id`,
      [issue, incidentId, copy.body, openedAt.toISOString()],
    );
    if (!opened.rows[0]) {
      await client.query("COMMIT");
      return { incidentId: null, opened: false };
    }
    const activeIncidentId = String(opened.rows[0]["incident_id"]);
    await client.query(
      `INSERT INTO moon1_notification_outbox
         (notification_id, installation_id, category, event_type, incident_id,
          title, body, source, status, next_attempt_at, created_at, updated_at)
       SELECT 'moon1:health:' || $1 || ':' || preferences.installation_id,
              preferences.installation_id, 'health', $2, $1,
              $3, $4, 'health_monitor', 'pending', $5::timestamptz, NOW(), NOW()
         FROM moon1_notification_preferences AS preferences
        WHERE preferences.health_enabled = TRUE
       ON CONFLICT DO NOTHING`,
      [activeIncidentId, issue, copy.title, copy.body, alertAt.toISOString()],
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

export async function resolveMoon1HealthIssue(
  db: Queryable,
  issue: Moon1HealthIssue,
  now: () => Date = () => new Date(),
): Promise<boolean> {
  const result = await db.query(
    `UPDATE moon1_notification_health
        SET active = FALSE, resolved_at = $2::timestamptz, updated_at = $2::timestamptz
      WHERE incident_type = $1 AND active = TRUE`,
    [issue, now().toISOString()],
  );
  return result.rowCount === 1;
}

export async function enqueueMoon1Signals(
  db: Queryable,
  signals: Moon1Signal[],
): Promise<void> {
  if (signals.length === 0) return;
  const confirmationDates = signals.map((signal) => signal.confirmationSession);
  await db.query(
    `INSERT INTO moon1_notification_outbox
       (notification_id, installation_id, category, event_type, signal_id,
        title, body, source, status, next_attempt_at, created_at, updated_at)
     SELECT 'moon1:signal:' || signal.signal_id || ':' || preferences.installation_id,
            preferences.installation_id, 'signal', signal.signal_type, signal.signal_id,
            'MOON 1 · ' || CASE signal.signal_type WHEN 'BUY' THEN 'BUY SPXL' ELSE 'SELL SPXL' END,
            CASE signal.signal_type
              WHEN 'BUY' THEN 'Confirmed on ' || signal.confirmation_session::text
                || '. Recommendation: 100% SPXL at the next regular session open ('
                || signal.execution_session::text || '). No brokerage trade was placed.'
              ELSE 'Confirmed on ' || signal.confirmation_session::text
                || '. Recommendation: 100% VOO at the next regular session open ('
                || signal.execution_session::text || '). No brokerage trade was placed.'
            END,
            'live_worker', 'pending', NOW(), NOW(), NOW()
       FROM moon1_signal_history AS signal
       JOIN moon1_notification_preferences AS preferences
         ON preferences.signals_enabled = TRUE
      WHERE signal.strategy_id = 'MOON_1'
        AND signal.confirmation_session = ANY($1::date[])
        AND signal.source = 'live_worker'
     ON CONFLICT DO NOTHING`,
    [confirmationDates],
  );
}

export class PostgresMoon1OutboxRepository implements AfterburnerOutboxRepository {
  private readonly db: Queryable;

  constructor(db: Queryable) {
    this.db = db;
  }

  async releaseAbandonedClaims(): Promise<void> {
    await this.db.query(
      `UPDATE moon1_notification_outbox
          SET status = 'pending', claim_token = NULL, claimed_at = NULL, updated_at = NOW()
        WHERE status = 'sending' AND delivery_started_at IS NULL
          AND claimed_at < NOW() - INTERVAL '10 minutes'`,
    );
    await this.db.query(
      `UPDATE moon1_notification_outbox
          SET status = 'uncertain', claim_token = NULL, claimed_at = NULL,
              last_error = 'Worker stopped after the push request boundary; outcome was not recorded.',
              updated_at = NOW()
        WHERE status = 'sending' AND delivery_started_at IS NOT NULL
          AND delivery_started_at < NOW() - INTERVAL '10 minutes'`,
    );
  }

  async suppressDisabledPreferences(): Promise<number> {
    const result = await this.db.query(
      `UPDATE moon1_notification_outbox AS outbox
          SET status = 'suppressed', updated_at = NOW()
        WHERE (outbox.status = 'pending'
          OR (outbox.status = 'sending' AND outbox.delivery_started_at IS NULL))
          AND (
            (outbox.category = 'signal' AND NOT EXISTS (
              SELECT 1 FROM moon1_notification_preferences AS preferences
               WHERE preferences.installation_id = outbox.installation_id
                 AND preferences.signals_enabled = TRUE
            ))
            OR (outbox.category = 'health' AND NOT EXISTS (
              SELECT 1 FROM moon1_notification_preferences AS preferences
               WHERE preferences.installation_id = outbox.installation_id
                 AND preferences.health_enabled = TRUE
            ))
            OR (outbox.category = 'health' AND NOT EXISTS (
              SELECT 1 FROM moon1_notification_health AS health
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
           FROM moon1_notification_outbox AS outbox
           JOIN moon1_notification_preferences AS preferences
             ON preferences.installation_id = outbox.installation_id
           JOIN push_devices AS device ON device.installation_id = outbox.installation_id
          WHERE outbox.status = 'pending' AND outbox.next_attempt_at <= NOW()
            AND device.enabled = TRUE AND device.expo_push_token IS NOT NULL
            AND (outbox.category <> 'health' OR EXISTS (
              SELECT 1 FROM moon1_notification_health AS health
               WHERE health.incident_id = outbox.incident_id AND health.active = TRUE
            ))
            AND ((outbox.category = 'signal' AND preferences.signals_enabled = TRUE)
              OR (outbox.category = 'health' AND preferences.health_enabled = TRUE))
          ORDER BY outbox.next_attempt_at, outbox.created_at
          FOR UPDATE OF outbox SKIP LOCKED
          LIMIT $1
       )
       UPDATE moon1_notification_outbox AS outbox
          SET status = 'sending', attempt_count = outbox.attempt_count + 1,
              claim_token = $2, claimed_at = NOW(), delivery_started_at = NULL,
              attempted_push_token = device.expo_push_token, updated_at = NOW()
         FROM candidates, push_devices AS device
        WHERE outbox.notification_id = candidates.notification_id
          AND device.installation_id = outbox.installation_id
          AND device.enabled = TRUE AND device.expo_push_token IS NOT NULL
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
      `UPDATE moon1_notification_outbox AS outbox
          SET delivery_started_at = NOW(), updated_at = NOW()
        WHERE outbox.notification_id = $1 AND outbox.claim_token = $2
          AND outbox.status = 'sending' AND outbox.delivery_started_at IS NULL
          AND EXISTS (
            SELECT 1 FROM push_devices AS device
             WHERE device.installation_id = outbox.installation_id AND device.enabled = TRUE
          )
          AND EXISTS (
            SELECT 1 FROM moon1_notification_preferences AS preferences
             WHERE preferences.installation_id = outbox.installation_id
               AND ((outbox.category = 'signal' AND preferences.signals_enabled = TRUE)
                 OR (outbox.category = 'health' AND preferences.health_enabled = TRUE))
          )
          AND (outbox.category <> 'health' OR EXISTS (
            SELECT 1 FROM moon1_notification_health AS health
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
    await this.db.query(
      `UPDATE moon1_notification_outbox
          SET status = $3, expo_ticket_id = $4,
              accepted_at = CASE WHEN $3 = 'accepted' THEN NOW() ELSE accepted_at END,
              next_receipt_check_at = CASE WHEN $3 = 'accepted' THEN NOW() + INTERVAL '30 seconds' ELSE NULL END,
              next_attempt_at = $5::timestamptz, claim_token = NULL, claimed_at = NULL,
              delivery_started_at = CASE WHEN $6 THEN delivery_started_at ELSE NULL END,
              last_error = $7, updated_at = NOW()
        WHERE notification_id = $1 AND claim_token = $2 AND status = 'sending'`,
      [
        notificationId, claimToken, status,
        outcome.kind === "accepted" ? outcome.ticketId : null,
        nextAttemptAt.toISOString(), outcome.kind === "uncertain",
        outcome.kind === "accepted" ? null : outcome.reason,
      ],
    );
    if (outcome.kind === "permanent" && outcome.tokenInvalid) {
      await this.disableAttemptedDevice(notificationId);
    }
  }

  async dueReceipts(limit: number) {
    const result = await this.db.query(
      `SELECT notification_id, expo_ticket_id, attempt_count
         FROM moon1_notification_outbox
        WHERE status = 'accepted' AND expo_ticket_id IS NOT NULL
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
        `UPDATE moon1_notification_outbox
            SET status = 'delivered', delivered_at = NOW(), next_receipt_check_at = NULL,
                last_error = NULL, updated_at = NOW()
          WHERE notification_id = $1 AND expo_ticket_id = $2 AND status = 'accepted'`,
        [notificationId, ticketId],
      );
      return;
    }
    if (outcome.kind === "pending") {
      await this.db.query(
        `UPDATE moon1_notification_outbox
            SET next_receipt_check_at = $3::timestamptz, updated_at = NOW()
          WHERE notification_id = $1 AND expo_ticket_id = $2 AND status = 'accepted'`,
        [notificationId, ticketId, nextAttemptAt.toISOString()],
      );
      return;
    }
    if (outcome.kind === "retryable") {
      await this.db.query(
        `UPDATE moon1_notification_outbox
            SET status = 'pending', expo_ticket_id = NULL, accepted_at = NULL,
                delivery_started_at = NULL, next_receipt_check_at = NULL,
                next_attempt_at = $3::timestamptz, last_error = $4, updated_at = NOW()
          WHERE notification_id = $1 AND expo_ticket_id = $2 AND status = 'accepted'`,
        [notificationId, ticketId, nextAttemptAt.toISOString(), outcome.reason],
      );
      return;
    }
    await this.db.query(
      `UPDATE moon1_notification_outbox
          SET status = $4, next_receipt_check_at = NULL, expo_ticket_id = NULL,
              delivery_started_at = NULL, next_attempt_at = $5::timestamptz,
              last_error = $3, updated_at = NOW()
        WHERE notification_id = $1 AND expo_ticket_id = $2 AND status = 'accepted'`,
      [
        notificationId, ticketId, outcome.reason,
        outcome.tokenInvalid ? "pending" : "failed", nextAttemptAt.toISOString(),
      ],
    );
    if (outcome.tokenInvalid) await this.disableAttemptedDevice(notificationId);
  }

  private async disableAttemptedDevice(notificationId: string): Promise<void> {
    await this.db.query(
      `UPDATE push_devices
          SET enabled = FALSE, updated_at = NOW()
        WHERE installation_id = (
          SELECT installation_id FROM moon1_notification_outbox WHERE notification_id = $1
        )
          AND expo_push_token = (
            SELECT attempted_push_token FROM moon1_notification_outbox WHERE notification_id = $1
          )`,
      [notificationId],
    );
  }
}

async function sendMoon1Push(delivery: AfterburnerNotificationDelivery): Promise<AfterburnerPushOutcome> {
  const response = await sendExpoPushRequest({
    to: delivery.pushToken,
    title: delivery.title,
    body: delivery.body,
    sound: "default",
    priority: "high",
    channelId: "moon1-alerts",
    collapseId: delivery.notificationId,
    data: {
      type: "moon-1",
      notificationId: delivery.notificationId,
      eventType: delivery.eventType,
    },
  });
  const body = await response.json().catch(() => null);
  return classifyAfterburnerPushTicket(response.ok, body, response.status);
}

async function checkMoon1Receipt(ticketId: string): Promise<AfterburnerReceiptOutcome> {
  const response = await sendExpoPushReceiptRequest([ticketId]);
  if (!response.ok) return { kind: "pending" };
  const body = await response.json().catch(() => null) as any;
  return classifyAfterburnerPushReceipt(body?.data?.[ticketId]);
}

export function deliverMoon1Notifications(db: PoolLike): Promise<AfterburnerNotificationCycleStats> {
  return runAfterburnerNotificationDeliveryCycle(
    new PostgresMoon1OutboxRepository(db),
    sendMoon1Push,
    checkMoon1Receipt,
  );
}
