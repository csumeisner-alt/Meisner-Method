export type BacktestPosition = "VOO" | "SPXL";
export interface BacktestDailyBar {
  sessionDate: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  nextSessionOpenAt: string;
}

export interface ValidatedBacktestHistory {
  sourceResponseAt: string;
  sourceCacheAgeSeconds: number;
  sourceMaxAgeSeconds: number;
  sourceStaleWhileRevalidateSeconds: number;
  latestCompletedSession: string;
  expectedSessions: string[];
  vooCandles: BacktestDailyBar[];
  spxlCandles: BacktestDailyBar[];
}

export class InvalidBacktestHistoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidBacktestHistoryError";
  }
}

function isCalendarDate(value: unknown): value is string {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00.000Z`))
    && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
}

function parseBar(value: unknown, sessionDate: string, previousDate: string): BacktestDailyBar {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InvalidBacktestHistoryError(`Daily candle for ${sessionDate} is invalid.`);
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
    throw new InvalidBacktestHistoryError(`Daily candle for ${sessionDate} is invalid or out of order.`);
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

export function validateBacktestHistory(
  value: unknown,
  nowMs = Date.now(),
): ValidatedBacktestHistory {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InvalidBacktestHistoryError("AFTERBURNER backtest market history is not an object.");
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
    throw new InvalidBacktestHistoryError("AFTERBURNER backtest market history is incomplete or stale.");
  }

  const expectedSessions = expected as unknown[];
  const vooCandles: BacktestDailyBar[] = [];
  const spxlCandles: BacktestDailyBar[] = [];
  let previousDate = "";
  for (let index = 0; index < expectedSessions.length; index += 1) {
    const sessionDate = expectedSessions[index];
    if (!isCalendarDate(sessionDate) || sessionDate <= previousDate) {
      throw new InvalidBacktestHistoryError("AFTERBURNER backtest session calendar is invalid.");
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
      throw new InvalidBacktestHistoryError(`Next regular-session open is invalid for ${sessionDate}.`);
    }
    previousDate = sessionDate;
  }
  if (previousDate !== latest) {
    throw new InvalidBacktestHistoryError("AFTERBURNER backtest history does not include its latest completed session.");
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
