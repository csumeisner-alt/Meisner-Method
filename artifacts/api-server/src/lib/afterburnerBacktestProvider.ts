import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  InvalidBacktestHistoryError,
  validateBacktestHistory,
  type ValidatedBacktestHistory,
} from "./afterburnerDailyPrices.ts";

// These are completed bars for performance only, never quotes or signal inputs.
const HISTORY_CACHE_MS = 6 * 60 * 60_000;
const MAX_HISTORY_OUTPUT_BYTES = 18 * 1024 * 1024;
const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const HISTORY_SCRIPT = join(__dirname, "fetch_afterburner_backtest.py");

type HistoryFetcher = () => Promise<unknown>;

export function createBacktestHistoryProvider(
  runFetcher: HistoryFetcher,
  now: () => number = Date.now,
) {
  let cache: { value: ValidatedBacktestHistory; expiresAt: number } | null = null;
  let inFlight: Promise<ValidatedBacktestHistory> | null = null;
  let failure: { error: unknown; retryAt: number } | undefined;

  return async function fetchValidatedBacktestHistory(): Promise<ValidatedBacktestHistory> {
    if (cache && now() < cache.expiresAt) return cache.value;
    if (failure && now() < failure.retryAt) throw failure.error;
    if (!inFlight) {
      inFlight = (async () => {
        const raw = await runFetcher();
        const validated = validateBacktestHistory(raw, now());
        const nextClose = Date.parse((raw as { nextCloseAt: string }).nextCloseAt);
        if (Number.isFinite(nextClose)) {
          if (nextClose <= now()) throw new InvalidBacktestHistoryError("Session changed during download.");
          cache = { value: validated, expiresAt: Math.min(nextClose, now() + HISTORY_CACHE_MS) };
        }
        return validated;
      })().catch((error) => {
        // The next poll should report unavailable, not restart a slow failed job.
        failure = { error, retryAt: now() + 60_000 };
        throw error;
      });
    }
    const request = inFlight;
    try {
      return await request;
    } finally {
      if (inFlight === request) inFlight = null;
    }
  };
}

const fetcher = createBacktestHistoryProvider(async () => {
  const { stdout } = await execFileAsync(
    "python3",
    [HISTORY_SCRIPT],
    { timeout: 90_000, maxBuffer: MAX_HISTORY_OUTPUT_BYTES },
  );
  const payload: unknown = JSON.parse(stdout.trim());
  if (
    payload
    && typeof payload === "object"
    && !Array.isArray(payload)
    && "error" in payload
    && typeof payload.error === "string"
  ) {
    throw new InvalidBacktestHistoryError(payload.error);
  }
  return payload;
});

export function fetchBacktestHistory() {
  return fetcher();
}
