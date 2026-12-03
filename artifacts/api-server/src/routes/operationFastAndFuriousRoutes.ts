import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import pg from "pg";
import { fetchYahooChartPrice } from "../lib/marketPrice.ts";
import { fetchAfterburnerHistory } from "../lib/afterburnerHistoryProvider.ts";
import { logger } from "../lib/logger.ts";
import {
  AfterburnerAlreadyInitializedError,
  manuallyInitializeAfterburnerV5,
  readAfterburnerStrategyState,
  toAfterburnerDashboardState,
  unavailableAfterburnerState,
} from "../lib/afterburnerStrategyStore.ts";
import type { AfterburnerStrategyState } from "../lib/afterburnerV5.ts";

const SYMBOLS = ["VOO", "SPXL"] as const;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60_000;
const MAX_TRACKED_CLIENTS = 2_000;

type FailedAttempt = { count: number; lockedUntil: number; expiresAt: number };
const { Pool } = pg;
const strategyPool = new Pool({
  connectionString: process.env["DATABASE_URL"],
  connectionTimeoutMillis: 3_000,
});
strategyPool.on("error", (err) => {
  logger.error({ err }, "AFTERBURNER strategy database connection error");
});

function safePinEqual(candidate: string, expected: string) {
  const candidateBytes = Buffer.from(candidate, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return candidateBytes.length === expectedBytes.length
    && timingSafeEqual(candidateBytes, expectedBytes);
}

export function createOperationFastAndFuriousRouter(
  fetchPrice: (symbol: string) => Promise<number | null> = fetchYahooChartPrice,
  getExpectedPin: () => string | undefined = () => process.env.OPERATION_FAST_AND_FURIOUS_PIN,
  now: () => number = Date.now,
  getStrategyState?: () => Promise<AfterburnerStrategyState>,
  initializeStrategy?: (position: "SPXL" | "VOO") => Promise<AfterburnerStrategyState>,
) {
  const router = Router();
  const failedAttempts = new Map<string, FailedAttempt>();

  const authorize = (req: any, res: any): boolean => {
    res.set("Cache-Control", "no-store");
    const clientKey = req.get("x-operation-client-id");
    if (
      typeof clientKey !== "string"
      || clientKey.length < 12
      || clientKey.length > 128
      || !/^[A-Za-z0-9._-]+$/.test(clientKey)
    ) {
      res.status(400).json({ error: "INVALID_CLIENT_ID", message: "The anonymous client ID is invalid." });
      return false;
    }
    const currentTime = now();
    for (const [key, attempt] of failedAttempts) {
      if (attempt.expiresAt <= currentTime) failedAttempts.delete(key);
    }
    const currentAttempt = failedAttempts.get(clientKey);
    if (currentAttempt && currentAttempt.lockedUntil > currentTime) {
      res.status(429).json({ error: "TOO_MANY_PIN_ATTEMPTS", message: "Too many incorrect PIN attempts. Try again later." });
      return false;
    }

    const expectedPin = getExpectedPin();
    if (typeof expectedPin !== "string" || !/^\d{4}$/.test(expectedPin)) {
      res.status(503).json({ error: "PIN_UNAVAILABLE", message: "Operation Fast and Furious access is temporarily unavailable." });
      return false;
    }

    const candidate = req.body?.pin;
    if (typeof candidate !== "string" || !/^\d{4}$/.test(candidate) || !safePinEqual(candidate, expectedPin)) {
      const nextCount = (currentAttempt?.count ?? 0) + 1;
      if (failedAttempts.size >= MAX_TRACKED_CLIENTS && !failedAttempts.has(clientKey)) {
        const firstClient = failedAttempts.keys().next().value;
        if (firstClient !== undefined) failedAttempts.delete(firstClient);
      }
      failedAttempts.set(clientKey, {
        count: nextCount,
        lockedUntil: nextCount >= MAX_FAILED_ATTEMPTS ? currentTime + LOCKOUT_MS : 0,
        expiresAt: currentTime + LOCKOUT_MS,
      });
      res.status(401).json({ error: "INVALID_PIN", message: "The access PIN is incorrect." });
      return false;
    }
    failedAttempts.delete(clientKey);
    return true;
  };

  router.post("/operation-fast-and-furious/dashboard", async (req: any, res: any): Promise<void> => {
    if (!authorize(req, res)) return;
    const observedAt = new Date(now()).toISOString();
    const quotes = await Promise.all(SYMBOLS.map(async (symbol) => {
      try {
        const currentPrice = await fetchPrice(symbol);
        return {
          symbol,
          currentPrice: Number.isFinite(currentPrice) && (currentPrice ?? 0) > 0 ? currentPrice : null,
          observedAt: currentPrice != null && Number.isFinite(currentPrice) && currentPrice > 0
            ? observedAt
            : null,
        };
      } catch {
        return { symbol, currentPrice: null, observedAt: null };
      }
    }));
    let strategyState: AfterburnerStrategyState;
    try {
      strategyState = getStrategyState
        ? await getStrategyState()
        : await readAfterburnerStrategyState(strategyPool);
    } catch (error) {
      logger.warn({ err: error }, "AFTERBURNER strategy state is unavailable to the dashboard");
      strategyState = unavailableAfterburnerState(new Date(now()));
    }
    res.json({ quotes, strategy: toAfterburnerDashboardState(strategyState) });
  });

  router.post("/operation-fast-and-furious/initialize", async (req: any, res: any): Promise<void> => {
    if (!authorize(req, res)) return;
    const position = req.body?.initialPosition;
    if (position !== "SPXL" && position !== "VOO") {
      res.status(400).json({
        error: "INVALID_INITIAL_POSITION",
        message: "Choose either 100% SPXL or 100% VOO for the shared V5 starting position.",
      });
      return;
    }
    try {
      const state = initializeStrategy
        ? await initializeStrategy(position)
        : await manuallyInitializeAfterburnerV5(
          strategyPool,
          position,
          await fetchAfterburnerHistory(),
        );
      res.json({ strategy: toAfterburnerDashboardState(state) });
    } catch (error) {
      if (error instanceof AfterburnerAlreadyInitializedError) {
        res.status(409).json({
          error: "STRATEGY_ALREADY_INITIALIZED",
          message: "The shared AFTERBURNER 1 position is already initialized.",
        });
        return;
      }
      logger.warn({ err: error }, "AFTERBURNER manual initialization was not completed");
      res.status(503).json({
        error: "INITIALIZATION_DATA_UNAVAILABLE",
        message: "Validated VOO daily data is unavailable. The shared position was not changed.",
      });
    }
  });

  return router;
}
