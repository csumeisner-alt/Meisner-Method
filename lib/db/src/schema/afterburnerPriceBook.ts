import { createInsertSchema } from "drizzle-zod";
import { sql } from "drizzle-orm";
import { check, date, doublePrecision, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// The historical baseline is written once. Only the calendar may be refreshed.
export const afterburnerPriceBooksTable = pgTable("afterburner_price_books", {
  strategyId: text("strategy_id").primaryKey(),
  baseline: jsonb("baseline").notNull(),
  calendar: jsonb("calendar").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const afterburnerClosingSnapshotsTable = pgTable("afterburner_closing_snapshots", {
  sessionDate: date("session_date", { mode: "string" }).primaryKey(),
  price: doublePrecision("price").notNull(),
  cutoffAt: timestamp("cutoff_at", { withTimezone: true }).notNull(),
  quoteAt: timestamp("quote_at", { withTimezone: true }).notNull(),
  capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
  method: text("method").notNull(),
}, (table) => [
  check("afterburner_closing_snapshot_price_check", sql`${table.price} > 0`),
  check("afterburner_closing_snapshot_method_check", sql`${table.method} IN ('live_quote', 'closing_minute')`),
  check("afterburner_closing_snapshot_time_check", sql`${table.quoteAt} <= ${table.cutoffAt} AND ${table.capturedAt} >= ${table.cutoffAt}`),
]);

export const insertAfterburnerPriceBookSchema = createInsertSchema(afterburnerPriceBooksTable);
export const insertAfterburnerClosingSnapshotSchema = createInsertSchema(afterburnerClosingSnapshotsTable);
