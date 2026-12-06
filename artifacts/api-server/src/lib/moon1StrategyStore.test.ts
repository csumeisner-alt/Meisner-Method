import assert from "node:assert/strict";
import test from "node:test";
import { runMoon1StrategyCycle } from "./moon1StrategyStore.ts";

function dates(count: number): string[] {
  const values: string[] = [];
  const current = new Date("2020-01-01T12:00:00.000Z");
  while (values.length < count) {
    if (current.getUTCDay() !== 0 && current.getUTCDay() !== 6) {
      values.push(current.toISOString().slice(0, 10));
    }
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return values;
}

function sessionOpenAt(date: string): string {
  for (let hour = 12; hour <= 16; hour += 1) {
    const value = `${date}T${String(hour).padStart(2, "0")}:30:00.000Z`;
    const time = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(value));
    if (
      time.find((part) => part.type === "hour")?.value === "09"
      && time.find((part) => part.type === "minute")?.value === "30"
    ) return value;
  }
  throw new Error(`Could not locate a 9:30 a.m. session open for ${date}.`);
}

function history(vooCloses: number[]) {
  const sessionDates = dates(vooCloses.length);
  const candles = (closes: number[]) => closes.map((close, index) => {
    const open = 100;
    const nextDate = sessionDates[index + 1] ?? dates(sessionDates.length + 1).at(-1)!;
    return {
      sessionDate: sessionDates[index]!,
      timestamp: Math.floor(Date.parse(`${sessionDates[index]}T00:00:00Z`) / 1_000),
      open,
      high: Math.max(open, close),
      low: Math.min(open, close),
      close,
      nextSessionOpenAt: sessionOpenAt(nextDate),
    };
  });
  return {
    sourceResponseAt: new Date().toISOString(),
    sourceCacheAgeSeconds: 0,
    sourceMaxAgeSeconds: 30,
    sourceStaleWhileRevalidateSeconds: 0,
    latestCompletedSession: sessionDates.at(-1),
    expectedSessions: sessionDates,
    vooCandles: candles(vooCloses),
    spxlCandles: candles(vooCloses.map(() => 100)),
  };
}

function createTransactionalPool() {
  let state: Record<string, unknown> | null = null;
  let nextSignalId = 1;
  const signalRows = new Map<string, Record<string, unknown>>();
  const notificationQueries: Array<{ sql: string; values: unknown[] }> = [];
  const tradeQueries: Array<{ sql: string; values: unknown[] }> = [];
  const query = async (sql: string, values: unknown[] = []) => {
    if (sql.includes("INSERT INTO moon1_strategy_state")) {
      state ??= {
        current_position: "VOO",
        data_status: "unavailable",
        last_processed_session: null,
        latest_completed_session: null,
        pending_signal: null,
        model_value: null,
        total_return_percent: null,
        maximum_drawdown_percent: null,
        last_error: null,
        updated_at: new Date().toISOString(),
      };
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("SELECT current_position") && sql.includes("moon1_strategy_state")) {
      return { rows: state ? [{ ...state }] : [], rowCount: state ? 1 : 0 };
    }
    if (sql.includes("INSERT INTO moon1_signal_history")) {
      const confirmationSession = String(values[6]);
      const previous = signalRows.get(confirmationSession);
      const row = previous ?? { signal_id: nextSignalId++, source: values[14] };
      signalRows.set(confirmationSession, row);
      return { rows: [{ signal_id: row["signal_id"] }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO moon1_trade_history")) {
      tradeQueries.push({ sql, values });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("UPDATE moon1_strategy_state")) {
      state = {
        current_position: values[1],
        data_status: "available",
        last_processed_session: values[2],
        latest_completed_session: values[3],
        pending_signal: values[4],
        model_value: values[5],
        total_return_percent: values[6],
        maximum_drawdown_percent: values[7],
        last_error: null,
        updated_at: values[8],
      };
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO moon1_notification_outbox")) {
      notificationQueries.push({ sql, values });
      return { rows: [], rowCount: 1 };
    }
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: null };
    throw new Error(`Unexpected SQL in MOON 1 store test: ${sql.slice(0, 80)}`);
  };
  return {
    pool: {
      query,
      connect: async () => ({ query, release() {} }),
    },
    signalRows,
    notificationQueries,
    tradeQueries,
  };
}

test("MOON 1 backfills historical signals silently, then persists live recommendations once", async () => {
  const fake = createTransactionalPool();
  const baseline = Array.from({ length: 100 }, () => 100);
  baseline.push(120, 120);
  const now = () => new Date();

  const replay = await runMoon1StrategyCycle(fake.pool, history(baseline), now);
  assert.equal(replay.state.currentPosition, "VOO");
  assert.equal(replay.liveSignals.length, 0);
  assert.equal(fake.signalRows.size, 1);
  assert.equal(fake.signalRows.values().next().value?.source, "historical_replay");
  assert.equal(fake.notificationQueries.length, 0);

  const nextSessions = [...baseline, 80, 80];
  const live = await runMoon1StrategyCycle(fake.pool, history(nextSessions), now);
  assert.equal(live.liveSignals.length, 1);
  assert.equal(live.liveSignals[0]?.type, "SELL");
  assert.equal(fake.signalRows.size, 2);
  assert.equal(fake.notificationQueries.length, 1);
  assert.match(fake.notificationQueries[0]!.sql, /signal\.source = 'live_worker'/);
  assert.deepEqual(fake.notificationQueries[0]!.values[0], [live.liveSignals[0]?.confirmationSession]);
  assert.equal(fake.tradeQueries.length, 1);

  const duplicateCycle = await runMoon1StrategyCycle(fake.pool, history(nextSessions), now);
  assert.equal(duplicateCycle.liveSignals.length, 0);
  assert.equal(fake.signalRows.size, 2);
  assert.equal(fake.notificationQueries.length, 1);
  assert.equal(fake.tradeQueries.length, 2);
});
