import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { strategyConnections } from "./lib/strategyConnections.ts";
import pg from "pg";
import { logger } from "./lib/logger.js";
import { startAfterburnerWorkerMonitor } from "./lib/afterburnerWorkerMonitor.js";
import { createAfterburnerWorkerSupervisor } from "./lib/afterburnerWorkerSupervisor.js";

const rawMonitorPort = process.env["PORT"];
const rawWorkerPort = process.env["AFTERBURNER_WORKER_HEALTH_PORT"] ?? "8098";
const monitorPort = Number(rawMonitorPort);
const workerPort = Number(rawWorkerPort);

if (!rawMonitorPort || !Number.isInteger(monitorPort) || monitorPort <= 0) {
  throw new Error("PORT must be set to a valid monitor health port.");
}
if (!Number.isInteger(workerPort) || workerPort <= 0 || workerPort === monitorPort) {
  throw new Error("AFTERBURNER_WORKER_HEALTH_PORT must be a valid port distinct from PORT.");
}

const { Pool } = pg;
const pool = new Pool({
  connectionString: process.env["DATABASE_URL"],
  ...strategyConnections,
  query_timeout: 15_000,
});
pool.on("error", (error) => {
  logger.error({ err: error }, "[afterburner-monitor] PostgreSQL pool connection error");
});

const workerEntry = fileURLToPath(new URL("./alert-worker.mjs", import.meta.url));
const supervisor = createAfterburnerWorkerSupervisor({
  spawnWorker: () => {
    const worker = spawn(process.execPath, ["--enable-source-maps", workerEntry], {
      env: { ...process.env, PORT: String(workerPort) },
      stdio: "inherit",
      detached: true,
    });
    worker.once("close", () => {
      // A crashed child must not leave quote subprocesses behind.
      if (worker.pid) {
        try { process.kill(-worker.pid, "SIGKILL"); }
        catch (error: any) {
          if (error.code !== "ESRCH") logger.warn({ code: error.code }, "[afterburner-monitor] worker process-group cleanup failed");
        }
      }
    });
    return {
      once: worker.once.bind(worker),
      kill: (signal) => {
        // Stop the whole worker process group, including quote subprocesses.
        if (!worker.pid) return false;
        try { process.kill(-worker.pid, signal); return true; }
        catch (error: any) {
          if (error.code === "ESRCH") return false;
          throw error;
        }
      },
    };
  },
  onEvent: (event, detail) => logger.info({ event, ...detail }, "[afterburner-monitor] worker supervision"),
});
supervisor.start();

const stopMonitoring = startAfterburnerWorkerMonitor(pool, logger, supervisor);

const healthServer = http.createServer((request, response) => {
  if (request.method === "GET" && request.url === "/healthz") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: true, service: "afterburner-monitor" }));
    return;
  }
  response.writeHead(404, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ ok: false, error: "not found" }));
});

healthServer.on("error", (error) => {
  logger.error({ err: error }, "[afterburner-monitor] health server failed");
  process.exitCode = 1;
  void shutdown("health-server-error");
});
healthServer.listen(monitorPort, "0.0.0.0", () => {
  logger.info({ port: monitorPort }, "[afterburner-monitor] health server listening");
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "[afterburner-monitor] shutting down");
  stopMonitoring();
  healthServer.close();
  supervisor.stop();
  await pool.end().catch((error) => {
    logger.warn({ err: error }, "[afterburner-monitor] database pool shutdown failed");
  });
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
