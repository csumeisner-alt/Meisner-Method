import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { getAfterburnerAuditSeed } from "./afterburnerSignalLedger.ts";

test("persisted historical audit matches all 89 immutable Stage 2 records (read-only)", {
  skip: !process.env.DATABASE_URL && "DATABASE_URL is not configured",
}, async () => {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const { rows } = await client.query(
      `SELECT signal_type, previous_position, new_position,
              first_qualifying_session::text, first_qualifying_close, first_qualifying_sma100,
              confirmation_session::text, close_price, sma100, execution_session::text,
              execution_at, source
         FROM public.afterburner_signal_history
        WHERE strategy_id='V5' AND source='reconstructed_audit'
        ORDER BY confirmation_session`,
    );
    const seed = getAfterburnerAuditSeed();
    assert.equal(rows.length, 89);
    assert.equal(rows.length, seed.length);
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index]!;
      const expected = seed[index]!;
      assert.deepEqual({
        type: row.signal_type,
        previousPosition: row.previous_position,
        newPosition: row.new_position,
        firstQualifyingSession: row.first_qualifying_session,
        firstQualifyingClose: Number(row.first_qualifying_close),
        firstQualifyingSma100: Number(row.first_qualifying_sma100),
        confirmationSession: row.confirmation_session,
        closePrice: Number(row.close_price),
        sma100: Number(row.sma100),
        executionSession: row.execution_session,
        executionAt: new Date(row.execution_at).toISOString(),
        source: row.source,
      }, {
        type: expected.type,
        previousPosition: expected.previousPosition,
        newPosition: expected.newPosition,
        firstQualifyingSession: expected.firstQualifyingSession,
        firstQualifyingClose: expected.firstQualifyingClose,
        firstQualifyingSma100: expected.firstQualifyingSma100,
        confirmationSession: expected.confirmationSession,
        closePrice: expected.closePrice,
        sma100: expected.sma100,
        executionSession: expected.executionSession,
        executionAt: expected.executionAt,
        source: "reconstructed_audit",
      }, `audit confirmation ${expected.confirmationSession}`);
    }
    await client.query("COMMIT");
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
});
