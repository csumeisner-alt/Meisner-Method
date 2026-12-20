import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { strategyConnections } from "./strategyConnections.ts";
import pg from "pg";
import { createRecordedHistoryProvider } from "./afterburnerPriceBook.ts";
import { fetchClosingQuotePayload, type ClosingSession } from "./afterburnerClosingSnapshot.ts";
import { logger } from "./logger.ts";

const runFile = promisify(execFile);
const script = fileURLToPath(new URL("./fetch_afterburner_price_seed.py", import.meta.url));
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ...strategyConnections,
  query_timeout: 15_000,
});
// Per-query errors propagate through the caller's normal data-health handling.
pool.on("error", (error) => logger.warn({ err: error }, "[afterburner] recorded-price database connection failed"));

async function runSeed(calendarOnly = false): Promise<any> {
  const { stdout } = await runFile("python3", [script, ...(calendarOnly ? ["--calendar"] : [])], {
    timeout: 90_000, maxBuffer: 12 * 1024 * 1024,
  });
  const payload = JSON.parse(stdout);
  if (payload?.error) throw new Error(`VOO baseline/calendar unavailable: ${payload.error}`);
  return payload;
}

export const fetchRecordedAfterburnerHistory = createRecordedHistoryProvider({
  db: pool,
  seed: () => runSeed(),
  calendar: () => runSeed(true) as Promise<ClosingSession[]>,
  quote: fetchClosingQuotePayload,
});
