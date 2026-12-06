export const MOON1_STRATEGY_ID = "MOON_1" as const;
export const MOON1_SMA_PERIOD = 100;
export const MOON1_RECOVERY_DECLINE_FRACTION = 0.08;
export const MOON1_RECOVERY_BREAKOUT_FRACTION = 0.01;
export const MOON1_RECOVERY_LOOKBACK_SESSIONS = 5;
export const MOON1_RECOVERY_WINDOW_SESSIONS = 5;

export type Moon1Position = "VOO" | "SPXL";
export type Moon1SignalType = "BUY" | "SELL";
export type Moon1SignalReason = "sma100" | "recovery_override";

export interface Moon1DailyBar {
  sessionDate: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  nextSessionOpenAt: string;
}

export interface ValidatedMoon1History {
  sourceResponseAt: string;
  sourceCacheAgeSeconds: number;
  sourceMaxAgeSeconds: number;
  sourceStaleWhileRevalidateSeconds: number;
  latestCompletedSession: string;
  expectedSessions: string[];
  vooCandles: Moon1DailyBar[];
  spxlCandles: Moon1DailyBar[];
}

export interface Moon1Signal {
  type: Moon1SignalType;
  reason: Moon1SignalReason;
  confirmationSession: string;
  firstQualifyingSession: string | null;
  confirmationVooClose: number;
  sma100: number | null;
  confirmationSpxlClose: number;
  recoveryDeclineSession: string | null;
  previousPosition: Moon1Position;
  newPosition: Moon1Position;
  executionSession: string;
  executionAt: string;
  executionPrice: number | null;
}

export interface Moon1DailyPoint {
  sessionDate: string;
  vooClose: number;
  sma100: number | null;
  spxlClose: number;
  spxlFiveSessionReturn: number | null;
  spxlPriorTwoCloseHigh: number | null;
  recoveryWindowActive: boolean;
  position: Moon1Position;
  portfolioValue: number;
}

export interface Moon1Trade {
  signal: Moon1Signal;
  executionPrice: number;
  portfolioValueAfterExecution: number;
}

export interface Moon1EngineResult {
  currentPosition: Moon1Position;
  lastProcessedSession: string;
  latestCompletedSession: string;
  pendingSignal: Moon1Signal | null;
  signals: Moon1Signal[];
  trades: Moon1Trade[];
  chartPoints: Moon1DailyPoint[];
  performance: {
    startingValue: number;
    currentValue: number;
    totalReturnPercent: number;
    maximumDrawdownPercent: number;
  };
}

export class InvalidMoon1HistoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidMoon1HistoryError";
  }
}

function isCalendarDate(value: unknown): value is string {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00.000Z`))
    && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
}

function parseBar(value: unknown, sessionDate: string, previousDate: string): Moon1DailyBar {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InvalidMoon1HistoryError(`Daily candle for ${sessionDate} is invalid.`);
  }
  const bar = value as Record<string, unknown>;
  const numeric = ["timestamp", "open", "high", "low", "close"] as const;
  if (
    bar["sessionDate"] !== sessionDate
    || !Number.isSafeInteger(bar["timestamp"])
    || (bar["timestamp"] as number) <= 0
    || !isCalendarDate(sessionDate)
    || sessionDate <= previousDate
    || numeric.slice(1).some((key) => (
      typeof bar[key] !== "number"
      || !Number.isFinite(bar[key])
      || (bar[key] as number) <= 0
    ))
    || typeof bar["nextSessionOpenAt"] !== "string"
    || !Number.isFinite(Date.parse(bar["nextSessionOpenAt"]))
    || (bar["high"] as number) < Math.max(bar["open"] as number, bar["close"] as number, bar["low"] as number)
    || (bar["low"] as number) > Math.min(bar["open"] as number, bar["close"] as number, bar["high"] as number)
  ) {
    throw new InvalidMoon1HistoryError(`Daily candle for ${sessionDate} is invalid or out of order.`);
  }
  return {
    sessionDate,
    timestamp: bar["timestamp"] as number,
    open: bar["open"] as number,
    high: bar["high"] as number,
    low: bar["low"] as number,
    close: bar["close"] as number,
    nextSessionOpenAt: new Date(bar["nextSessionOpenAt"]).toISOString(),
  };
}

function dateTimeInNewYork(value: string): { date: string; hour: string; minute: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value;
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    hour: part("hour") ?? "",
    minute: part("minute") ?? "",
  };
}

export function validateMoon1History(
  value: unknown,
  nowMs = Date.now(),
): ValidatedMoon1History {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InvalidMoon1HistoryError("MOON 1 market history is not an object.");
  }
  const input = value as Record<string, unknown>;
  const responseAt = typeof input["sourceResponseAt"] === "string"
    ? Date.parse(input["sourceResponseAt"])
    : NaN;
  const cacheAge = input["sourceCacheAgeSeconds"];
  const maxAge = input["sourceMaxAgeSeconds"];
  const staleWhileRevalidate = input["sourceStaleWhileRevalidateSeconds"];
  const expected = input["expectedSessions"];
  const rawVoo = input["vooCandles"];
  const rawSpxl = input["spxlCandles"];
  const latest = input["latestCompletedSession"];
  if (
    !Number.isFinite(responseAt)
    || responseAt > nowMs + 60_000
    || nowMs - responseAt > 120_000
    || !Number.isInteger(cacheAge)
    || (cacheAge as number) < 0
    || (cacheAge as number) > 30
    || !Number.isInteger(maxAge)
    || (maxAge as number) < 1
    || !Number.isInteger(staleWhileRevalidate)
    || (staleWhileRevalidate as number) < 0
    || (cacheAge as number) > (maxAge as number) + (staleWhileRevalidate as number)
    || !isCalendarDate(latest)
    || !Array.isArray(expected)
    || !Array.isArray(rawVoo)
    || !Array.isArray(rawSpxl)
    || expected.length === 0
    || expected.at(-1) !== latest
    || rawVoo.length !== expected.length
    || rawSpxl.length !== expected.length
  ) {
    throw new InvalidMoon1HistoryError("MOON 1 market history is incomplete or stale.");
  }

  const expectedSessions = expected as unknown[];
  const vooCandles: Moon1DailyBar[] = [];
  const spxlCandles: Moon1DailyBar[] = [];
  let previousDate = "";
  for (let index = 0; index < expectedSessions.length; index += 1) {
    const sessionDate = expectedSessions[index];
    if (!isCalendarDate(sessionDate) || sessionDate <= previousDate) {
      throw new InvalidMoon1HistoryError("MOON 1 session calendar is invalid.");
    }
    vooCandles.push(parseBar(rawVoo[index], sessionDate, previousDate));
    spxlCandles.push(parseBar(rawSpxl[index], sessionDate, previousDate));
    const nextOpen = dateTimeInNewYork(vooCandles[index]!.nextSessionOpenAt);
    if (
      nextOpen.hour !== "09"
      || nextOpen.minute !== "30"
      || (index < expectedSessions.length - 1 && nextOpen.date !== expectedSessions[index + 1])
      || (index === expectedSessions.length - 1 && nextOpen.date <= sessionDate)
    ) {
      throw new InvalidMoon1HistoryError(`Next regular-session open is invalid for ${sessionDate}.`);
    }
    previousDate = sessionDate;
  }
  if (previousDate !== latest) {
    throw new InvalidMoon1HistoryError("MOON 1 history does not include its latest completed session.");
  }

  return {
    sourceResponseAt: new Date(responseAt).toISOString(),
    sourceCacheAgeSeconds: cacheAge as number,
    sourceMaxAgeSeconds: maxAge as number,
    sourceStaleWhileRevalidateSeconds: staleWhileRevalidate as number,
    latestCompletedSession: latest,
    expectedSessions: expectedSessions as string[],
    vooCandles,
    spxlCandles,
  };
}

export function buildMoon1PriceChart(history: ValidatedMoon1History): Array<{
  sessionDate: string;
  vooClose: number;
  sma100: number | null;
  spxlClose: number;
}> {
  const vooIndex = new Map(history.vooCandles.map((bar, index) => [bar.sessionDate, index]));
  const spxlIndex = new Map(history.spxlCandles.map((bar, index) => [bar.sessionDate, index]));
  const sma100 = calculateSma(history.vooCandles);
  return history.expectedSessions.map((sessionDate) => {
    const vooPosition = vooIndex.get(sessionDate);
    const spxlPosition = spxlIndex.get(sessionDate);
    if (vooPosition === undefined || spxlPosition === undefined) {
      throw new InvalidMoon1HistoryError(`VOO or SPXL data is missing for ${sessionDate}.`);
    }
    return {
      sessionDate,
      vooClose: history.vooCandles[vooPosition]!.close,
      sma100: sma100[vooPosition] ?? null,
      spxlClose: history.spxlCandles[spxlPosition]!.close,
    };
  });
}

function calculateSma(candles: readonly Moon1DailyBar[]): Array<number | null> {
  const values: Array<number | null> = Array(candles.length).fill(null);
  let sum = 0;
  for (let index = 0; index < candles.length; index += 1) {
    sum += candles[index]!.close;
    if (index >= MOON1_SMA_PERIOD) sum -= candles[index - MOON1_SMA_PERIOD]!.close;
    if (index >= MOON1_SMA_PERIOD - 1) values[index] = sum / MOON1_SMA_PERIOD;
  }
  return values;
}

function priceFor(position: Moon1Position, bars: { voo: Moon1DailyBar; spxl: Moon1DailyBar }, field: "open" | "close") {
  return position === "VOO" ? bars.voo[field] : bars.spxl[field];
}

function makeSignal(
  type: Moon1SignalType,
  reason: Moon1SignalReason,
  frame: Array<{ date: string; voo: Moon1DailyBar; spxl: Moon1DailyBar }>,
  index: number,
  sma100: number | null,
  previousPosition: Moon1Position,
  recoveryDeclineSession: string | null = null,
): Moon1Signal {
  const current = frame[index]!;
  const next = frame[index + 1];
  const newPosition = type === "BUY" ? "SPXL" : "VOO";
  const executionAt = current.voo.nextSessionOpenAt;
  const executionDateParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(executionAt));
  const executionPart = (type: string) => executionDateParts.find((part) => part.type === type)?.value;
  const executionSession = next?.date
    ?? `${executionPart("year")}-${executionPart("month")}-${executionPart("day")}`;
  return {
    type,
    reason,
    confirmationSession: current.date,
    firstQualifyingSession: reason === "sma100" ? frame[index - 1]?.date ?? null : null,
    confirmationVooClose: current.voo.close,
    sma100,
    confirmationSpxlClose: current.spxl.close,
    recoveryDeclineSession,
    previousPosition,
    newPosition,
    executionSession,
    executionAt,
    executionPrice: next ? priceFor(newPosition, next, "open") : null,
  };
}

export function replayMoon1History(history: ValidatedMoon1History): Moon1EngineResult {
  const vooIndex = new Map(history.vooCandles.map((bar, index) => [bar.sessionDate, index]));
  const spxlIndex = new Map(history.spxlCandles.map((bar, index) => [bar.sessionDate, index]));
  const sharedDates = history.expectedSessions.filter((date) => vooIndex.has(date) && spxlIndex.has(date));
  if (sharedDates.length === 0 || sharedDates.at(-1) !== history.latestCompletedSession) {
    throw new InvalidMoon1HistoryError("VOO and SPXL history do not share a latest completed session.");
  }
  const vooSma = calculateSma(history.vooCandles);
  const frame = sharedDates.map((date) => ({
    date,
    voo: history.vooCandles[vooIndex.get(date)!]!,
    spxl: history.spxlCandles[spxlIndex.get(date)!]!,
    vooSma: vooSma[vooIndex.get(date)!] ?? null,
  }));

  let currentPosition: Moon1Position = "VOO";
  let pendingSignal: Moon1Signal | null = null;
  let recoveryUsedThisEpisode = false;
  let recoveryWindow: { declineIndex: number; expiresAfterIndex: number } | null = null;
  let aboveCount = 0;
  let belowCount = 0;
  let portfolioValue = 100;
  let peakValue = 100;
  let maximumDrawdownPercent = 0;
  const signals: Moon1Signal[] = [];
  const trades: Moon1Trade[] = [];
  const chartPoints: Moon1DailyPoint[] = [];

  for (let index = 0; index < frame.length; index += 1) {
    const day = frame[index]!;
    const previousDay = frame[index - 1];
    if (previousDay) {
      const overnightRatio = priceFor(currentPosition, day, "open")
        / priceFor(currentPosition, previousDay, "close");
      if (!Number.isFinite(overnightRatio) || overnightRatio <= 0) {
        throw new InvalidMoon1HistoryError(`Invalid ${currentPosition} overnight return on ${day.date}.`);
      }
      portfolioValue *= overnightRatio;
    }

    if (pendingSignal && pendingSignal.executionSession === day.date) {
      const executionPrice = priceFor(pendingSignal.newPosition, day, "open");
      currentPosition = pendingSignal.newPosition;
      trades.push({
        signal: { ...pendingSignal, executionPrice },
        executionPrice,
        portfolioValueAfterExecution: portfolioValue,
      });
      pendingSignal = null;
      recoveryWindow = null;
      if (currentPosition === "VOO") recoveryUsedThisEpisode = false;
    }

    const dayReturn = priceFor(currentPosition, day, "close") / priceFor(currentPosition, day, "open");
    if (!Number.isFinite(dayReturn) || dayReturn <= 0) {
      throw new InvalidMoon1HistoryError(`Invalid ${currentPosition} regular-session return on ${day.date}.`);
    }
    portfolioValue *= dayReturn;
    peakValue = Math.max(peakValue, portfolioValue);
    const drawdown = peakValue > 0 ? (portfolioValue / peakValue - 1) * 100 : 0;
    maximumDrawdownPercent = Math.min(maximumDrawdownPercent, drawdown);

    let fiveSessionReturn: number | null = null;
    let priorTwoCloseHigh: number | null = null;
    if (index >= MOON1_RECOVERY_LOOKBACK_SESSIONS) {
      fiveSessionReturn = day.spxl.close
        / frame[index - MOON1_RECOVERY_LOOKBACK_SESSIONS]!.spxl.close - 1;
    }
    if (index >= 2) {
      priorTwoCloseHigh = Math.max(frame[index - 2]!.spxl.close, frame[index - 1]!.spxl.close);
    }

    const sma100 = day.vooSma;
    if (sma100 != null && day.voo.close > sma100) {
      aboveCount += 1;
      belowCount = 0;
    } else if (sma100 != null && day.voo.close < sma100) {
      belowCount += 1;
      aboveCount = 0;
    } else {
      aboveCount = 0;
      belowCount = 0;
    }

    let signal: Moon1Signal | null = null;
    if (sma100 != null && aboveCount >= 2 && currentPosition === "VOO") {
      signal = makeSignal("BUY", "sma100", frame, index, sma100, currentPosition);
    } else if (sma100 != null && belowCount >= 2 && currentPosition === "SPXL") {
      signal = makeSignal("SELL", "sma100", frame, index, sma100, currentPosition);
    }

    let recoveryWindowActive = false;
    if (currentPosition === "VOO" && !recoveryUsedThisEpisode) {
      if (recoveryWindow && index > recoveryWindow.expiresAfterIndex) {
        recoveryWindow = null;
      }
      if (
        !signal
        && recoveryWindow
        && index > recoveryWindow.declineIndex
        && index <= recoveryWindow.expiresAfterIndex
        && priorTwoCloseHigh != null
        && day.spxl.close > priorTwoCloseHigh * (1 + MOON1_RECOVERY_BREAKOUT_FRACTION)
          + Math.abs(priorTwoCloseHigh) * Number.EPSILON * 4
      ) {
        signal = makeSignal(
          "BUY",
          "recovery_override",
          frame,
          index,
          sma100,
          currentPosition,
          frame[recoveryWindow.declineIndex]!.date,
        );
        recoveryUsedThisEpisode = true;
        recoveryWindow = null;
      }
      if (
        !signal
        && !recoveryWindow
        && fiveSessionReturn != null
        && day.spxl.close
          <= frame[index - MOON1_RECOVERY_LOOKBACK_SESSIONS]!.spxl.close
            * (1 - MOON1_RECOVERY_DECLINE_FRACTION)
      ) {
        recoveryWindow = {
          declineIndex: index,
          expiresAfterIndex: index + MOON1_RECOVERY_WINDOW_SESSIONS,
        };
      }
      recoveryWindowActive = !!recoveryWindow
        && index > recoveryWindow.declineIndex
        && index <= recoveryWindow.expiresAfterIndex;
    } else if (currentPosition !== "VOO") {
      recoveryWindow = null;
    }

    if (signal) {
      signals.push(signal);
      pendingSignal = signal;
    }
    chartPoints.push({
      sessionDate: day.date,
      vooClose: day.voo.close,
      sma100,
      spxlClose: day.spxl.close,
      spxlFiveSessionReturn: fiveSessionReturn,
      spxlPriorTwoCloseHigh: priorTwoCloseHigh,
      recoveryWindowActive,
      position: currentPosition,
      portfolioValue,
    });
  }

  const currentValue = portfolioValue;
  return {
    currentPosition,
    lastProcessedSession: frame.at(-1)!.date,
    latestCompletedSession: history.latestCompletedSession,
    pendingSignal,
    signals,
    trades,
    chartPoints,
    performance: {
      startingValue: 100,
      currentValue,
      totalReturnPercent: (currentValue / 100 - 1) * 100,
      maximumDrawdownPercent,
    },
  };
}
