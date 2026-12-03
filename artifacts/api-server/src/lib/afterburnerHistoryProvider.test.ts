import assert from "node:assert/strict";
import test from "node:test";
import { createAfterburnerHistoryProvider } from "./afterburnerHistoryProvider.ts";

const INITIAL_NOW = Date.parse("2026-12-03T20:00:00.000Z");

function easternOffsetMinutes(date: string) {
  const sample = new Date(Date.parse(`${date}T12:00:00.000Z`));
  const zone = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    timeZoneName: "longOffset",
  }).formatToParts(sample).find((part) => part.type === "timeZoneName")?.value ?? "GMT-05:00";
  const match = zone.match(/^GMT([+-])(\d{2}):(\d{2})$/);
  if (!match) throw new Error(`Unexpected timezone offset: ${zone}`);
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "+" ? minutes : -minutes;
}

function easternEpochSeconds(date: string, hour: number, minute = 0) {
  return Date.parse(`${date}T00:00:00.000Z`) / 1000
    - easternOffsetMinutes(date) * 60
    + hour * 3600
    + minute * 60;
}

function history(fetchedAt: string) {
  const sessions: string[] = [];
  for (
    let day = Date.parse("2026-01-05T00:00:00.000Z");
    sessions.length < 101;
    day += 86_400_000
  ) {
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      sessions.push(new Date(day).toISOString().slice(0, 10));
    }
  }
  const candles = sessions.map((sessionDate, index) => {
    const nextDate = sessions[index + 1] ?? sessions[index]!;
    return {
      sessionDate,
      timestamp: easternEpochSeconds(sessionDate, 0),
      close: 100,
      nextSessionOpenAt: new Date(easternEpochSeconds(nextDate, 9, 30) * 1000).toISOString(),
    };
  });
  const latestCompletedSession = sessions.at(-1);
  const latestClose = 100;
  return {
    symbol: "VOO",
    source: "Yahoo Finance",
    timezone: "America/New_York",
    interval: "1d",
    fetchedAt,
    sourceResponseAt: fetchedAt,
    sourceCacheAgeSeconds: 0,
    sourceMaxAgeSeconds: 10,
    sourceStaleWhileRevalidateSeconds: 20,
    crossCheckSession: latestCompletedSession,
    crossCheckClose: latestClose,
    latestCompletedSession,
    expectedSessions: sessions,
    candles,
  };
}

test("coalesces concurrent requests and caches only validated daily history", async () => {
  let now = INITIAL_NOW;
  let calls = 0;
  const provider = createAfterburnerHistoryProvider(async () => {
    calls += 1;
    await Promise.resolve();
    return history(new Date(now).toISOString());
  }, () => now);

  const [first, concurrent] = await Promise.all([provider(), provider()]);
  assert.equal(calls, 1);
  assert.equal(first.latestCompletedSession, concurrent.latestCompletedSession);
  await provider();
  assert.equal(calls, 1);

  now += 11 * 60_000;
  await provider();
  assert.equal(calls, 2);
});

test("invalid history is not cached and the next valid response can recover", async () => {
  let calls = 0;
  const provider = createAfterburnerHistoryProvider(async () => {
    calls += 1;
    return history(new Date(calls === 1 ? INITIAL_NOW - 60 * 60_000 : INITIAL_NOW).toISOString());
  }, () => INITIAL_NOW);

  await assert.rejects(provider(), /stale/);
  const recovered = await provider();
  assert.equal(calls, 2);
  assert.equal(recovered.latestCompletedSession, history(new Date(INITIAL_NOW).toISOString()).latestCompletedSession);
});
