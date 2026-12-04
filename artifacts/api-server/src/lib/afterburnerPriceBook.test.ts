import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  composeRecordedHistory, createRecordedHistoryProvider, validatePriceBookSeed, type PriceBookSeed,
} from "./afterburnerPriceBook.ts";
import { selectClosingSnapshot, type ClosingSession } from "./afterburnerClosingSnapshot.ts";

function fixture() {
  const cutoff = Date.parse("2026-12-03T21:00:00Z");
  const dates: string[] = [];
  for (let time = Date.parse("2026-07-01T00:00:00Z"); time < Date.parse("2026-12-03T00:00:00Z"); time += 86_400_000) {
    if (![0, 6].includes(new Date(time).getUTCDay())) dates.push(new Date(time).toISOString().slice(0, 10));
  }
  const midnight = (date: string) => {
    const offset = date >= "2026-11-02" ? "05" : "04";
    return Date.parse(`${date}T${offset}:00:00Z`) / 1000;
  };
  const calendar: ClosingSession[] = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07"].map((date) => ({
    sessionDate: date, timestamp: midnight(date), cutoffAt: `${date}T21:00:00Z`,
    regularCloseAt: `${date}T21:00:00Z`, nextSessionOpenAt: `${date === "2026-12-04" ? "2026-12-07" : date === "2026-12-03" ? "2026-12-04" : "2026-12-08"}T14:30:00Z`,
  }));
  const seed: PriceBookSeed = { baseline: dates.map((date) => ({
    sessionDate: date, timestamp: midnight(date), close: 680, nextSessionOpenAt: `${date}T14:30:00Z`,
  })), calendar };
  const quote = (price = 678.5) => ({ chart: { result: [{
    meta: { symbol: "VOO", regularMarketPrice: price, regularMarketTime: cutoff / 1000 - 1 },
    timestamp: [cutoff / 1000 - 60, cutoff / 1000],
    indicators: { quote: [{ close: [price, 999] }] },
  }] } });
  return { seed, quote, cutoff };
}

test("recorded close feeds the same SMA/history and missing daily publication is irrelevant", () => {
  const { seed, quote, cutoff } = fixture();
  validatePriceBookSeed(seed);
  const saved = selectClosingSnapshot(quote(), seed.calendar[1]!, cutoff + 1_000)!;
  const history = composeRecordedHistory(seed, [saved], cutoff + 1_000);
  assert.equal(history.source, "Meisner Method recorded closes");
  assert.equal(history.candles.at(-1)?.close, 678.5);
  assert.equal(history.latestCompletedSession, "2026-12-03");
  assert.equal(history.awaitingSnapshotSession, undefined);
  assert.equal(history.latestPriceSource, "live_quote");
  assert.equal(history.baselineThroughSession, "2026-12-02");
});

test("missing snapshot leaves an explicit gap; later quotes cannot fill or skip it", () => {
  const { seed, cutoff } = fixture();
  const history = composeRecordedHistory(seed, [], cutoff + 1);
  assert.equal(history.latestCompletedSession, "2026-12-02");
  assert.equal(history.awaitingSnapshotSession, "2026-12-03");
  assert.equal(history.candles.at(-1)?.close, 680);
  assert.equal(composeRecordedHistory(seed, [], cutoff - 1).awaitingSnapshotSession, undefined);
});

test("snapshot provenance and expired calendars fail closed", () => {
  const { seed, quote, cutoff } = fixture();
  const saved = selectClosingSnapshot(quote(), seed.calendar[1]!, cutoff + 1_000)!;
  const invalid = composeRecordedHistory(seed, [{ ...saved, quoteAt: "2026-12-03T20:58:00Z" }], cutoff + 1_000);
  assert.equal(invalid.latestCompletedSession, "2026-12-02");
  assert.equal(invalid.awaitingSnapshotSession, "2026-12-03");
  assert.equal(invalid.candles.at(-1)?.close, 680);
  assert.throws(() => composeRecordedHistory(seed, [saved], Date.parse("2027-01-01T00:00:00Z")));
});

test("PostgreSQL snapshots persist once across instances and restarts without refetching daily history", async () => {
  const { seed, quote, cutoff } = fixture();
  // Extend beyond the calendar refresh window for this fixture.
  seed.calendar.push({ ...seed.calendar.at(-1)!, sessionDate: "2027-06-01",
    cutoffAt: "2027-06-01T20:00:00Z", regularCloseAt: "2027-06-01T20:00:00Z", nextSessionOpenAt: "2027-06-02T13:30:00Z" });
  const schema = `cutoff_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const makePool = () => new pg.Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}` });
  const db = makePool();
  const db2 = makePool();
  try {
    await db.query(`CREATE TABLE afterburner_price_books (
      strategy_id text PRIMARY KEY, baseline jsonb NOT NULL, calendar jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now())`);
    await db.query(`CREATE TABLE afterburner_closing_snapshots (
      session_date date PRIMARY KEY, price double precision NOT NULL CHECK (price > 0),
      cutoff_at timestamptz NOT NULL, quote_at timestamptz NOT NULL, captured_at timestamptz NOT NULL,
      method text NOT NULL CHECK (method IN ('live_quote', 'closing_minute')),
      CHECK (quote_at <= cutoff_at AND captured_at >= cutoff_at))`);
    let seeds = 0;
    const dependencies = {
      seed: async () => { seeds++; return seed; },
      calendar: async () => { throw new Error("calendar unexpectedly fetched"); },
      quote: async () => quote(),
      now: () => cutoff + 1_000,
    };
    const provider = createRecordedHistoryProvider({ db, ...dependencies });
    const provider2 = createRecordedHistoryProvider({ db: db2, ...dependencies, quote: async () => quote(679) });
    const first = await provider();
    assert.equal(seeds, 1);
    const second = await provider2();
    assert.equal(second.candles.at(-1)?.close, first.candles.at(-1)?.close);
    assert.equal((await db.query("SELECT * FROM afterburner_closing_snapshots")).rows.length, 1);
    const restarted = createRecordedHistoryProvider({ db: db2, ...dependencies,
      seed: async () => { throw new Error("must not request daily baseline again"); },
      quote: async () => { throw new Error("must not refetch a saved close"); },
    });
    assert.equal((await restarted()).candles.at(-1)?.close, 678.5);
    // Explicitly verify conflict handling cannot replace the captured close.
    await db.query(`INSERT INTO afterburner_closing_snapshots VALUES
      ('2026-12-03', 999, '2026-12-03T21:00Z', '2026-12-03T20:59Z', '2026-12-03T21:01Z', 'closing_minute')
      ON CONFLICT (session_date) DO NOTHING`);
    assert.equal((await restarted()).candles.at(-1)?.close, 678.5);
    // A malformed persisted price remains a gap, but a validated candidate may repair it.
    await db.query(
      "UPDATE afterburner_closing_snapshots SET price = 'NaN'::double precision WHERE session_date = '2026-12-03'",
    );
    let recoveryQuotes = 0;
    let competingQuotes = 0;
    let releaseQuotes!: () => void;
    const bothQuotesReady = new Promise<void>((resolve) => { releaseQuotes = resolve; });
    const recovery = createRecordedHistoryProvider({
      db,
      ...dependencies,
      quote: async () => {
        recoveryQuotes++;
        if (recoveryQuotes + competingQuotes === 2) releaseQuotes();
        await bothQuotesReady;
        return quote(679);
      },
    });
    const competingRecovery = createRecordedHistoryProvider({
      db: db2,
      ...dependencies,
      quote: async () => {
        competingQuotes++;
        if (recoveryQuotes + competingQuotes === 2) releaseQuotes();
        await bothQuotesReady;
        return quote(680);
      },
    });
    const [repaired, competingResult] = await Promise.all([recovery(), competingRecovery()]);
    assert.equal(repaired.latestCompletedSession, "2026-12-03");
    assert.ok([679, 680].includes(repaired.candles.at(-1)!.close));
    assert.equal(competingResult.candles.at(-1)?.close, repaired.candles.at(-1)?.close);
    assert.equal(recoveryQuotes, 1);
    assert.equal(competingQuotes, 1);
    assert.equal((await db.query("SELECT * FROM afterburner_closing_snapshots")).rows.length, 1);
    // Once repaired, the replacement is immutable and is not fetched again.
    assert.equal((await recovery()).candles.at(-1)?.close, repaired.candles.at(-1)?.close);
    assert.equal(recoveryQuotes, 1);
    assert.equal(Number((await db.query(
      "SELECT price FROM afterburner_closing_snapshots WHERE session_date = '2026-12-03'",
    )).rows[0].price), repaired.candles.at(-1)?.close);
  } finally {
    await db.end(); await db2.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end();
  }
});
