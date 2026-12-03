import assert from "node:assert/strict";
import test from "node:test";
import {
  ensureAfterburnerSignalLedger,
  getAfterburnerAuditSeed,
  insertAfterburnerSignalLedgerEntry,
  parseAfterburnerAuditSeed,
  readAfterburnerSignalHistory,
  type LedgerQueryable,
} from "./afterburnerSignalLedger.ts";

class MemoryLedger implements LedgerQueryable {
  rows: Map<string, unknown[]>;
  statements: string[] = [];

  constructor(rows = new Map<string, unknown[]>()) {
    this.rows = rows;
  }

  async query(text: string, values: unknown[] = []) {
    this.statements.push(text);
    if (!text.includes("INSERT INTO afterburner_signal_history")) return { rows: [] };
    const key = `${values[0]}:${values[7]}`;
    if (!this.rows.has(key)) this.rows.set(key, [...values]);
    return { rows: [] };
  }
}

test("Stage 2 audit seed contains exactly 89 unique, valid historical transitions", () => {
  const rows = getAfterburnerAuditSeed();
  assert.equal(rows.length, 89);
  assert.equal(rows.filter((row) => row.type === "BUY").length, 44);
  assert.equal(rows.filter((row) => row.type === "SELL").length, 45);
  assert.equal(new Set(rows.map((row) => `${row.type}:${row.confirmationSession}`)).size, 89);
  assert.ok(rows.every((row) => row.source === "reconstructed_audit" && row.createdAt === ""));
  assert.equal(rows[0]?.firstQualifyingSession, "2013-08-27");
  assert.equal(rows[0]?.firstQualifyingClose, 149.619995);
  assert.equal(rows[0]?.firstQualifyingSma100, 150.0736);
  assert.equal(rows[0]?.confirmationSession, "2013-08-28");
  assert.equal(rows[0]?.executionSession, "2013-08-29");
  assert.equal(rows.at(-1)?.confirmationSession, "2026-11-02");
  assert.equal(rows.at(-1)?.executionSession, "2026-11-03");
});

test("audit seed parser rejects duplicate signals and invalid records", () => {
  const valid = getAfterburnerAuditSeed();
  const header = [
    "signal,first_qualifying_session,confirmation_session,first_qualifying_voo_close,first_qualifying_sma100,confirmation_voo_close,confirmation_sma100,prior_position,resulting_position,next_session_execution_date,next_session_execution_at_utc",
  ];
  const row = valid[0]!;
  const line = [
    row.type,
    row.firstQualifyingSession,
    row.confirmationSession,
    row.firstQualifyingClose.toFixed(6),
    row.firstQualifyingSma100.toFixed(6),
    row.closePrice.toFixed(6),
    row.sma100.toFixed(6),
    row.previousPosition,
    row.newPosition,
    row.executionSession,
    row.executionAt,
  ].join(",");
  assert.throws(() => parseAfterburnerAuditSeed([...header, line, line].join("\n")), /duplicate signal dates/);
  assert.throws(() => parseAfterburnerAuditSeed([...header, line.replace("SELL", "BUY")].join("\n")), /invalid signal data/);
});

test("ledger seeds idempotently and only appends without overwriting rows", async () => {
  const ledger = new MemoryLedger();
  await ensureAfterburnerSignalLedger(ledger);
  const firstRows = [...ledger.rows.entries()];
  assert.equal(firstRows.length, 89);
  assert.ok(ledger.statements[0]?.includes("INSERT INTO afterburner_signal_history"));
  assert.ok(ledger.statements[0]?.includes("ON CONFLICT (strategy_id, confirmation_session) DO NOTHING"));
  assert.ok(ledger.statements.every((statement) => !/\b(?:UPDATE|DELETE|TRUNCATE)\b/i.test(statement)));

  const first = getAfterburnerAuditSeed()[0]!;
  const original = ledger.rows.get(`V5:${first.confirmationSession}`);
  await insertAfterburnerSignalLedgerEntry(ledger, {
    ...first,
    source: "live_worker",
    closePrice: first.closePrice + 10,
    createdAt: "2026-12-03T20:00:00.000Z",
  });
  await ensureAfterburnerSignalLedger(new MemoryLedger(ledger.rows));

  assert.equal(ledger.rows.size, 89);
  assert.deepEqual(
    ledger.rows.get(`V5:${first.confirmationSession}`),
    original,
    "ON CONFLICT must not update the seeded record's source or values",
  );
});

test("history reads return full source fields newest-first without dropping stored precision", async () => {
  const statements: string[] = [];
  const queryable: LedgerQueryable = {
    async query(text) {
      statements.push(text);
      if (text.includes("SELECT signal_id")) {
        return {
          rows: [{
            signal_id: 89,
            signal_type: "SELL",
            previous_position: "SPXL",
            new_position: "VOO",
            first_qualifying_session: new Date("2026-10-30T00:00:00.000Z"),
            first_qualifying_close: 694.809998,
            first_qualifying_sma100: 698.074603,
            confirmation_session: new Date("2026-11-02T00:00:00.000Z"),
            close_price: 691.320007,
            sma100: 698.317303,
            execution_session: new Date("2026-11-03T00:00:00.000Z"),
            execution_at: new Date("2026-11-03T14:30:00.000Z"),
            source: "reconstructed_audit",
            created_at: new Date("2026-12-03T17:00:00.000Z"),
          }],
        };
      }
      return { rows: [] };
    },
  };

  const rows = await readAfterburnerSignalHistory(queryable);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    signalId: 89,
    type: "SELL",
    previousPosition: "SPXL",
    newPosition: "VOO",
    firstQualifyingSession: "2026-10-30",
    firstQualifyingClose: 694.809998,
    firstQualifyingSma100: 698.074603,
    confirmationSession: "2026-11-02",
    closePrice: 691.320007,
    sma100: 698.317303,
    executionSession: "2026-11-03",
    executionAt: "2026-11-03T14:30:00.000Z",
    source: "reconstructed_audit",
    createdAt: "2026-12-03T17:00:00.000Z",
  });
  assert.match(statements.at(-1) ?? "", /ORDER BY confirmation_session DESC/);
});
