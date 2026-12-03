import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { afterburnerSignalHistoryTable } from "./afterburnerStrategyState";

export const afterburnerNotificationPreferencesTable = pgTable(
  "afterburner_notification_preferences",
  {
    installationId: text("installation_id").primaryKey(),
    signalsEnabled: boolean("signals_enabled").notNull().default(false),
    healthEnabled: boolean("health_enabled").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

export const afterburnerNotificationHealthTable = pgTable(
  "afterburner_notification_health",
  {
    incidentType: text("incident_type").primaryKey(),
    incidentId: text("incident_id"),
    active: boolean("active").notNull().default(false),
    summary: text("summary"),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "afterburner_notification_health_type_check",
      sql`${table.incidentType} IN ('stale_data', 'market_data_unavailable', 'evaluation_failure', 'worker_unavailable')`,
    ),
  ],
);

export const afterburnerNotificationOutboxTable = pgTable(
  "afterburner_notification_outbox",
  {
    notificationId: text("notification_id").primaryKey(),
    installationId: text("installation_id").notNull(),
    category: text("category").notNull(),
    eventType: text("event_type").notNull(),
    signalId: integer("signal_id").references(() => afterburnerSignalHistoryTable.signalId),
    incidentId: text("incident_id"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    source: text("source").notNull(),
    status: text("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    claimToken: text("claim_token"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    deliveryStartedAt: timestamp("delivery_started_at", { withTimezone: true }),
    attemptedPushToken: text("attempted_push_token"),
    expoTicketId: text("expo_ticket_id"),
    nextReceiptCheckAt: timestamp("next_receipt_check_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("afterburner_notification_signal_installation_idx")
      .on(table.signalId, table.installationId)
      .where(sql`${table.signalId} IS NOT NULL`),
    uniqueIndex("afterburner_notification_incident_installation_idx")
      .on(table.incidentId, table.installationId)
      .where(sql`${table.incidentId} IS NOT NULL`),
    index("afterburner_notification_pending_idx")
      .on(table.status, table.nextAttemptAt),
    index("afterburner_notification_receipts_idx")
      .on(table.status, table.nextReceiptCheckAt),
    check(
      "afterburner_notification_category_check",
      sql`${table.category} IN ('signal', 'health')`,
    ),
    check(
      "afterburner_notification_event_check",
      sql`${table.eventType} IN ('BUY', 'SELL', 'stale_data', 'market_data_unavailable', 'evaluation_failure', 'worker_unavailable')`,
    ),
    check(
      "afterburner_notification_source_check",
      sql`(${table.category} = 'signal' AND ${table.source} = 'live_worker'
        AND ${table.signalId} IS NOT NULL AND ${table.incidentId} IS NULL
        AND ${table.eventType} IN ('BUY', 'SELL'))
        OR (${table.category} = 'health' AND ${table.source} = 'health_monitor'
        AND ${table.signalId} IS NULL AND ${table.incidentId} IS NOT NULL
        AND ${table.eventType} IN ('stale_data', 'market_data_unavailable', 'evaluation_failure', 'worker_unavailable'))`,
    ),
    check(
      "afterburner_notification_status_check",
      sql`${table.status} IN ('pending', 'sending', 'accepted', 'delivered', 'failed', 'uncertain', 'suppressed')`,
    ),
  ],
);
