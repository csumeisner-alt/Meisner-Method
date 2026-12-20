import assert from "node:assert/strict";
import test from "node:test";
import { buildAfterburnerBacktest } from "./afterburnerBacktest.ts";
import type { AfterburnerSignalHistoryEntry } from "./afterburnerSignalLedger.ts";
import type { ValidatedBacktestHistory } from "./afterburnerDailyPrices.ts";

const dates = ["2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05"];
const history: ValidatedBacktestHistory = {
  sourceResponseAt: "2024-01-05T22:00:00.000Z",
  sourceCacheAgeSeconds: 0,
  sourceMaxAgeSeconds: 60,
  sourceStaleWhileRevalidateSeconds: 60,
  latestCompletedSession: dates.at(-1)!,
  expectedSessions: dates,
  vooCandles: dates.map((sessionDate, index) => ({
    sessionDate, timestamp: Date.parse(`${sessionDate}T00:00:00Z`) / 1_000,
    open: [100, 101, 102, 103][index]!, high: 110, low: 90,
    close: [100, 101, 102, 104][index]!, nextSessionOpenAt: `${sessionDate}T14:30:00.000Z`,
  })),
  spxlCandles: dates.map((sessionDate, index) => ({
    sessionDate, timestamp: Date.parse(`${sessionDate}T00:00:00Z`) / 1_000,
    open: [100, 90, 100, 110][index]!, high: 120, low: 80,
    close: [100, 90, 100, 110][index]!, nextSessionOpenAt: `${sessionDate}T14:30:00.000Z`,
  })),
};

function signal(
  signalId: number,
  type: "BUY" | "SELL",
  executionSession: string,
  previousPosition: "SPXL" | "VOO",
  newPosition: "SPXL" | "VOO",
): AfterburnerSignalHistoryEntry {
  return {
    signalId, type, previousPosition, newPosition,
    firstQualifyingSession: executionSession,
    firstQualifyingClose: 100, firstQualifyingSma100: 99,
    confirmationSession: executionSession, closePrice: 100, sma100: 99,
    executionSession, executionAt: `${executionSession}T14:30:00.000Z`,
    source: "reconstructed_audit", createdAt: `${executionSession}T15:00:00.000Z`,
  };
}

test("pairs saved BUY and SELL transitions using next-session SPXL opens and colors both markers", () => {
  const result = buildAfterburnerBacktest([
    signal(1, "SELL", dates[1]!, "SPXL", "VOO"),
    signal(2, "BUY", dates[2]!, "VOO", "SPXL"),
    signal(3, "SELL", dates[3]!, "SPXL", "VOO"),
  ], history);

  assert.equal(result.status, "available");
  assert.equal(result.startingCapital, 100_000);
  assert.equal(result.summary?.totalCompletedTrades, 1);
  assert.equal(result.summary?.winningTrades, 1);
  assert.equal(result.summary?.losingTrades, 0);
  assert.equal(result.summary?.winRatePercent, 100);
  const completed = result.trades.find((trade) => trade.buySignalId != null);
  assert.equal(completed?.entryDate, dates[2]);
  assert.equal(completed?.entryPrice, 100);
  assert.equal(completed?.exitDate, dates[3]);
  assert.equal(completed?.exitPrice, 110);
  assert.equal(completed?.holdingSessions, 1);
  assert.ok(Math.abs((completed?.returnPercent ?? 0) - 10) < 1e-9);
  assert.ok(Math.abs((completed?.profitLoss ?? 0) - 10_099.00990099) < 0.001);
  assert.deepEqual(result.signalMarkers.map((marker) => marker.outcome), ["UNRESOLVED", "WIN", "WIN"]);
  assert.deepEqual(result.signalMarkers.map((marker) => marker.executionPrice), [90, 100, 110]);
  assert.ok(Math.abs((result.summary?.totalRealizedReturnPercent ?? 0) - 11.0891089109) < 0.001);
  assert.equal(result.summary?.currentOpenPosition?.position, "VOO");
  assert.equal(result.summary?.currentOpenPosition?.asOfSession, dates[3]);
  assert.equal(completed?.transactionCost, 0);
  assert.match(result.costLabel, /excluded/);
});

test("losses pair both signals red and an unmatched BUY remains open and gray", () => {
  const extended: ValidatedBacktestHistory = {
    ...history,
    latestCompletedSession: dates.at(-1)!,
    vooCandles: history.vooCandles.map((bar, index) => ({ ...bar, open: [100, 100, 100, 100][index]! })),
    spxlCandles: history.spxlCandles.map((bar, index) => ({ ...bar, open: [100, 100, 100, 80][index]! })),
  };
  const result = buildAfterburnerBacktest([
    signal(1, "SELL", dates[1]!, "SPXL", "VOO"),
    signal(2, "BUY", dates[2]!, "VOO", "SPXL"),
    signal(3, "SELL", dates[3]!, "SPXL", "VOO"),
  ], extended);

  assert.equal(result.summary?.losingTrades, 1);
  assert.deepEqual(result.signalMarkers.map((marker) => marker.outcome), ["UNRESOLVED", "LOSS", "LOSS"]);
  assert.ok(Math.abs((result.trades.find((trade) => trade.buySignalId != null)?.returnPercent ?? 0) + 20) < 1e-9);
});

test("a final unmatched BUY is counted as open, not a completed win or loss", () => {
  const result = buildAfterburnerBacktest([
    signal(1, "SELL", dates[1]!, "SPXL", "VOO"),
    signal(2, "BUY", dates[2]!, "VOO", "SPXL"),
  ], history);
  assert.equal(result.summary?.totalCompletedTrades, 0);
  assert.equal(result.summary?.winningTrades, 0);
  assert.equal(result.summary?.losingTrades, 0);
  assert.equal(result.signalMarkers[1]?.outcome, "OPEN");
  assert.equal(result.trades.at(-1)?.outcome, "OPEN");
});

test("missing validated price history makes every signal unresolved instead of inventing fills", () => {
  const result = buildAfterburnerBacktest([
    signal(1, "SELL", dates[1]!, "SPXL", "VOO"),
  ], null);
  assert.equal(result.status, "unavailable");
  assert.equal(result.summary, null);
  assert.deepEqual(result.signalMarkers, [{
    signalId: 1, type: "SELL", executionSession: dates[1],
    executionPrice: null, outcome: "UNRESOLVED", tradeNumber: null,
  }]);
});
