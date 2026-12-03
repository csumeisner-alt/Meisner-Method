import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AFTERBURNER_STRATEGY_ID,
  AFTERBURNER_TIME_ZONE,
  calculateSma100,
  classifyV5Close,
  type AfterburnerSignal,
  type AfterburnerDailyClose,
  type AfterburnerPosition,
} from "./afterburnerV5.ts";

type QueryResult = { rows: Array<Record<string, unknown>> };
export type LedgerQueryable = {
  query: (text: string, values?: unknown[]) => Promise<QueryResult>;
};

export type AfterburnerSignalSource = "reconstructed_audit" | "live_worker";

export interface AfterburnerSignalHistoryEntry {
  signalId: number;
  type: "BUY" | "SELL";
  previousPosition: AfterburnerPosition;
  newPosition: AfterburnerPosition;
  firstQualifyingSession: string;
  firstQualifyingClose: number;
  firstQualifyingSma100: number;
  confirmationSession: string;
  closePrice: number;
  sma100: number;
  executionSession: string;
  executionAt: string;
  source: AfterburnerSignalSource;
  createdAt: string;
}

export interface AfterburnerSignalLedgerInsert
  extends Omit<AfterburnerSignalHistoryEntry, "signalId"> {}

const __dirname = dirname(fileURLToPath(import.meta.url));
const AUDIT_SEED_PATH = join(__dirname, "afterburner-v5-history-seed.csv");
const SEED_SOURCE_REFERENCE = "stage-2-audited-history-2013-04-18-to-2026-12-01";
const SEED_HEADER = [
  "signal",
  "first_qualifying_session",
  "confirmation_session",
  "first_qualifying_voo_close",
  "first_qualifying_sma100",
  "confirmation_voo_close",
  "confirmation_sma100",
  "prior_position",
  "resulting_position",
  "next_session_execution_date",
  "next_session_execution_at_utc",
];
let seedRowsCache: AfterburnerSignalLedgerInsert[] | null = null;
const initializedPools = new WeakMap<object, Promise<void>>();

function parseCsvRow(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]!;
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      fields.push(field);
      field = "";
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error("AFTERBURNER audit seed contains an unterminated CSV field.");
  fields.push(field);
  return fields;
}

function isValidSession(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00.000Z`))
    && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
}

export function parseAfterburnerAuditSeed(csv: string): AfterburnerSignalLedgerInsert[] {
  const lines = csv.trim().split(/\r?\n/);
  if (lines.length < 2 || JSON.stringify(parseCsvRow(lines[0]!)) !== JSON.stringify(SEED_HEADER)) {
    throw new Error("AFTERBURNER audit seed has an unexpected header or no signal rows.");
  }
  const rows = lines.slice(1).map((line, index) => {
    const fields = parseCsvRow(line);
    if (fields.length !== SEED_HEADER.length) {
      throw new Error(`AFTERBURNER audit seed row ${index + 2} has the wrong number of fields.`);
    }
    const [
      type,
      firstQualifyingSession,
      confirmationSession,
      firstQualifyingCloseText,
      firstQualifyingSma100Text,
      closePriceText,
      sma100Text,
      previousPosition,
      newPosition,
      executionSession,
      executionAt,
    ] = fields;
    const firstQualifyingClose = Number(firstQualifyingCloseText);
    const firstQualifyingSma100 = Number(firstQualifyingSma100Text);
    const closePrice = Number(closePriceText);
    const sma100 = Number(sma100Text);
    if (
      (type !== "BUY" && type !== "SELL")
      || (previousPosition !== "SPXL" && previousPosition !== "VOO")
      || (newPosition !== "SPXL" && newPosition !== "VOO")
      || (type === "BUY" && (previousPosition !== "VOO" || newPosition !== "SPXL"))
      || (type === "SELL" && (previousPosition !== "SPXL" || newPosition !== "VOO"))
      || !isValidSession(firstQualifyingSession!)
      || !isValidSession(confirmationSession!)
      || !isValidSession(executionSession!)
      || !(firstQualifyingSession! < confirmationSession! && confirmationSession! < executionSession!)
      || !Number.isFinite(closePrice)
      || closePrice <= 0
      || !Number.isFinite(sma100)
      || sma100 <= 0
      || !Number.isFinite(firstQualifyingClose)
      || firstQualifyingClose <= 0
      || !Number.isFinite(firstQualifyingSma100)
      || firstQualifyingSma100 <= 0
      || !Number.isFinite(Date.parse(executionAt!))
    ) {
      throw new Error(`AFTERBURNER audit seed row ${index + 2} contains invalid signal data.`);
    }
    return {
      type: type as "BUY" | "SELL",
      previousPosition: previousPosition as AfterburnerPosition,
      newPosition: newPosition as AfterburnerPosition,
      firstQualifyingSession: firstQualifyingSession!,
      firstQualifyingClose,
      firstQualifyingSma100,
      confirmationSession: confirmationSession!,
      closePrice,
      sma100,
      executionSession: executionSession!,
      executionAt: new Date(executionAt!).toISOString(),
      source: "reconstructed_audit" as const,
      createdAt: "",
    };
  });
  const keys = new Set(rows.map((row) => `${row.type}:${row.confirmationSession}`));
  if (keys.size !== rows.length) {
    throw new Error("AFTERBURNER audit seed contains duplicate signal dates.");
  }
  return rows;
}

export function getAfterburnerAuditSeed(): AfterburnerSignalLedgerInsert[] {
  if (!seedRowsCache) {
    const rows = parseAfterburnerAuditSeed(readFileSync(AUDIT_SEED_PATH, "utf8"));
    if (
      rows.length !== 89
      || rows.filter((row) => row.type === "BUY").length !== 44
      || rows.filter((row) => row.type === "SELL").length !== 45
    ) {
      throw new Error("AFTERBURNER audit seed does not match the reconciled Stage 2 signal count.");
    }
    seedRowsCache = rows;
  }
  return seedRowsCache.map((row) => ({ ...row }));
}

async function initializeLedger(queryable: LedgerQueryable): Promise<void> {
  const createdAt = new Date().toISOString();
  for (const row of getAfterburnerAuditSeed()) {
    await insertAfterburnerSignalLedgerEntry(queryable, {
      ...row,
      createdAt,
    }, SEED_SOURCE_REFERENCE);
  }
}

export async function ensureAfterburnerSignalLedger(queryable: LedgerQueryable): Promise<void> {
  const key = queryable as object;
  let initialization = initializedPools.get(key);
  if (!initialization) {
    initialization = initializeLedger(queryable);
    initializedPools.set(key, initialization);
  }
  try {
    await initialization;
  } catch (error) {
    initializedPools.delete(key);
    throw error;
  }
}

export async function insertAfterburnerSignalLedgerEntry(
  queryable: LedgerQueryable,
  entry: AfterburnerSignalLedgerInsert,
  sourceReference: string | null = null,
): Promise<number | null> {
  const inserted = await queryable.query(
    `INSERT INTO afterburner_signal_history
      (strategy_id, signal_type, previous_position, new_position,
       first_qualifying_session, first_qualifying_close, first_qualifying_sma100,
       confirmation_session, close_price, sma100, execution_session, execution_at,
       source, source_reference, created_at)
     VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8::date, $9, $10,
             $11::date, $12::timestamptz, $13, $14, $15::timestamptz)
      ON CONFLICT (strategy_id, confirmation_session) DO NOTHING
      RETURNING signal_id`,
    [
      AFTERBURNER_STRATEGY_ID,
      entry.type,
      entry.previousPosition,
      entry.newPosition,
      entry.firstQualifyingSession,
      entry.firstQualifyingClose,
      entry.firstQualifyingSma100,
      entry.confirmationSession,
      entry.closePrice,
      entry.sma100,
      entry.executionSession,
      entry.executionAt,
      entry.source,
      sourceReference,
      entry.createdAt || new Date().toISOString(),
    ],
  );
  const insertedId = Number(inserted.rows[0]?.["signal_id"]);
  if (Number.isSafeInteger(insertedId) && insertedId > 0) return insertedId;
  if (entry.source !== "live_worker") return null;
  const existing = await queryable.query(
    `SELECT signal_id
       FROM afterburner_signal_history
      WHERE strategy_id = $1 AND confirmation_session = $2::date`,
    [AFTERBURNER_STRATEGY_ID, entry.confirmationSession],
  );
  const existingId = Number(existing.rows[0]?.["signal_id"]);
  return Number.isSafeInteger(existingId) && existingId > 0 ? existingId : null;
}

export function liveAfterburnerSignalToLedgerEntry(
  signal: AfterburnerSignal,
  candles: readonly AfterburnerDailyClose[],
  createdAt: string,
): AfterburnerSignalLedgerInsert {
  const confirmationIndex = candles.findIndex(
    (candle) => candle.sessionDate === signal.confirmationSession,
  );
  const firstCandle = confirmationIndex > 0 ? candles[confirmationIndex - 1] : null;
  const confirmationCandle = confirmationIndex > 0 ? candles[confirmationIndex] : null;
  const smaValues = calculateSma100(candles);
  const firstSma = confirmationIndex > 0 ? smaValues[confirmationIndex - 1] : null;
  const confirmationSma = confirmationIndex > 0 ? smaValues[confirmationIndex] : null;
  const expectedDirection = signal.type === "BUY" ? "above" : "below";
  if (
    !firstCandle
    || !confirmationCandle
    || classifyV5Close(firstCandle.close, firstSma ?? null) !== expectedDirection
    || classifyV5Close(confirmationCandle.close, confirmationSma ?? null) !== expectedDirection
    || Math.abs(confirmationCandle.close - signal.closePrice) > 0.00000001
    || Math.abs((confirmationSma ?? 0) - signal.sma100) > 0.00000001
    || (signal.type === "BUY"
      ? signal.sellAsset !== "VOO" || signal.targetPosition !== "SPXL"
      : signal.sellAsset !== "SPXL" || signal.targetPosition !== "VOO")
  ) {
    throw new Error("AFTERBURNER live signal does not match two validated consecutive daily closes.");
  }
  const executionDateParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: AFTERBURNER_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(signal.executionAt));
  const part = (type: string) => executionDateParts.find((value) => value.type === type)?.value;
  const executionSession = `${part("year")}-${part("month")}-${part("day")}`;
  if (executionSession <= signal.confirmationSession) {
    throw new Error("AFTERBURNER signal execution session is not after confirmation.");
  }
  return {
    type: signal.type,
    previousPosition: signal.sellAsset,
    newPosition: signal.targetPosition,
    firstQualifyingSession: firstCandle.sessionDate,
    firstQualifyingClose: firstCandle.close,
    firstQualifyingSma100: firstSma!,
    confirmationSession: signal.confirmationSession,
    closePrice: signal.closePrice,
    sma100: signal.sma100,
    executionSession,
    executionAt: new Date(signal.executionAt).toISOString(),
    source: "live_worker",
    createdAt,
  };
}

export async function readAfterburnerSignalHistory(
  queryable: LedgerQueryable,
  limit = 500,
): Promise<AfterburnerSignalHistoryEntry[]> {
  await ensureAfterburnerSignalLedger(queryable);
  const result = await queryable.query(
    `SELECT signal_id, signal_type, previous_position, new_position,
            first_qualifying_session, first_qualifying_close, first_qualifying_sma100,
            confirmation_session, close_price, sma100, execution_session,
            execution_at, source, created_at
       FROM afterburner_signal_history
      WHERE strategy_id = $1
      ORDER BY confirmation_session DESC, signal_id DESC
      LIMIT $2`,
    [AFTERBURNER_STRATEGY_ID, Math.max(1, Math.min(2_000, Math.floor(limit)))],
  );
  return result.rows.map((row) => ({
    signalId: Number(row["signal_id"]),
    type: row["signal_type"] as "BUY" | "SELL",
    previousPosition: row["previous_position"] as AfterburnerPosition,
    newPosition: row["new_position"] as AfterburnerPosition,
    firstQualifyingSession: dateOnly(row["first_qualifying_session"]),
    firstQualifyingClose: Number(row["first_qualifying_close"]),
    firstQualifyingSma100: Number(row["first_qualifying_sma100"]),
    confirmationSession: dateOnly(row["confirmation_session"]),
    closePrice: Number(row["close_price"]),
    sma100: Number(row["sma100"]),
    executionSession: dateOnly(row["execution_session"]),
    executionAt: isoDateTime(row["execution_at"]),
    source: row["source"] as AfterburnerSignalSource,
    createdAt: isoDateTime(row["created_at"]),
  }));
}

function dateOnly(value: unknown): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  throw new Error("AFTERBURNER signal ledger contains an invalid session date.");
}

function isoDateTime(value: unknown): string {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) throw new Error("AFTERBURNER signal ledger contains an invalid timestamp.");
  return date.toISOString();
}
