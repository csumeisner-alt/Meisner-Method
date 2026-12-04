import {
  InvalidAfterburnerHistoryError,
  validateAfterburnerHistory,
  type AfterburnerDailyClose,
  type ValidatedAfterburnerHistory,
} from "./afterburnerV5.ts";
import {
  selectClosingSnapshot,
  type ClosingSession,
  type ClosingSnapshot,
} from "./afterburnerClosingSnapshot.ts";

interface Queryable {
  query(text: string, values?: any[]): Promise<{ rows: any[] }>;
}
export interface PriceBookSeed {
  baseline: AfterburnerDailyClose[];
  calendar: ClosingSession[];
}

const BOOK_ID = "V5";
const day = (value: unknown): string => value instanceof Date
  ? value.toISOString().slice(0, 10) : String(value);

export function validatePriceBookSeed(value: unknown): PriceBookSeed {
  const seed = value as PriceBookSeed;
  if (!seed || !Array.isArray(seed.baseline) || seed.baseline.length < 101
    || !Array.isArray(seed.calendar) || seed.calendar.length < 2) {
    throw new Error("The app's historical price baseline or trading calendar is missing.");
  }
  let previous = "";
  for (const candle of seed.baseline) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(candle.sessionDate) || candle.sessionDate <= previous
      || !Number.isFinite(candle.close) || candle.close <= 0
      || !Number.isSafeInteger(candle.timestamp)
      || !Number.isFinite(Date.parse(candle.nextSessionOpenAt))) {
      throw new Error("The historical price baseline contains invalid or duplicate data.");
    }
    previous = candle.sessionDate;
  }
  previous = "";
  for (const session of seed.calendar) {
    const cutoff = Date.parse(session.cutoffAt);
    const regularClose = Date.parse(session.regularCloseAt);
    const central = new Intl.DateTimeFormat("en-GB", {
      timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(new Date(cutoff));
    if (session.sessionDate <= previous || !Number.isFinite(cutoff)
      || central !== "15:00" || !Number.isFinite(regularClose) || regularClose > cutoff
      || regularClose < cutoff - 3 * 3_600_000
      || !Number.isSafeInteger(session.timestamp)
      || Date.parse(session.nextSessionOpenAt) <= cutoff) {
      throw new Error("The 3pm Central trading calendar is invalid.");
    }
    previous = session.sessionDate;
  }
  const lastBaseline = seed.baseline.at(-1)!;
  if (!seed.calendar.some((row) => row.sessionDate === lastBaseline.sessionDate)) {
    throw new Error("The trading calendar does not cover the historical baseline.");
  }
  return seed;
}

export function composeRecordedHistory(
  seed: PriceBookSeed,
  snapshots: ClosingSnapshot[],
  nowMs: number,
): ValidatedAfterburnerHistory {
  const baselineEnd = seed.baseline.at(-1)!.sessionDate;
  const completed = seed.calendar.filter((row) => Date.parse(row.cutoffAt) <= nowMs);
  if (!completed.length || Date.parse(seed.calendar.at(-1)!.cutoffAt) <= nowMs) {
    throw new InvalidAfterburnerHistoryError("The saved trading calendar needs refreshing.");
  }
  const candles = [...seed.baseline];
  const byDate = new Map(snapshots.map((snapshot) => [snapshot.sessionDate, snapshot]));
  let awaitingSnapshotSession: string | undefined;
  let latestSnapshot: ClosingSnapshot | undefined;
  for (const session of completed.filter((row) => row.sessionDate > baselineEnd)) {
    const saved = byDate.get(session.sessionDate);
    if (!saved) {
      awaitingSnapshotSession = session.sessionDate;
      break; // Never skip an unrecorded session or invent a close.
    }
    const cutoff = Date.parse(session.cutoffAt);
    const quoteAt = Date.parse(saved.quoteAt);
    const regularEnd = Date.parse(session.regularCloseAt);
    if (saved.cutoffAt !== new Date(cutoff).toISOString()
      || !Number.isFinite(saved.price) || saved.price <= 0
      || !Number.isFinite(quoteAt) || quoteAt > regularEnd || quoteAt < regularEnd - 60_000
      || Date.parse(saved.capturedAt) < cutoff || Date.parse(saved.capturedAt) > nowMs + 60_000
      || !["live_quote", "closing_minute"].includes(saved.method)) {
      throw new InvalidAfterburnerHistoryError("A saved closing snapshot has invalid provenance.");
    }
    candles.push({
      sessionDate: session.sessionDate, timestamp: session.timestamp,
      close: saved.price, nextSessionOpenAt: session.nextSessionOpenAt,
    });
    latestSnapshot = saved;
  }
  const latest = candles.at(-1)!;
  return validateAfterburnerHistory({
    symbol: "VOO", source: "Meisner Method recorded closes",
    timezone: "America/New_York", interval: "1d",
    fetchedAt: new Date(nowMs).toISOString(),
    // For this source these fields describe a fresh DB read, not a Yahoo bar.
    sourceResponseAt: new Date(nowMs).toISOString(),
    sourceCacheAgeSeconds: 0, sourceMaxAgeSeconds: 0, sourceStaleWhileRevalidateSeconds: 0,
    crossCheckSession: latest.sessionDate, crossCheckClose: latest.close,
    latestCompletedSession: latest.sessionDate,
    expectedSessions: candles.map((candle) => candle.sessionDate), candles,
    priceBasis: "live_quote_cutoff",
    baselineThroughSession: baselineEnd,
    latestPriceSource: latestSnapshot ? latestSnapshot.method : "historical_baseline",
    latestPriceObservedAt: latestSnapshot?.quoteAt ?? null,
    latestPriceCapturedAt: latestSnapshot?.capturedAt ?? null,
    ...(awaitingSnapshotSession ? { awaitingSnapshotSession } : {}),
  }, nowMs);
}

/**
 * Immutable baseline + insert-once daily snapshots. No Yahoo daily request is
 * made after bootstrap, and the worker/API share the same persisted prices.
 */
export function createRecordedHistoryProvider(deps: {
  db: Queryable;
  seed: () => Promise<unknown>;
  calendar: () => Promise<ClosingSession[]>;
  quote: () => Promise<unknown>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  let loaded: PriceBookSeed | null = null;
  let inFlight: Promise<ValidatedAfterburnerHistory> | null = null;
  let lastQuoteAttempt = -Infinity;
  let lastCalendarAttempt = -Infinity;

  async function load(): Promise<PriceBookSeed> {
    if (!loaded) {
      const read = await deps.db.query(
        "SELECT baseline, calendar FROM afterburner_price_books WHERE strategy_id = $1", [BOOK_ID],
      );
      if (read.rows[0]) loaded = validatePriceBookSeed(read.rows[0]);
      else {
        const seed = validatePriceBookSeed(await deps.seed());
        await deps.db.query(
          `INSERT INTO afterburner_price_books (strategy_id, baseline, calendar)
           VALUES ($1, $2::jsonb, $3::jsonb) ON CONFLICT (strategy_id) DO NOTHING`,
          [BOOK_ID, JSON.stringify(seed.baseline), JSON.stringify(seed.calendar)],
        );
        // Concurrent instances must use the winner's exact baseline.
        const stored = await deps.db.query(
          "SELECT baseline, calendar FROM afterburner_price_books WHERE strategy_id = $1", [BOOK_ID],
        );
        loaded = validatePriceBookSeed(stored.rows[0]);
      }
    }
    const lastCutoff = Date.parse(loaded.calendar.at(-1)!.cutoffAt);
    if (lastCutoff - now() < 30 * 86_400_000 && now() - lastCalendarAttempt > 3_600_000) {
      lastCalendarAttempt = now();
      const fresh = await deps.calendar();
      const merged = new Map(loaded.calendar.map((row) => [row.sessionDate, row]));
      for (const row of fresh) merged.set(row.sessionDate, row);
      const next = validatePriceBookSeed({
        baseline: loaded.baseline,
        calendar: [...merged.values()].sort((a, b) => a.sessionDate.localeCompare(b.sessionDate)),
      });
      await deps.db.query(
        "UPDATE afterburner_price_books SET calendar = $2::jsonb WHERE strategy_id = $1",
        [BOOK_ID, JSON.stringify(next.calendar)],
      );
      loaded = next;
    }
    return loaded;
  }

  async function run() {
    const seed = await load();
    const rows = await deps.db.query(
      `SELECT session_date, price, cutoff_at, quote_at, captured_at, method
       FROM afterburner_closing_snapshots ORDER BY session_date`,
    );
    const snapshots: ClosingSnapshot[] = rows.rows.map((row) => ({
      sessionDate: day(row.session_date), price: Number(row.price),
      cutoffAt: new Date(row.cutoff_at).toISOString(),
      quoteAt: new Date(row.quote_at).toISOString(),
      capturedAt: new Date(row.captured_at).toISOString(), method: row.method,
    }));
    const savedDates = new Set(snapshots.map((row) => row.sessionDate));
    const missing = seed.calendar.filter((row) => row.sessionDate > seed.baseline.at(-1)!.sessionDate
      && Date.parse(row.cutoffAt) <= now() && !savedDates.has(row.sessionDate));
    if (missing.length && now() - lastQuoteAttempt >= 5_000) {
      lastQuoteAttempt = now();
      // One direct Node request for all missing days: no Python cold start at cutoff.
      const payload = await deps.quote();
      for (const session of missing) {
        const snapshot = selectClosingSnapshot(payload, session, now());
        if (!snapshot) continue;
        await deps.db.query(
          `INSERT INTO afterburner_closing_snapshots
           (session_date, price, cutoff_at, quote_at, captured_at, method)
           VALUES ($1::date, $2, $3::timestamptz, $4::timestamptz, $5::timestamptz, $6)
           ON CONFLICT (session_date) DO NOTHING`,
          [snapshot.sessionDate, snapshot.price, snapshot.cutoffAt,
            snapshot.quoteAt, snapshot.capturedAt, snapshot.method],
        );
      }
      // Use the DB winner under cross-instance races; never an unpersisted price.
      if (missing.length) return readOnly(seed);
    }
    return composeRecordedHistory(seed, snapshots, now());
  }
  async function readOnly(seed: PriceBookSeed) {
    const result = await deps.db.query(
      `SELECT session_date, price, cutoff_at, quote_at, captured_at, method
       FROM afterburner_closing_snapshots ORDER BY session_date`,
    );
    return composeRecordedHistory(seed, result.rows.map((row) => ({
      sessionDate: day(row.session_date), price: Number(row.price),
      cutoffAt: new Date(row.cutoff_at).toISOString(), quoteAt: new Date(row.quote_at).toISOString(),
      capturedAt: new Date(row.captured_at).toISOString(), method: row.method,
    })), now());
  }
  return () => {
    if (!inFlight) inFlight = run().finally(() => { inFlight = null; });
    return inFlight;
  };
}
