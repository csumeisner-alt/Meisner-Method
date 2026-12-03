import assert from "node:assert/strict";
import test from "node:test";
import {
  checkAfterburnerWorkerHealth,
  createAfterburnerWorkerLivenessMonitor,
  ensureAfterburnerWorkerMonitorSchema,
} from "./afterburnerWorkerMonitor.ts";

test("worker monitor deduplicates an outage and resolves only after health is verified", async () => {
  let healthy = false;
  let opened = 0;
  let resolved = 0;
  const monitor = createAfterburnerWorkerLivenessMonitor({
    checkHealth: async () => healthy,
    openIncident: async () => { opened += 1; },
    resolveIncident: async () => { resolved += 1; },
  });

  assert.equal(await monitor.check(), "waiting");
  assert.equal(await monitor.check(), "outage_opened");
  assert.equal(await monitor.check(), "outage_confirmed");
  assert.equal(opened, 1);
  assert.equal(resolved, 0);

  healthy = true;
  assert.equal(await monitor.check(), "waiting");
  assert.equal(await monitor.check(), "recovered");
  assert.equal(await monitor.check(), "waiting");
  assert.equal(opened, 1);
  assert.equal(resolved, 1);

  healthy = false;
  await monitor.check();
  assert.equal(await monitor.check(), "outage_opened");
  assert.equal(opened, 2, "a new outage after recovery opens a fresh incident");
});

test("worker health requires the existing endpoint to return its expected identity", async () => {
  const response = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    json: async () => body,
  }) as Response;
  assert.equal(await checkAfterburnerWorkerHealth("http://worker/healthz", async () => (
    response(200, { ok: true, service: "alert-worker" })
  )), true);
  assert.equal(await checkAfterburnerWorkerHealth("http://worker/healthz", async () => (
    response(503, { ok: false, service: "alert-worker" })
  )), false);
  assert.equal(await checkAfterburnerWorkerHealth("http://worker/healthz", async () => (
    response(200, { ok: true, service: "another-service" })
  )), false);
});

test("monitor schema migration serializes constraint updates and caches success", async () => {
  const statements: string[] = [];
  const pool = {
    query: async (sql: string) => {
      statements.push(sql);
      return { rows: [] };
    },
    connect: async () => ({
      query: async (sql: string) => {
        statements.push(sql);
        return { rows: [] };
      },
      release: () => {},
    }),
  };

  await ensureAfterburnerWorkerMonitorSchema(pool);
  const firstRunCount = statements.length;
  await ensureAfterburnerWorkerMonitorSchema(pool);

  assert.equal(statements.length, firstRunCount);
  assert.ok(statements.some((sql) => sql.includes("pg_advisory_xact_lock")));
  assert.ok(statements.some((sql) => sql.includes("'worker_unavailable'")));
  assert.equal(statements.at(-1), "COMMIT");
});
