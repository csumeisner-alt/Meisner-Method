// Read-only evidence capture. No strategy cycle, initializer, or provider with
// persistence side effects is imported here.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(resolve("artifacts/api-server/package.json"));
const pg = require("pg");
const output = resolve(process.argv[2] ?? "generated-artifacts/moon1-audit");
const input = resolve(process.argv[3] ?? "/tmp/moon1-audit-ohlc.json");
await mkdir(output, { recursive: true });
const raw = await readFile(input, "utf8");
JSON.parse(raw);
const db = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  statement_timeout: 30_000,
});
await db.connect();
let evidence;
try {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const capture = await db.query("SELECT CURRENT_TIMESTAMP AS captured_at");
  const state = await db.query(`SELECT current_position, starting_position,
    last_processed_session::text, latest_completed_session::text, data_status,
    pending_signal, model_value, total_return_percent, maximum_drawdown_percent
    FROM moon1_strategy_state WHERE strategy_id = 'MOON_1'`);
  const signals = await db.query(`SELECT signal_id, signal_type, reason,
    previous_position, new_position, first_qualifying_session::text,
    confirmation_session::text, confirmation_voo_close, sma100,
    confirmation_spxl_close, recovery_decline_session::text,
    execution_session::text, execution_at, execution_price, source
    FROM moon1_signal_history WHERE strategy_id = 'MOON_1'
    ORDER BY confirmation_session, signal_id`);
  const trades = await db.query(`SELECT trade.trade_id, trade.signal_id,
    signal.confirmation_session::text, trade.execution_session::text,
    trade.execution_at, trade.execution_price, trade.model_value_after_execution
    FROM moon1_trade_history AS trade
    LEFT JOIN moon1_signal_history AS signal ON signal.signal_id = trade.signal_id
    ORDER BY trade.execution_session, trade.trade_id`);
  const books = await db.query(`SELECT baseline, calendar
    FROM afterburner_price_books WHERE strategy_id = 'V5'`);
  const closing = await db.query(`SELECT session_date::text, price,
    cutoff_at, quote_at, captured_at, method
    FROM afterburner_closing_snapshots ORDER BY session_date`);
  const afterburnerSignals = await db.query(`SELECT signal_id, signal_type,
    previous_position, new_position, confirmation_session::text,
    first_qualifying_session::text, execution_session::text, execution_at,
    close_price, sma100, source
    FROM afterburner_signal_history WHERE strategy_id = 'V5'
    ORDER BY confirmation_session, signal_id`);
  await db.query("COMMIT");
  evidence = {
    capturedAt: capture.rows[0].captured_at,
    environment: "workspace DATABASE_URL (not a published-production verification)",
    transaction: "REPEATABLE READ READ ONLY",
    state: state.rows[0] ?? null,
    signals: signals.rows,
    trades: trades.rows,
    afterburner: {
      baseline: books.rows[0]?.baseline ?? [],
      calendar: books.rows[0]?.calendar ?? [],
      snapshots: closing.rows,
      signals: afterburnerSignals.rows,
    },
  };
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await db.end();
}
await writeFile(resolve(output, "ohlc.json"), raw);
const saved = JSON.stringify(evidence);
await writeFile(resolve(output, "saved-ledgers.json"), saved);
await writeFile(resolve(output, "manifest.json"), JSON.stringify({
  capturedAt: evidence.capturedAt,
  ohlcSha256: createHash("sha256").update(raw).digest("hex"),
  savedLedgersSha256: createHash("sha256").update(saved).digest("hex"),
  source: "Existing Yahoo split-adjusted, dividend-unadjusted OHLC fetcher",
  writes: "Evidence files only; database transaction READ ONLY",
}, null, 2));
console.log(JSON.stringify({
  capturedAt: evidence.capturedAt,
  signals: evidence.signals.length,
  trades: evidence.trades.length,
  afterburnerSignals: evidence.afterburner.signals.length,
  output,
}));
