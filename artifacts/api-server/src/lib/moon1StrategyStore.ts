import {
  MOON1_STRATEGY_ID,
  replayMoon1History,
  validateMoon1History,
  type Moon1EngineResult,
  type Moon1Position,
  type Moon1Signal,
  type ValidatedMoon1History,
} from "./moon1Strategy.ts";
import { enqueueMoon1Signals } from "./moon1NotificationStore.ts";

type QueryResult = { rows: Array<Record<string, any>>; rowCount?: number | null };
type Queryable = { query: (text: string, values?: any[]) => Promise<QueryResult> };
type TransactionClient = Queryable & { release: () => void };
type PoolLike = Queryable & { connect: () => Promise<TransactionClient> };

export interface Moon1StrategyState {
  currentPosition: Moon1Position;
  lastProcessedSession: string | null;
  latestCompletedSession: string | null;
  pendingSignal: Moon1Signal | null;
  dataStatus: "available" | "unavailable";
  modelValue: number | null;
  totalReturnPercent: number | null;
  maximumDrawdownPercent: number | null;
  lastError: string | null;
  updatedAt: string | null;
}

export class InvalidMoon1StateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidMoon1StateError";
  }
}

function dateOnly(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return null;
}

function jsonObject<T>(value: unknown): T | null {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as T : null;
}

function nullableNumber(value: unknown): number | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function stateFromRow(row: Record<string, any>): Moon1StrategyState {
  const currentPosition = row["current_position"];
  if (currentPosition !== "VOO" && currentPosition !== "SPXL") {
    throw new InvalidMoon1StateError("MOON 1 database state contains an unsupported position.");
  }
  const status = row["data_status"] === "available" ? "available" : "unavailable";
  const updatedAtValue = row["updated_at"] instanceof Date
    ? row["updated_at"].toISOString()
    : typeof row["updated_at"] === "string" ? row["updated_at"] : null;
  return {
    currentPosition,
    lastProcessedSession: dateOnly(row["last_processed_session"]),
    latestCompletedSession: dateOnly(row["latest_completed_session"]),
    pendingSignal: jsonObject<Moon1Signal>(row["pending_signal"]),
    dataStatus: status,
    modelValue: nullableNumber(row["model_value"]),
    totalReturnPercent: nullableNumber(row["total_return_percent"]),
    maximumDrawdownPercent: nullableNumber(row["maximum_drawdown_percent"]),
    lastError: row["last_error"] == null ? null : String(row["last_error"]).slice(0, 500),
    updatedAt: updatedAtValue && Number.isFinite(Date.parse(updatedAtValue))
      ? new Date(updatedAtValue).toISOString()
      : null,
  };
}

export async function readMoon1StrategyState(db: Queryable): Promise<Moon1StrategyState | null> {
  const result = await db.query(
    `SELECT current_position, data_status, last_processed_session,
            latest_completed_session, pending_signal, model_value,
            total_return_percent, maximum_drawdown_percent, last_error, updated_at
       FROM moon1_strategy_state
      WHERE strategy_id = $1`,
    [MOON1_STRATEGY_ID],
  );
  return result.rows[0] ? stateFromRow(result.rows[0]) : null;
}

export async function runMoon1StrategyCycle(
  pool: PoolLike,
  rawHistory: unknown,
  now: () => Date = () => new Date(),
): Promise<{ state: Moon1StrategyState; result: Moon1EngineResult; liveSignals: Moon1Signal[] }> {
  const history: ValidatedMoon1History = validateMoon1History(rawHistory, now().getTime());
  const result = replayMoon1History(history);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO moon1_strategy_state
         (strategy_id, starting_position, current_position, data_status)
       VALUES ($1, 'VOO', 'VOO', 'unavailable')
       ON CONFLICT (strategy_id) DO NOTHING`,
      [MOON1_STRATEGY_ID],
    );
    const selected = await client.query(
      `SELECT current_position, data_status, last_processed_session,
              latest_completed_session, pending_signal, model_value,
              total_return_percent, maximum_drawdown_percent, last_error, updated_at
         FROM moon1_strategy_state
        WHERE strategy_id = $1
        FOR UPDATE`,
      [MOON1_STRATEGY_ID],
    );
    if (!selected.rows[0]) throw new InvalidMoon1StateError("MOON 1 state row could not be initialized.");
    const persisted = stateFromRow(selected.rows[0]);
    const previousLastProcessed = persisted.lastProcessedSession;
    if (previousLastProcessed && history.latestCompletedSession < previousLastProcessed) {
      await client.query("COMMIT");
      return {
        state: persisted,
        result,
        liveSignals: [],
      };
    }

    const isInitialReplay = previousLastProcessed === null;
    const liveSignals = isInitialReplay
      ? []
      : result.signals.filter((signal) => signal.confirmationSession > previousLastProcessed);

    for (const signal of result.signals) {
      const source = !isInitialReplay && signal.confirmationSession > previousLastProcessed
        ? "live_worker"
        : "historical_replay";
      const saved = await client.query(
        `INSERT INTO moon1_signal_history
           (strategy_id, signal_type, reason, previous_position, new_position,
            first_qualifying_session, confirmation_session, confirmation_voo_close,
            sma100, confirmation_spxl_close, recovery_decline_session,
            execution_session, execution_at, execution_price, source, created_at)
         VALUES
           ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9, $10,
            $11::date, $12::date, $13::timestamptz, $14, $15, $16::timestamptz)
         ON CONFLICT (strategy_id, confirmation_session) DO UPDATE
           SET execution_price = COALESCE(moon1_signal_history.execution_price, EXCLUDED.execution_price)
         RETURNING signal_id`,
        [
          MOON1_STRATEGY_ID,
          signal.type,
          signal.reason,
          signal.previousPosition,
          signal.newPosition,
          signal.firstQualifyingSession,
          signal.confirmationSession,
          signal.confirmationVooClose,
          signal.sma100,
          signal.confirmationSpxlClose,
          signal.recoveryDeclineSession,
          signal.executionSession,
          signal.executionAt,
          signal.executionPrice,
          source,
          now().toISOString(),
        ],
      );
      if (!saved.rows[0]) throw new InvalidMoon1StateError("A MOON 1 signal was not persisted.");
    }

    const tradeRows = result.trades.map((trade) => ({
      confirmation_session: trade.signal.confirmationSession,
      execution_session: trade.signal.executionSession,
      execution_at: trade.signal.executionAt,
      execution_price: trade.executionPrice,
      model_value_after_execution: trade.portfolioValueAfterExecution,
    }));
    if (tradeRows.length > 0) {
      await client.query(
        `INSERT INTO moon1_trade_history
           (signal_id, execution_session, execution_at, execution_price, model_value_after_execution)
         SELECT signal.signal_id, trade.execution_session::date, trade.execution_at::timestamptz,
                trade.execution_price, trade.model_value_after_execution
           FROM jsonb_to_recordset($1::jsonb) AS trade(
             confirmation_session text, execution_session text, execution_at text,
             execution_price double precision, model_value_after_execution double precision
           )
           JOIN moon1_signal_history AS signal
             ON signal.strategy_id = $2
            AND signal.confirmation_session = trade.confirmation_session::date
         ON CONFLICT (signal_id) DO UPDATE
           SET execution_price = EXCLUDED.execution_price,
               model_value_after_execution = EXCLUDED.model_value_after_execution`,
        [JSON.stringify(tradeRows), MOON1_STRATEGY_ID],
      );
    }

    const state: Moon1StrategyState = {
      currentPosition: result.currentPosition,
      lastProcessedSession: result.lastProcessedSession,
      latestCompletedSession: result.latestCompletedSession,
      pendingSignal: result.pendingSignal,
      dataStatus: "available",
      modelValue: result.performance.currentValue,
      totalReturnPercent: result.performance.totalReturnPercent,
      maximumDrawdownPercent: result.performance.maximumDrawdownPercent,
      lastError: null,
      updatedAt: now().toISOString(),
    };
    await client.query(
      `UPDATE moon1_strategy_state
          SET current_position = $2,
              data_status = 'available',
              last_processed_session = $3::date,
              latest_completed_session = $4::date,
              pending_signal = $5::jsonb,
              model_value = $6,
              total_return_percent = $7,
              maximum_drawdown_percent = $8,
              last_error = NULL,
              updated_at = $9::timestamptz
        WHERE strategy_id = $1`,
      [
        MOON1_STRATEGY_ID,
        state.currentPosition,
        state.lastProcessedSession,
        state.latestCompletedSession,
        state.pendingSignal ? JSON.stringify(state.pendingSignal) : null,
        state.modelValue,
        state.totalReturnPercent,
        state.maximumDrawdownPercent,
        state.updatedAt,
      ],
    );
    if (liveSignals.length > 0) await enqueueMoon1Signals(client, liveSignals);
    await client.query("COMMIT");
    return { state, result, liveSignals };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function markMoon1DataUnavailable(
  pool: PoolLike,
  issue: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  await pool.query(
    `INSERT INTO moon1_strategy_state
       (strategy_id, starting_position, current_position, data_status, last_error, updated_at)
     VALUES ($1, 'VOO', 'VOO', 'unavailable', $2, $3::timestamptz)
     ON CONFLICT (strategy_id) DO UPDATE
       SET data_status = 'unavailable',
           last_error = EXCLUDED.last_error,
           updated_at = EXCLUDED.updated_at`,
    [MOON1_STRATEGY_ID, issue.slice(0, 500), now().toISOString()],
  );
}

export async function readMoon1SignalHistory(db: Queryable, limit = 500): Promise<Array<Record<string, unknown>>> {
  const result = await db.query(
    `SELECT signal_id, signal_type, reason, previous_position, new_position,
            first_qualifying_session, confirmation_session, confirmation_voo_close,
            sma100, confirmation_spxl_close, recovery_decline_session,
            execution_session, execution_at, execution_price, source, created_at
       FROM moon1_signal_history
      WHERE strategy_id = $1
      ORDER BY confirmation_session DESC, signal_id DESC
      LIMIT $2`,
    [MOON1_STRATEGY_ID, Math.max(1, Math.min(2_000, Math.floor(limit)))],
  );
  return result.rows.map((row) => ({
    signalId: Number(row["signal_id"]),
    type: row["signal_type"],
    reason: row["reason"],
    previousPosition: row["previous_position"],
    newPosition: row["new_position"],
    firstQualifyingSession: dateOnly(row["first_qualifying_session"]),
    confirmationSession: dateOnly(row["confirmation_session"]),
    confirmationVooClose: Number(row["confirmation_voo_close"]),
    sma100: row["sma100"] == null ? null : Number(row["sma100"]),
    confirmationSpxlClose: Number(row["confirmation_spxl_close"]),
    recoveryDeclineSession: dateOnly(row["recovery_decline_session"]),
    executionSession: dateOnly(row["execution_session"]),
    executionAt: new Date(row["execution_at"]).toISOString(),
    executionPrice: row["execution_price"] == null ? null : Number(row["execution_price"]),
    source: row["source"],
    createdAt: new Date(row["created_at"]).toISOString(),
  }));
}

export async function readMoon1TradeHistory(db: Queryable, limit = 500): Promise<Array<Record<string, unknown>>> {
  const result = await db.query(
    `SELECT trade.trade_id, trade.execution_session, trade.execution_at,
            trade.execution_price, trade.model_value_after_execution,
            signal.signal_type, signal.reason, signal.previous_position,
            signal.new_position, signal.confirmation_session, signal.signal_id
       FROM moon1_trade_history AS trade
       JOIN moon1_signal_history AS signal ON signal.signal_id = trade.signal_id
      WHERE signal.strategy_id = $1
      ORDER BY trade.execution_session DESC, trade.trade_id DESC
      LIMIT $2`,
    [MOON1_STRATEGY_ID, Math.max(1, Math.min(2_000, Math.floor(limit)))],
  );
  return result.rows.map((row) => ({
    tradeId: Number(row["trade_id"]),
    signalId: Number(row["signal_id"]),
    type: row["signal_type"],
    reason: row["reason"],
    previousPosition: row["previous_position"],
    newPosition: row["new_position"],
    confirmationSession: dateOnly(row["confirmation_session"]),
    executionSession: dateOnly(row["execution_session"]),
    executionAt: new Date(row["execution_at"]).toISOString(),
    executionPrice: Number(row["execution_price"]),
    modelValueAfterExecution: Number(row["model_value_after_execution"]),
  }));
}
