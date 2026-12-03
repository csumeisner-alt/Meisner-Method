import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { createAfterburnerWorkerSupervisor } from "./afterburnerWorkerSupervisor.ts";

function fixture() {
  let now = 0;
  let nextTimer = 0;
  const timers = new Map<number, { fn: () => void; delay: number }>();
  const children: Array<EventEmitter & { kill: (signal: NodeJS.Signals) => boolean; signals: string[] }> = [];
  const supervisor = createAfterburnerWorkerSupervisor({
    now: () => now,
    schedule: (fn, delay) => {
      const id = ++nextTimer;
      timers.set(id, { fn, delay });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    cancel: (timer) => { timers.delete(timer as unknown as number); },
    spawnWorker: () => {
      const emitter = new EventEmitter();
      const signals: string[] = [];
      const child = Object.assign(emitter, { signals, kill: (signal: NodeJS.Signals) => { signals.push(signal); return true; } });
      children.push(child);
      return child;
    },
  });
  return {
    supervisor, children, timers,
    advance(ms: number) { now += ms; },
    runTimer() {
      const [id, timer] = timers.entries().next().value!;
      timers.delete(id);
      timer.fn();
      return timer.delay;
    },
  };
}

test("supervisor restarts crashes with capped backoff and never spawns concurrent replacements", () => {
  const f = fixture();
  f.supervisor.start();
  f.supervisor.start();
  assert.equal(f.children.length, 1);
  for (const delay of [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000]) {
    f.children.at(-1)!.emit("close", 1, null);
    assert.equal(f.runTimer(), delay);
  }
  assert.equal(f.children.length, 9);
  f.supervisor.markRecovered();
  f.children.at(-1)!.emit("close", 1, null);
  assert.equal(f.runTimer(), 5000);
  f.supervisor.stop();
});

test("hung worker gets grace, TERM, then KILL; replacement waits for close", () => {
  const f = fixture();
  f.supervisor.start();
  f.supervisor.requestRestart();
  assert.deepEqual(f.children[0]!.signals, []);
  f.advance(12 * 60_000);
  f.supervisor.requestRestart();
  f.supervisor.requestRestart();
  assert.deepEqual(f.children[0]!.signals, ["SIGTERM"]);
  assert.equal(f.runTimer(), 10000);
  assert.deepEqual(f.children[0]!.signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(f.children.length, 1);
  f.children[0]!.emit("close", null, "SIGKILL");
  assert.equal(f.runTimer(), 5000);
  assert.equal(f.children.length, 2);
  f.supervisor.stop();
});

test("shutdown cancels queued restarts and never restarts a stopped worker", () => {
  const f = fixture();
  f.supervisor.start();
  f.children[0]!.emit("close", 1);
  f.supervisor.stop();
  assert.equal(f.timers.size, 0);
  f.supervisor.start();
  assert.equal(f.children.length, 1);
});

test("real child crash is replaced and shutdown closes replacement without external I/O", { timeout: 15_000 }, async () => {
  let spawned = 0;
  let resolveReplacement!: () => void;
  let resolveClosed!: () => void;
  const replacement = new Promise<void>((resolve) => { resolveReplacement = resolve; });
  const closed = new Promise<void>((resolve) => { resolveClosed = resolve; });
  const supervisor = createAfterburnerWorkerSupervisor({
    forceKillMs: 100,
    spawnWorker: () => {
      spawned += 1;
      const worker = spawn(process.execPath, ["-e", spawned === 1 ? "process.exit(1)" : "setInterval(()=>{},1000)"], { stdio: "ignore" });
      if (spawned === 2) {
        worker.once("spawn", resolveReplacement);
        worker.once("close", resolveClosed);
      }
      return worker;
    },
  });
  try {
    supervisor.start();
    await replacement;
    assert.equal(spawned, 2);
    supervisor.markRecovered();
  } finally {
    supervisor.stop();
  }
  await closed;
  assert.equal(supervisor.status().running, false);
});
