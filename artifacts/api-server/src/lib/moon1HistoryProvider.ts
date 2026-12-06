import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  InvalidMoon1HistoryError,
  validateMoon1History,
  type ValidatedMoon1History,
} from "./moon1Strategy.ts";

// Keep this shorter than the provider's strict source-response freshness window.
const HISTORY_CACHE_MS = 60_000;
const MAX_HISTORY_OUTPUT_BYTES = 18 * 1024 * 1024;
const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const HISTORY_SCRIPT = join(__dirname, "fetch_moon1_history.py");

type HistoryFetcher = () => Promise<unknown>;

export function createMoon1HistoryProvider(
  runFetcher: HistoryFetcher,
  now: () => number = Date.now,
) {
  let cache: { value: ValidatedMoon1History; storedAt: number } | null = null;
  let inFlight: Promise<ValidatedMoon1History> | null = null;

  return async function fetchValidatedMoon1History(): Promise<ValidatedMoon1History> {
    if (cache && now() - cache.storedAt < HISTORY_CACHE_MS) {
      try {
        return validateMoon1History(cache.value, now());
      } catch {
        cache = null;
      }
    }
    if (!inFlight) {
      inFlight = (async () => {
        const raw = await runFetcher();
        const validated = validateMoon1History(raw, now());
        cache = { value: validated, storedAt: now() };
        return validated;
      })();
    }
    const request = inFlight;
    try {
      return await request;
    } finally {
      if (inFlight === request) inFlight = null;
    }
  };
}

const fetcher = createMoon1HistoryProvider(async () => {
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
    throw new InvalidMoon1HistoryError(payload.error);
  }
  return payload;
});

export function fetchMoon1History() {
  return fetcher();
}
