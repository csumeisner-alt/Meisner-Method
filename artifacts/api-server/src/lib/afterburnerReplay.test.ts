import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  validateAfterburnerHistory,
  type ValidatedAfterburnerHistory,
} from "./afterburnerV5.ts";
import { replayAfterburnerV5History } from "./afterburnerReplay.ts";

const REFERENCE_SCRIPT = fileURLToPath(new URL("./afterburner_reference.py", import.meta.url));
const FIXED_NOW = Date.parse("2026-12-03T22:00:00.000Z");

function easternOffsetMinutes(date: string) {
  const sample = new Date(Date.parse(`${date}T12:00:00.000Z`));
  const zone = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    timeZoneName: "longOffset",
  }).formatToParts(sample).find((part) => part.type === "timeZoneName")?.value ?? "GMT-05:00";
  const match = zone.match(/^GMT([+-])(\d{2}):(\d{2})$/);
  if (!match) throw new Error(`Unexpected Eastern timezone offset: ${zone}`);
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "+" ? minutes : -minutes;
}

function makeHistory(): ValidatedAfterburnerHistory {
  const sessions = JSON.parse(execFileSync("python3", ["-c", [
    "import exchange_calendars, json",
    "c = exchange_calendars.get_calendar('XNYS')",
    "s = c.sessions_in_range('2026-06-01', '2026-12-03')[-115:]",
    "print(json.dumps([{'date': x.date().isoformat(), 'nextOpen': c.session_open(c.next_session(x)).isoformat()} for x in s]))",
  ].join("; ")], { encoding: "utf8" })) as Array<{ date: string; nextOpen: string }>;

  const closes = [
    ...Array(100).fill(100),
    101, 101, 90, 110, 50, 50, 50,
    200, 50, 200, 200, 50, 200, 50, 50,
  ];
  assert.equal(sessions.length, closes.length);
  const raw = {
    symbol: "VOO",
    source: "Yahoo Finance",
    timezone: "America/New_York",
    interval: "1d",
    fetchedAt: new Date(FIXED_NOW).toISOString(),
    latestCompletedSession: sessions.at(-1)!.date,
    sourceResponseAt: new Date(FIXED_NOW).toISOString(),
    sourceCacheAgeSeconds: 0,
    sourceMaxAgeSeconds: 10,
    sourceStaleWhileRevalidateSeconds: 20,
    crossCheckSession: sessions.at(-1)!.date,
    crossCheckClose: closes.at(-1)!,
    expectedSessions: sessions.map((session) => session.date),
    candles: sessions.map((session, index) => ({
      sessionDate: session.date,
      timestamp: Math.floor(Date.parse(`${session.date}T00:00:00Z`) / 1000)
        - easternOffsetMinutes(session.date) * 60,
      close: closes[index]!,
      nextSessionOpenAt: new Date(session.nextOpen).toISOString(),
    })),
  };
  return validateAfterburnerHistory(raw, FIXED_NOW);
}

function runIndependentReference(history: ValidatedAfterburnerHistory) {
  const stdout = execFileSync(
    "python3",
    [REFERENCE_SCRIPT],
    {
      encoding: "utf8",
      input: JSON.stringify({ candles: history.candles }),
      maxBuffer: 12 * 1024 * 1024,
    },
  );
  const result = JSON.parse(stdout) as {
    baseline: {
      position: string;
      firstQualifyingSession: string;
      confirmationSession: string;
    };
    finalPosition: string;
    signals: Array<Record<string, string>>;
  };
  return result;
}

test("production V5 replay matches an independent chronological reference", () => {
  const history = makeHistory();
  const production = replayAfterburnerV5History(history);
  const reference = runIndependentReference(history);

  assert.deepEqual(production.baseline, {
    position: reference.baseline.position,
    firstQualifyingSession: reference.baseline.firstQualifyingSession,
    confirmationSession: reference.baseline.confirmationSession,
  });
  assert.equal(
    production.signals.some(
      (signal) => signal.confirmationSession === production.baseline?.confirmationSession,
    ),
    false,
  );
  assert.equal(production.finalState?.currentPosition, reference.finalPosition);
  assert.equal(production.signals.length, reference.signals.length);
  for (const [index, signal] of production.signals.entries()) {
    const expected = reference.signals[index]!;
    assert.equal(signal.type, expected["type"]);
    assert.equal(signal.confirmationSession, expected["confirmationSession"]);
    assert.equal(signal.closePrice, Number(expected["closePrice"]));
    assert.ok(Math.abs(signal.sma100 - Number(expected["sma100"])) < 1e-9);
    assert.equal(signal.sellAsset, expected["priorPosition"]);
    assert.equal(signal.targetPosition, expected["targetPosition"]);
    assert.equal(signal.executionAt, expected["executionAt"]);
    assert.notEqual(signal.sellAsset, signal.targetPosition);
  }
  assert.deepEqual(production.signals.map((signal) => signal.type), ["SELL", "BUY", "SELL"]);
  assert.equal(production.signals[0]?.confirmationSession, history.candles[105]?.sessionDate);
  assert.equal(production.signals[1]?.confirmationSession, history.candles[110]?.sessionDate);
  assert.equal(production.signals[2]?.confirmationSession, history.candles[114]?.sessionDate);
});
