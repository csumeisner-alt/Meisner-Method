import {
  advanceAfterburnerState,
  AFTERBURNER_SMA_PERIOD,
  AFTERBURNER_STRATEGY_ID,
  initializeAfterburnerFromHistory,
  validateAfterburnerHistory,
  type AfterburnerDataStatus,
  type AfterburnerDirection,
  type AfterburnerInitializationStatus,
  type AfterburnerPosition,
  type AfterburnerSignal,
  type AfterburnerStrategyState,
  type ValidatedAfterburnerHistory,
} from "./afterburnerV5.ts";
import {
  ensureAfterburnerSignalLedger,
  insertAfterburnerSignalLedgerEntry,
  liveAfterburnerSignalToLedgerEntry,
} from "./afterburnerSignalLedger.ts";
import { enqueueAfterburnerSignalNotifications } from "./afterburnerNotificationStore.ts";

type QueryResult = { rows: Array<Record<string, any>> };
type Queryable = {
  query: (text: string, values?: any[]) => Promise<QueryResult>;
};
type TransactionClient = Queryable & { release: () => void };
type PoolLike = Queryable & { connect: () => Promise<TransactionClient> };

const STRATEGY_KEY = AFTERBURNER_STRATEGY_ID;

export class AfterburnerAlreadyInitializedError extends Error {
  constructor() {
    super("AFTERBURNER V5 already has an initialized shared position.");
    this.name = "AfterburnerAlreadyInitializedError";
  }
}

function parseJsonSignal(value: unknown): AfterburnerSignal | null {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const signal = value as Partial<AfterburnerSignal>;
  if (
    (signal.type !== "BUY" && signal.type !== "SELL")
    || (signal.targetPosition !== "SPXL" && signal.targetPosition !== "VOO")
    || (signal.sellAsset !== "SPXL" && signal.sellAsset !== "VOO")
    || (signal.buyAsset !== "SPXL" && signal.buyAsset !== "VOO")
    || typeof signal.confirmationSession !== "string"
    || typeof signal.closePrice !== "number"
    || typeof signal.sma100 !== "number"
    || typeof signal.executionAt !== "string"
    || !Number.isFinite(Date.parse(signal.executionAt))
    || (signal.type === "SELL"
      && (signal.sellAsset !== "SPXL" || signal.buyAsset !== "VOO" || signal.targetPosition !== "VOO"))
    || (signal.type === "BUY"
      && (signal.sellAsset !== "VOO" || signal.buyAsset !== "SPXL" || signal.targetPosition !== "SPXL"))
  ) return null;
  return signal as AfterburnerSignal;
}

function dateOnly(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    return value.slice(0, 10);
  }
  return null;
}

function stateFromRow(row: Record<string, any>): AfterburnerStrategyState {
  const initializationStatus: AfterburnerInitializationStatus =
    row["initialization_status"] === "initialized"
      ? "initialized"
      : row["initialization_status"] === "manual_initialization_required"
        ? "manual_initialization_required"
        : "uninitialized";
  const dataStatus: AfterburnerDataStatus =
    row["data_status"] === "available" ? "available" : "unavailable";
  const currentPosition: AfterburnerPosition | null =
    row["current_position"] === "SPXL" || row["current_position"] === "VOO"
      ? row["current_position"]
      : null;
  const pendingDirection: AfterburnerDirection | null =
    row["pending_direction"] === "above" || row["pending_direction"] === "below"
      ? row["pending_direction"]
      : null;
  const updatedAtValue = row["updated_at"] instanceof Date
    ? row["updated_at"].toISOString()
    : typeof row["updated_at"] === "string"
      ? row["updated_at"]
      : null;
  const updatedAt = updatedAtValue && Number.isFinite(Date.parse(updatedAtValue))
    ? new Date(updatedAtValue).toISOString()
    : null;
  return {
    strategyId: AFTERBURNER_STRATEGY_ID,
    initializationStatus,
    dataStatus,
    currentPosition,
    lastProcessedSession: dateOnly(row["last_processed_session"]),
    pendingDirection,
    pendingSession: dateOnly(row["pending_session"]),
    latestCompletedSession: dateOnly(row["latest_completed_session"]),
    lastSignal: parseJsonSignal(row["last_signal"]),
    updatedAt,
  };
}

export function unavailableAfterburnerState(now = new Date()): AfterburnerStrategyState {
  return {
    strategyId: AFTERBURNER_STRATEGY_ID,
    initializationStatus: "uninitialized",
    dataStatus: "unavailable",
    currentPosition: null,
    lastProcessedSession: null,
    pendingDirection: null,
    pendingSession: null,
    latestCompletedSession: null,
    lastSignal: null,
    updatedAt: now.toISOString(),
  };
}

export function toAfterburnerDashboardState(state: AfterburnerStrategyState) {
  return {
    status: state.initializationStatus === "initialized" && state.dataStatus === "available"
      ? "ready" as const
      : "data_unavailable" as const,
    initializationStatus: state.initializationStatus,
    currentPosition: state.currentPosition,
    pendingDirection: state.pendingDirection,
    pendingSession: state.pendingSession,
    latestCompletedSession: state.latestCompletedSession,
    lastSignal: state.lastSignal,
    updatedAt: state.updatedAt,
  };
}

export async function readAfterburnerStrategyState(
  queryable: Queryable,
): Promise<AfterburnerStrategyState> {
  const result = await queryable.query(
    `SELECT initialization_status, data_status, current_position,
            last_processed_session, pending_direction, pending_session,
            latest_completed_session, last_signal, updated_at
       FROM afterburner_strategy_state
      WHERE strategy_id = $1`,
    [STRATEGY_KEY],
  );
  return result.rows[0] ? stateFromRow(result.rows[0]) : unavailableAfterburnerState();
}

async function writeState(
  client: Queryable,
  state: AfterburnerStrategyState,
): Promise<void> {
  await client.query(
    `UPDATE afterburner_strategy_state
        SET initialization_status = $2,
            data_status = $3,
            current_position = $4,
            last_processed_session = $5::date,
            pending_direction = $6,
            pending_session = $7::date,
            latest_completed_session = $8::date,
            last_signal = $9::jsonb,
            updated_at = $10::timestamptz
      WHERE strategy_id = $1`,
    [
      STRATEGY_KEY,
      state.initializationStatus,
      state.dataStatus,
      state.currentPosition,
      state.lastProcessedSession,
      state.pendingDirection,
      state.pendingSession,
      state.latestCompletedSession,
      state.lastSignal ? JSON.stringify(state.lastSignal) : null,
      state.updatedAt ?? new Date().toISOString(),
    ],
  );
}

export async function runAfterburnerV5Cycle(
  pool: PoolLike,
  rawHistory: unknown,
  now: () => Date = () => new Date(),
): Promise<{
  state: AfterburnerStrategyState;
  signals: AfterburnerSignal[];
  initializedFromHistory: boolean;
  reason: string;
}> {
  const history: ValidatedAfterburnerHistory = validateAfterburnerHistory(
    rawHistory,
    now().getTime(),
  );
  if (history.awaitingSnapshotSession) {
    throw new Error(`The 3pm Central strategy price for ${history.awaitingSnapshotSession} has not been recorded.`);
  }
  await ensureAfterburnerSignalLedger(pool);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO afterburner_strategy_state
        (strategy_id, initialization_status, data_status)
       VALUES ($1, 'uninitialized', 'unavailable')
       ON CONFLICT (strategy_id) DO NOTHING`,
      [STRATEGY_KEY],
    );
    const selected = await client.query(
      `SELECT initialization_status, data_status, current_position,
              last_processed_session, pending_direction, pending_session,
              latest_completed_session, last_signal, updated_at
         FROM afterburner_strategy_state
        WHERE strategy_id = $1
        FOR UPDATE`,
      [STRATEGY_KEY],
    );
    if (!selected.rows[0]) throw new Error("AFTERBURNER V5 state row could not be created.");
    const persisted = stateFromRow(selected.rows[0]);
    const result = persisted.initializationStatus === "initialized"
      ? advanceAfterburnerState(history, persisted, now)
      : persisted.initializationStatus === "manual_initialization_required"
        ? {
          state: {
            ...persisted,
            dataStatus: history.candles.length >= AFTERBURNER_SMA_PERIOD ? "available" as const : "unavailable" as const,
            lastProcessedSession: history.latestCompletedSession,
            latestCompletedSession: history.latestCompletedSession,
            updatedAt: now().toISOString(),
          },
          signals: [],
          initializedFromHistory: false,
          reason: "no_confirmed_regime" as const,
        }
        : initializeAfterburnerFromHistory(history, now);
    const signalCreatedAt = now().toISOString();
    for (const signal of result.signals) {
      const ledgerEntry = liveAfterburnerSignalToLedgerEntry(
        signal,
        history.candles,
        signalCreatedAt,
      );
      const signalId = await insertAfterburnerSignalLedgerEntry(client, ledgerEntry);
      if (!signalId) {
        throw new Error("AFTERBURNER confirmed signal was not persisted to its historical ledger.");
      }
      await enqueueAfterburnerSignalNotifications(client, signalId, ledgerEntry);
    }
    await writeState(client, result.state);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function manuallyInitializeAfterburnerV5(
  pool: PoolLike,
  position: AfterburnerPosition,
  rawHistory: unknown,
  now: () => Date = () => new Date(),
): Promise<AfterburnerStrategyState> {
  const history = validateAfterburnerHistory(rawHistory, now().getTime());
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO afterburner_strategy_state
        (strategy_id, initialization_status, data_status)
       VALUES ($1, 'uninitialized', 'unavailable')
       ON CONFLICT (strategy_id) DO NOTHING`,
      [STRATEGY_KEY],
    );
    const selected = await client.query(
      `SELECT initialization_status, data_status, current_position,
              last_processed_session, pending_direction, pending_session,
              latest_completed_session, last_signal, updated_at
         FROM afterburner_strategy_state
        WHERE strategy_id = $1
        FOR UPDATE`,
      [STRATEGY_KEY],
    );
    if (!selected.rows[0]) throw new Error("AFTERBURNER V5 state row could not be created.");
    const persisted = stateFromRow(selected.rows[0]);
    if (persisted.initializationStatus === "initialized") {
      throw new AfterburnerAlreadyInitializedError();
    }
    const state: AfterburnerStrategyState = {
      strategyId: AFTERBURNER_STRATEGY_ID,
      initializationStatus: "initialized",
      dataStatus: history.candles.length >= AFTERBURNER_SMA_PERIOD ? "available" : "unavailable",
      currentPosition: position,
      lastProcessedSession: history.latestCompletedSession,
      pendingDirection: null,
      pendingSession: null,
      latestCompletedSession: history.latestCompletedSession,
      lastSignal: null,
      updatedAt: now().toISOString(),
    };
    await writeState(client, state);
    await client.query("COMMIT");
    return state;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function markAfterburnerDataUnavailable(
  pool: PoolLike,
  now: () => Date = () => new Date(),
  requireManualInitialization = false,
): Promise<void> {
  const requestedStatus = requireManualInitialization
    ? "manual_initialization_required"
    : "uninitialized";
  await pool.query(
    `INSERT INTO afterburner_strategy_state
       (strategy_id, initialization_status, data_status, updated_at)
     VALUES ($1, $2, 'unavailable', $3::timestamptz)
     ON CONFLICT (strategy_id) DO UPDATE
       SET initialization_status = CASE
             WHEN afterburner_strategy_state.initialization_status = 'initialized'
               THEN afterburner_strategy_state.initialization_status
             ELSE EXCLUDED.initialization_status
           END,
           data_status = 'unavailable',
           updated_at = EXCLUDED.updated_at`,
    [STRATEGY_KEY, requestedStatus, now().toISOString()],
  );
}
