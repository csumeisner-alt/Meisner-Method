type Child = {
  once: (event: "error" | "close", listener: (...args: any[]) => void) => unknown;
  kill: (signal: NodeJS.Signals) => unknown;
};
type Timer = ReturnType<typeof setTimeout>;

/** Owns exactly one child. Replacement waits for close, never just a signal. */
export function createAfterburnerWorkerSupervisor({
  spawnWorker,
  now = Date.now,
  schedule = setTimeout,
  cancel = clearTimeout,
  onEvent = () => {},
  startupGraceMs = 12 * 60_000,
  forceKillMs = 10_000,
}: {
  spawnWorker: () => Child;
  now?: () => number;
  schedule?: (fn: () => void, delay: number) => Timer;
  cancel?: (timer: Timer) => void;
  onEvent?: (event: string, detail?: Record<string, unknown>) => void;
  startupGraceMs?: number;
  forceKillMs?: number;
}) {
  let child: Child | null = null;
  let startedAt = 0;
  let stopping = false;
  let terminating = false;
  let failures = 0;
  let restartTimer: Timer | undefined;
  let killTimer: Timer | undefined;

  const queueRestart = () => {
    if (stopping || restartTimer) return;
    const delay = Math.min(5 * 60_000, 5_000 * 2 ** Math.min(failures++, 6));
    onEvent("restart_scheduled", { delayMs: delay });
    restartTimer = schedule(() => {
      restartTimer = undefined;
      start();
    }, delay);
  };
  const start = () => {
    if (stopping || child || restartTimer) return;
    terminating = false;
    startedAt = now();
    try {
      const current = spawnWorker();
      child = current;
      onEvent("worker_started");
      current.once("error", () => onEvent("worker_error"));
      current.once("close", (code, signal) => {
        if (child !== current) return;
        if (killTimer) cancel(killTimer);
        killTimer = undefined;
        child = null;
        terminating = false;
        onEvent("worker_closed", { code, signal });
        queueRestart();
      });
    } catch {
      onEvent("worker_spawn_failed");
      queueRestart();
    }
  };
  const terminate = () => {
    if (!child || terminating) return;
    terminating = true;
    const current = child;
    current.kill("SIGTERM");
    killTimer = schedule(() => {
      if (child === current) {
        onEvent("worker_force_killed");
        current.kill("SIGKILL");
      }
    }, forceKillMs);
  };
  return {
    start,
    requestRestart() {
      if (stopping || !child || terminating || now() - startedAt < startupGraceMs) return;
      onEvent("worker_unhealthy");
      terminate();
    },
    markRecovered() {
      if (!child || terminating) return;
      failures = 0;
      onEvent("worker_recovery_verified");
    },
    status() {
      return { running: !!child, restarting: !!restartTimer || terminating, stopping };
    },
    stop() {
      stopping = true;
      if (restartTimer) cancel(restartTimer);
      restartTimer = undefined;
      terminate();
    },
  };
}
