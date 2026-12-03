import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const afterburnerPinRateLimitsTable = pgTable("afterburner_pin_rate_limits", {
  bucketKey: text("bucket_key").primaryKey(),
  failures: integer("failures").notNull(),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
}, (table) => [
  index("afterburner_pin_rate_limits_expiry_idx").on(table.windowStartedAt),
  check("afterburner_pin_rate_limits_failures_check", sql`${table.failures} >= 0`),
]);
