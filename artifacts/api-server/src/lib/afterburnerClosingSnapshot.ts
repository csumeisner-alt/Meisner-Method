/** App-defined close: VOO's live-feed price at 3pm America/Chicago, NOT an official daily bar. */
export interface ClosingSession {
  sessionDate: string;
  timestamp: number;
  cutoffAt: string;
  regularCloseAt: string;
  nextSessionOpenAt: string;
}

export interface ClosingSnapshot {
  sessionDate: string;
  price: number;
  cutoffAt: string;
  quoteAt: string;
  capturedAt: string;
  method: "live_quote" | "closing_minute";
}

/**
 * Prefer the timestamped regular-session live quote near the cutoff. When a
 * timer/restart missed it, recover only the final regular-session minute bar
 * (the minute ending at the close), never a later after-hours quote.
 */
export function selectClosingSnapshot(
  payload: unknown,
  session: ClosingSession,
  nowMs: number,
): ClosingSnapshot | null {
  const cutoff = Date.parse(session.cutoffAt);
  const regularEnd = Date.parse(session.regularCloseAt) / 1000;
  if (!Number.isFinite(cutoff) || nowMs < cutoff || regularEnd * 1000 > cutoff) return null;
  const chart = (payload as any)?.chart?.result?.[0];
  if (chart?.meta?.symbol !== "VOO") return null;
  const finish = (price: unknown, timestamp: unknown, method: ClosingSnapshot["method"]) => {
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0
      || typeof timestamp !== "number" || !Number.isSafeInteger(timestamp)
      || timestamp > regularEnd || timestamp < regularEnd - 60) return null;
    return {
      sessionDate: session.sessionDate,
      price,
      cutoffAt: new Date(cutoff).toISOString(),
      quoteAt: new Date(timestamp * 1000).toISOString(),
      capturedAt: new Date(nowMs).toISOString(),
      method,
    };
  };
  // A live quote is eligible only while capturing at the actual cutoff.
  // A later request can see a revised meta quote, so recovery uses fixed bars.
  if (nowMs - cutoff <= 60_000) {
    const live = finish(chart.meta.regularMarketPrice, chart.meta.regularMarketTime, "live_quote");
    if (live) return live;
  }
  const times = chart.timestamp;
  const closes = chart.indicators?.quote?.[0]?.close;
  if (!Array.isArray(times) || !Array.isArray(closes) || times.length !== closes.length) return null;
  const indices = times.flatMap((time, index) => time === regularEnd - 60 ? [index] : []);
  if (indices.length !== 1) return null;
  return finish(closes[indices[0]!], times[indices[0]!], "closing_minute");
}

export async function fetchClosingQuotePayload(): Promise<unknown> {
  const url = new URL("https://query1.finance.yahoo.com/v8/finance/chart/VOO");
  url.searchParams.set("range", "5d");
  url.searchParams.set("interval", "1m");
  url.searchParams.set("includePrePost", "true");
  const response = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 MeisnerMethod/1.0" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`VOO live-feed fetch returned HTTP ${response.status}`);
  return response.json();
}
