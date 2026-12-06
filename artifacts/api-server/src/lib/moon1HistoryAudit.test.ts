import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSavedMoon1History,
  parseAuditSnapshot,
  replayAuditSnapshot,
  type AuditBar,
  type AuditSnapshot,
  type SavedMoon1History,
} from "./moon1HistoryAudit.ts";

function dates(count: number): string[] {
  const output: string[] = [];
  const date = new Date("2020-01-01T12:00:00.000Z");
  while (output.length < count) {
    if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) output.push(date.toISOString().slice(0, 10));
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return output;
}

function openAt(date: string): string {
  for (const hour of [12, 13, 14, 15, 16]) {
    const candidate = `${date}T${String(hour).padStart(2, "0")}:30:00.000Z`;
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(candidate));
    if (
      parts.find((part) => part.type === "hour")?.value === "09"
      && parts.find((part) => part.type === "minute")?.value === "30"
    ) return candidate;
  }
  throw new Error(`No core open found for ${date}`);
}

function makeBars(
  sessionDates: string[],
  closes: number[],
  opens: number[] = closes,
): AuditBar[] {
  return sessionDates.map((sessionDate, index) => {
    const nextDate = sessionDates[index + 1] ?? dates(sessionDates.length + 1).at(-1)!;
    const open = opens[index]!;
    const close = closes[index]!;
    return {
      sessionDate,
      timestamp: Date.parse(`${sessionDate}T00:00:00.000Z`) / 1_000,
      open,
      high: Math.max(open, close),
      low: Math.min(open, close),
      close,
      nextSessionOpenAt: openAt(nextDate),
    };
  });
}

function snapshot(
  vooCloses: number[],
  spxlCloses: number[],
  options: { vooOpens?: number[]; spxlOpens?: number[] } = {},
): AuditSnapshot {
  const sessionDates = dates(vooCloses.length);
  return parseAuditSnapshot({
    latestCompletedSession: sessionDates.at(-1),
    expectedSessions: sessionDates,
    vooCandles: makeBars(sessionDates, vooCloses, options.vooOpens),
    spxlCandles: makeBars(sessionDates, spxlCloses, options.spxlOpens),
  });
}

function blankSaved(): SavedMoon1History {
  return {
    state: null,
    signals: [],
    trades: [],
  };
}

test("reference audit honors strict recovery breakout and the five-session window", () => {
  const spxl = Array.from({ length: 111 }, () => 100);
  const voo = Array.from({ length: 111 }, (_, index) => index < 100 ? 100 : 80);
  spxl[105] = 92;
  spxl[106] = 90;
  spxl[107] = 90;
  spxl[108] = 90.9; // Equal to the previous-two-close threshold: not a breakout.
  spxl[109] = 80;
  spxl[110] = 91.82; // Strictly above the 90.9 close threshold, on session five.
  const result = replayAuditSnapshot(snapshot(voo, spxl));

  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0]?.reason, "recovery_override");
  assert.equal(result.signals[0]?.confirmationSession, dates(111)[110]);
  assert.equal(result.signals[0]?.recoveryDeclineSession, dates(111)[105]);
  assert.equal(result.signals[0]?.executionSession, dates(112)[111]);
  assert.equal(result.signals[0]?.executionPrice, null);
  assert.equal(result.pendingSignal?.reason, "recovery_override");
  assert.equal(result.currentPosition, "VOO");
});

test("reference audit expires a recovery window after the fifth monitored session", () => {
  const voo = Array.from({ length: 112 }, (_, index) => index < 100 ? 100 : 80);
  const spxl = Array.from({ length: 112 }, () => 100);
  spxl[105] = 92; // Exactly an eight-percent decline over five close intervals.
  spxl[106] = 90;
  spxl[107] = 90;
  spxl[108] = 90;
  spxl[109] = 90;
  spxl[110] = 90; // Fifth monitored session, no breakout.
  spxl[111] = 92; // Breakout on day six is too late.

  assert.equal(replayAuditSnapshot(snapshot(voo, spxl)).signals.length, 0);
});

test("reference audit gives a normal SMA signal priority over a recovery breakout", () => {
  const voo = [...Array<number>(100).fill(100), 120, 120];
  const spxl = Array.from({ length: voo.length }, () => 100);
  spxl[95] = 100;
  spxl[100] = 92;
  spxl[101] = 102;
  const result = replayAuditSnapshot(snapshot(voo, spxl));

  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0]?.reason, "sma100");
  assert.equal(result.signals[0]?.confirmationSession, dates(voo.length)[101]);
});

test("reference audit resets the recovery allowance after a new VOO entry", () => {
  const sessionDates = dates(116);
  const voo = Array.from({ length: 116 }, (_, index) => (
    index < 100 ? 100 : index <= 101 ? 120 : 80
  ));
  const spxl = Array.from({ length: 116 }, () => 100);
  spxl[107] = 90;
  spxl[108] = 91;
  spxl[109] = 93;
  spxl[110] = 90;
  spxl[111] = 90;
  const result = replayAuditSnapshot(snapshot(voo, spxl));

  assert.deepEqual(result.signals.map((signal) => [signal.type, signal.reason]), [
    ["BUY", "sma100"],
    ["SELL", "sma100"],
    ["BUY", "recovery_override"],
    ["SELL", "sma100"],
    ["BUY", "recovery_override"],
    ["SELL", "sma100"],
  ]);
  assert.equal(result.signals[2]?.recoveryDeclineSession, sessionDates[107]);
  assert.equal(result.signals[4]?.recoveryDeclineSession, sessionDates[111]);
});

test("reference audit compares signals, fills, pending state, and saved model values by field", () => {
  const voo = [...Array<number>(100).fill(100), 120, 120, 80, 80, 80];
  const spxl = Array.from({ length: voo.length }, () => 100);
  const opens = spxl.map((_, index) => index === 102 ? 105 : index === 104 ? 95 : 100);
  const expected = replayAuditSnapshot(snapshot(voo, spxl, { spxlOpens: opens }));
  assert.equal(expected.signals[0]?.executionSession, dates(voo.length)[102]);
  assert.equal(expected.signals[0]?.executionAt, openAt(dates(voo.length)[102]!));
  assert.equal(expected.signals[0]?.executionPrice, 105);
  const saved = blankSaved();
  saved.state = {
    currentPosition: expected.currentPosition,
    lastProcessedSession: expected.lastProcessedSession,
    latestCompletedSession: expected.latestCompletedSession,
    dataStatus: "available",
    pendingSignal: expected.pendingSignal,
    modelValue: expected.modelValue,
    totalReturnPercent: expected.totalReturnPercent,
    maximumDrawdownPercent: expected.maximumDrawdownPercent,
  };
  saved.signals = expected.signals.map((signal) => ({
    signal_type: signal.type,
    reason: signal.reason,
    previous_position: signal.previousPosition,
    new_position: signal.newPosition,
    first_qualifying_session: signal.firstQualifyingSession,
    confirmation_session: signal.confirmationSession,
    confirmation_voo_close: signal.confirmationVooClose,
    sma100: signal.sma100,
    confirmation_spxl_close: signal.confirmationSpxlClose,
    recovery_decline_session: signal.recoveryDeclineSession,
    execution_session: signal.executionSession,
    execution_at: signal.executionAt,
    execution_price: signal.executionPrice,
  }));
  saved.trades = expected.trades.map((trade) => ({
    confirmation_session: trade.signal.confirmationSession,
    execution_session: trade.signal.executionSession,
    execution_at: trade.signal.executionAt,
    execution_price: trade.executionPrice,
    model_value_after_execution: trade.modelValueAfterExecution,
  }));
  assert.deepEqual(compareSavedMoon1History(expected, saved), []);

  saved.signals[0]!.execution_session = "2099-01-01";
  saved.trades[0]!.model_value_after_execution = 999;
  saved.state!.modelValue = 999;
  const mismatches = compareSavedMoon1History(expected, saved);
  assert.ok(mismatches.some((entry) => entry.includes("signals[0].executionSession")));
  assert.ok(mismatches.some((entry) => entry.includes("trades[0].modelValueAfterExecution")));
  assert.ok(mismatches.some((entry) => entry.includes("state.modelValue")));
});

test("snapshot validation rejects a timestamp that is not the next core-session open", () => {
  const valid = snapshot([100, 100], [100, 100]);
  const raw = {
    latestCompletedSession: valid.latestCompletedSession,
    expectedSessions: valid.expectedSessions,
    vooCandles: valid.vooCandles.map((bar) => ({ ...bar })),
    spxlCandles: valid.spxlCandles.map((bar) => ({ ...bar })),
  };
  raw.vooCandles[0]!.nextSessionOpenAt = "2020-01-02T15:00:00.000Z";
  assert.throws(() => parseAuditSnapshot(raw), /Next core open timestamp/);
});
