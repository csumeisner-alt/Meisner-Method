import assert from "node:assert/strict";
import test from "node:test";
import type { ValidatedAfterburnerHistory } from "./afterburnerV5.ts";
import { startClosingSnapshotLoop } from "./afterburnerClosingLoop.ts";

function history(session: string, awaitingSnapshotSession?: string): ValidatedAfterburnerHistory {
  return {
    symbol: "VOO",
    source: "Meisner Method recorded closes",
    timezone: "America/New_York",
    interval: "1d",
    fetchedAt: "2026-12-04T00:00:00.000Z",
    sourceResponseAt: "2026-12-04T00:00:00.000Z",
    sourceCacheAgeSeconds: 0,
    sourceMaxAgeSeconds: 0,
    sourceStaleWhileRevalidateSeconds: 0,
    crossCheckSession: session,
    crossCheckClose: 100,
    latestCompletedSession: session,
    expectedSessions: [session],
    candles: [{
      sessionDate: session,
      timestamp: Date.parse(`${session}T00:00:00.000Z`) / 1000,
      close: 100,
      nextSessionOpenAt: "2026-12-07T14:30:00.000Z",
    }],
    priceBasis: "live_quote_cutoff",
    baselineThroughSession: "2026-12-02",
    latestPriceSource: "live_quote",
    latestPriceObservedAt: "2026-12-03T20:59:59.000Z",
    latestPriceCapturedAt: "2026-12-03T21:00:01.000Z",
    ...(awaitingSnapshotSession ? { awaitingSnapshotSession } : {}),
  } as ValidatedAfterburnerHistory;
}

test("missing cutoff and temporary quote failures keep evaluation unavailable but drain notifications", async () => {
  let captureAttempt = 0;
  let evaluations = 0;
  let deliveries = 0;
  const errors: unknown[] = [];
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers: Array<() => void> = [];
  globalThis.setTimeout = ((callback: TimerHandler) => {
    timers.push(() => (callback as () => void)());
    return timers.length as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = (() => {}) as typeof clearTimeout;
  try {
    const stop = startClosingSnapshotLoop({
      capture: async () => {
        captureAttempt += 1;
        if (captureAttempt === 1) return history("2026-12-02", "2026-12-03");
        if (captureAttempt === 2) throw new Error("temporary quote-provider failure");
        return history("2026-12-03");
      },
      evaluate: async () => { evaluations += 1; },
      deliver: async () => { deliveries += 1; },
      onError: (error) => errors.push(error),
      now: () => Date.parse("2026-12-04T00:00:00.000Z"),
    });
    // The first tick is started immediately; allow its async work to settle.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(evaluations, 0);
    assert.equal(deliveries, 1);
    assert.equal(timers.length, 1);

    timers.shift()!();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(evaluations, 0);
    assert.equal(deliveries, 2);
    assert.equal(errors.length, 1);

    timers.shift()!();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(evaluations, 1, "evaluation resumes when the timestamped close is recovered");
    assert.equal(deliveries, 3);
    stop();
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test("a restarted close loop re-evaluates saved history without depending on prior process memory", async () => {
  let evaluations = 0;
  let deliveries = 0;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (() => 1 as unknown as ReturnType<typeof setTimeout>) as typeof setTimeout;
  globalThis.clearTimeout = (() => {}) as typeof clearTimeout;
  try {
    const stop = startClosingSnapshotLoop({
      capture: async () => history("2026-12-03"),
      evaluate: async () => { evaluations += 1; },
      deliver: async () => { deliveries += 1; },
      onError: (error) => { throw error; },
      now: () => Date.parse("2026-12-04T00:00:00.000Z"),
    });
    await new Promise((resolve) => setImmediate(resolve));
    stop();
    assert.equal(evaluations, 1);
    assert.equal(deliveries, 1);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});
