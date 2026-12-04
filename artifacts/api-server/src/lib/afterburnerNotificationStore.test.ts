import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyAfterburnerPushReceipt,
  classifyAfterburnerPushTicket,
  enqueueAfterburnerSignalNotifications,
  readActiveAfterburnerHealthIssueOpenedAt,
  readAfterburnerNotificationDeliveryStatus,
  AFTERBURNER_HEALTH_ALERT_DELAY_MS,
  recordAfterburnerHealthIssue,
  resolveAfterburnerHealthIssue,
  runAfterburnerNotificationDeliveryCycle,
  type AfterburnerNotificationDelivery,
  type AfterburnerOutboxRepository,
  type AfterburnerPushOutcome,
  type AfterburnerReceiptOutcome,
} from "./afterburnerNotificationStore.ts";
import type { AfterburnerSignalLedgerInsert } from "./afterburnerSignalLedger.ts";

test("active health issue timestamp is available to the dashboard", async () => {
  let sql = "";
  const openedAt = new Date("2026-12-03T16:00:00.000Z");
  const result = await readActiveAfterburnerHealthIssueOpenedAt({
    query: async (statement) => {
      sql = statement;
      return { rows: [{ opened_at: openedAt }] };
    },
  });
  assert.match(sql, /MIN\(opened_at\)/);
  assert.match(sql, /active = TRUE/);
  assert.equal(result, openedAt.toISOString());
});

test("delivery status reads only failed and uncertain rows for one installation", async () => {
  let sql = "";
  let values: any[] = [];
  const records = Array.from({ length: 101 }, (_, index) => ({
    status: index === 0 ? "failed" : "uncertain",
    category: index % 2 === 0 ? "signal" : "health",
    event_type: index % 2 === 0 ? "BUY" : "worker_unavailable",
    title: "AFTERBURNER",
    body: "Alert details",
    attempt_count: 1,
    last_error: "provider did not confirm",
    created_at: new Date("2026-12-03T15:00:00.000Z"),
    updated_at: new Date("2026-12-03T15:01:00.000Z"),
    attempted_push_token: "must not be selected",
  }));
  const result = await readAfterburnerNotificationDeliveryStatus({
    query: async (statement, parameters = []) => {
      sql = statement;
      values = parameters;
      return { rows: records };
    },
  }, "current-installation-id");

  assert.match(sql, /WHERE installation_id = \$1/);
  assert.match(sql, /status IN \('uncertain', 'failed'\)/);
  assert.doesNotMatch(sql, /(^|\s)UPDATE\b|attempted_push_token|expo_push_token/i);
  assert.deepEqual(values, ["current-installation-id"]);
  assert.equal(result.items.length, 100);
  assert.equal(result.hasMore, true);
  assert.equal(result.items[0]?.status, "failed");
  assert.equal(result.items[0]?.createdAt, "2026-12-03T15:00:00.000Z");
  assert.equal("attemptedPushToken" in result.items[0]!, false);
});

const signal = (source: "live_worker" | "reconstructed_audit"): AfterburnerSignalLedgerInsert => ({
  type: "BUY",
  previousPosition: "VOO",
  newPosition: "SPXL",
  firstQualifyingSession: "2026-12-01",
  firstQualifyingClose: 610,
  firstQualifyingSma100: 609,
  confirmationSession: "2026-12-02",
  closePrice: 612,
  sma100: 609.5,
  executionSession: "2026-12-03",
  executionAt: "2026-12-03T14:30:00.000Z",
  source,
  createdAt: "2026-12-03T14:31:00.000Z",
});

class FakeHealthPool {
  state = new Map<string, { incidentId: string; active: boolean }>();
  enqueued = 0;
  healthAlerts: Array<{ incidentId: string; eventType: string; nextAttemptAt: string }> = [];
  private id = 0;

  async connect() {
    return {
      query: async (sql: string, values: any[] = []) => {
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
        if (sql.includes("INSERT INTO afterburner_notification_health")) {
          const type = String(values[0]);
          if (this.state.get(type)?.active) return { rows: [] };
          const next = { incidentId: String(values[1]), active: true };
          this.state.set(type, next);
          return { rows: [{ incident_id: next.incidentId }] };
        }
        if (sql.includes("INSERT INTO afterburner_notification_outbox")) {
          this.enqueued += 1;
          this.healthAlerts.push({
            incidentId: String(values[0]),
            eventType: String(values[1]),
            nextAttemptAt: String(values[4]),
          });
          return { rows: [] };
        }
        if (sql.includes("UPDATE afterburner_notification_health")) {
          const entry = this.state.get(String(values[0]));
          if (entry?.active) entry.active = false;
          return { rows: [] };
        }
        throw new Error(`Unexpected SQL in fake health pool: ${sql}`);
      },
      release: () => {},
    };
  }

  async query(sql: string, values: any[] = []) {
    const client = await this.connect();
    const result = await client.query(sql, values);
    client.release();
    return result;
  }
}

type FakeOutboxRow = AfterburnerNotificationDelivery & {
  status: "pending" | "sending" | "accepted" | "delivered" | "failed" | "uncertain" | "suppressed";
  nextAttemptAt: number;
};

class FakeOutboxRepository implements AfterburnerOutboxRepository {
  rows = new Map<string, FakeOutboxRow>();
  disabled = new Set<string>();
  disabledDevices = new Set<string>();

  add(row: Partial<FakeOutboxRow> & Pick<FakeOutboxRow, "notificationId" | "installationId" | "eventType">) {
    this.rows.set(row.notificationId, {
      notificationId: row.notificationId,
      claimToken: "",
      installationId: row.installationId,
      eventType: row.eventType,
      title: row.title ?? "AFTERBURNER",
      body: row.body ?? "Signal",
      pushToken: row.pushToken ?? "ExpoPushToken[test-token-1234567890]",
      platform: row.platform ?? "android",
      attemptCount: row.attemptCount ?? 0,
      expoTicketId: row.expoTicketId ?? null,
      status: row.status ?? "pending",
      nextAttemptAt: row.nextAttemptAt ?? 0,
    });
  }

  async releaseAbandonedClaims() {}

  async suppressDisabledPreferences() {
    let count = 0;
    for (const row of this.rows.values()) {
      if (this.disabled.has(row.installationId) && row.status === "pending") {
        row.status = "suppressed";
        count += 1;
      }
    }
    return count;
  }

  async claimDue(limit: number) {
    const due = [...this.rows.values()]
      .filter((row) => row.status === "pending" && row.nextAttemptAt <= Date.now()
        && !!row.pushToken && !this.disabledDevices.has(row.installationId))
      .slice(0, limit);
    return due.map((row) => {
      row.status = "sending";
      row.attemptCount += 1;
      row.claimToken = `claim:${row.notificationId}:${row.attemptCount}`;
      return { ...row };
    });
  }

  async markDeliveryStarted(notificationId: string, claimToken: string) {
    const row = this.rows.get(notificationId);
    return !!row && row.status === "sending" && row.claimToken === claimToken;
  }

  async completeAttempt(
    notificationId: string,
    claimToken: string,
    outcome: AfterburnerPushOutcome,
    nextAttemptAt: Date,
  ) {
    const row = this.rows.get(notificationId);
    if (!row || row.claimToken !== claimToken) return;
    row.claimToken = "";
    if (outcome.kind === "accepted") {
      row.status = "accepted";
      row.expoTicketId = outcome.ticketId;
    } else if (outcome.kind === "retryable") {
      row.status = "pending";
      row.nextAttemptAt = nextAttemptAt.getTime();
    } else if (outcome.kind === "uncertain") {
      row.status = "uncertain";
    } else {
      row.status = outcome.tokenInvalid ? "pending" : "failed";
      if (outcome.tokenInvalid) this.disabledDevices.add(row.installationId);
    }
  }

  async dueReceipts() {
    return [...this.rows.values()]
      .filter((row) => row.status === "accepted" && row.expoTicketId)
      .map((row) => ({
        notificationId: row.notificationId,
        ticketId: row.expoTicketId!,
        attemptCount: row.attemptCount,
      }));
  }

  async applyReceipt(
    notificationId: string,
    ticketId: string,
    outcome: AfterburnerReceiptOutcome,
    nextAttemptAt: Date,
  ) {
    const row = this.rows.get(notificationId);
    if (!row || row.expoTicketId !== ticketId) return;
    if (outcome.kind === "delivered") row.status = "delivered";
    else if (outcome.kind === "pending") return;
    else if (outcome.kind === "retryable") {
      row.status = "pending";
      row.expoTicketId = null;
      row.nextAttemptAt = nextAttemptAt.getTime();
    } else {
      row.status = outcome.tokenInvalid ? "pending" : "failed";
      if (outcome.tokenInvalid) this.disabledDevices.add(row.installationId);
    }
  }
}

function accepted(ticketId: string): AfterburnerPushOutcome {
  return { kind: "accepted", ticketId };
}

async function runCycle(
  repository: FakeOutboxRepository,
  send: (delivery: AfterburnerNotificationDelivery) => Promise<AfterburnerPushOutcome>,
  check: (ticketId: string) => Promise<AfterburnerReceiptOutcome> = async () => ({ kind: "pending" }),
) {
  return runAfterburnerNotificationDeliveryCycle(repository, send, check);
}

test("reconstructed audit entries never enter the live signal outbox", async () => {
  const statements: string[] = [];
  const db = { query: async (sql: string) => { statements.push(sql); return { rows: [] }; } };
  await enqueueAfterburnerSignalNotifications(db, 100, signal("reconstructed_audit"));
  assert.deepEqual(statements, []);

  await enqueueAfterburnerSignalNotifications(db, 101, signal("live_worker"));
  assert.equal(statements.length, 1);
  assert.match(statements[0]!, /preferences\.signals_enabled = TRUE/);
  assert.match(statements[0]!, /'live_worker'/);
});

test("health alerts open once per unresolved incident and can open again after recovery", async () => {
  const pool = new FakeHealthPool();
  const openedAt = new Date("2026-12-03T16:00:00.000Z");
  const first = await recordAfterburnerHealthIssue(pool, "stale_data", () => new Date(openedAt));
  const repeated = await recordAfterburnerHealthIssue(pool, "stale_data", () => new Date(openedAt));
  assert.equal(first.opened, true);
  assert.ok(first.incidentId);
  assert.deepEqual(repeated, { incidentId: null, opened: false });
  assert.equal(pool.enqueued, 1);
  assert.deepEqual(pool.healthAlerts[0], {
    incidentId: first.incidentId,
    eventType: "stale_data",
    nextAttemptAt: new Date(openedAt.getTime() + AFTERBURNER_HEALTH_ALERT_DELAY_MS).toISOString(),
  });

  await resolveAfterburnerHealthIssue(pool, "stale_data");
  const recovered = await recordAfterburnerHealthIssue(pool, "stale_data");
  assert.equal(recovered.opened, true);
  assert.notEqual(recovered.incidentId, first.incidentId);
  assert.equal(pool.enqueued, 2);

  const unavailable = await recordAfterburnerHealthIssue(pool, "market_data_unavailable");
  const evaluationFailed = await recordAfterburnerHealthIssue(pool, "evaluation_failure");
  const workerUnavailable = await recordAfterburnerHealthIssue(pool, "worker_unavailable");
  assert.equal(unavailable.opened, true);
  assert.equal(evaluationFailed.opened, true);
  assert.equal(workerUnavailable.opened, true);
  assert.equal(pool.enqueued, 5);
});

test("BUY and SELL transitions get one durable dispatch and accepted tickets are not resent after restart", async () => {
  const repository = new FakeOutboxRepository();
  repository.add({ notificationId: "buy-1", installationId: "device-1", eventType: "BUY" });
  repository.add({ notificationId: "sell-1", installationId: "device-2", eventType: "SELL" });
  const sent: string[] = [];
  const send = async (delivery: AfterburnerNotificationDelivery) => {
    sent.push(delivery.notificationId);
    return accepted(`ticket-${delivery.notificationId}`);
  };

  const first = await runCycle(repository, send);
  assert.equal(first.accepted, 2);
  await runCycle(repository, send);
  assert.deepEqual(sent.sort(), ["buy-1", "sell-1"]);
  assert.equal(repository.rows.get("buy-1")?.status, "accepted");

  const second = await runCycle(repository, send, async (ticket) => ({
    kind: "delivered",
  }));
  assert.equal(second.delivered, 2);
  assert.equal(repository.rows.get("buy-1")?.status, "delivered");
  assert.equal(sent.length, 2);
});

test("explicit transient rejections retry, while ambiguous sends are not replayed", async () => {
  const repository = new FakeOutboxRepository();
  repository.add({ notificationId: "retry-1", installationId: "device-1", eventType: "BUY" });
  repository.add({ notificationId: "uncertain-1", installationId: "device-2", eventType: "SELL" });
  let retryCount = 0;
  const send = async (delivery: AfterburnerNotificationDelivery): Promise<AfterburnerPushOutcome> => {
    if (delivery.notificationId === "retry-1" && retryCount++ === 0) {
      return { kind: "retryable", reason: "MessageRateExceeded" };
    }
    if (delivery.notificationId === "uncertain-1") {
      return { kind: "uncertain", reason: "Request timed out after dispatch." };
    }
    return accepted("ticket-retry-1");
  };
  const first = await runCycle(repository, send);
  assert.equal(first.retried, 1);
  assert.equal(first.uncertain, 1);
  assert.equal(repository.rows.get("uncertain-1")?.status, "uncertain");

  const retryRow = repository.rows.get("retry-1")!;
  retryRow.nextAttemptAt = 0;
  const second = await runCycle(repository, send);
  assert.equal(second.accepted, 1);
  assert.equal(retryCount, 2);
  assert.equal(repository.rows.get("uncertain-1")?.status, "uncertain");
});

test("disabled preferences suppress queued alerts and a missing token keeps the alert queued", async () => {
  const repository = new FakeOutboxRepository();
  repository.add({ notificationId: "disabled-1", installationId: "device-disabled", eventType: "BUY" });
  repository.disabled.add("device-disabled");
  repository.add({
    notificationId: "missing-token-1",
    installationId: "device-no-token",
    eventType: "SELL",
    pushToken: "",
  });
  let sent = 0;
  const send = async () => {
    sent += 1;
    return accepted("ticket-1");
  };

  const first = await runCycle(repository, send);
  assert.equal(first.suppressed, 1);
  assert.equal(first.claimed, 0);
  assert.equal(repository.rows.get("disabled-1")?.status, "suppressed");
  assert.equal(repository.rows.get("missing-token-1")?.status, "pending");
  assert.equal(sent, 0);

  repository.rows.get("missing-token-1")!.pushToken = "ExpoPushToken[new-token-1234567890]";
  const afterRegistration = await runCycle(repository, send);
  assert.equal(afterRegistration.accepted, 1);
  assert.equal(sent, 1);
});

test("expired tokens pause delivery until registration returns and transient receipt errors are retryable", async () => {
  const expired = classifyAfterburnerPushTicket(true, {
    data: { status: "error", message: "Not registered", details: { error: "DeviceNotRegistered" } },
  });
  assert.deepEqual(expired, {
    kind: "permanent",
    reason: "Not registered",
    tokenInvalid: true,
  });
  assert.deepEqual(
    classifyAfterburnerPushReceipt({
      status: "error",
      message: "rate limited",
      details: { error: "MessageRateExceeded" },
    }),
    { kind: "retryable", reason: "rate limited" },
  );
  assert.deepEqual(classifyAfterburnerPushReceipt(null), { kind: "pending" });

  const repository = new FakeOutboxRepository();
  repository.add({ notificationId: "expired-1", installationId: "device-expired", eventType: "BUY" });
  const stats = await runCycle(repository, async () => expired);
  assert.equal(stats.failed, 1);
  assert.equal(repository.rows.get("expired-1")?.status, "pending");
  assert.equal(repository.disabledDevices.has("device-expired"), true);
  let sends = 0;
  await runCycle(repository, async () => { sends++; return accepted("renewed-ticket"); });
  assert.equal(sends, 0);
  repository.disabledDevices.delete("device-expired");
  await runCycle(repository, async () => { sends++; return accepted("renewed-ticket"); });
  assert.equal(sends, 1);
});

