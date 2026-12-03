import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import pg from "pg";
import { fetchYahooChartPrice } from "../lib/marketPrice.ts";
import { fetchAfterburnerHistory } from "../lib/afterburnerHistoryProvider.ts";
import { logger } from "../lib/logger.ts";
import {
  AFTERBURNER_SMA_PERIOD,
  calculateSma100,
  classifyV5Close,
  InvalidAfterburnerHistoryError,
  type AfterburnerDailyClose,
  type ValidatedAfterburnerHistory,
} from "../lib/afterburnerV5.ts";
import {
  AfterburnerAlreadyInitializedError,
  manuallyInitializeAfterburnerV5,
  readAfterburnerStrategyState,
  toAfterburnerDashboardState,
  unavailableAfterburnerState,
} from "../lib/afterburnerStrategyStore.ts";
import type { AfterburnerStrategyState } from "../lib/afterburnerV5.ts";
import {
  readAfterburnerSignalHistory,
  type AfterburnerSignalHistoryEntry,
} from "../lib/afterburnerSignalLedger.ts";
import {
  readAfterburnerNotificationDeliveryStatus,
  readAfterburnerNotificationPreferences,
  saveAfterburnerNotificationPreferences,
  type AfterburnerNotificationDeliveryStatus,
  type AfterburnerNotificationPreferences,
} from "../lib/afterburnerNotificationStore.ts";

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
  getValidatedHistory: () => Promise<ValidatedAfterburnerHistory> = fetchAfterburnerHistory,
  getSignalHistory: () => Promise<AfterburnerSignalHistoryEntry[]> = () => (
    readAfterburnerSignalHistory(strategyPool)
  ),
  getNotificationPreferences: (installationId: string) => Promise<AfterburnerNotificationPreferences> = (
    (installationId) => readAfterburnerNotificationPreferences(strategyPool, installationId)
  ),
  saveNotificationPreferences: (
    installationId: string,
    preferences: AfterburnerNotificationPreferences,
  ) => Promise<AfterburnerNotificationPreferences> = (
    (installationId, preferences) => saveAfterburnerNotificationPreferences(
      strategyPool,
      installationId,
      preferences,
    )
  ),
  getNotificationDeliveryStatus: (
    installationId: string,
  ) => Promise<{ items: AfterburnerNotificationDeliveryStatus[]; hasMore: boolean }> = (
    (installationId) => readAfterburnerNotificationDeliveryStatus(strategyPool, installationId)
  ),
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
    const [quotes, historyResult, strategyResult, signalHistoryResult, preferenceResult] = await Promise.all([
      Promise.all(SYMBOLS.map(async (symbol) => {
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
      })),
      getValidatedHistory().then(
        (history) => ({ history, error: null as unknown }),
        (error: unknown) => ({ history: null, error }),
      ),
      (getStrategyState
        ? getStrategyState()
        : readAfterburnerStrategyState(strategyPool)).then(
        (state) => ({ state, error: null as unknown }),
        (error: unknown) => ({ state: null, error }),
      ),
      getSignalHistory().then(
        (entries) => ({ entries, error: null as unknown }),
        (error: unknown) => ({ entries: null, error }),
      ),
      getNotificationPreferences(String(req.get("x-operation-client-id"))).then(
        (preferences) => ({ preferences, error: null as unknown }),
        (error: unknown) => ({ preferences: null, error }),
      ),
    ]);
    if (signalHistoryResult.error || !signalHistoryResult.entries) {
      logger.warn({ err: signalHistoryResult.error }, "AFTERBURNER signal ledger is unavailable to the dashboard");
      res.status(503).json({
        error: "SIGNAL_HISTORY_UNAVAILABLE",
        message: "AFTERBURNER signal history is temporarily unavailable.",
      });
      return;
    }

    const history = historyResult.history;
    const strategyState = strategyResult.state
      ?? unavailableAfterburnerState(new Date(now()));
    const historyStatus = history
      ? "available" as const
      : historyResult.error instanceof InvalidAfterburnerHistoryError
        && /stale/i.test(historyResult.error.message)
        ? "stale" as const
        : "unavailable" as const;
    const chartPoints = history
      ? buildChartPoints(history, signalHistoryResult.entries)
      : [];
    const dashboardStrategy = buildDashboardStrategyStatus(
      strategyState,
      history,
      historyStatus,
      !!strategyResult.error,
    );
    if (strategyResult.error) {
      logger.warn({ err: strategyResult.error }, "AFTERBURNER strategy state is unavailable to the dashboard");
    }
    if (preferenceResult.error) {
      logger.warn({ err: preferenceResult.error }, "AFTERBURNER notification preferences are unavailable to the dashboard");
    }
    res.json({
      quotes,
      strategy: dashboardStrategy,
      chartStatus: historyStatus,
      chartPoints,
      signalHistory: signalHistoryResult.entries,
      notificationPreferences: preferenceResult.preferences ?? {
        signalsEnabled: false,
        healthEnabled: false,
      },
      notificationPreferencesStatus: preferenceResult.error ? "unavailable" : "available",
    });
  });

  router.put("/operation-fast-and-furious/notification-preferences", async (req: any, res: any): Promise<void> => {
    if (!authorize(req, res)) return;
    const { signalsEnabled, healthEnabled } = req.body ?? {};
    if (typeof signalsEnabled !== "boolean" || typeof healthEnabled !== "boolean") {
      res.status(400).json({
        error: "INVALID_NOTIFICATION_PREFERENCES",
        message: "Choose whether AFTERBURNER signal alerts and data-health alerts are enabled.",
      });
      return;
    }
    try {
      const preferences = await saveNotificationPreferences(
        String(req.get("x-operation-client-id")),
        { signalsEnabled, healthEnabled },
      );
      res.json({ preferences });
    } catch (error) {
      logger.warn({ err: error }, "AFTERBURNER notification preferences could not be saved");
      res.status(503).json({
        error: "NOTIFICATION_PREFERENCES_UNAVAILABLE",
        message: "Notification settings could not be saved. No preference was changed.",
      });
    }
  });

  router.post("/operation-fast-and-furious/notification-delivery-status", async (req: any, res: any): Promise<void> => {
    if (!authorize(req, res)) return;
    try {
      const deliveryStatus = await getNotificationDeliveryStatus(String(req.get("x-operation-client-id")));
      res.json(deliveryStatus);
    } catch (error) {
      logger.warn({ err: error }, "AFTERBURNER notification delivery status is unavailable");
      res.status(503).json({
        error: "NOTIFICATION_DELIVERY_STATUS_UNAVAILABLE",
        message: "AFTERBURNER notification delivery status is temporarily unavailable.",
      });
    }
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
      const history = await getValidatedHistory();
      const state = initializeStrategy
        ? await initializeStrategy(position)
        : await manuallyInitializeAfterburnerV5(
          strategyPool,
          position,
          history,
        );
      res.json({
        strategy: buildDashboardStrategyStatus(state, history, "available", false),
      });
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

const AFTERBURNER_CHART_MAX_POINTS = 900;

function buildDashboardStrategyStatus(
  strategyState: AfterburnerStrategyState,
  history: ValidatedAfterburnerHistory | null,
  historyStatus: "available" | "stale" | "unavailable",
  strategyUnavailable: boolean,
) {
  const latestMetrics = history ? summarizeLatestClose(history) : null;
  const storedStateMatchesLatest = !!history
    && strategyState.initializationStatus === "initialized"
    && strategyState.dataStatus === "available"
    && strategyState.latestCompletedSession === history.latestCompletedSession
    && strategyState.lastProcessedSession === history.latestCompletedSession;
  const freshnessStatus = !history
    ? historyStatus === "stale" ? "stale" as const : "unavailable" as const
    : strategyUnavailable
      ? "unavailable" as const
      : strategyState.initializationStatus === "initialized" && !storedStateMatchesLatest
        ? "stale" as const
        : "fresh" as const;
  return {
    ...toAfterburnerDashboardState(strategyState),
    status: storedStateMatchesLatest ? "ready" as const : "data_unavailable" as const,
    currentPosition: storedStateMatchesLatest ? strategyState.currentPosition : null,
    pendingDirection: storedStateMatchesLatest ? strategyState.pendingDirection : null,
    pendingSession: storedStateMatchesLatest ? strategyState.pendingSession : null,
    freshnessStatus,
    latestClosePrice: latestMetrics?.closePrice ?? null,
    latestSma100: latestMetrics?.sma100 ?? null,
    qualifyingCloseCount: latestMetrics?.qualifyingCloseCount ?? null,
    qualifyingDirection: latestMetrics?.qualifyingDirection ?? null,
    nextSessionOpenAt: latestMetrics?.nextSessionOpenAt ?? null,
  };
}

export function buildChartPoints(
  history: ValidatedAfterburnerHistory,
  signals: readonly AfterburnerSignalHistoryEntry[] = [],
) {
  const smaValues = calculateSma100(history.candles);
  const signalDates = new Set(signals.map((signal) => signal.confirmationSession));
  const sampleEvery = Math.max(1, Math.ceil(history.candles.length / AFTERBURNER_CHART_MAX_POINTS));
  return history.candles
    .map((candle, index) => {
      if (
        index % sampleEvery !== 0
        && index !== history.candles.length - 1
        && !signalDates.has(candle.sessionDate)
      ) return null;
      const sma100 = smaValues[index];
      if (sma100 == null || !Number.isFinite(sma100) || sma100 <= 0) return null;
      return {
        sessionDate: candle.sessionDate,
        closePrice: candle.close,
        sma100,
      };
    })
    .filter((point): point is NonNullable<typeof point> => point !== null);
}

export function summarizeLatestClose(history: ValidatedAfterburnerHistory) {
  const smaValues = calculateSma100(history.candles);
  let index = history.candles.length - 1;
  const latest = history.candles[index];
  const latestSma100 = smaValues[index] ?? null;
  if (!latest || latestSma100 == null) return null;
  const qualifyingDirection = classifyV5Close(latest.close, latestSma100);
  let qualifyingCloseCount = 0;
  if (qualifyingDirection) {
    while (index >= AFTERBURNER_SMA_PERIOD - 1) {
      const candle: AfterburnerDailyClose = history.candles[index]!;
      if (classifyV5Close(candle.close, smaValues[index] ?? null) !== qualifyingDirection) break;
      qualifyingCloseCount += 1;
      index -= 1;
    }
  }
  return {
    closePrice: latest.close,
    sma100: latestSma100,
    qualifyingDirection,
    qualifyingCloseCount,
    nextSessionOpenAt: history.candles.at(-1)?.nextSessionOpenAt ?? null,
  };
}
