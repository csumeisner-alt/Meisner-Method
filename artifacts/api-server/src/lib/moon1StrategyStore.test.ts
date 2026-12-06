import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { runMoon1StrategyCycle } from "./moon1StrategyStore.ts";
import {
  PostgresMoon1OutboxRepository,
  recordMoon1HealthIssue,
  resolveMoon1HealthIssue,
  saveMoon1NotificationPreferences,
} from "./moon1NotificationStore.ts";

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
  const persistedTrades = JSON.parse(String(fake.tradeQueries[0]!.values[0]));
  assert.equal(persistedTrades.length, 1);
  assert.equal(persistedTrades[0].confirmation_session, fake.signalRows.keys().next().value);
  assert.ok(persistedTrades[0].execution_price > 0);
  assert.ok(persistedTrades[0].model_value_after_execution > 0);

  const duplicateCycle = await runMoon1StrategyCycle(fake.pool, history(nextSessions), now);
  assert.equal(duplicateCycle.liveSignals.length, 0);
  assert.equal(fake.signalRows.size, 2);
  assert.equal(fake.notificationQueries.length, 1);
  assert.equal(fake.tradeQueries.length, 2);
});

test("PostgreSQL preserves MOON 1 fills and deduplicates live alerts without sending replay notifications", async () => {
  // Temporary tables inherit the real development schema and disappear when
  // this isolated connection closes. They never read or overwrite user rows.
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    for (const name of [
      "moon1_strategy_state",
      "moon1_signal_history",
      "moon1_trade_history",
      "moon1_notification_preferences",
      "moon1_notification_health",
      "moon1_notification_outbox",
    ]) {
      await client.query(`CREATE TEMP TABLE ${name} (LIKE public.${name} INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)`);
    }
    for (const [table, key] of [["moon1_signal_history", "signal_id"], ["moon1_trade_history", "trade_id"]]) {
      await client.query(`ALTER TABLE ${table} ALTER COLUMN ${key} DROP DEFAULT, ALTER COLUMN ${key} ADD GENERATED BY DEFAULT AS IDENTITY`);
    }
    await client.query(`CREATE TEMP TABLE push_devices (
      installation_id text PRIMARY KEY, enabled boolean NOT NULL,
      expo_push_token text, platform text, updated_at timestamptz DEFAULT now()
    )`);
    const pool = {
      query: (sql: string, values?: any[]) => client.query(sql, values),
      connect: async () => ({
        query: (sql: string, values?: any[]) => client.query(sql, values),
        release() {},
      }),
    };
    const installationId = "moon1-isolated-test";
    await client.query(
      "INSERT INTO push_devices (installation_id, enabled, expo_push_token, platform) VALUES ($1, TRUE, $2, 'android')",
      [installationId, "ExponentPushToken[not-a-real-token]"],
    );
    await saveMoon1NotificationPreferences(pool, installationId, { signalsEnabled: true, healthEnabled: true });
    const baseline = [...Array<number>(100).fill(100), 120, 120];
    const now = () => new Date();
    await runMoon1StrategyCycle(pool, history(baseline), now);
    assert.equal((await client.query("SELECT COUNT(*)::int AS count FROM moon1_notification_outbox")).rows[0].count, 0);

    const liveHistory = history([...baseline, 80, 80]);
    await runMoon1StrategyCycle(pool, liveHistory, now);
    await runMoon1StrategyCycle(pool, liveHistory, now);
    const signals = (await client.query("SELECT signal_type, source FROM moon1_signal_history ORDER BY confirmation_session")).rows;
    assert.deepEqual(signals, [
      { signal_type: "BUY", source: "historical_replay" },
      { signal_type: "SELL", source: "live_worker" },
    ]);
    const fills = (await client.query("SELECT execution_price, model_value_after_execution FROM moon1_trade_history")).rows;
    assert.equal(fills.length, 1);
    assert.equal(fills[0].execution_price, 100);
    assert.ok(fills[0].model_value_after_execution > 0);
    const alerts = (await client.query("SELECT category, event_type, title FROM moon1_notification_outbox")).rows;
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].event_type, "SELL");
    assert.match(alerts[0].title, /^MOON 1/);
    const repository = new PostgresMoon1OutboxRepository(pool);
    const claimed = await repository.claimDue(10);
    assert.equal(claimed.length, 1);
    assert.equal((await repository.claimDue(10)).length, 0);
    assert.equal(await repository.markDeliveryStarted(claimed[0]!.notificationId, claimed[0]!.claimToken), true);
    await repository.completeAttempt(claimed[0]!.notificationId, claimed[0]!.claimToken, { kind: "accepted", ticketId: "test-ticket" }, now());
    assert.equal((await repository.claimDue(10)).length, 0);

    const incident = await recordMoon1HealthIssue(pool, "stale_data", now);
    assert.equal(incident.opened, true);
    const health = (await client.query("SELECT next_attempt_at - created_at AS delay FROM moon1_notification_outbox WHERE category = 'health'")).rows;
    assert.equal(health.length, 1);
    assert.ok(health[0].delay.minutes >= 4);
    assert.equal((await repository.claimDue(10)).length, 0);
    await resolveMoon1HealthIssue(pool, "stale_data", now);
    assert.equal(await repository.suppressDisabledPreferences(), 1);
  } finally {
    await client.end();
  }
});
