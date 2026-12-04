import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { randomUUID } from "node:crypto";
import {
  advancePinBuckets, createAfterburnerPinAuthorizer, GLOBAL_FAILURE_LIMIT,
  pinMatches, PIN_WINDOW_MS, resolvePinNetwork, type PinAuthorizationTimings,
} from "./afterburnerPinSecurity.ts";

test("network identity trusts only explicitly configured proxies and groups IPv6 privacy addresses", () => {
  const req = (peer: string, forwarded?: string) => ({
    socket: { remoteAddress: peer }, get: () => forwarded,
  });
  assert.equal(resolvePinNetwork(req("::ffff:192.0.2.1", "198.51.100.1"), ""), "192.0.2.1");
  assert.equal(resolvePinNetwork(req("10.0.0.2", "203.0.113.99, 198.51.100.4"), "10.0.0.0/8"), "198.51.100.4");
  assert.equal(resolvePinNetwork(req("10.0.0.2", "203.0.113.99, 10.0.0.1"), "10.0.0.0/8"), "203.0.113.99");
  assert.equal(resolvePinNetwork(req("2001:db8:abcd:1::1234"), ""), "2001:db8:abcd:1::/64");
  assert.equal(resolvePinNetwork(req("2001:0db8:abcd:0001:1111:2222:3333:4444"), ""), "2001:db8:abcd:1::/64");
  assert.throws(() => resolvePinNetwork(req("10.0.0.2", "not-an-ip"), "10.0.0.0/8"));
  assert.throws(() => resolvePinNetwork(req("10.0.0.2"), "invalid"));
});

test("PIN comparison validates type/format without exposing PIN material", () => {
  assert.equal(pinMatches("1234", "1234"), true);
  assert.equal(pinMatches("9999", "1234"), false);
  for (const candidate of [null, 1234, "1", "12345", "abcd"]) {
    assert.equal(pinMatches(candidate, "1234"), false);
  }
});

test("global budget bounds rotating networks and success does not erase failures", () => {
  const earlierFailures = { failures: 3, windowStartedAt: 1000, lockedUntil: 0 };
  assert.equal(advancePinBuckets([earlierFailures], 1001, () => true).buckets[0]!.failures, 3);
  let global = { failures: 0, windowStartedAt: 1000, lockedUntil: 0 };
  for (let attempt = 0; attempt < GLOBAL_FAILURE_LIMIT; attempt += 1) {
    const result = advancePinBuckets([global, { failures: 0, windowStartedAt: 1000, lockedUntil: 0 }], 1000, () => false);
    global = result.buckets[0]!;
    assert.equal(result.decision.status, "invalid");
  }
  let compared = false;
  assert.equal(advancePinBuckets([global], 1001, () => { compared = true; return true; }).decision.status, "limited");
  assert.equal(compared, false);
  assert.equal(advancePinBuckets([global], 1001 + PIN_WINDOW_MS, () => true).decision.status, "allowed");
});

test("PostgreSQL PIN decisions survive new instances, serialize concurrent failures, and fail closed", {
  skip: !process.env.DATABASE_URL && "DATABASE_URL is not configured",
}, async () => {
  const schema = `test_pin_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}`, max: 12 });
  const otherInstancePool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}`, max: 12 });
  const secret = () => "test-only-secret-not-used-in-production";
  let poolEnded = false;
  try {
    await pool.query(`CREATE TABLE afterburner_pin_rate_limits (
      bucket_key text PRIMARY KEY, failures integer NOT NULL CHECK(failures>=0),
      window_started_at timestamptz NOT NULL, locked_until timestamptz)`);
    const authorize = createAfterburnerPinAuthorizer(pool, secret);
    const otherInstance = createAfterburnerPinAuthorizer(otherInstancePool, secret);
    const attempts = await Promise.all(Array.from({ length: 20 }, (_, index) => (
      (index % 2 ? authorize : otherInstance)("192.0.2.1", () => false)
    )));
    assert.equal(attempts.filter((result) => result.status === "invalid").length, 5);
    assert.equal(attempts.filter((result) => result.status === "limited").length, 15);
    assert.equal((await authorize("192.0.2.2", () => true)).status, "allowed", "another real network remains accessible");
    await pool.end();
    poolEnded = true;
    const restartedPool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}` });
    try {
      const restarted = createAfterburnerPinAuthorizer(restartedPool, secret);
      assert.equal((await restarted("192.0.2.1", () => true)).status, "limited", "restart cannot clear lockout");
      const rows = await restartedPool.query("SELECT bucket_key FROM afterburner_pin_rate_limits");
      assert.ok(rows.rows.every((row) => !row.bucket_key.includes("192.0.2") && !row.bucket_key.includes("1234")));
      await restartedPool.query("UPDATE afterburner_pin_rate_limits SET window_started_at=NOW()-INTERVAL '31 minutes', locked_until=NOW()-INTERVAL '1 minute'");
      let observedTimings: PinAuthorizationTimings | undefined;
      assert.equal((await restarted("192.0.2.1", () => true, (timings) => {
        observedTimings = timings;
      })).status, "allowed");
      assert.ok(observedTimings);
      for (const stage of [
        "connectionMs", "transactionMs", "advisoryLockMs", "readBucketsMs", "commitMs", "totalMs",
      ] as const) {
        assert.ok(Number.isFinite(observedTimings[stage]), `${stage} should be measured`);
      }
      // Drop only the isolated test table to simulate an unapplied schema.
      await restartedPool.query("DROP TABLE afterburner_pin_rate_limits");
      await assert.rejects(restarted("192.0.2.1", () => true));
    } finally {
      await restartedPool.end();
    }
  } finally {
    if (!poolEnded) await pool.end();
    await otherInstancePool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});
