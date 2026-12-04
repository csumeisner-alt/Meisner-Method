export const AFTERBURNER_STRATEGY_ID = "V5" as const;
export const AFTERBURNER_STRATEGY_NAME = "AFTERBURNER 1" as const;
export const AFTERBURNER_SMA_PERIOD = 100;
export const AFTERBURNER_TIME_ZONE = "America/New_York" as const;

export type AfterburnerPosition = "SPXL" | "VOO";
export type AfterburnerDirection = "above" | "below";
export type AfterburnerSignalType = "BUY" | "SELL";
export type AfterburnerInitializationStatus =
  | "uninitialized"
  | "initialized"
  | "manual_initialization_required";
export type AfterburnerDataStatus = "available" | "unavailable";

export interface AfterburnerDailyClose {
  sessionDate: string;
  timestamp: number;
  close: number;
  nextSessionOpenAt: string;
}

export interface ValidatedAfterburnerHistory {
  symbol: "VOO";
  source: "Yahoo Finance" | "Meisner Method recorded closes";
  timezone: typeof AFTERBURNER_TIME_ZONE;
  interval: "1d";
  fetchedAt: string;
  sourceResponseAt: string;
  sourceCacheAgeSeconds: number;
  sourceMaxAgeSeconds: number;
  sourceStaleWhileRevalidateSeconds: number;
  crossCheckSession: string;
  crossCheckClose: number;
  latestCompletedSession: string;
  expectedSessions: string[];
  candles: AfterburnerDailyClose[];
  /** Newer completed session whose official close the provider has not published yet. */
  awaitingOfficialCloseSession?: string;
  awaitingSnapshotSession?: string;
  priceBasis?: "live_quote_cutoff";
  baselineThroughSession?: string;
  latestPriceSource?: "historical_baseline" | "live_quote" | "closing_minute";
  latestPriceObservedAt?: string | null;
  latestPriceCapturedAt?: string | null;
}

export interface AfterburnerSignal {
  type: AfterburnerSignalType;
  confirmationSession: string;
  closePrice: number;
  sma100: number;
  sellAsset: AfterburnerPosition;
  buyAsset: AfterburnerPosition;
  targetPosition: AfterburnerPosition;
  executionAt: string;
}

export interface AfterburnerStrategyState {
  strategyId: typeof AFTERBURNER_STRATEGY_ID;
  initializationStatus: AfterburnerInitializationStatus;
  dataStatus: AfterburnerDataStatus;
  currentPosition: AfterburnerPosition | null;
  lastProcessedSession: string | null;
  pendingDirection: AfterburnerDirection | null;
  pendingSession: string | null;
  latestCompletedSession: string | null;
  lastSignal: AfterburnerSignal | null;
  updatedAt: string | null;
}

export interface AfterburnerEngineResult {
  state: AfterburnerStrategyState;
  signals: AfterburnerSignal[];
  initializedFromHistory: boolean;
  reason:
    | "ready"
    | "insufficient_history"
    | "no_confirmed_regime"
    | "history_gap"
    | "no_new_sessions";
}

export class InvalidAfterburnerHistoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidAfterburnerHistoryError";
  }
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp)
    && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function easternDateTimeAt(epochSeconds: number): { date: string; time: string } | null {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: AFTERBURNER_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(epochSeconds * 1000));
    const get = (type: string) => parts.find((part) => part.type === type)?.value;
    const year = get("year");
    const month = get("month");
    const day = get("day");
    const hour = get("hour");
    const minute = get("minute");
    const second = get("second");
    return year && month && day && hour && minute && second
      ? { date: `${year}-${month}-${day}`, time: `${hour}:${minute}:${second}` }
      : null;
  } catch {
    return null;
  }
}

export function validateAfterburnerHistory(
  value: unknown,
  nowMs = Date.now(),
): ValidatedAfterburnerHistory {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InvalidAfterburnerHistoryError("The VOO history response is not an object.");
  }
  const input = value as Record<string, unknown>;
  const recorded = input["source"] === "Meisner Method recorded closes";
  if (
    input["symbol"] !== "VOO"
    || (!recorded && input["source"] !== "Yahoo Finance")
    || input["timezone"] !== AFTERBURNER_TIME_ZONE
    || input["interval"] !== "1d"
    || !isCalendarDate(input["latestCompletedSession"])
    || typeof input["fetchedAt"] !== "string"
    || !Number.isFinite(Date.parse(input["fetchedAt"]))
    || Date.parse(input["fetchedAt"]) > nowMs + 60_000
    || nowMs - Date.parse(input["fetchedAt"]) > 20 * 60_000
    || typeof input["sourceResponseAt"] !== "string"
    || !Number.isFinite(Date.parse(input["sourceResponseAt"]))
    || Date.parse(input["sourceResponseAt"]) > nowMs + 60_000
    || nowMs - Date.parse(input["sourceResponseAt"]) > 2 * 60_000
    || !Number.isInteger(input["sourceCacheAgeSeconds"])
    || (input["sourceCacheAgeSeconds"] as number) < 0
    || (input["sourceCacheAgeSeconds"] as number) > 30
    || !Number.isInteger(input["sourceMaxAgeSeconds"])
    || (input["sourceMaxAgeSeconds"] as number) < (recorded ? 0 : 1)
    || !Number.isInteger(input["sourceStaleWhileRevalidateSeconds"])
    || (input["sourceStaleWhileRevalidateSeconds"] as number) < 0
    || (input["sourceCacheAgeSeconds"] as number)
      > (input["sourceMaxAgeSeconds"] as number) + (input["sourceStaleWhileRevalidateSeconds"] as number)
    || input["crossCheckSession"] !== input["latestCompletedSession"]
    || typeof input["crossCheckClose"] !== "number"
    || !Number.isFinite(input["crossCheckClose"])
    || (input["crossCheckClose"] as number) <= 0
    || !Array.isArray(input["expectedSessions"])
    || !Array.isArray(input["candles"])
  ) {
    throw new InvalidAfterburnerHistoryError("The VOO history response is invalid or stale.");
  }

  const expectedSessions = input["expectedSessions"] as unknown[];
  const rawCandles = input["candles"] as unknown[];
  if (
    expectedSessions.length !== rawCandles.length
    || expectedSessions.length === 0
  ) {
    throw new InvalidAfterburnerHistoryError("The VOO history is incomplete or empty.");
  }

  const candles: AfterburnerDailyClose[] = [];
  let previousDate = "";
  for (let index = 0; index < expectedSessions.length; index += 1) {
    const expectedDate = expectedSessions[index];
    const rawCandle = rawCandles[index];
    if (
      !isCalendarDate(expectedDate)
      || expectedDate <= previousDate
      || !rawCandle
      || typeof rawCandle !== "object"
      || Array.isArray(rawCandle)
    ) {
      throw new InvalidAfterburnerHistoryError("The VOO session calendar is invalid.");
    }
    const candle = rawCandle as Record<string, unknown>;
    const timestamp = candle["timestamp"];
    const close = candle["close"];
    const nextSessionOpenAt = candle["nextSessionOpenAt"];
    const localDateTime = Number.isSafeInteger(timestamp)
      ? easternDateTimeAt(timestamp as number)
      : null;
    if (
      candle["sessionDate"] !== expectedDate
      || !Number.isSafeInteger(timestamp)
      || (timestamp as number) <= 0
      || localDateTime?.date !== expectedDate
      || localDateTime?.time !== "00:00:00"
      || typeof close !== "number"
      || !Number.isFinite(close)
      || close <= 0
      || typeof nextSessionOpenAt !== "string"
      || !Number.isFinite(Date.parse(nextSessionOpenAt))
    ) {
      throw new InvalidAfterburnerHistoryError(`The VOO daily candle for ${expectedDate} is invalid.`);
    }
    candles.push({
      sessionDate: expectedDate,
      timestamp: timestamp as number,
      close,
      nextSessionOpenAt: new Date(nextSessionOpenAt).toISOString(),
    });
    previousDate = expectedDate;
  }

  if (previousDate !== input["latestCompletedSession"]) {
    throw new InvalidAfterburnerHistoryError("VOO history does not include the latest completed XNYS session.");
  }
  if (Math.abs(candles.at(-1)!.close - (input["crossCheckClose"] as number)) > 0.000001) {
    throw new InvalidAfterburnerHistoryError("The latest VOO close does not match Yahoo's fresh daily-chart cross-check.");
  }
  const awaiting = input["awaitingOfficialCloseSession"];
  if (
    awaiting !== undefined
    && (!isCalendarDate(awaiting) || awaiting <= (input["latestCompletedSession"] as string))
  ) {
    throw new InvalidAfterburnerHistoryError("The pending official VOO close date is invalid.");
  }
  if (recorded && (
    input["priceBasis"] !== "live_quote_cutoff"
    || !isCalendarDate(input["baselineThroughSession"])
    || (input["baselineThroughSession"] as string) > (input["latestCompletedSession"] as string)
    || !["historical_baseline", "live_quote", "closing_minute"].includes(String(input["latestPriceSource"]))
    || (input["awaitingSnapshotSession"] !== undefined
      && (!isCalendarDate(input["awaitingSnapshotSession"])
        || input["awaitingSnapshotSession"] <= (input["latestCompletedSession"] as string)))
  )) throw new InvalidAfterburnerHistoryError("The recorded closing-price provenance is invalid.");

  return {
    symbol: "VOO",
    source: recorded ? "Meisner Method recorded closes" : "Yahoo Finance",
    timezone: AFTERBURNER_TIME_ZONE,
    interval: "1d",
    fetchedAt: new Date(input["fetchedAt"]).toISOString(),
    sourceResponseAt: new Date(input["sourceResponseAt"]).toISOString(),
    sourceCacheAgeSeconds: input["sourceCacheAgeSeconds"] as number,
    sourceMaxAgeSeconds: input["sourceMaxAgeSeconds"] as number,
    sourceStaleWhileRevalidateSeconds: input["sourceStaleWhileRevalidateSeconds"] as number,
    crossCheckSession: input["crossCheckSession"] as string,
    crossCheckClose: input["crossCheckClose"] as number,
    latestCompletedSession: input["latestCompletedSession"],
    expectedSessions: expectedSessions as string[],
    candles,
    ...(typeof awaiting === "string" ? { awaitingOfficialCloseSession: awaiting } : {}),
    ...(recorded ? {
      priceBasis: "live_quote_cutoff" as const,
      baselineThroughSession: input["baselineThroughSession"] as string,
      latestPriceSource: input["latestPriceSource"] as ValidatedAfterburnerHistory["latestPriceSource"],
      latestPriceObservedAt: input["latestPriceObservedAt"] as string | null,
      latestPriceCapturedAt: input["latestPriceCapturedAt"] as string | null,
      ...(typeof input["awaitingSnapshotSession"] === "string"
        ? { awaitingSnapshotSession: input["awaitingSnapshotSession"] } : {}),
    } : {}),
  };
}

export function calculateSma100(candles: readonly AfterburnerDailyClose[]): Array<number | null> {
  const values: Array<number | null> = Array(candles.length).fill(null);
  let rollingTotal = 0;
  for (let index = 0; index < candles.length; index += 1) {
    rollingTotal += candles[index]!.close;
    if (index >= AFTERBURNER_SMA_PERIOD) {
      rollingTotal -= candles[index - AFTERBURNER_SMA_PERIOD]!.close;
    }
    if (index >= AFTERBURNER_SMA_PERIOD - 1) {
      values[index] = rollingTotal / AFTERBURNER_SMA_PERIOD;
    }
  }
  return values;
}

export function classifyV5Close(close: number, sma100: number | null): AfterburnerDirection | null {
  if (sma100 == null) return null;
  if (close > sma100) return "above";
  if (close < sma100) return "below";
  return null;
}

function positionFor(direction: AfterburnerDirection): AfterburnerPosition {
  return direction === "above" ? "SPXL" : "VOO";
}

function makeSignal(
  direction: AfterburnerDirection,
  candle: AfterburnerDailyClose,
  sma100: number,
  currentPosition: AfterburnerPosition,
): AfterburnerSignal {
  const targetPosition = positionFor(direction);
  return {
    type: direction === "above" ? "BUY" : "SELL",
    confirmationSession: candle.sessionDate,
    closePrice: candle.close,
    sma100,
    sellAsset: currentPosition,
    buyAsset: targetPosition,
    targetPosition,
    executionAt: candle.nextSessionOpenAt,
  };
}

function emptyState(now: () => Date): AfterburnerStrategyState {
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
    updatedAt: now().toISOString(),
  };
}

export function initializeAfterburnerFromHistory(
  history: ValidatedAfterburnerHistory,
  now: () => Date = () => new Date(),
): AfterburnerEngineResult {
  const state = emptyState(now);
  state.latestCompletedSession = history.latestCompletedSession;
  state.lastProcessedSession = history.latestCompletedSession;
  state.dataStatus = history.candles.length >= AFTERBURNER_SMA_PERIOD ? "available" : "unavailable";

  if (history.candles.length < AFTERBURNER_SMA_PERIOD + 1) {
    state.initializationStatus = "manual_initialization_required";
    return { state, signals: [], initializedFromHistory: false, reason: "insufficient_history" };
  }

  const smaValues = calculateSma100(history.candles);
  let currentPosition: AfterburnerPosition | null = null;
  let pendingDirection: AfterburnerDirection | null = null;
  let pendingSession: string | null = null;

  for (let index = AFTERBURNER_SMA_PERIOD - 1; index < history.candles.length; index += 1) {
    const candle = history.candles[index]!;
    const direction = classifyV5Close(candle.close, smaValues[index] ?? null);
    if (!direction) {
      pendingDirection = null;
      pendingSession = null;
      continue;
    }

    const targetPosition = positionFor(direction);
    if (currentPosition === targetPosition) {
      pendingDirection = null;
      pendingSession = null;
      continue;
    }
    if (pendingDirection === direction) {
      // Historical reconstruction establishes the current position without
      // creating a new signal or notification.
      currentPosition = targetPosition;
      pendingDirection = null;
      pendingSession = null;
      continue;
    }
    pendingDirection = direction;
    pendingSession = candle.sessionDate;
  }

  if (!currentPosition) {
    state.initializationStatus = "manual_initialization_required";
    state.pendingDirection = pendingDirection;
    state.pendingSession = pendingSession;
    return { state, signals: [], initializedFromHistory: false, reason: "no_confirmed_regime" };
  }

  state.initializationStatus = "initialized";
  state.currentPosition = currentPosition;
  state.pendingDirection = pendingDirection;
  state.pendingSession = pendingSession;
  return { state, signals: [], initializedFromHistory: true, reason: "ready" };
}

export function advanceAfterburnerState(
  history: ValidatedAfterburnerHistory,
  persisted: AfterburnerStrategyState,
  now: () => Date = () => new Date(),
): AfterburnerEngineResult {
  if (persisted.initializationStatus !== "initialized" || !persisted.currentPosition) {
    return initializeAfterburnerFromHistory(history, now);
  }

  if (
    persisted.lastProcessedSession
    && persisted.lastProcessedSession > history.latestCompletedSession
  ) {
    // The provider is temporarily behind the already-processed session (for
    // example, an official close briefly published then withdrawn). Keep the
    // saved state as-is; never regress or re-evaluate older sessions.
    return { state: { ...persisted }, signals: [], initializedFromHistory: false, reason: "no_new_sessions" };
  }

  const state: AfterburnerStrategyState = {
    ...persisted,
    dataStatus: history.candles.length >= AFTERBURNER_SMA_PERIOD ? "available" : "unavailable",
    latestCompletedSession: history.latestCompletedSession,
    updatedAt: now().toISOString(),
  };
  const lastProcessedIndex = history.candles.findIndex(
    (candle) => candle.sessionDate === persisted.lastProcessedSession,
  );
  if (lastProcessedIndex < 0) {
    state.dataStatus = "unavailable";
    return { state, signals: [], initializedFromHistory: false, reason: "history_gap" };
  }

  if (lastProcessedIndex === history.candles.length - 1) {
    return { state, signals: [], initializedFromHistory: false, reason: "no_new_sessions" };
  }

  const smaValues = calculateSma100(history.candles);
  const signals: AfterburnerSignal[] = [];
  let currentPosition = persisted.currentPosition;
  let pendingDirection = persisted.pendingDirection;
  let pendingSession = persisted.pendingSession;

  if (
    pendingDirection
    && (lastProcessedIndex < 0 || pendingSession !== history.candles[lastProcessedIndex]!.sessionDate)
  ) {
    pendingDirection = null;
    pendingSession = null;
  }

  for (let index = lastProcessedIndex + 1; index < history.candles.length; index += 1) {
    const candle = history.candles[index]!;
    const sma100 = smaValues[index];
    if (sma100 == null) {
      state.dataStatus = "unavailable";
      state.lastProcessedSession = candle.sessionDate;
      continue;
    }
    const direction = classifyV5Close(candle.close, sma100);
    if (!direction) {
      pendingDirection = null;
      pendingSession = null;
    } else {
      const targetPosition = positionFor(direction);
      if (targetPosition === currentPosition) {
        pendingDirection = null;
        pendingSession = null;
      } else if (
        pendingDirection === direction
        && pendingSession === history.candles[index - 1]!.sessionDate
      ) {
        const signal = makeSignal(direction, candle, sma100, currentPosition);
        signals.push(signal);
        currentPosition = targetPosition;
        pendingDirection = null;
        pendingSession = null;
      } else {
        pendingDirection = direction;
        pendingSession = candle.sessionDate;
      }
    }
    state.lastProcessedSession = candle.sessionDate;
  }

  state.currentPosition = currentPosition;
  state.pendingDirection = pendingDirection;
  state.pendingSession = pendingSession;
  state.lastSignal = signals.at(-1) ?? persisted.lastSignal;
  state.dataStatus = history.candles.length >= AFTERBURNER_SMA_PERIOD ? "available" : "unavailable";
  return {
    state,
    signals,
    initializedFromHistory: false,
    reason: signals.length > 0 || history.latestCompletedSession !== persisted.lastProcessedSession
      ? "ready"
      : "no_new_sessions",
  };
}
