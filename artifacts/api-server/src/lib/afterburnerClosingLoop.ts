import type { ValidatedAfterburnerHistory } from "./afterburnerV5.ts";

export function closingLoopDelay(nowMs: number): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(nowMs));
  const part = (name: string) => Number(parts.find((entry) => entry.type === name)?.value);
  const seconds = part("hour") * 3600 + part("minute") * 60 + part("second");
  return seconds >= 15 * 3600 - 65 && seconds <= 15 * 3600 + 120 ? 1_000 : 60_000;
}

export function startClosingSnapshotLoop(deps: {
  capture: () => Promise<ValidatedAfterburnerHistory>;
  evaluate: () => Promise<void>;
  deliver: () => Promise<void>;
  onError: (error: unknown) => void;
  now?: () => number;
}) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let evaluatedSession = "";
  let evaluatedAt = -Infinity;
  const now = deps.now ?? Date.now;
  async function tick() {
    let history: ValidatedAfterburnerHistory | undefined;
    try {
      history = await deps.capture();
    } catch (error) {
      deps.onError(error);
    }

    if (history && !history.awaitingSnapshotSession
      && (history.latestCompletedSession !== evaluatedSession || now() - evaluatedAt >= 60_000)) {
      try {
        await deps.evaluate();
        // Retry evaluation every minute as well; a concurrent five-minute
        // strategy cycle may have been in flight when evaluate() was called.
        evaluatedSession = history.latestCompletedSession;
        evaluatedAt = now();
      } catch (error) {
        deps.onError(error);
      }
    }

    // The durable outbox is independent of market-data availability. Continue
    // draining it after capture failures or while a cutoff snapshot is missing.
    try {
      await deps.deliver();
    } catch (error) {
      deps.onError(error);
    } finally {
      if (!stopped) timer = setTimeout(() => { void tick(); }, closingLoopDelay(now()));
    }
  }
  void tick();
  return () => { stopped = true; if (timer) clearTimeout(timer); };
}
