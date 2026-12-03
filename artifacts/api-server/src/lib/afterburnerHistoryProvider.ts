import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  InvalidAfterburnerHistoryError,
  validateAfterburnerHistory,
  type ValidatedAfterburnerHistory,
} from "./afterburnerV5.ts";

const HISTORY_CACHE_MS = 10 * 60_000;
const MAX_HISTORY_OUTPUT_BYTES = 12 * 1024 * 1024;
const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const HISTORY_SCRIPT = join(__dirname, "fetch_afterburner_history.py");

type RunFetcher = () => Promise<unknown>;

export function createAfterburnerHistoryProvider(
  runFetcher: RunFetcher,
  now: () => number = Date.now,
) {
  let cache: { value: ValidatedAfterburnerHistory; storedAt: number } | null = null;
  let inFlight: Promise<ValidatedAfterburnerHistory> | null = null;

  return async function fetchValidatedAfterburnerHistory() {
    if (cache && now() - cache.storedAt < HISTORY_CACHE_MS) {
      try {
        return validateAfterburnerHistory(cache.value, now());
      } catch {
        cache = null;
      }
    }
    if (!inFlight) {
      const request = (async () => {
        const raw = await runFetcher();
        const validated = validateAfterburnerHistory(raw, now());
        cache = { value: validated, storedAt: now() };
        return validated;
      })();
      inFlight = request;
    }
    const request = inFlight;
    try {
      return await request;
    } finally {
      if (inFlight === request) inFlight = null;
    }
  };
}

const fetcher = createAfterburnerHistoryProvider(async () => {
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
    throw new InvalidAfterburnerHistoryError(payload.error);
  }
  return payload;
});

export function fetchAfterburnerHistory() {
  return fetcher();
}
