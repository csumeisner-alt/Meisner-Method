import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import {
  AFTERBURNER_HEALTH_ALERT_DELAY_MS,
  enqueueAfterburnerSignalNotifications,
  PostgresAfterburnerOutboxRepository,
  recordAfterburnerHealthIssue,
  resolveAfterburnerHealthIssue,
  saveAfterburnerNotificationPreferences,
} from "./afterburnerNotificationStore.ts";
import type { AfterburnerSignalLedgerInsert } from "./afterburnerSignalLedger.ts";

test("PostgreSQL outbox deduplicates, recovers claims, retries rejected pushes, and isolates health incidents", {
  skip: !process.env.DATABASE_URL && "DATABASE_URL is not configured",
}, async () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    // Session-local empty tables: no real preferences, devices, or signals can
    // be read, modified, or notified by this integration test.
    for (const table of [
      "afterburner_signal_history",
      "afterburner_notification_preferences",
      "afterburner_notification_health",
      "afterburner_notification_outbox",
      "push_devices",
    ]) {
      await client.query(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING ALL)`);
    }
    const db = {
      query: (sql: string, values?: any[]) => client.query(sql, values),
      connect: async () => ({
        query: (sql: string, values?: any[]) => client.query(sql, values),
        release: () => {},
      }),
    };
    for (const id of ["device-signals", "device-missing", "device-disabled", "device-health"]) {
      await saveAfterburnerNotificationPreferences(db, id, {
        signalsEnabled: id !== "device-health",
        healthEnabled: id === "device-health",
      });
      if (id !== "device-missing") {
        await client.query(
          `INSERT INTO push_devices (installation_id,expo_push_token,enabled)
           VALUES ($1,$2,$3)`,
          [id, `ExpoPushToken[${id}-integration-fixture]`, id !== "device-disabled"],
        );
      }
    }
    const signal: AfterburnerSignalLedgerInsert = {
      type: "SELL", previousPosition: "SPXL", newPosition: "VOO",
      firstQualifyingSession: "2026-11-30", firstQualifyingClose: 590,
      firstQualifyingSma100: 600, confirmationSession: "2026-12-01",
      closePrice: 589, sma100: 599, executionSession: "2026-12-02",
      executionAt: "2026-12-02T14:30:00Z", source: "live_worker",
      createdAt: "2026-12-01T22:00:00Z",
    };
    await client.query(
      `INSERT INTO afterburner_signal_history
         (signal_id,strategy_id,signal_type,previous_position,new_position,
          first_qualifying_session,first_qualifying_close,first_qualifying_sma100,
          confirmation_session,close_price,sma100,execution_session,execution_at,source)
       VALUES (101,'V5','SELL','SPXL','VOO','2026-11-30',590,600,
               '2026-12-01',589,599,'2026-12-02','2026-12-02T14:30:00Z','live_worker')`,
    );
    await enqueueAfterburnerSignalNotifications(db, 101, signal);
    await enqueueAfterburnerSignalNotifications(db, 101, signal);
    assert.equal((await client.query("SELECT count(*) FROM afterburner_notification_outbox")).rows[0].count, "3");

    const firstRepository = new PostgresAfterburnerOutboxRepository(db);
    const secondRepository = new PostgresAfterburnerOutboxRepository(db);
    await firstRepository.suppressDisabledPreferences();
    const [firstClaims, competingClaims] = await Promise.all([
      firstRepository.claimDue(100), secondRepository.claimDue(100),
    ]);
    assert.equal(firstClaims.length + competingClaims.length, 1);
    const claim = [...firstClaims, ...competingClaims][0]!;
    assert.equal(claim.installationId, "device-signals");
    assert.equal(await firstRepository.markDeliveryStarted(claim.notificationId, "wrong-owner"), false);
    assert.equal(await firstRepository.markDeliveryStarted(claim.notificationId, claim.claimToken), true);
    await firstRepository.completeAttempt(claim.notificationId, claim.claimToken, {
      kind: "retryable", reason: "Explicit provider rejection",
    }, new Date(0));
    const [retry] = await secondRepository.claimDue(100);
    assert.ok(retry);
    assert.notEqual(retry.claimToken, claim.claimToken);
    assert.equal(await firstRepository.markDeliveryStarted(claim.notificationId, claim.claimToken), false);
    await secondRepository.markDeliveryStarted(retry.notificationId, retry.claimToken);
    await secondRepository.completeAttempt(retry.notificationId, retry.claimToken, {
      kind: "accepted", ticketId: "integration-ticket",
    }, new Date(0));
    assert.equal((await firstRepository.claimDue(100)).length, 0);
    await client.query("UPDATE afterburner_notification_outbox SET next_receipt_check_at=NOW() WHERE status='accepted'");
    assert.equal((await firstRepository.dueReceipts(100)).length, 1);
    await firstRepository.applyReceipt(retry.notificationId, "integration-ticket", {
      kind: "retryable", reason: "Provider confirmed delivery was rejected.",
    }, new Date(0));
    const [receiptRetry] = await firstRepository.claimDue(100);
    assert.ok(receiptRetry);
    await firstRepository.markDeliveryStarted(receiptRetry.notificationId, receiptRetry.claimToken);
    await firstRepository.completeAttempt(receiptRetry.notificationId, receiptRetry.claimToken, {
      kind: "accepted", ticketId: "integration-ticket-retry",
    }, new Date(0));
    await firstRepository.applyReceipt(retry.notificationId, "integration-ticket-retry", {
      kind: "delivered",
    }, new Date());
    assert.equal((await firstRepository.dueReceipts(100)).length, 0);

    const firstIncident = await recordAfterburnerHealthIssue(db, "stale_data");
    assert.equal(firstIncident.opened, true);
    assert.equal((await recordAfterburnerHealthIssue(db, "stale_data")).opened, false);
    await resolveAfterburnerHealthIssue(db, "stale_data");
    const reopened = await recordAfterburnerHealthIssue(db, "stale_data");
    assert.equal(reopened.opened, true);
    assert.notEqual(reopened.incidentId, firstIncident.incidentId);
    assert.equal((await client.query("SELECT count(*) FROM afterburner_notification_outbox WHERE category='health'")).rows[0].count, "2");
    assert.equal(await firstRepository.suppressDisabledPreferences(), 1,
      "An unsent alert for the resolved incident must not be delivered after recovery");
    const workerIncident = await recordAfterburnerHealthIssue(db, "worker_unavailable");
    assert.equal(workerIncident.opened, true);
    const workerAlert = (await client.query(
      "SELECT event_type, next_attempt_at, NOW() AS now FROM afterburner_notification_outbox WHERE incident_id=$1",
      [workerIncident.incidentId],
    )).rows[0];
    assert.equal(workerAlert.event_type, "worker_unavailable");
    const scheduledDelayMs = new Date(workerAlert.next_attempt_at).getTime() - new Date(workerAlert.now).getTime();
    assert.ok(
      scheduledDelayMs >= AFTERBURNER_HEALTH_ALERT_DELAY_MS - 1_000
        && scheduledDelayMs <= AFTERBURNER_HEALTH_ALERT_DELAY_MS + 1_000,
      `health alert should wait five minutes; was scheduled in ${scheduledDelayMs}ms`,
    );
    assert.equal(
      (await firstRepository.claimDue(100)).some((row) => row.notificationId === `health:${workerIncident.incidentId}:device-health`),
      false,
      "health alert must not be claimable during the grace period",
    );

    await client.query(
      "INSERT INTO push_devices (installation_id,expo_push_token) VALUES ('device-missing','ExpoPushToken[registered-later-fixture]')",
    );
    const missingClaim = (await firstRepository.claimDue(100)).find((row) => row.installationId === "device-missing");
    assert.ok(missingClaim);
    await client.query(
      "UPDATE afterburner_notification_outbox SET claimed_at=NOW()-INTERVAL '11 minutes' WHERE notification_id=$1",
      [missingClaim.notificationId],
    );
    await secondRepository.releaseAbandonedClaims();
    const recoveredClaim = (await secondRepository.claimDue(100)).find((row) => row.notificationId === missingClaim.notificationId);
    assert.ok(recoveredClaim, "Claim abandoned before dispatch is safe to retry");
    await secondRepository.markDeliveryStarted(recoveredClaim.notificationId, recoveredClaim.claimToken);
    await client.query(
      "UPDATE afterburner_notification_outbox SET delivery_started_at=NOW()-INTERVAL '11 minutes' WHERE notification_id=$1",
      [recoveredClaim.notificationId],
    );
    await firstRepository.releaseAbandonedClaims();
    assert.equal((await client.query(
      "SELECT status FROM afterburner_notification_outbox WHERE notification_id=$1",
      [recoveredClaim.notificationId],
    )).rows[0].status, "uncertain");
    assert.equal((await firstRepository.claimDue(100)).length, 0);
  } finally {
    await client.end();
  }
});
