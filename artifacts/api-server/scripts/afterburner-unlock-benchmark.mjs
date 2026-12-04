import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createOperationFastAndFuriousRouter } from "../src/routes/operationFastAndFuriousRoutes.ts";
import { createAfterburnerPinAuthorizer } from "../src/lib/afterburnerPinSecurity.ts";
import { fetchYahooChartPrice } from "../src/lib/marketPrice.ts";

if (!process.env.DATABASE_URL || !process.env.SESSION_SECRET) {
  throw new Error("Set DATABASE_URL and SESSION_SECRET to run the isolated unlock benchmark.");
}

const schema = `afterburner_bench_${randomUUID().replaceAll("-", "")}`;
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
await admin.connect();
await admin.query(`CREATE SCHEMA ${schema}`);
const rateLimitPool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  options: `-c search_path=${schema}`,
  max: 4,
});

function historyFixture() {
  const candles = Array.from({ length: 120 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 0, 1 + index));
    const sessionDate = date.toISOString().slice(0, 10);
    return {
      sessionDate,
      timestamp: date.getTime() / 1000,
      close: 500 + index,
      nextSessionOpenAt: new Date(date.getTime() + 86_400_000).toISOString(),
    };
  });
  return {
    symbol: "VOO",
    source: "benchmark fixture",
    timezone: "America/New_York",
    interval: "1d",
    fetchedAt: new Date().toISOString(),
    sourceResponseAt: new Date().toISOString(),
    sourceCacheAgeSeconds: 0,
    sourceMaxAgeSeconds: 10,
    sourceStaleWhileRevalidateSeconds: 20,
    crossCheckSession: candles.at(-1).sessionDate,
    crossCheckClose: candles.at(-1).close,
    latestCompletedSession: candles.at(-1).sessionDate,
    expectedSessions: candles.map((candle) => candle.sessionDate),
    candles,
  };
}

const stateFixture = {
  strategyId: "V5",
  initializationStatus: "uninitialized",
  dataStatus: "unavailable",
  currentPosition: null,
  lastProcessedSession: null,
  pendingDirection: null,
  pendingSession: null,
  latestCompletedSession: null,
  lastSignal: null,
  updatedAt: new Date().toISOString(),
};

const logs = [];
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.log = { info: (record) => logs.push(record) };
  next();
});
app.use(createOperationFastAndFuriousRouter(
  fetchYahooChartPrice,
  () => "7412",
  Date.now,
  async () => stateFixture,
  undefined,
  async () => historyFixture(),
  async () => [],
  async () => ({ signalsEnabled: false, healthEnabled: false }),
  async (_installationId, preferences) => preferences,
  async () => ({ items: [], hasMore: false }),
  createAfterburnerPinAuthorizer(rateLimitPool),
));

const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const { port } = server.address();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function percentile(values, p) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return Number(ordered[Math.ceil(p * ordered.length) - 1].toFixed(2));
}

function summarize(values) {
  return {
    p50Ms: percentile(values, 0.5),
    p95Ms: percentile(values, 0.95),
    maxMs: Number(Math.max(...values).toFixed(2)),
  };
}

const reports = [];
try {
  await rateLimitPool.query(`CREATE TABLE afterburner_pin_rate_limits (
    bucket_key text PRIMARY KEY,
    failures integer NOT NULL CHECK (failures >= 0),
    window_started_at timestamptz NOT NULL,
    locked_until timestamptz
  )`);

  // Warm the public market-data path outside the sample window.
  await Promise.all(["VOO", "SPXL"].map(fetchYahooChartPrice));
  for (const scenario of [
    { name: "normal_shaped", oneWayDelayMs: 25 },
    { name: "slow_shaped", oneWayDelayMs: 150 },
  ]) {
    const samples = [];
    for (let index = 0; index < 25; index += 1) {
      const requestId = randomUUID();
      const startedAt = performance.now();
      const validationStartedAt = performance.now();
      const validLocalShape = "7412".length === 4 && /^\d{4}$/.test("7412");
      const validationMs = performance.now() - validationStartedAt;
      assert.equal(validLocalShape, true);

      await sleep(scenario.oneWayDelayMs);
      const response = await fetch(`http://127.0.0.1:${port}/operation-fast-and-furious/dashboard`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-operation-client-id": `bench-install-${randomUUID()}`,
          "x-afterburner-request-id": requestId,
        },
        body: JSON.stringify({ pin: "7412" }),
      });
      const body = await response.json();
      await sleep(scenario.oneWayDelayMs);
      const elapsedMs = performance.now() - startedAt;
      assert.equal(response.status, 200);
      assert.equal(body.quotes.length, 2);
      const log = logs.findLast((entry) => entry.requestId === requestId);
      assert.ok(log, "the server timing record should match the opaque request ID");
      samples.push({
        validationMs,
        clientRequestMs: elapsedMs,
        server: log.timings,
      });
    }

    const valuesFor = (getter) => samples
      .map(getter)
      .filter((value) => typeof value === "number" && Number.isFinite(value));
    const metricNames = [
      "clientValidation",
      "clientRequest",
      "networkApiResidual",
      "serverTotal",
      "authorization",
      "rateLimitDatabase",
      "dbPoolConnection",
      "dbTransactionBegin",
      "dbAdvisoryLock",
      "dbBucketRead",
      "dbCommit",
      "marketQuoteFetch",
      "validatedHistory",
      "strategyState",
      "signalHistory",
      "notificationPreferences",
      "serverResponseWrite",
    ];
    const getters = {
      clientValidation: (sample) => sample.validationMs,
      clientRequest: (sample) => sample.clientRequestMs,
      networkApiResidual: (sample) => sample.clientRequestMs - sample.server.serverTotalMs,
      serverTotal: (sample) => sample.server.serverTotalMs,
      authorization: (sample) => sample.server.authorizationMs,
      rateLimitDatabase: (sample) => sample.server.rateLimitDatabase?.totalMs,
      dbPoolConnection: (sample) => sample.server.rateLimitDatabase?.connectionMs,
      dbTransactionBegin: (sample) => sample.server.rateLimitDatabase?.transactionMs,
      dbAdvisoryLock: (sample) => sample.server.rateLimitDatabase?.advisoryLockMs,
      dbBucketRead: (sample) => sample.server.rateLimitDatabase?.readBucketsMs,
      dbCommit: (sample) => sample.server.rateLimitDatabase?.commitMs,
      marketQuoteFetch: (sample) => sample.server.marketQuoteFetchMs,
      validatedHistory: (sample) => sample.server.validatedHistoryMs,
      strategyState: (sample) => sample.server.strategyStateMs,
      signalHistory: (sample) => sample.server.signalHistoryMs,
      notificationPreferences: (sample) => sample.server.notificationPreferencesMs,
      serverResponseWrite: (sample) => sample.server.responseWriteToFinishMs,
    };
    reports.push({
      scenario: scenario.name,
      oneWayDelayMs: scenario.oneWayDelayMs,
      sampleCount: samples.length,
      timings: Object.fromEntries(metricNames.map((name) => [
        name,
        summarize(valuesFor(getters[name])),
      ])),
    });
  }
  process.stdout.write(`${JSON.stringify({
    sampleModel: "25 sequential dashboard requests per scenario; real isolated PostgreSQL authorization; public Yahoo quotes; synthetic validated-history/strategy/ledger/preferences fixtures",
    reports,
  }, null, 2)}\n`);
} finally {
  await new Promise((resolve) => server.close(resolve));
  await rateLimitPool.end();
  await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin.end();
}
