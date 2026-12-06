import assert from "node:assert/strict";
import test from "node:test";
import {
  replayMoon1History,
  validateMoon1History,
  type Moon1DailyBar,
  type ValidatedMoon1History,
} from "./moon1Strategy.ts";

function sessionDates(count: number): string[] {
  const dates: string[] = [];
  const current = new Date("2020-01-01T12:00:00.000Z");
  while (dates.length < count) {
    const weekday = current.getUTCDay();
    if (weekday !== 0 && weekday !== 6) dates.push(current.toISOString().slice(0, 10));
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return dates;
}

function regularOpenAt(sessionDate: string): string {
  const candidates = [12, 13, 14, 15, 16].map((hour) => `${sessionDate}T${String(hour).padStart(2, "0")}:30:00.000Z`);
  const matching = candidates.find((candidate) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(candidate));
    return parts.find((part) => part.type === "hour")?.value === "09"
      && parts.find((part) => part.type === "minute")?.value === "30";
  });
  assert.ok(matching);
  return matching;
}

function makeBars(dates: string[], closes: number[], opens: number[] = closes): Moon1DailyBar[] {
  return dates.map((sessionDate, index) => {
    const open = opens[index]!;
    const close = closes[index]!;
    const nextSessionDate = dates[index + 1] ?? sessionDates(dates.length + 1).at(-1)!;
    return {
      sessionDate,
      timestamp: Math.floor(Date.parse(`${sessionDate}T00:00:00.000Z`) / 1_000),
      open,
      high: Math.max(open, close),
      low: Math.min(open, close),
      close,
      nextSessionOpenAt: regularOpenAt(nextSessionDate),
    };
  });
}

function history(vooCloses: number[], spxlCloses: number[], options: { vooOpens?: number[]; spxlOpens?: number[] } = {}): ValidatedMoon1History {
  const dates = sessionDates(vooCloses.length);
  assert.equal(spxlCloses.length, dates.length);
  return {
    sourceResponseAt: new Date().toISOString(),
    sourceCacheAgeSeconds: 0,
    sourceMaxAgeSeconds: 1,
    sourceStaleWhileRevalidateSeconds: 0,
    latestCompletedSession: dates.at(-1)!,
    expectedSessions: dates,
    vooCandles: makeBars(dates, vooCloses, options.vooOpens),
    spxlCandles: makeBars(dates, spxlCloses, options.spxlOpens),
  };
}

test("MOON 1 validates independent, fresh VOO and SPXL daily histories", () => {
  const dates = sessionDates(2);
  const raw = {
    sourceResponseAt: new Date().toISOString(),
    sourceCacheAgeSeconds: 0,
    sourceMaxAgeSeconds: 30,
    sourceStaleWhileRevalidateSeconds: 0,
    latestCompletedSession: dates[1],
    expectedSessions: dates,
    vooCandles: makeBars(dates, [100, 101]),
    spxlCandles: makeBars(dates, [50, 51]),
  };
  assert.equal(validateMoon1History(raw).vooCandles.length, 2);
  assert.throws(() => validateMoon1History({ ...raw, sourceResponseAt: "2000-01-01T00:00:00.000Z" }), /stale/);
  assert.throws(() => validateMoon1History({ ...raw, spxlCandles: raw.spxlCandles.slice(0, 1) }), /incomplete/);
});

test("normal SMA signals need two completed closes and fill at the following session open", () => {
  const voo = Array.from({ length: 100 }, () => 100);
  voo.push(120, 120, 80, 80, 80);
  const vooOpens = voo.map((_, index) => index === 104 ? 95 : 100);
  const spxl = Array.from({ length: voo.length }, () => 100);
  const opens = spxl.map((_, index) => index === 102 ? 105 : index === 104 ? 95 : 100);
  const result = replayMoon1History(history(voo, spxl, { vooOpens, spxlOpens: opens }));

  assert.deepEqual(result.signals.map((signal) => [signal.type, signal.reason, signal.confirmationSession]), [
    ["BUY", "sma100", sessionDates(voo.length)[101]],
    ["SELL", "sma100", sessionDates(voo.length)[103]],
  ]);
  assert.equal(result.trades[0]?.signal.executionSession, sessionDates(voo.length)[102]);
  assert.equal(result.trades[0]?.executionPrice, 105);
  assert.equal(result.trades[1]?.signal.executionSession, sessionDates(voo.length)[104]);
  assert.equal(result.trades[1]?.executionPrice, 95);
  assert.equal(result.currentPosition, "VOO");
});

test("recovery override uses an eight-percent five-interval drop and a strict one-percent close breakout", () => {
  const count = 111;
  const voo = Array.from({ length: count }, (_, index) => index < 100 ? 100 : 80);
  const spxl = Array.from({ length: count }, () => 100);
  spxl[105] = 92;
  spxl[106] = 90;
  spxl[107] = 90;
  spxl[108] = 90.9;
  spxl[109] = 80;
  spxl[110] = 91.82;
  const result = replayMoon1History(history(voo, spxl));

  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0]?.type, "BUY");
  assert.equal(result.signals[0]?.reason, "recovery_override");
  assert.equal(result.signals[0]?.recoveryDeclineSession, sessionDates(count)[105]);
  assert.equal(result.signals[0]?.confirmationSession, sessionDates(count)[110]);
  assert.equal(result.signals[0]?.executionSession, sessionDates(count + 1)[111]);
  assert.equal(result.signals[0]?.executionPrice, null);
  assert.equal(result.currentPosition, "VOO");
});

test("recovery override expires after the fifth monitored session", () => {
  const count = 112;
  const voo = Array.from({ length: count }, (_, index) => index < 100 ? 100 : 80);
  const spxl = Array.from({ length: count }, () => 100);
  spxl[105] = 92;
  spxl[106] = 90;
  spxl[107] = 91;
  spxl[108] = 90;
  spxl[109] = 90;
  spxl[110] = 90;
  spxl[111] = 90;

  assert.equal(replayMoon1History(history(voo, spxl)).signals.length, 0);
});

test("normal bullish confirmation takes precedence over a same-close recovery breakout", () => {
  const count = 112;
  const voo = Array.from({ length: count }, (_, index) => {
    if (index < 100) return 100;
    if (index === 100) return 102;
    return 120;
  });
  const spxl = Array.from({ length: count }, () => 100);
  spxl[105] = 92;
  spxl[106] = 90;
  spxl[107] = 91;
  spxl[108] = 95;
  const result = replayMoon1History(history(voo, spxl));

  assert.equal(result.signals[0]?.type, "BUY");
  assert.equal(result.signals[0]?.reason, "sma100");
  assert.equal(result.signals.length, 1);
});

test("a new defensive VOO entry starts a fresh recovery allowance", () => {
  const count = 116;
  const dates = sessionDates(count);
  const voo = Array.from({ length: count }, (_, index) => {
    if (index < 100) return 100;
    if (index <= 101) return 120;
    if (index <= 103) return 80;
    return 80;
  });
  const spxl = Array.from({ length: count }, () => 100);
  spxl[107] = 90;
  spxl[108] = 91;
  spxl[109] = 93;
  spxl[110] = 90;
  spxl[111] = 90;
  const result = replayMoon1History(history(voo, spxl));

  assert.deepEqual(result.signals.map((signal) => [signal.type, signal.reason]), [
    ["BUY", "sma100"],
    ["SELL", "sma100"],
    ["BUY", "recovery_override"],
    ["SELL", "sma100"],
    ["BUY", "recovery_override"],
    ["SELL", "sma100"],
  ]);
  assert.equal(result.signals[2]?.recoveryDeclineSession, dates[107]);
  assert.equal(result.signals[4]?.recoveryDeclineSession, dates[111]);
});

test("an unexecuted newest signal remains pending and does not change the held position", () => {
  const voo = Array.from({ length: 100 }, () => 100);
  voo.push(120, 120);
  const spxl = Array.from({ length: voo.length }, () => 100);
  const result = replayMoon1History(history(voo, spxl));

  assert.equal(result.pendingSignal?.type, "BUY");
  assert.equal(result.pendingSignal?.executionPrice, null);
  assert.equal(result.currentPosition, "VOO");
  assert.equal(result.trades.length, 0);
});

test("performance follows the held asset overnight and after next-open fills", () => {
  const voo = Array.from({ length: 100 }, () => 100);
  voo.push(120, 120, 120);
  const spxl = Array.from({ length: voo.length }, () => 100);
  const spxlOpens = spxl.map((_, index) => index === 102 ? 100 : 100);
  spxl[102] = 110;
  const result = replayMoon1History(history(voo, spxl, { spxlOpens }));

  assert.equal(result.trades.length, 1);
  assert.ok(result.performance.totalReturnPercent > 0);
  assert.equal(result.chartPoints.at(-1)?.position, "SPXL");
  assert.equal(result.performance.startingValue, 100);
});
