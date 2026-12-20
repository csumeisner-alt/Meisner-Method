import assert from "node:assert/strict";
import test from "node:test";
import {
  validateBacktestHistory,
  type BacktestDailyBar,
} from "./afterburnerDailyPrices.ts";
import { createBacktestHistoryProvider } from "./afterburnerBacktestProvider.ts";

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

function makeBars(dates: string[], closes: number[], opens: number[] = closes): BacktestDailyBar[] {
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

test("AFTERBURNER backtest validates independent, fresh VOO and SPXL daily histories", async () => {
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
  assert.equal(validateBacktestHistory(raw).vooCandles.length, 2);
  assert.throws(() => validateBacktestHistory({ ...raw, sourceResponseAt: "2000-01-01T00:00:00.000Z" }), /stale/);
  assert.throws(() => validateBacktestHistory({ ...raw, spxlCandles: raw.spxlCandles.slice(0, 1) }), /incomplete/);
  let now = Date.parse(raw.sourceResponseAt);
  const nextCloseAt = new Date(now + 3600_000).toISOString();
  let calls = 0;
  const getPrices = createBacktestHistoryProvider(async () => {
    calls++;
    if (calls > 1) throw new Error("provider unavailable");
    return { ...raw, nextCloseAt };
  }, () => now);
  await Promise.all([getPrices(), getPrices()]);
  now += 600_000;
  await getPrices();
  assert.equal(calls, 1);
  now = Date.parse(nextCloseAt);
  await assert.rejects(getPrices(), /provider unavailable/);
  await assert.rejects(getPrices(), /provider unavailable/);
  assert.equal(calls, 2);
});

