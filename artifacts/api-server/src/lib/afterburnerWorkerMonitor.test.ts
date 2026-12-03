import assert from "node:assert/strict";
import test from "node:test";
import {
  checkAfterburnerWorkerHealth,
  createAfterburnerWorkerLivenessMonitor,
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
    response(200, { ok: true, service: "alert-worker", lastCycleCompletedAt: Date.now() })
  )), true);
  assert.equal(await checkAfterburnerWorkerHealth("http://worker/healthz", async () => (
    response(503, { ok: false, service: "alert-worker" })
  )), false);
  assert.equal(await checkAfterburnerWorkerHealth("http://worker/healthz", async () => (
    response(200, { ok: true, service: "another-service" })
  )), false);
  assert.equal(await checkAfterburnerWorkerHealth("http://worker/healthz", async () => (
    response(200, { ok: true, service: "alert-worker", lastCycleCompletedAt: null })
  )), null, "process startup is neither outage nor verified recovery");
});

test("startup grace neither opens a false outage nor closes an existing incident", async () => {
  let health: boolean | null = null;
  let opened = 0;
  let resolved = 0;
  const monitor = createAfterburnerWorkerLivenessMonitor({
    checkHealth: async () => health,
    openIncident: async () => { opened += 1; },
    resolveIncident: async () => { resolved += 1; },
  });
  await monitor.check();
  await monitor.check();
  assert.equal(opened, 0);
  assert.equal(resolved, 0);
  health = false;
  await monitor.check();
  await monitor.check();
  assert.equal(opened, 1);
  health = null;
  await monitor.check();
  await monitor.check();
  assert.equal(resolved, 0);
  health = true;
  await monitor.check();
  assert.equal(resolved, 0);
  await monitor.check();
  assert.equal(resolved, 1);
});

test("worker restart is requested even when incident database writes fail", async () => {
  let restarts = 0;
  const monitor = createAfterburnerWorkerLivenessMonitor({
    checkHealth: async () => false,
    openIncident: async () => { throw new Error("database unavailable"); },
    resolveIncident: async () => {},
    onConfirmedFailure: async () => { restarts += 1; },
  });
  await monitor.check();
  await assert.rejects(monitor.check());
  await assert.rejects(monitor.check());
  assert.equal(restarts, 2);
});
