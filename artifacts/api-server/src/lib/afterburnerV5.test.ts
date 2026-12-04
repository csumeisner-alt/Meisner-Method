import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceAfterburnerState,
  calculateSma100,
  classifyV5Close,
  initializeAfterburnerFromHistory,
  validateAfterburnerHistory,
  type AfterburnerDailyClose,
  type AfterburnerStrategyState,
  type ValidatedAfterburnerHistory,
} from "./afterburnerV5.ts";

const FIXED_NOW = Date.parse("2026-12-03T20:00:00.000Z");

function easternOffsetMinutes(date: string): number {
  const sample = new Date(Date.parse(`${date}T12:00:00.000Z`));
  const name = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    timeZoneName: "longOffset",
  }).formatToParts(sample).find((part) => part.type === "timeZoneName")?.value ?? "GMT-05:00";
  const match = name.match(/^GMT([+-])(\d{2}):(\d{2})$/);
  if (!match) throw new Error(`Unexpected Eastern timezone offset: ${name}`);
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "+" ? minutes : -minutes;
}

function easternEpochSeconds(date: string, hour: number, minute = 0): number {
  const offset = easternOffsetMinutes(date);
  return Date.parse(`${date}T00:00:00.000Z`) / 1000
    - offset * 60
    + hour * 60 * 60
    + minute * 60;
}

function makeHistory(closes: number[]): ValidatedAfterburnerHistory {
  const start = Date.parse("2026-01-05T00:00:00.000Z");
  const sessionDates: string[] = [];
  for (
    let date = start;
    sessionDates.length < closes.length;
    date += 86_400_000
  ) {
    const weekday = new Date(date).getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      sessionDates.push(new Date(date).toISOString().slice(0, 10));
    }
  }
  const candles: AfterburnerDailyClose[] = closes.map((close, index) => {
    const date = sessionDates[index]!;
    const nextDate = sessionDates[index + 1] ?? new Date(
      Date.parse(`${date}T00:00:00.000Z`) + 86_400_000,
    ).toISOString().slice(0, 10);
    return {
      sessionDate: date,
      timestamp: easternEpochSeconds(date, 0),
      close,
      nextSessionOpenAt: new Date(easternEpochSeconds(nextDate, 9, 30) * 1000).toISOString(),
    };
  });
  return {
    symbol: "VOO",
    source: "Yahoo Finance",
    timezone: "America/New_York",
    interval: "1d",
    fetchedAt: new Date(FIXED_NOW).toISOString(),
    latestCompletedSession: candles.at(-1)!.sessionDate,
    sourceResponseAt: new Date(FIXED_NOW).toISOString(),
    sourceCacheAgeSeconds: 0,
    sourceMaxAgeSeconds: 10,
    sourceStaleWhileRevalidateSeconds: 20,
    crossCheckSession: candles.at(-1)!.sessionDate,
    crossCheckClose: candles.at(-1)!.close,
    expectedSessions: candles.map((candle) => candle.sessionDate),
    candles,
  };
}

function validate(closes: number[]) {
  return validateAfterburnerHistory(makeHistory(closes), FIXED_NOW);
}

function initializedState(
  history: ValidatedAfterburnerHistory,
  currentPosition: "SPXL" | "VOO",
  pendingDirection: "above" | "below" | null = null,
  pendingSession: string | null = null,
): AfterburnerStrategyState {
  return {
    strategyId: "V5",
    initializationStatus: "initialized",
    dataStatus: "available",
    currentPosition,
    lastProcessedSession: history.latestCompletedSession,
    pendingDirection,
    pendingSession,
    latestCompletedSession: history.latestCompletedSession,
    lastSignal: null,
    updatedAt: new Date(FIXED_NOW).toISOString(),
  };
}

test("SMA100 is the trailing 100 completed closes and equality is neutral", () => {
  const history = validate(Array.from({ length: 102 }, () => 100));
  const values = calculateSma100(history.candles);
  assert.equal(values.slice(0, 99).every((value) => value === null), true);
  assert.equal(values[98], null);
  assert.equal(values[99], 100);
  assert.equal(values[100], 100);
  assert.equal(classifyV5Close(100, 100), null);
  assert.equal(classifyV5Close(99, 100), "below");
  assert.equal(classifyV5Close(101, 100), "above");
});

test("historical bootstrap initializes the last confirmed regime without signals", () => {
  const bullish = validate([...Array(99).fill(100), 101, 101]);
  const bullishResult = initializeAfterburnerFromHistory(bullish, () => new Date(FIXED_NOW));
  assert.equal(bullishResult.state.initializationStatus, "initialized");
  assert.equal(bullishResult.state.currentPosition, "SPXL");
  assert.equal(bullishResult.initializedFromHistory, true);
  assert.deepEqual(bullishResult.signals, []);
  assert.equal(bullishResult.state.lastSignal, null);

  const bearish = validate([...Array(99).fill(100), 99, 99]);
  const bearishResult = initializeAfterburnerFromHistory(bearish, () => new Date(FIXED_NOW));
  assert.equal(bearishResult.state.initializationStatus, "initialized");
  assert.equal(bearishResult.state.currentPosition, "VOO");
  assert.deepEqual(bearishResult.signals, []);
});

test("bootstrap requires manual initialization when no confirmed regime exists", () => {
  const history = validate(Array.from({ length: 120 }, () => 100));
  const result = initializeAfterburnerFromHistory(history, () => new Date(FIXED_NOW));
  assert.equal(result.state.initializationStatus, "manual_initialization_required");
  assert.equal(result.state.currentPosition, null);
  assert.equal(result.state.dataStatus, "available");
  assert.deepEqual(result.signals, []);
});

test("fewer than 100 validated closes require manual initialization and remain unavailable", () => {
  const result = initializeAfterburnerFromHistory(
    validate(Array.from({ length: 75 }, () => 100)),
    () => new Date(FIXED_NOW),
  );
  assert.equal(result.state.initializationStatus, "manual_initialization_required");
  assert.equal(result.state.dataStatus, "unavailable");
  assert.equal(result.state.currentPosition, null);
  assert.deepEqual(result.signals, []);
});

test("one below close is pending; the second confirms a single SELL transition", () => {
  const before = validate(Array.from({ length: 100 }, () => 100));
  const firstClose = validate([...Array(100).fill(100), 90]);
  const pending = advanceAfterburnerState(
    firstClose,
    initializedState(before, "SPXL"),
    () => new Date(FIXED_NOW),
  );
  assert.equal(pending.state.currentPosition, "SPXL");
  assert.equal(pending.state.pendingDirection, "below");
  assert.equal(pending.signals.length, 0);

  const confirmedHistory = validate([...Array(100).fill(100), 90, 90]);
  const confirmationDate = confirmedHistory.latestCompletedSession;
  const expectedExecution = confirmedHistory.candles.at(-1)!.nextSessionOpenAt;
  const confirmed = advanceAfterburnerState(
    confirmedHistory,
    pending.state,
    () => new Date(FIXED_NOW),
  );
  assert.equal(confirmed.state.currentPosition, "VOO");
  assert.equal(confirmed.signals.length, 1);
  assert.deepEqual(confirmed.signals[0], {
    type: "SELL",
    confirmationSession: confirmationDate,
    closePrice: 90,
    sma100: 99.8,
    sellAsset: "SPXL",
    buyAsset: "VOO",
    targetPosition: "VOO",
    executionAt: expectedExecution,
  });
});

test("an equal-to-SMA close clears a one-day pending confirmation", () => {
  const before = validate(Array.from({ length: 100 }, () => 100));
  const equalClose = 9890 / 99;
  const historyWithNeutral = validate([...Array(100).fill(100), 90, equalClose]);
  const result = advanceAfterburnerState(
    historyWithNeutral,
    initializedState(before, "SPXL"),
    () => new Date(FIXED_NOW),
  );
  const finalSma = calculateSma100(historyWithNeutral.candles).at(-1);
  assert.equal(classifyV5Close(equalClose, finalSma ?? null), null);
  assert.equal(result.state.currentPosition, "SPXL");
  assert.equal(result.state.pendingDirection, null);
  assert.deepEqual(result.signals, []);
});

test("a confirmed above-SMA transition generates BUY and repeated closes do not repeat it", () => {
  const base = validate(Array.from({ length: 100 }, () => 90));
  const confirmedHistory = validate([...Array(100).fill(90), 110, 110]);
  const confirmed = advanceAfterburnerState(
    confirmedHistory,
    initializedState(base, "VOO"),
    () => new Date(FIXED_NOW),
  );
  assert.equal(confirmed.state.currentPosition, "SPXL");
  assert.equal(confirmed.signals.length, 1);
  assert.equal(confirmed.signals[0]?.type, "BUY");
  assert.equal(confirmed.signals[0]?.sellAsset, "VOO");
  assert.equal(confirmed.signals[0]?.buyAsset, "SPXL");

  const repeatedHistory = validate([...Array(100).fill(90), 110, 110, 111]);
  const repeated = advanceAfterburnerState(
    repeatedHistory,
    confirmed.state,
    () => new Date(FIXED_NOW),
  );
  assert.equal(repeated.state.currentPosition, "SPXL");
  assert.deepEqual(repeated.signals, []);
});

test("an unpublished newer official close is carried through only when it is a later date", () => {
  const valid = makeHistory(Array.from({ length: 101 }, () => 100));
  const later = new Date(Date.parse(`${valid.latestCompletedSession}T00:00:00.000Z`) + 86_400_000)
    .toISOString().slice(0, 10);
  const accepted = validateAfterburnerHistory({ ...valid, awaitingOfficialCloseSession: later }, FIXED_NOW);
  assert.equal(accepted.awaitingOfficialCloseSession, later);
  assert.equal(accepted.latestCompletedSession, valid.latestCompletedSession);
  assert.equal(validateAfterburnerHistory(valid, FIXED_NOW).awaitingOfficialCloseSession, undefined);
  assert.throws(
    () => validateAfterburnerHistory({
      ...valid,
      awaitingOfficialCloseSession: valid.latestCompletedSession,
    }, FIXED_NOW),
    /pending official VOO close/,
  );
  assert.throws(
    () => validateAfterburnerHistory({ ...valid, awaitingOfficialCloseSession: "12/04/2026" }, FIXED_NOW),
    /pending official VOO close/,
  );
});

test("history that lags the saved session keeps the saved state without regressing", () => {
  const longer = validate([...Array(120).fill(100), 99]);
  const lagging = validate(Array(120).fill(100));
  const saved = initializedState(longer, "VOO", "below", longer.latestCompletedSession);
  const result = advanceAfterburnerState(lagging, saved, () => new Date(FIXED_NOW));
  assert.deepEqual(result.state, saved);
  assert.equal(result.signals.length, 0);
  assert.equal(result.reason, "no_new_sessions");
});

test("incomplete, stale, duplicate, and intraday history is rejected", () => {
  const valid = makeHistory(Array.from({ length: 101 }, () => 100));
  assert.throws(
    () => validateAfterburnerHistory({ ...valid, candles: valid.candles.slice(2) }, FIXED_NOW),
    /incomplete/,
  );
  assert.throws(
    () => validateAfterburnerHistory({ ...valid, fetchedAt: "2026-12-03T19:00:00.000Z" }, FIXED_NOW),
    /stale/,
  );
  assert.throws(
    () => validateAfterburnerHistory({ ...valid, sourceCacheAgeSeconds: 31 }, FIXED_NOW),
    /invalid or stale/,
  );
  assert.throws(
    () => validateAfterburnerHistory({
      ...valid,
      sourceResponseAt: "2026-12-03T19:00:00.000Z",
    }, FIXED_NOW),
    /invalid or stale/,
  );
  assert.throws(
    () => validateAfterburnerHistory({
      ...valid,
      crossCheckClose: Number(valid["candles"].at(-1)!.close) + 0.01,
    }, FIXED_NOW),
    /fresh daily-chart cross-check/,
  );
  assert.throws(
    () => validateAfterburnerHistory({
      ...valid,
      candles: valid.candles.map((candle, index) => index === 100
        ? { ...candle, timestamp: valid.candles[99]!.timestamp }
        : candle),
    }, FIXED_NOW),
    /invalid/,
  );
  assert.throws(
    () => validateAfterburnerHistory({
      ...valid,
      candles: valid.candles.map((candle, index) => index === 100
        ? { ...candle, timestamp: easternEpochSeconds(candle.sessionDate, 10) }
        : candle),
    }, FIXED_NOW),
    /invalid/,
  );
});

test("an initialized state with missing prior history is not advanced", () => {
  const history = validate([...Array(100).fill(100), 90]);
  const state = {
    ...initializedState(history, "SPXL"),
    lastProcessedSession: "2025-12-31",
  };
  const truncatedHistory = validate([...Array(100).fill(100), 91]);
  const result = advanceAfterburnerState(
    truncatedHistory,
    state,
    () => new Date(FIXED_NOW),
  );
  assert.equal(result.state.dataStatus, "unavailable");
  assert.equal(result.state.currentPosition, "SPXL");
  assert.deepEqual(result.signals, []);
});
