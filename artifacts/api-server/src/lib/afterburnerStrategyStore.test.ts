import assert from "node:assert/strict";
import test from "node:test";
import {
  AfterburnerAlreadyInitializedError,
  markAfterburnerDataUnavailable,
  manuallyInitializeAfterburnerV5,
  readAfterburnerStrategyState,
  runAfterburnerV5Cycle,
} from "./afterburnerStrategyStore.ts";

const FIXED_NOW = Date.parse("2026-12-03T20:00:00.000Z");

function offsetMinutes(date: string) {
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

function easternEpochSeconds(date: string, hour = 0, minute = 0) {
  return Date.parse(`${date}T00:00:00.000Z`) / 1000
    - offsetMinutes(date) * 60
    + hour * 3600
    + minute * 60;
}

function history(closes: number[]) {
  const dates: string[] = [];
  for (
    let day = Date.parse("2026-01-05T00:00:00.000Z");
    dates.length < closes.length;
    day += 86_400_000
  ) {
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) dates.push(new Date(day).toISOString().slice(0, 10));
  }
  const candles = closes.map((close, index) => {
    const sessionDate = dates[index]!;
    const nextDate = dates[index + 1] ?? new Date(
      Date.parse(`${sessionDate}T00:00:00.000Z`) + 86_400_000,
    ).toISOString().slice(0, 10);
    return {
      sessionDate,
      timestamp: easternEpochSeconds(sessionDate),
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
    expectedSessions: dates,
    candles,
  };
}

class FakeStrategyPool {
  state: Record<string, unknown> | null = null;
  statements: string[] = [];
  ledgerRows = new Map<string, unknown[]>();
  ledgerSignalIds = new Map<string, number>();

  async connect() {
    return {
      query: (text: string, values?: any[]) => this.execute(text, values),
      release: () => {},
    };
  }

  async query(text: string, values?: any[]) {
    return this.execute(text, values);
  }

  private async execute(text: string, values: any[] = []) {
    this.statements.push(text);
    if (text.startsWith("INSERT INTO afterburner_signal_history")) {
      const key = `${values[0]}:${values[7]}`;
      if (!this.ledgerRows.has(key)) {
        this.ledgerRows.set(key, [...values]);
        this.ledgerSignalIds.set(key, this.ledgerRows.size);
      }
      return { rows: [{ signal_id: this.ledgerSignalIds.get(key) }] };
    }
    if (text.startsWith("INSERT INTO afterburner_strategy_state")) {
      if (!this.state) {
        this.state = {
          strategy_id: values[0] ?? "V5",
          initialization_status: values[1] ?? "uninitialized",
          data_status: "unavailable",
          current_position: null,
          last_processed_session: null,
          pending_direction: null,
          pending_session: null,
          latest_completed_session: null,
          last_signal: null,
          updated_at: values[2] ?? new Date(FIXED_NOW),
        };
      } else if (text.includes("ON CONFLICT") && text.includes("initialization_status = CASE")) {
        if (this.state["initialization_status"] !== "initialized") {
          this.state["initialization_status"] = values[1];
        }
        this.state["data_status"] = "unavailable";
        this.state["updated_at"] = values[2];
      }
      return { rows: [] };
    }
    if (text.startsWith("SELECT initialization_status")) {
      return { rows: this.state ? [{ ...this.state }] : [] };
    }
    if (text.startsWith("UPDATE afterburner_strategy_state")) {
      assert.ok(this.state);
      [
        "strategy_id",
        "initialization_status",
        "data_status",
        "current_position",
        "last_processed_session",
        "pending_direction",
        "pending_session",
        "latest_completed_session",
        "last_signal",
        "updated_at",
      ].slice(1).forEach((key, index) => {
        this.state![key] = values[index + 1] ?? null;
      });
      return { rows: [] };
    }
    return { rows: [] };
  }
}

test("bootstrap is stored under a row lock without emitting a trade signal", async () => {
  const pool = new FakeStrategyPool();
  const result = await runAfterburnerV5Cycle(
    pool,
    history([...Array(99).fill(100), 101, 101]),
    () => new Date(FIXED_NOW),
  );

  assert.equal(result.initializedFromHistory, true);
  assert.equal(result.state.currentPosition, "SPXL");
  assert.equal(result.signals.length, 0);
  assert.equal(result.state.lastSignal, null);
  assert.equal([...pool.ledgerRows.values()].filter((row) => row[12] === "live_worker").length, 0);
  assert.equal(pool.state?.["initialization_status"], "initialized");
  assert.equal(pool.state?.["current_position"], "SPXL");
  assert.ok(pool.statements.some((sql) => sql.includes("FOR UPDATE")));
  assert.ok(pool.statements.includes("COMMIT"));
  assert.equal(pool.statements.some((sql) => sql.includes("INSERT INTO afterburner_notification_outbox")), false);
  assert.equal(pool.statements.some((sql) => /\bpaper_|brokerage|(?:FROM|INTO)\s+orders\b/i.test(sql)), false);
});

test("stale freshness metadata is rejected before the state row can emit or store signals", async () => {
  const pool = new FakeStrategyPool();
  await assert.rejects(
    runAfterburnerV5Cycle(
      pool,
      { ...history([...Array(99).fill(100), 101, 101]), sourceCacheAgeSeconds: 31 },
      () => new Date(FIXED_NOW),
    ),
    /invalid or stale/,
  );
  assert.equal(pool.state, null);
  assert.equal(pool.statements.length, 0);
});

test("an uncaptured cutoff price cannot initialize, advance, or enqueue signals", async () => {
  const pool = new FakeStrategyPool();
  const raw = history([...Array(99).fill(100), 101, 101]);
  await assert.rejects(runAfterburnerV5Cycle(pool, {
    ...raw, source: "Meisner Method recorded closes", priceBasis: "live_quote_cutoff",
    baselineThroughSession: raw.latestCompletedSession, latestPriceSource: "historical_baseline",
    awaitingSnapshotSession: "2026-12-04",
  }, () => new Date(FIXED_NOW)), /has not been recorded/);
  assert.equal(pool.statements.length, 0);
});

test("a later two-close transition persists one SELL signal and the VOO target", async () => {
  const pool = new FakeStrategyPool();
  await runAfterburnerV5Cycle(
    pool,
    history([...Array(99).fill(100), 101, 101]),
    () => new Date(FIXED_NOW),
  );
  const result = await runAfterburnerV5Cycle(
    pool,
    history([...Array(99).fill(100), 101, 101, 90, 90]),
    () => new Date(FIXED_NOW),
  );

  assert.equal(result.state.currentPosition, "VOO");
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0]?.type, "SELL");
  assert.equal(result.signals[0]?.sellAsset, "SPXL");
  assert.equal(result.signals[0]?.buyAsset, "VOO");
  assert.equal(pool.state?.["current_position"], "VOO");
  const savedSignal = JSON.parse(String(pool.state?.["last_signal"]));
  assert.equal(savedSignal["type"], "SELL");
  assert.equal(savedSignal["targetPosition"], "VOO");
  const liveRows = [...pool.ledgerRows.values()].filter((row) => row[12] === "live_worker");
  assert.equal(liveRows.length, 1);
  assert.equal(liveRows[0]?.[1], "SELL");
  assert.equal(liveRows[0]?.[2], "SPXL");
  assert.equal(liveRows[0]?.[3], "VOO");
  assert.equal(liveRows[0]?.[4], result.signals[0]?.confirmationSession
    ? history([...Array(99).fill(100), 101, 101, 90, 90]).candles.at(-2)?.sessionDate
    : null);
  assert.equal(liveRows[0]?.[5], 90);
  assert.equal(liveRows[0]?.[6], 99.92);
  assert.equal(liveRows[0]?.[7], result.signals[0]?.confirmationSession);
  assert.equal(liveRows[0]?.[8], 90);
  assert.equal(liveRows[0]?.[9], 99.82);
  assert.equal(liveRows[0]?.[12], "live_worker");
  assert.equal(liveRows[0]?.[14], new Date(FIXED_NOW).toISOString());
  assert.equal(pool.statements.filter((sql) => sql.includes("INSERT INTO afterburner_notification_outbox")).length, 1);
  await runAfterburnerV5Cycle(
    pool,
    history([...Array(99).fill(100), 101, 101, 90, 90]),
    () => new Date(FIXED_NOW),
  );
  assert.equal([...pool.ledgerRows.values()].filter((row) => row[12] === "live_worker").length, 1);
});

test("one qualifying completed close remains pending and does not enqueue a notification", async () => {
  const pool = new FakeStrategyPool();
  await runAfterburnerV5Cycle(
    pool,
    history([...Array(99).fill(100), 101, 101]),
    () => new Date(FIXED_NOW),
  );
  const result = await runAfterburnerV5Cycle(
    pool,
    history([...Array(99).fill(100), 101, 101, 90]),
    () => new Date(FIXED_NOW),
  );

  assert.equal(result.signals.length, 0);
  assert.equal(result.state.pendingDirection, "below");
  assert.equal(pool.statements.some((sql) => sql.includes("INSERT INTO afterburner_notification_outbox")), false);
});

test("valid recovered history restores availability and emits a transition only once", async () => {
  const pool = new FakeStrategyPool();
  await runAfterburnerV5Cycle(
    pool,
    history([...Array(99).fill(100), 101, 101]),
    () => new Date(FIXED_NOW),
  );
  await markAfterburnerDataUnavailable(pool, () => new Date(FIXED_NOW), false);
  assert.equal(pool.state?.["data_status"], "unavailable");

  const recoveredHistory = history([...Array(99).fill(100), 101, 101, 90, 90]);
  const recovered = await runAfterburnerV5Cycle(
    pool,
    recoveredHistory,
    () => new Date(FIXED_NOW),
  );
  assert.equal(recovered.state.dataStatus, "available");
  assert.equal(recovered.state.currentPosition, "VOO");
  assert.equal(recovered.signals.length, 1);
  assert.equal([...pool.ledgerRows.values()].filter((row) => row[12] === "live_worker").length, 1);

  await runAfterburnerV5Cycle(pool, recoveredHistory, () => new Date(FIXED_NOW));
  assert.equal([...pool.ledgerRows.values()].filter((row) => row[12] === "live_worker").length, 1);
  assert.equal(pool.statements.filter((sql) => sql.includes("INSERT INTO afterburner_notification_outbox")).length, 1);
});

test("PostgreSQL DATE values are restored as calendar days", async () => {
  const state = await readAfterburnerStrategyState({
    query: async () => ({
      rows: [{
        initialization_status: "initialized",
        data_status: "available",
        current_position: "VOO",
        last_processed_session: new Date("2026-12-02T00:00:00.000Z"),
        pending_direction: "above",
        pending_session: new Date("2026-12-01T00:00:00.000Z"),
        latest_completed_session: new Date("2026-12-02T00:00:00.000Z"),
        last_signal: null,
        updated_at: new Date("2026-12-03T15:00:00.000Z"),
      }],
    }),
  });

  assert.equal(state.lastProcessedSession, "2026-12-02");
  assert.equal(state.pendingSession, "2026-12-01");
  assert.equal(state.latestCompletedSession, "2026-12-02");
});

test("manual fallback records an explicit starting position without a signal", async () => {
  const pool = new FakeStrategyPool();
  const state = await manuallyInitializeAfterburnerV5(
    pool,
    "SPXL",
    history(Array.from({ length: 75 }, () => 100)),
    () => new Date(FIXED_NOW),
  );

  assert.equal(state.initializationStatus, "initialized");
  assert.equal(state.dataStatus, "unavailable");
  assert.equal(state.currentPosition, "SPXL");
  assert.equal(state.lastSignal, null);
  assert.equal(pool.state?.["current_position"], "SPXL");
  assert.equal(pool.state?.["last_signal"], null);
});

test("manual initialization cannot replace an already initialized shared position", async () => {
  const pool = new FakeStrategyPool();
  await runAfterburnerV5Cycle(
    pool,
    history([...Array(99).fill(100), 101, 101]),
    () => new Date(FIXED_NOW),
  );
  await assert.rejects(
    manuallyInitializeAfterburnerV5(
      pool,
      "VOO",
      history([...Array(99).fill(100), 101, 101]),
      () => new Date(FIXED_NOW),
    ),
    AfterburnerAlreadyInitializedError,
  );
  assert.equal(pool.state?.["current_position"], "SPXL");
});

test("manual-required state stays unavailable for signals until someone initializes it", async () => {
  const pool = new FakeStrategyPool();
  const first = await runAfterburnerV5Cycle(
    pool,
    history(Array.from({ length: 120 }, () => 100)),
    () => new Date(FIXED_NOW),
  );
  assert.equal(first.state.initializationStatus, "manual_initialization_required");

  const later = await runAfterburnerV5Cycle(
    pool,
    history([...Array(120).fill(100), 101, 101]),
    () => new Date(FIXED_NOW),
  );
  assert.equal(later.state.initializationStatus, "manual_initialization_required");
  assert.equal(later.state.currentPosition, null);
  assert.equal(later.signals.length, 0);
});

test("invalid initial history explicitly requires manual initialization", async () => {
  const pool = new FakeStrategyPool();
  await markAfterburnerDataUnavailable(
    pool,
    () => new Date(FIXED_NOW),
    true,
  );
  assert.equal(pool.state?.["initialization_status"], "manual_initialization_required");
  assert.equal(pool.state?.["data_status"], "unavailable");
  assert.equal(pool.state?.["current_position"], null);

  pool.state = { ...pool.state!, initialization_status: "initialized", current_position: "VOO" };
  await markAfterburnerDataUnavailable(pool, () => new Date(FIXED_NOW), true);
  assert.equal(pool.state?.["initialization_status"], "initialized");
  assert.equal(pool.state?.["current_position"], "VOO");
  assert.equal(pool.state?.["data_status"], "unavailable");
});
