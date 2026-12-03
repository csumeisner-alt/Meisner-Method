import { createInsertSchema } from "drizzle-zod";
import { sql } from "drizzle-orm";
import { check, date, doublePrecision, index, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { z } from "zod/v4";

export const afterburnerStrategyStateTable = pgTable("afterburner_strategy_state", {
  strategyId: text("strategy_id").primaryKey(),
  initializationStatus: text("initialization_status").notNull().default("uninitialized"),
  dataStatus: text("data_status").notNull().default("unavailable"),
  currentPosition: text("current_position"),
  lastProcessedSession: date("last_processed_session", { mode: "string" }),
  pendingDirection: text("pending_direction"),
  pendingSession: date("pending_session", { mode: "string" }),
  latestCompletedSession: date("latest_completed_session", { mode: "string" }),
  lastSignal: jsonb("last_signal").$type<Record<string, unknown> | null>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const afterburnerSignalHistoryTable = pgTable("afterburner_signal_history", {
  signalId: serial("signal_id").primaryKey(),
  strategyId: text("strategy_id").notNull(),
  signalType: text("signal_type").notNull(),
  previousPosition: text("previous_position").notNull(),
  newPosition: text("new_position").notNull(),
  firstQualifyingSession: date("first_qualifying_session", { mode: "string" }).notNull(),
  firstQualifyingClose: doublePrecision("first_qualifying_close").notNull(),
  firstQualifyingSma100: doublePrecision("first_qualifying_sma100").notNull(),
  confirmationSession: date("confirmation_session", { mode: "string" }).notNull(),
  closePrice: doublePrecision("close_price").notNull(),
  sma100: doublePrecision("sma100").notNull(),
  executionSession: date("execution_session", { mode: "string" }).notNull(),
  executionAt: timestamp("execution_at", { withTimezone: true }).notNull(),
  source: text("source").notNull(),
  sourceReference: text("source_reference"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("afterburner_signal_history_dedupe_idx")
    .on(table.strategyId, table.confirmationSession),
  index("afterburner_signal_history_recent_idx")
    .on(table.strategyId, table.confirmationSession.desc(), table.signalId.desc()),
  check(
    "afterburner_signal_history_signal_type_check",
    sql`${table.signalType} IN ('BUY', 'SELL')`,
  ),
  check(
    "afterburner_signal_history_previous_position_check",
    sql`${table.previousPosition} IN ('SPXL', 'VOO')`,
  ),
  check(
    "afterburner_signal_history_new_position_check",
    sql`${table.newPosition} IN ('SPXL', 'VOO')`,
  ),
  check(
    "afterburner_signal_history_source_check",
    sql`${table.source} IN ('reconstructed_audit', 'live_worker')`,
  ),
  check(
    "afterburner_signal_history_first_qualifying_close_check",
    sql`${table.firstQualifyingClose} > 0`,
  ),
  check(
    "afterburner_signal_history_first_qualifying_sma100_check",
    sql`${table.firstQualifyingSma100} > 0`,
  ),
  check(
    "afterburner_signal_history_close_price_check",
    sql`${table.closePrice} > 0`,
  ),
  check(
    "afterburner_signal_history_sma100_check",
    sql`${table.sma100} > 0`,
  ),
  check(
    "afterburner_signal_history_position_transition_check",
    sql`(${table.signalType} = 'BUY' AND ${table.previousPosition} = 'VOO' AND ${table.newPosition} = 'SPXL')
      OR (${table.signalType} = 'SELL' AND ${table.previousPosition} = 'SPXL' AND ${table.newPosition} = 'VOO')`,
  ),
  check(
    "afterburner_signal_history_close_direction_check",
    sql`(${table.signalType} = 'BUY' AND ${table.firstQualifyingClose} > ${table.firstQualifyingSma100} AND ${table.closePrice} > ${table.sma100})
      OR (${table.signalType} = 'SELL' AND ${table.firstQualifyingClose} < ${table.firstQualifyingSma100} AND ${table.closePrice} < ${table.sma100})`,
  ),
  check(
    "afterburner_signal_history_date_order_check",
    sql`${table.firstQualifyingSession} < ${table.confirmationSession}
      AND ${table.confirmationSession} < ${table.executionSession}`,
  ),
]);

export const insertAfterburnerStrategyStateSchema = createInsertSchema(
  afterburnerStrategyStateTable,
).omit({ updatedAt: true });

export type InsertAfterburnerStrategyState = z.infer<typeof insertAfterburnerStrategyStateSchema>;
export type AfterburnerStrategyStateRow = typeof afterburnerStrategyStateTable.$inferSelect;
