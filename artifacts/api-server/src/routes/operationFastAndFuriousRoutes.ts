import { Router } from "express";
import { randomUUID } from "node:crypto";
import { strategyConnections } from "../lib/strategyConnections.ts";
import pg from "pg";
import { performance } from "node:perf_hooks";
import {
  createServerMarketPriceCache,
  fetchYahooChartPrice,
  type ServerMarketPriceCache,
} from "../lib/marketPrice.ts";
import { fetchRecordedAfterburnerHistory as fetchAfterburnerHistory } from "../lib/afterburnerRecordedHistoryProvider.ts";
import { fetchBacktestHistory } from "../lib/afterburnerBacktestProvider.ts";
import { type ValidatedBacktestHistory } from "../lib/afterburnerDailyPrices.ts";
import { buildAfterburnerBacktest } from "../lib/afterburnerBacktest.ts";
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
  AFTERBURNER_HEALTH_ALERT_DELAY_MS,
  readAfterburnerNotificationDeliveryStatus,
  readActiveAfterburnerHealthIssueOpenedAt,
  readAfterburnerNotificationPreferences,
  saveAfterburnerNotificationPreferences,
  type AfterburnerNotificationDeliveryStatus,
  type AfterburnerNotificationPreferences,
} from "../lib/afterburnerNotificationStore.ts";
import {
  createAfterburnerPinAuthorizer,
  pinMatches,
  resolvePinNetwork,
  type PinAuthorizationTimings,
  type PinDecision,
} from "../lib/afterburnerPinSecurity.ts";

const SYMBOLS = ["VOO", "SPXL"] as const;

// Let a slow optional fetch finish warming its cache without holding the PIN screen.
async function withinBudget<T>(request: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request, new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

const { Pool } = pg;
const strategyPool = new Pool({
  connectionString: process.env["DATABASE_URL"],
  ...strategyConnections,
  query_timeout: 15_000,
});

export function createAfterburnerDashboardQuoteLoader(
  fetchPrice: (symbol: string) => Promise<number | null>,
  cache: ServerMarketPriceCache = createServerMarketPriceCache(5_000, 2),
  now: () => number = Date.now,
) {
  return async (symbol: string): Promise<{ currentPrice: number | null; observedAt: string | null }> => {
    const cached = cache.get(symbol, now());
    if (cached) {
      return { currentPrice: cached.price, observedAt: new Date(cached.observedAtMs).toISOString() };
    }
    try {
      const currentPrice = await fetchPrice(symbol);
      if (Number.isFinite(currentPrice) && (currentPrice ?? 0) > 0) {
        const observedAtMs = now();
        cache.remember(symbol, currentPrice!, observedAtMs);
        return { currentPrice, observedAt: new Date(observedAtMs).toISOString() };
      }
    } catch {
      // Unavailable quotes remain unavailable; do not substitute stale data.
    }
    return { currentPrice: null, observedAt: null };
  };
}
strategyPool.on("error", (err) => {
  logger.error({ err }, "AFTERBURNER strategy database connection error");
});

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
  authorizePin: (
    network: string,
    correct: () => boolean,
    onTiming?: (timings: PinAuthorizationTimings) => void,
  ) => Promise<PinDecision> = createAfterburnerPinAuthorizer(strategyPool),
  getActiveHealthIssueOpenedAt: () => Promise<string | null> = (
    () => readActiveAfterburnerHealthIssueOpenedAt(strategyPool)
  ),
  getBacktestHistory: () => Promise<ValidatedBacktestHistory> = fetchBacktestHistory,
) {
  const router = Router();
  const loadDashboardQuote = createAfterburnerDashboardQuoteLoader(fetchPrice, undefined, now);

  const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const getRequestId = (req: any): string => {
    const suppliedId = req.get("x-afterburner-request-id");
    if (typeof suppliedId === "string" && requestIdPattern.test(suppliedId)) return suppliedId;
    if (typeof req.id === "string" && requestIdPattern.test(req.id)) return req.id;
    return randomUUID();
  };
  const startRequestTiming = (req: any, res: any) => {
    const requestId = getRequestId(req);
    const startedAt = performance.now();
    const timings: Record<string, number | string | PinAuthorizationTimings> = {
      serverReceiptToResponseStartMs: 0,
    };
    let responseWriteStartedAt: number | null = null;
    res.set("X-Afterburner-Request-Id", requestId);
    res.once("finish", () => {
      if (responseWriteStartedAt !== null) {
        timings.responseWriteToFinishMs = performance.now() - responseWriteStartedAt;
      }
      timings.serverTotalMs = performance.now() - startedAt;
      const log = req.log?.info?.bind(req.log) ?? logger.info.bind(logger);
      log(
        { requestId, stage: "unlock_request", statusCode: res.statusCode, timings },
        "AFTERBURNER unlock timing",
      );
    });
    return {
      requestId,
      timings,
      startResponseWrite() {
        responseWriteStartedAt = performance.now();
        timings.serverReceiptToResponseStartMs = responseWriteStartedAt - startedAt;
      },
    };
  };
  const measureStage = async <T>(
    timings: Record<string, number | string | PinAuthorizationTimings>,
    stage: string,
    task: () => Promise<T>,
  ): Promise<T> => {
    const startedAt = performance.now();
    try {
      return await task();
    } finally {
      timings[stage] = performance.now() - startedAt;
    }
  };

  const authorize = async (
    req: any,
    res: any,
    timings: Record<string, number | string | PinAuthorizationTimings> = {},
  ): Promise<boolean> => {
    res.set("Cache-Control", "no-store");
    const authorizationStartedAt = performance.now();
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
    const expectedPin = getExpectedPin();
    if (typeof expectedPin !== "string" || !/^\d{4}$/.test(expectedPin)) {
      res.status(503).json({ error: "PIN_UNAVAILABLE", message: "Operation Fast and Furious access is temporarily unavailable." });
      return false;
    }

    try {
      const decision = await authorizePin(
        resolvePinNetwork(req),
        () => pinMatches(req.body?.pin, expectedPin),
        (databaseTimings) => { timings.rateLimitDatabase = databaseTimings; },
      );
      timings.authorizationMs = performance.now() - authorizationStartedAt;
      timings.authorizationDecision = decision.status;
      if (decision.status === "allowed") return true;
      if (decision.status === "limited") {
        res.set("Retry-After", String(decision.retryAfterSeconds ?? 900));
        res.status(429).json({ error: "TOO_MANY_PIN_ATTEMPTS", message: "Too many incorrect PIN attempts. Try again later." });
      } else {
        res.status(401).json({ error: "INVALID_PIN", message: "The access PIN is incorrect." });
      }
    } catch {
      timings.authorizationMs = performance.now() - authorizationStartedAt;
      // Fail closed; do not log network identifiers, candidate PINs, or credentials.
      res.status(503).json({ error: "PIN_PROTECTION_UNAVAILABLE", message: "Access protection is temporarily unavailable. Please try again later." });
    }
    return false;
  };

  router.post("/operation-fast-and-furious/dashboard", async (req: any, res: any): Promise<void> => {
    const requestTiming = startRequestTiming(req, res);
    const { timings } = requestTiming;
    if (!await authorize(req, res, timings)) return;
    const [
      quotes,
      historyResult,
      strategyResult,
      signalHistoryResult,
      backtestHistoryResult,
      preferenceResult,
      healthIssueResult,
    ] = await Promise.all([
      measureStage(timings, "marketQuoteFetchMs", () => Promise.all(SYMBOLS.map(async (symbol) => {
        const quote = await withinBudget(loadDashboardQuote(symbol), 3000, { currentPrice: null, observedAt: null });
        return { symbol, ...quote };
      }))),
      measureStage(timings, "validatedHistoryMs", () => getValidatedHistory()).then(
        (history) => ({ history, error: null as unknown }),
        (error: unknown) => ({ history: null, error }),
      ),
      measureStage(timings, "strategyStateMs", () => (getStrategyState
        ? getStrategyState()
        : readAfterburnerStrategyState(strategyPool))).then(
        (state) => ({ state, error: null as unknown }),
        (error: unknown) => ({ state: null, error }),
      ),
      measureStage(timings, "signalHistoryMs", () => getSignalHistory()).then(
        (entries) => ({ entries, error: null as unknown }),
        (error: unknown) => ({ entries: null, error }),
      ),
      measureStage(timings, "backtestPriceHistoryMs", () =>
        withinBudget<ValidatedBacktestHistory | null>(getBacktestHistory(), 800, null)
      ).then(
        (history) => ({ history, loading: history === null, error: null as unknown }),
        (error: unknown) => ({ history: null, loading: false, error }),
      ),
      measureStage(timings, "notificationPreferencesMs", () => (
        getNotificationPreferences(String(req.get("x-operation-client-id")))
      )).then(
        (preferences) => ({ preferences, error: null as unknown }),
        (error: unknown) => ({ preferences: null, error }),
      ),
      measureStage(timings, "healthIssueStatusMs", () => getActiveHealthIssueOpenedAt()).then(
        (openedAt) => ({ openedAt, error: null as unknown }),
        (error: unknown) => ({ openedAt: null, error }),
      ),
    ]);
    if (signalHistoryResult.error || !signalHistoryResult.entries) {
      logger.warn({ err: signalHistoryResult.error }, "AFTERBURNER signal ledger is unavailable to the dashboard");
      requestTiming.startResponseWrite();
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
    const checkedAtMs = now();
    const withinHealthAlertDelay = isWithinHealthAlertDelay(
      healthIssueResult.openedAt,
      checkedAtMs,
    );
    const chartPoints = history
      ? buildChartPoints(history, signalHistoryResult.entries)
      : [];
    const backtest = buildAfterburnerBacktest(
      signalHistoryResult.entries,
      backtestHistoryResult.history,
    );
    const dashboardStrategy = buildDashboardStrategyStatus(
      strategyState,
      history,
      historyStatus,
      !!strategyResult.error,
      healthIssueResult.openedAt,
      checkedAtMs,
    );
    const chartStatus = historyStatus === "available"
      ? "available" as const
      : withinHealthAlertDelay
        ? "checking" as const
        : historyStatus;
    if (strategyResult.error) {
      logger.warn({ err: strategyResult.error }, "AFTERBURNER strategy state is unavailable to the dashboard");
    }
    if (preferenceResult.error) {
      logger.warn({ err: preferenceResult.error }, "AFTERBURNER notification preferences are unavailable to the dashboard");
    }
    if (healthIssueResult.error) {
      logger.warn({ err: healthIssueResult.error }, "AFTERBURNER health-incident status is unavailable to the dashboard");
    }
    if (backtestHistoryResult.error) {
      logger.warn({ err: backtestHistoryResult.error }, "AFTERBURNER modeled trade prices are unavailable");
    }
    requestTiming.startResponseWrite();
    res.json({
      quotes,
      strategy: dashboardStrategy,
      chartStatus,
      chartPoints,
      signalHistory: signalHistoryResult.entries,
      backtest,
      backtestLoading: backtestHistoryResult.loading,
      notificationPreferences: preferenceResult.preferences ?? {
        signalsEnabled: false,
        healthEnabled: false,
      },
      notificationPreferencesStatus: preferenceResult.error ? "unavailable" : "available",
    });
  });

  router.put("/operation-fast-and-furious/notification-preferences", async (req: any, res: any): Promise<void> => {
    if (!await authorize(req, res)) return;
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
    if (!await authorize(req, res)) return;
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
    if (!await authorize(req, res)) return;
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

function isWithinHealthAlertDelay(openedAt: string | null, nowMs: number): boolean {
  if (!openedAt) return false;
  const openedAtMs = Date.parse(openedAt);
  const elapsedMs = nowMs - openedAtMs;
  return Number.isFinite(openedAtMs)
    && elapsedMs >= 0
    && elapsedMs < AFTERBURNER_HEALTH_ALERT_DELAY_MS;
}

function buildDashboardStrategyStatus(
  strategyState: AfterburnerStrategyState,
  history: ValidatedAfterburnerHistory | null,
  historyStatus: "available" | "stale" | "unavailable",
  strategyUnavailable: boolean,
  healthIssueOpenedAt: string | null = null,
  nowMs = Date.now(),
) {
  const latestMetrics = history ? summarizeLatestClose(history) : null;
  // While the provider has not published the newest official close, the
  // validated data is one session behind: show it as stale, never as current.
  const awaitingOfficialCloseSession = history?.awaitingOfficialCloseSession ?? null;
  const awaitingSnapshotSession = history?.awaitingSnapshotSession ?? null;
  const storedStateMatchesLatest = !!history
    && !awaitingOfficialCloseSession
    && !awaitingSnapshotSession
    && strategyState.initializationStatus === "initialized"
    && strategyState.dataStatus === "available"
    && strategyState.latestCompletedSession === history.latestCompletedSession
    && strategyState.lastProcessedSession === history.latestCompletedSession;
  const baseFreshnessStatus = !history
    ? historyStatus === "stale" ? "stale" as const : "unavailable" as const
    : strategyUnavailable
      ? "unavailable" as const
      : awaitingOfficialCloseSession || awaitingSnapshotSession
        || (strategyState.initializationStatus === "initialized" && !storedStateMatchesLatest)
        ? "stale" as const
        : "fresh" as const;
  const freshnessStatus = strategyState.initializationStatus === "initialized"
    && baseFreshnessStatus !== "fresh"
    && isWithinHealthAlertDelay(healthIssueOpenedAt, nowMs)
    ? "checking" as const
    : baseFreshnessStatus;
  return {
    ...toAfterburnerDashboardState(strategyState),
    status: storedStateMatchesLatest ? "ready" as const : "data_unavailable" as const,
    currentPosition: storedStateMatchesLatest ? strategyState.currentPosition : null,
    lastKnownPosition: strategyState.initializationStatus === "initialized"
      ? strategyState.currentPosition
      : null,
    positionAsOfSession: strategyState.initializationStatus === "initialized"
      ? strategyState.lastProcessedSession
      : null,
    pendingDirection: storedStateMatchesLatest ? strategyState.pendingDirection : null,
    pendingSession: storedStateMatchesLatest ? strategyState.pendingSession : null,
    freshnessStatus,
    awaitingOfficialCloseSession,
    awaitingSnapshotSession,
    priceBasis: history?.priceBasis ?? null,
    baselineThroughSession: history?.baselineThroughSession ?? null,
    latestPriceSource: history?.latestPriceSource ?? null,
    latestPriceObservedAt: history?.latestPriceObservedAt ?? null,
    latestPriceCapturedAt: history?.latestPriceCapturedAt ?? null,
    latestClosePrice: latestMetrics?.closePrice ?? null,
    latestSma100: latestMetrics?.sma100 ?? null,
    qualifyingCloseCount: latestMetrics?.qualifyingCloseCount ?? null,
    qualifyingDirection: latestMetrics?.qualifyingDirection ?? null,
    nextSessionOpenAt: latestMetrics?.nextSessionOpenAt ?? null,
  };
}

export function buildChartPoints(
  history: ValidatedAfterburnerHistory,
  _signals: readonly AfterburnerSignalHistoryEntry[] = [],
) {
  const smaValues = calculateSma100(history.candles);
  // Transport every completed daily point for exact date inspection at any
  // range. This is a read-only projection; strategy math and ledger are unchanged.
  return history.candles
    .map((candle, index) => {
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
