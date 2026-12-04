import assert from "node:assert/strict";
import test from "node:test";
import { selectClosingSnapshot, type ClosingSession } from "./afterburnerClosingSnapshot.ts";
import { closingLoopDelay } from "./afterburnerClosingLoop.ts";

export const winterSession: ClosingSession = {
  sessionDate: "2026-12-03", timestamp: Date.parse("2026-12-03T05:00:00Z") / 1000,
  cutoffAt: "2026-12-03T21:00:00Z", regularCloseAt: "2026-12-03T21:00:00Z",
  nextSessionOpenAt: "2026-12-04T14:30:00Z",
};
export function closingPayload(price = 678.5) {
  const end = Date.parse(winterSession.cutoffAt) / 1000;
  return { chart: { result: [{
    meta: { symbol: "VOO", regularMarketTime: end - 1, regularMarketPrice: price, postMarketPrice: 999 },
    timestamp: [end - 120, end - 60, end, end + 60],
    indicators: { quote: [{ close: [677, price, 888, 999] }] },
  }] } };
}

test("captures the regular-session live quote at 3pm Central, never the after-hours quote", () => {
  const now = Date.parse("2026-12-03T21:00:01Z");
  const saved = selectClosingSnapshot(closingPayload(), winterSession, now);
  assert.equal(saved?.price, 678.5);
  assert.equal(saved?.method, "live_quote");
  assert.equal(saved?.quoteAt, "2026-12-03T20:59:59.000Z");
  assert.equal(selectClosingSnapshot(closingPayload(), winterSession, now - 2_000), null);
});

test("restart recovery uses only the minute ending at the regular close", () => {
  const saved = selectClosingSnapshot(closingPayload(), winterSession, Date.parse("2026-12-04T00:00:00Z"));
  assert.equal(saved?.price, 678.5);
  assert.equal(saved?.method, "closing_minute");
  assert.equal(saved?.quoteAt, "2026-12-03T20:59:00.000Z");
  const late = closingPayload();
  late.chart.result[0]!.meta.regularMarketPrice = 901;
  assert.equal(selectClosingSnapshot(late, winterSession, Date.parse("2026-12-04T00:00:00Z"))?.price, 678.5);
});

test("missing, null, duplicate, old or wrong-symbol cutoff data is never substituted", () => {
  const late = Date.parse("2026-12-04T00:00:00Z");
  const payload = closingPayload();
  payload.chart.result[0]!.timestamp[1] = Date.parse(winterSession.cutoffAt) / 1000 - 180;
  assert.equal(selectClosingSnapshot(payload, winterSession, late), null);
  const missing = closingPayload();
  (missing.chart.result[0]!.indicators.quote[0]!.close as unknown[])[1] = null;
  assert.equal(selectClosingSnapshot(missing, winterSession, late), null);
  const duplicate = closingPayload();
  duplicate.chart.result[0]!.timestamp[0] = duplicate.chart.result[0]!.timestamp[1]!;
  assert.equal(selectClosingSnapshot(duplicate, winterSession, late), null);
  const wrong = closingPayload();
  wrong.chart.result[0]!.meta.symbol = "SPXL";
  assert.equal(selectClosingSnapshot(wrong, winterSession, late), null);
  const invalidPrice = closingPayload();
  (invalidPrice.chart.result[0]!.indicators.quote[0]!.close as unknown[])[1] = Number.NaN;
  assert.equal(selectClosingSnapshot(invalidPrice, winterSession, late), null);
  const futureQuote = closingPayload();
  futureQuote.chart.result[0]!.meta.regularMarketTime = Date.parse(winterSession.cutoffAt) / 1000 + 1;
  assert.equal(
    selectClosingSnapshot(futureQuote, winterSession, Date.parse(winterSession.cutoffAt) + 1_000)?.method,
    "closing_minute",
    "a future live quote is rejected while a separately validated final minute remains eligible",
  );
});

test("3pm Central cutoff follows daylight saving time, independent of other worker jobs", () => {
  assert.equal(closingLoopDelay(Date.parse("2026-12-03T20:59:30Z")), 1_000);
  assert.equal(closingLoopDelay(Date.parse("2026-07-02T19:59:30Z")), 1_000);
  assert.equal(closingLoopDelay(Date.parse("2026-12-03T19:59:30Z")), 60_000);
});

test("early-close trading days use the last regular quote at the fixed 3pm cutoff", () => {
  const session = {
    ...winterSession, sessionDate: "2026-11-27", cutoffAt: "2026-11-27T21:00:00Z",
    regularCloseAt: "2026-11-27T18:00:00Z",
  };
  const payload = closingPayload();
  payload.chart.result[0]!.meta.regularMarketTime = Date.parse(session.regularCloseAt) / 1000 - 1;
  assert.equal(selectClosingSnapshot(payload, session, Date.parse(session.cutoffAt) + 1_000)?.price, 678.5);

  const regularEnd = Date.parse(session.regularCloseAt) / 1000;
  const afterHours = {
    chart: { result: [{
      meta: { symbol: "VOO", regularMarketPrice: 901, regularMarketTime: regularEnd + 60 },
      timestamp: [regularEnd - 120, regularEnd - 60, regularEnd, regularEnd + 60],
      indicators: { quote: [{ close: [677, 678.5, 888, 901] }] },
    }] },
  };
  const recovered = selectClosingSnapshot(
    afterHours,
    session,
    Date.parse(session.cutoffAt) + 10 * 60_000,
  );
  assert.equal(recovered?.price, 678.5);
  assert.equal(recovered?.method, "closing_minute");
});
