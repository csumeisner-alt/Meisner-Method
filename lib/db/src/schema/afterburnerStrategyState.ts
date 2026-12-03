import { createInsertSchema } from "drizzle-zod";
import { date, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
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

export const insertAfterburnerStrategyStateSchema = createInsertSchema(
  afterburnerStrategyStateTable,
).omit({ updatedAt: true });

export type InsertAfterburnerStrategyState = z.infer<typeof insertAfterburnerStrategyStateSchema>;
export type AfterburnerStrategyStateRow = typeof afterburnerStrategyStateTable.$inferSelect;
