import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";

type Position = "VOO" | "SPXL";
type SignalType = "BUY" | "SELL";
type SignalReason = "sma100" | "recovery_override";
type PriceField = "open" | "close";

export interface AuditBar {
  sessionDate: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  nextSessionOpenAt: string;
}

export interface AuditSnapshot {
  latestCompletedSession: string;
  expectedSessions: string[];
  vooCandles: AuditBar[];
  spxlCandles: AuditBar[];
}

interface AuditSignal {
  type: SignalType;
  reason: SignalReason;
  confirmationSession: string;
  firstQualifyingSession: string | null;
  confirmationVooClose: number;
  sma100: number | null;
  confirmationSpxlClose: number;
  recoveryDeclineSession: string | null;
  previousPosition: Position;
  newPosition: Position;
  executionSession: string;
  executionAt: string;
  executionPrice: number | null;
}

interface AuditTrade {
  signal: AuditSignal;
  executionPrice: number;
  modelValueAfterExecution: number;
}

export interface AuditReplay {
  currentPosition: Position;
  lastProcessedSession: string;
  latestCompletedSession: string;
  pendingSignal: AuditSignal | null;
  signals: AuditSignal[];
  trades: AuditTrade[];
  modelValue: number;
  totalReturnPercent: number;
  maximumDrawdownPercent: number;
}

export interface SavedMoon1History {
  state: {
    currentPosition: unknown;
    lastProcessedSession: unknown;
    latestCompletedSession: unknown;
    dataStatus: unknown;
    pendingSignal: unknown;
    modelValue: unknown;
    totalReturnPercent: unknown;
    maximumDrawdownPercent: unknown;
  } | null;
  signals: Array<Record<string, unknown>>;
  trades: Array<Record<string, unknown>>;
}

export const MOON1_AUDIT_RULES = Object.freeze({
  smaPeriod: 100,
  declineFraction: 0.08,
  breakoutFraction: 0.01,
  declineIntervals: 5,
  recoverySessions: 5,
  startingValue: 100,
});

const SIGNAL_FIELDS = [
  ["type", "signal_type"],
  ["reason", "reason"],
  ["previousPosition", "previous_position"],
  ["newPosition", "new_position"],
  ["firstQualifyingSession", "first_qualifying_session"],
  ["confirmationSession", "confirmation_session"],
  ["confirmationVooClose", "confirmation_voo_close"],
  ["sma100", "sma100"],
  ["confirmationSpxlClose", "confirmation_spxl_close"],
  ["recoveryDeclineSession", "recovery_decline_session"],
  ["executionSession", "execution_session"],
  ["executionAt", "execution_at"],
  ["executionPrice", "execution_price"],
] as const;

const TRADE_FIELDS = [
  ["confirmationSession", "confirmation_session"],
  ["executionSession", "execution_session"],
  ["executionAt", "execution_at"],
  ["executionPrice", "execution_price"],
  ["modelValueAfterExecution", "model_value_after_execution"],
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDate(value: unknown): value is string {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00.000Z`))
    && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
}

function newYorkDateTime(value: string): { date: string; hour: string; minute: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    hour: part("hour"),
    minute: part("minute"),
  };
}

function sessionDateAtOpen(value: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function parseBar(value: unknown, date: string): AuditBar {
  if (!isRecord(value) || value.sessionDate !== date) {
    throw new Error(`Invalid OHLC bar for ${date}.`);
  }
  const { timestamp, open, high, low, close, nextSessionOpenAt } = value;
  if (
    !Number.isSafeInteger(timestamp)
    || (timestamp as number) <= 0
    || [open, high, low, close].some((price) => (
      typeof price !== "number" || !Number.isFinite(price) || price <= 0
    ))
    || typeof nextSessionOpenAt !== "string"
    || !Number.isFinite(Date.parse(nextSessionOpenAt))
    || (high as number) < Math.max(open as number, close as number, low as number)
    || (low as number) > Math.min(open as number, close as number, high as number)
  ) {
    throw new Error(`Invalid OHLC values for ${date}.`);
  }
  return {
    sessionDate: date,
    timestamp: timestamp as number,
    open: open as number,
    high: high as number,
    low: low as number,
    close: close as number,
    nextSessionOpenAt: new Date(nextSessionOpenAt).toISOString(),
  };
}

export function parseAuditSnapshot(value: unknown): AuditSnapshot {
  if (!isRecord(value)) throw new Error("OHLC snapshot must be a JSON object.");
  const { latestCompletedSession, expectedSessions, vooCandles, spxlCandles } = value;
  if (
    !isDate(latestCompletedSession)
    || !Array.isArray(expectedSessions)
    || !Array.isArray(vooCandles)
    || !Array.isArray(spxlCandles)
    || expectedSessions.length === 0
    || expectedSessions.at(-1) !== latestCompletedSession
    || vooCandles.length !== expectedSessions.length
    || spxlCandles.length !== expectedSessions.length
  ) {
    throw new Error("OHLC snapshot has incomplete or inconsistent session arrays.");
  }

  const dates = expectedSessions as unknown[];
  let priorDate = "";
  const voo: AuditBar[] = [];
  const spxl: AuditBar[] = [];
  for (let index = 0; index < dates.length; index += 1) {
    const date = dates[index];
    if (!isDate(date) || date <= priorDate) {
      throw new Error("OHLC snapshot sessions must be valid and strictly increasing.");
    }
    const vooBar = parseBar(vooCandles[index], date);
    const spxlBar = parseBar(spxlCandles[index], date);
    const nextOpen = newYorkDateTime(vooBar.nextSessionOpenAt);
    const expectedNextDate = dates[index + 1];
    if (
      nextOpen.hour !== "09"
      || nextOpen.minute !== "30"
      || (typeof expectedNextDate === "string" && nextOpen.date !== expectedNextDate)
      || (expectedNextDate === undefined && nextOpen.date <= date)
    ) {
      throw new Error(`Next core open timestamp is invalid for ${date}.`);
    }
    voo.push(vooBar);
    spxl.push(spxlBar);
    priorDate = date;
  }
  return {
    latestCompletedSession: latestCompletedSession as string,
    expectedSessions: dates as string[],
    vooCandles: voo,
    spxlCandles: spxl,
  };
}

function smaSeries(bars: readonly AuditBar[]): Array<number | null> {
  const output: Array<number | null> = [];
  let rollingSum = 0;
  for (let index = 0; index < bars.length; index += 1) {
    rollingSum += bars[index]!.close;
    if (index >= MOON1_AUDIT_RULES.smaPeriod) {
      rollingSum -= bars[index - MOON1_AUDIT_RULES.smaPeriod]!.close;
    }
    output.push(index >= MOON1_AUDIT_RULES.smaPeriod - 1
      ? rollingSum / MOON1_AUDIT_RULES.smaPeriod
      : null);
  }
  return output;
}

function heldPrice(
  position: Position,
  bars: { voo: AuditBar; spxl: AuditBar },
  field: PriceField,
): number {
  return position === "VOO" ? bars.voo[field] : bars.spxl[field];
}

function buildSignal(
  type: SignalType,
  reason: SignalReason,
  frame: Array<{ date: string; voo: AuditBar; spxl: AuditBar }>,
  index: number,
  sma: number | null,
  previousPosition: Position,
  recoveryDeclineSession: string | null = null,
): AuditSignal {
  const bar = frame[index]!;
  const next = frame[index + 1];
  const newPosition: Position = type === "BUY" ? "SPXL" : "VOO";
  return {
    type,
    reason,
    confirmationSession: bar.date,
    firstQualifyingSession: reason === "sma100" ? frame[index - 1]?.date ?? null : null,
    confirmationVooClose: bar.voo.close,
    sma100: sma,
    confirmationSpxlClose: bar.spxl.close,
    recoveryDeclineSession,
    previousPosition,
    newPosition,
    executionSession: next?.date ?? sessionDateAtOpen(bar.voo.nextSessionOpenAt),
    executionAt: bar.voo.nextSessionOpenAt,
    executionPrice: next ? heldPrice(newPosition, next, "open") : null,
  };
}

/**
 * Independent frozen-rules oracle for reviewing persisted history. This file
 * intentionally does not import the production MOON 1 replay or storage code.
 */
export function replayAuditSnapshot(snapshot: AuditSnapshot): AuditReplay {
  const vooByDate = new Map(snapshot.vooCandles.map((bar) => [bar.sessionDate, bar]));
  const spxlByDate = new Map(snapshot.spxlCandles.map((bar) => [bar.sessionDate, bar]));
  const sessions = snapshot.expectedSessions.map((date) => ({
    date,
    voo: vooByDate.get(date)!,
    spxl: spxlByDate.get(date)!,
  }));
  const averages = smaSeries(snapshot.vooCandles);

  let position: Position = "VOO";
  let pending: AuditSignal | null = null;
  let usedRecoveryThisVooEpisode = false;
  let declineStart: number | null = null;
  let recoveryDeadline: number | null = null;
  let aboveStreak = 0;
  let belowStreak = 0;
  let value: number = MOON1_AUDIT_RULES.startingValue;
  let highWaterMark = value;
  let maxDrawdown = 0;
  const signals: AuditSignal[] = [];
  const trades: AuditTrade[] = [];

  for (let index = 0; index < sessions.length; index += 1) {
    const day = sessions[index]!;
    const prior = sessions[index - 1];
    if (prior) value *= heldPrice(position, day, "open") / heldPrice(position, prior, "close");

    if (pending?.executionSession === day.date) {
      const executionPrice = heldPrice(pending.newPosition, day, "open");
      position = pending.newPosition;
      trades.push({
        signal: { ...pending, executionPrice },
        executionPrice,
        modelValueAfterExecution: value,
      });
      pending = null;
      declineStart = null;
      recoveryDeadline = null;
      if (position === "VOO") usedRecoveryThisVooEpisode = false;
    }

    value *= heldPrice(position, day, "close") / heldPrice(position, day, "open");
    highWaterMark = Math.max(highWaterMark, value);
    maxDrawdown = Math.min(maxDrawdown, (value / highWaterMark - 1) * 100);

    const fiveIntervalBase = index >= MOON1_AUDIT_RULES.declineIntervals
      ? sessions[index - MOON1_AUDIT_RULES.declineIntervals]!.spxl.close
      : null;
    const priorTwoCloseHigh = index >= 2
      ? Math.max(sessions[index - 2]!.spxl.close, sessions[index - 1]!.spxl.close)
      : null;
    const average = averages[index] ?? null;

    if (average !== null && day.voo.close > average) {
      aboveStreak += 1;
      belowStreak = 0;
    } else if (average !== null && day.voo.close < average) {
      belowStreak += 1;
      aboveStreak = 0;
    } else {
      aboveStreak = 0;
      belowStreak = 0;
    }

    let signal: AuditSignal | null = null;
    if (average !== null && aboveStreak >= 2 && position === "VOO") {
      signal = buildSignal("BUY", "sma100", sessions, index, average, position);
    } else if (average !== null && belowStreak >= 2 && position === "SPXL") {
      signal = buildSignal("SELL", "sma100", sessions, index, average, position);
    }

    if (position === "VOO" && !usedRecoveryThisVooEpisode) {
      if (recoveryDeadline !== null && index > recoveryDeadline) {
        declineStart = null;
        recoveryDeadline = null;
      }
      if (
        !signal
        && declineStart !== null
        && recoveryDeadline !== null
        && index > declineStart
        && index <= recoveryDeadline
        && priorTwoCloseHigh !== null
        && day.spxl.close > priorTwoCloseHigh * (1 + MOON1_AUDIT_RULES.breakoutFraction)
          + Math.abs(priorTwoCloseHigh) * Number.EPSILON * 4
      ) {
        signal = buildSignal(
          "BUY",
          "recovery_override",
          sessions,
          index,
          average,
          position,
          sessions[declineStart]!.date,
        );
        usedRecoveryThisVooEpisode = true;
        declineStart = null;
        recoveryDeadline = null;
      }
      if (
        !signal
        && declineStart === null
        && fiveIntervalBase !== null
        && day.spxl.close <= fiveIntervalBase * (1 - MOON1_AUDIT_RULES.declineFraction)
      ) {
        declineStart = index;
        recoveryDeadline = index + MOON1_AUDIT_RULES.recoverySessions;
      }
    } else if (position === "SPXL") {
      declineStart = null;
      recoveryDeadline = null;
    }

    if (signal) {
      signals.push(signal);
      pending = signal;
    }
  }

  return {
    currentPosition: position,
    lastProcessedSession: sessions.at(-1)!.date,
    latestCompletedSession: snapshot.latestCompletedSession,
    pendingSignal: pending,
    signals,
    trades,
    modelValue: value,
    totalReturnPercent: (value / MOON1_AUDIT_RULES.startingValue - 1) * 100,
    maximumDrawdownPercent: maxDrawdown,
  };
}

function sameValue(expected: unknown, actual: unknown): boolean {
  if (expected === null || actual === null || expected === undefined || actual === undefined) {
    return expected == null && actual == null;
  }
  if (typeof expected === "number" || typeof actual === "number") {
    const a = Number(expected);
    const b = Number(actual);
    return Number.isFinite(a) && Number.isFinite(b)
      && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  if (
    typeof expected === "string"
    && typeof actual === "string"
    && (expected.endsWith("Z") || actual.endsWith("Z"))
  ) {
    return Number.isFinite(Date.parse(expected))
      && Number.isFinite(Date.parse(actual))
      && new Date(expected).toISOString() === new Date(actual).toISOString();
  }
  return expected === actual;
}

function reportFieldMismatch(
  mismatches: string[],
  label: string,
  field: string,
  expected: unknown,
  actual: unknown,
): void {
  if (!sameValue(expected, actual)) {
    mismatches.push(`${label}.${field}: expected ${JSON.stringify(expected)}, saved ${JSON.stringify(actual)}`);
  }
}

function compareRecords(
  mismatches: string[],
  label: string,
  expected: Array<Record<string, unknown>>,
  actual: Array<Record<string, unknown>>,
  fields: ReadonlyArray<readonly [string, string]>,
): void {
  if (expected.length !== actual.length) {
    mismatches.push(`${label}.count: expected ${expected.length}, saved ${actual.length}`);
  }
  for (let index = 0; index < Math.max(expected.length, actual.length); index += 1) {
    const wanted = expected[index];
    const found = actual[index];
    if (!wanted || !found) {
      mismatches.push(`${label}[${index}]: ${wanted ? "missing from saved history" : "unexpected saved record"}`);
      continue;
    }
    for (const [expectedField, savedField] of fields) {
      reportFieldMismatch(
        mismatches,
        `${label}[${index}]`,
        expectedField,
        wanted[expectedField],
        found[savedField],
      );
    }
  }
}

function signalAsRecord(signal: AuditSignal): Record<string, unknown> {
  return { ...signal };
}

export function compareSavedMoon1History(
  expected: AuditReplay,
  saved: SavedMoon1History,
): string[] {
  const mismatches: string[] = [];
  const state = saved.state;
  if (!state) {
    mismatches.push("state: no saved MOON 1 strategy state");
  } else {
    const comparisons: Array<[string, unknown, unknown]> = [
      ["currentPosition", expected.currentPosition, state.currentPosition],
      ["lastProcessedSession", expected.lastProcessedSession, state.lastProcessedSession],
      ["latestCompletedSession", expected.latestCompletedSession, state.latestCompletedSession],
      ["dataStatus", "available", state.dataStatus],
      ["modelValue", expected.modelValue, state.modelValue],
      ["totalReturnPercent", expected.totalReturnPercent, state.totalReturnPercent],
      ["maximumDrawdownPercent", expected.maximumDrawdownPercent, state.maximumDrawdownPercent],
    ];
    for (const [field, expectedValue, actual] of comparisons) {
      reportFieldMismatch(mismatches, "state", field, expectedValue, actual);
    }
    const expectedPending = expected.pendingSignal ? signalAsRecord(expected.pendingSignal) : null;
    const actualPending = isRecord(state.pendingSignal) ? state.pendingSignal : null;
    if (!expectedPending && state.pendingSignal != null) {
      mismatches.push("state.pendingSignal: expected null, saved a signal");
    } else if (expectedPending && !actualPending) {
      mismatches.push("state.pendingSignal: expected a signal, saved null or invalid data");
    } else if (expectedPending && actualPending) {
      for (const [field] of SIGNAL_FIELDS) {
        reportFieldMismatch(
          mismatches,
          "state.pendingSignal",
          field,
          expectedPending[field],
          actualPending[field],
        );
      }
    }
  }

  compareRecords(
    mismatches,
    "signals",
    expected.signals.map(signalAsRecord),
    saved.signals,
    SIGNAL_FIELDS,
  );

  const expectedTrades = expected.trades.map((trade) => ({
    confirmationSession: trade.signal.confirmationSession,
    executionSession: trade.signal.executionSession,
    executionAt: trade.signal.executionAt,
    executionPrice: trade.executionPrice,
    modelValueAfterExecution: trade.modelValueAfterExecution,
  }));
  compareRecords(mismatches, "trades", expectedTrades, saved.trades, TRADE_FIELDS);
  return mismatches;
}

export async function readSavedMoon1History(connectionString: string): Promise<SavedMoon1History> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const stateResult = await client.query(
      `SELECT current_position, last_processed_session::text AS last_processed_session,
              latest_completed_session::text AS latest_completed_session,
              data_status, pending_signal, model_value, total_return_percent,
              maximum_drawdown_percent
         FROM moon1_strategy_state
        WHERE strategy_id = 'MOON_1'`,
    );
    const signalResult = await client.query(
      `SELECT signal_type, reason, previous_position, new_position,
              first_qualifying_session::text AS first_qualifying_session,
              confirmation_session::text AS confirmation_session,
              confirmation_voo_close, sma100, confirmation_spxl_close,
              recovery_decline_session::text AS recovery_decline_session,
              execution_session::text AS execution_session,
              execution_at, execution_price
         FROM moon1_signal_history
        WHERE strategy_id = 'MOON_1'
        ORDER BY confirmation_session, signal_id`,
    );
    const tradeResult = await client.query(
      `SELECT signal.confirmation_session::text AS confirmation_session,
              trade.execution_session::text AS execution_session,
              trade.execution_at, trade.execution_price,
              trade.model_value_after_execution
         FROM moon1_trade_history AS trade
         JOIN moon1_signal_history AS signal ON signal.signal_id = trade.signal_id
        WHERE signal.strategy_id = 'MOON_1'
        ORDER BY signal.confirmation_session, trade.trade_id`,
    );
    await client.query("COMMIT");
    const row = stateResult.rows[0];
    const normalizeTimestamp = (record: Record<string, unknown>) => ({
      ...record,
      execution_at: record["execution_at"] instanceof Date
        ? record["execution_at"].toISOString()
        : record["execution_at"],
    });
    return {
      state: row ? {
        currentPosition: row["current_position"],
        lastProcessedSession: row["last_processed_session"],
        latestCompletedSession: row["latest_completed_session"],
        dataStatus: row["data_status"],
        pendingSignal: row["pending_signal"],
        modelValue: row["model_value"],
        totalReturnPercent: row["total_return_percent"],
        maximumDrawdownPercent: row["maximum_drawdown_percent"],
      } : null,
      signals: signalResult.rows.map(normalizeTimestamp),
      trades: tradeResult.rows.map(normalizeTimestamp),
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  const path = args[0];
  if (!path || path === "--help" || path === "-h") {
    console.error("Usage: pnpm --filter @workspace/api-server run audit:moon1 -- <explicit-ohlc-snapshot.json>");
    if (!path || path === "--help" || path === "-h") process.exitCode = path ? 0 : 2;
    return;
  }
  const connectionString = process.env["DATABASE_URL"];
  if (!connectionString) throw new Error("DATABASE_URL is required for the read-only audit.");

  const rawSnapshot: unknown = JSON.parse(await readFile(path, "utf8"));
  const snapshot = parseAuditSnapshot(rawSnapshot);
  const replay = replayAuditSnapshot(snapshot);
  const saved = await readSavedMoon1History(connectionString);
  const mismatches = compareSavedMoon1History(replay, saved);
  if (mismatches.length > 0) {
    console.error(`MOON 1 history audit found ${mismatches.length} mismatch(es):`);
    for (const mismatch of mismatches) console.error(`- ${mismatch}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `MOON 1 history audit passed through ${snapshot.latestCompletedSession}: `
      + `${replay.signals.length} signals, ${replay.trades.length} fills, `
      + `model value ${replay.modelValue.toFixed(8)}.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
