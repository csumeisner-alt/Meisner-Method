import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import express from "express";
import {
  buildChartPoints,
  createAfterburnerDashboardQuoteLoader,
  createOperationFastAndFuriousRouter,
} from "./operationFastAndFuriousRoutes.ts";
import {
  calculateSma100,
  InvalidAfterburnerHistoryError,
  type AfterburnerStrategyState,
  type ValidatedAfterburnerHistory,
} from "../lib/afterburnerV5.ts";
import type { AfterburnerSignalHistoryEntry } from "../lib/afterburnerSignalLedger.ts";
import type {
  AfterburnerNotificationDeliveryStatus,
  AfterburnerNotificationPreferences,
} from "../lib/afterburnerNotificationStore.ts";
import type { ValidatedBacktestHistory } from "../lib/afterburnerDailyPrices.ts";
import { advancePinBuckets } from "../lib/afterburnerPinSecurity.ts";

const CLIENT_ID = "test-installation-12345";
const DEFAULT_NOW = () => Date.parse("2026-12-03T16:00:00.000Z");

function unavailableState(): AfterburnerStrategyState {
  return {
    strategyId: "V5",
    initializationStatus: "uninitialized",
    dataStatus: "unavailable",
    currentPosition: null,
    lastProcessedSession: null,
    pendingDirection: null,
    pendingSession: null,
    latestCompletedSession: null,
    lastSignal: null,
    updatedAt: new Date(DEFAULT_NOW()).toISOString(),
  };
}

function dashboardHistory(closes?: number[]): ValidatedAfterburnerHistory {
  const actualCloses = closes ?? Array.from({ length: 120 }, (_, index) => 600 + index * 0.2);
  const dates: string[] = [];
  for (
    let day = Date.parse("2026-12-02T00:00:00.000Z");
    dates.length < actualCloses.length;
    day -= 86_400_000
  ) {
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) dates.push(new Date(day).toISOString().slice(0, 10));
  }
  dates.reverse();
  const candles = actualCloses.map((close, index) => {
    const sessionDate = dates[index]!;
    const nextDate = new Date(Date.parse(`${sessionDate}T00:00:00.000Z`) + 86_400_000)
      .toISOString()
      .slice(0, 10);
    return {
      sessionDate,
      timestamp: Date.parse(`${sessionDate}T00:00:00.000Z`) / 1000,
      close,
      nextSessionOpenAt: `${nextDate}T14:30:00.000Z`,
    };
  });
  return {
    symbol: "VOO",
    source: "Yahoo Finance",
    timezone: "America/New_York",
    interval: "1d",
    fetchedAt: new Date(DEFAULT_NOW()).toISOString(),
    sourceResponseAt: new Date(DEFAULT_NOW()).toISOString(),
    sourceCacheAgeSeconds: 0,
    sourceMaxAgeSeconds: 10,
    sourceStaleWhileRevalidateSeconds: 20,
    crossCheckSession: candles.at(-1)!.sessionDate,
    crossCheckClose: candles.at(-1)!.close,
    latestCompletedSession: candles.at(-1)!.sessionDate,
    expectedSessions: dates,
    candles,
  };
}

function signalHistoryFixture(): AfterburnerSignalHistoryEntry[] {
  return [{
    signalId: 1,
    type: "SELL",
    previousPosition: "SPXL",
    newPosition: "VOO",
    firstQualifyingSession: "2026-11-30",
    firstQualifyingClose: 592,
    firstQualifyingSma100: 593,
    confirmationSession: "2026-12-01",
    closePrice: 590,
    sma100: 591,
    executionSession: "2026-12-02",
    executionAt: "2026-12-02T14:30:00.000Z",
    source: "reconstructed_audit",
    createdAt: "2026-12-03T16:00:00.000Z",
  }];
}

function backtestHistoryFixture(): ValidatedBacktestHistory {
  const base = dashboardHistory();
  const vooCandles = base.candles.map((bar) => ({
    ...bar,
    open: bar.close * 0.99,
    high: bar.close * 1.01,
    low: bar.close * 0.98,
  }));
  const spxlCandles = base.candles.map((bar) => ({
    ...bar,
    open: bar.close * 0.98,
    high: bar.close * 1.02,
    low: bar.close * 0.97,
  }));
  return {
    sourceResponseAt: base.sourceResponseAt,
    sourceCacheAgeSeconds: 0,
    sourceMaxAgeSeconds: 60,
    sourceStaleWhileRevalidateSeconds: 60,
    latestCompletedSession: base.latestCompletedSession,
    expectedSessions: base.candles.map((bar) => bar.sessionDate),
    vooCandles,
    spxlCandles,
  };
}

test("chart transports every warmed-up daily close and original SMA without sampling", () => {
  const history = dashboardHistory(Array.from({ length: 902 }, (_, index) => 600 + index * 0.02));
  const signal = signalHistoryFixture()[0]!;
  const confirmationIndex = 899;
  const signalDate = history.candles[confirmationIndex]!.sessionDate;
  const points = buildChartPoints(history, [{ ...signal, confirmationSession: signalDate }]);

  assert.equal(points.at(-1)?.sessionDate, history.latestCompletedSession);
  assert.equal(points.at(-1)?.closePrice, history.candles.at(-1)?.close);
  assert.ok(points.some((point) => point.sessionDate === signalDate));
  assert.equal(points.length, history.candles.length - 99);
  const expectedSmas = calculateSma100(history.candles);
  for (const [index, point] of points.entries()) {
    assert.equal(point.sessionDate, history.candles[index + 99]!.sessionDate);
    assert.equal(point.closePrice, history.candles[index + 99]!.close);
    assert.equal(point.sma100, expectedSmas[index + 99]);
  }
});

test("dashboard quote cache is short-lived and preserves the source retrieval time", async () => {
  let currentTime = 10_000;
  let providerCalls = 0;
  const loadQuote = createAfterburnerDashboardQuoteLoader(
    async () => {
      providerCalls += 1;
      return 601.23;
    },
    undefined,
    () => currentTime,
  );

  const first = await loadQuote("VOO");
  currentTime += 4_000;
  const cached = await loadQuote("VOO");
  assert.deepEqual(cached, first);
  assert.equal(providerCalls, 1);

  currentTime += 1_001;
  const refreshed = await loadQuote("VOO");
  assert.equal(providerCalls, 2);
  assert.equal(refreshed.currentPrice, 601.23);
  assert.equal(refreshed.observedAt, new Date(currentTime).toISOString());
});

async function withApi(
  fetchPrice: (symbol: string) => Promise<number | null>,
  getExpectedPin: () => string | undefined,
  run: (baseUrl: string) => Promise<void>,
  now: () => number = DEFAULT_NOW,
  getStrategyState: () => Promise<AfterburnerStrategyState> = async () => unavailableState(),
  initializeStrategy?: (position: "SPXL" | "VOO") => Promise<AfterburnerStrategyState>,
  getValidatedHistory: () => Promise<ValidatedAfterburnerHistory> = async () => dashboardHistory(),
  getSignalHistory: () => Promise<AfterburnerSignalHistoryEntry[]> = async () => [],
  getNotificationPreferences?: (installationId: string) => Promise<AfterburnerNotificationPreferences>,
  saveNotificationPreferences?: (
    installationId: string,
    preferences: AfterburnerNotificationPreferences,
  ) => Promise<AfterburnerNotificationPreferences>,
  getNotificationDeliveryStatus?: (
    installationId: string,
  ) => Promise<{ items: AfterburnerNotificationDeliveryStatus[]; hasMore: boolean }>,
  getHealthIssueOpenedAt: () => Promise<string | null> = async () => null,
  getBacktestHistory: () => Promise<ValidatedBacktestHistory> = async () => backtestHistoryFixture(),
) {
  const app = express();
  app.use(express.json());
  const storedPreferences = new Map<string, AfterburnerNotificationPreferences>();
  // Route tests isolate storage; PostgreSQL concurrency/restart tests exercise
  // the real authorizer separately.
  const buckets = new Map<string, { failures: number; windowStartedAt: number; lockedUntil: number }>();
  app.use(createOperationFastAndFuriousRouter(
    fetchPrice,
    getExpectedPin,
    now,
    getStrategyState,
    initializeStrategy,
    getValidatedHistory,
    getSignalHistory,
    getNotificationPreferences ?? (async (installationId) => (
      storedPreferences.get(installationId) ?? { signalsEnabled: false, healthEnabled: false }
    )),
    saveNotificationPreferences ?? (async (installationId, preferences) => {
      storedPreferences.set(installationId, preferences);
      return preferences;
    }),
    getNotificationDeliveryStatus,
    async (network, correct) => {
      const keys = ["global", network];
      const outcome = advancePinBuckets(keys.map((key) => buckets.get(key) ?? {
        failures: 0, windowStartedAt: now(), lockedUntil: 0,
      }), now(), correct);
      outcome.buckets.forEach((bucket, index) => buckets.set(keys[index]!, bucket));
      return outcome.decision;
    },
    getHealthIssueOpenedAt,
    getBacktestHistory,
  ));
  const server = app.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.close();
    await once(server, "close");
  }
}

test("notification delivery status is PIN-protected, installation-scoped, and read-only", async () => {
  const items: AfterburnerNotificationDeliveryStatus[] = [{
    status: "uncertain",
    category: "signal",
    eventType: "BUY",
    title: "AFTERBURNER 1 · BUY confirmed",
    body: "Suggested execution: next session open.",
    attemptCount: 1,
    lastError: "Expo did not return a per-message push ticket.",
    createdAt: "2026-12-03T15:00:00.000Z",
    updatedAt: "2026-12-03T15:01:00.000Z",
  }, {
    status: "failed",
    category: "health",
    eventType: "worker_unavailable",
    title: "AFTERBURNER 1 · Worker unavailable",
    body: "The worker is not responding.",
    attemptCount: 2,
    lastError: "Provider reported a permanent error.",
    createdAt: "2026-12-03T14:00:00.000Z",
    updatedAt: "2026-12-03T14:02:00.000Z",
  }];
  const lookups: string[] = [];
  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const lookup = (pin: string) => fetch(`${baseUrl}/operation-fast-and-furious/notification-delivery-status`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin }),
      });
      assert.equal((await lookup("0000")).status, 401);
      const response = await lookup("7373");
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), { items, hasMore: false });
      assert.deepEqual(lookups, [CLIENT_ID]);
      assert.match(response.url, /notification-delivery-status$/);
    },
    DEFAULT_NOW,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async (installationId) => {
      lookups.push(installationId);
      return { items, hasMore: false };
    },
  );
});

test("delivery status reports an unavailable read instead of an empty history", async () => {
  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/notification-delivery-status`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "7373" }),
      });
      assert.equal(response.status, 503);
      assert.equal((await response.json() as any).error, "NOTIFICATION_DELIVERY_STATUS_UNAVAILABLE");
    },
    DEFAULT_NOW,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async () => {
      throw new Error("outbox unavailable");
    },
  );
});

test("notification preferences remain behind the dashboard PIN and save separate categories", async () => {
  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const update = (pin: string, signalsEnabled: boolean, healthEnabled: boolean) => fetch(
        `${baseUrl}/operation-fast-and-furious/notification-preferences`,
        {
          method: "PUT",
          headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
          body: JSON.stringify({ pin, signalsEnabled, healthEnabled }),
        },
      );
      const denied = await update("0000", true, false);
      assert.equal(denied.status, 401);
      const saved = await update("7373", true, false);
      assert.equal(saved.status, 200);
      assert.equal(saved.headers.get("cache-control"), "no-store");
      assert.deepEqual(await saved.json(), {
        preferences: { signalsEnabled: true, healthEnabled: false },
      });

      const dashboard = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "7373" }),
      });
      const body = await dashboard.json() as any;
      assert.deepEqual(body.notificationPreferences, { signalsEnabled: true, healthEnabled: false });
      assert.equal(body.notificationPreferencesStatus, "available");
    },
  );
});

test("dashboard requires a configured PIN and never exposes market quotes without it", async () => {
  await withApi(async () => 500, () => undefined, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
      body: JSON.stringify({ pin: "1234" }),
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), {
      error: "PIN_UNAVAILABLE",
      message: "Operation Fast and Furious access is temporarily unavailable.",
    });
  });
});

test("retired strategy endpoints are not served", async () => {
  await withApi(async () => 600, () => "1234", async (baseUrl) => {
    for (const path of ["dashboard", "notification-preferences", "notification-delivery-status"]) {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/moon-1/${path}`, {
        method: path === "notification-preferences" ? "PUT" : "POST",
      });
      assert.equal(response.status, 404);
    }
  });
});

test("dashboard rejects missing or malformed anonymous client IDs before checking PINs", async () => {
  await withApi(async () => 500, () => "7373", async (baseUrl) => {
    const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": "bad" },
      body: JSON.stringify({ pin: "7373" }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: "INVALID_CLIENT_ID",
      message: "The anonymous client ID is invalid.",
    });
  });
});

test("dashboard correlates an opaque request ID and performs no data reads before authorization", async () => {
  const requestId = "7a43d39c-a322-4d5f-9b83-0f469e691e93";
  let dashboardRead = false;
  await withApi(
    async () => {
      dashboardRead = true;
      return 601;
    },
    () => "7373",
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-operation-client-id": CLIENT_ID,
          "x-afterburner-request-id": requestId,
        },
        body: JSON.stringify({ pin: "0000" }),
      });
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("x-afterburner-request-id"), requestId);
      assert.deepEqual(await response.json(), {
        error: "INVALID_PIN",
        message: "The access PIN is incorrect.",
      });
    },
    DEFAULT_NOW,
    async () => {
      dashboardRead = true;
      return unavailableState();
    },
    undefined,
    async () => {
      dashboardRead = true;
      return dashboardHistory();
    },
    async () => {
      dashboardRead = true;
      return [];
    },
    async () => {
      dashboardRead = true;
      return { signalsEnabled: false, healthEnabled: false };
    },
  );
  assert.equal(dashboardRead, false);
});

test("valid PIN returns only the current VOO and SPXL quotes without login", async () => {
  const fetched: string[] = [];
  await withApi(async (symbol) => {
    fetched.push(symbol);
    return symbol === "VOO" ? 601.23 : 172.45;
  }, () => "7373", async (baseUrl) => {
    const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
      body: JSON.stringify({ pin: "7373" }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json() as any;
    assert.deepEqual(body.quotes, [
      { symbol: "VOO", currentPrice: 601.23, observedAt: "2026-12-03T16:00:00.000Z" },
      { symbol: "SPXL", currentPrice: 172.45, observedAt: "2026-12-03T16:00:00.000Z" },
    ]);
    assert.equal(body.strategy.status, "data_unavailable");
    assert.equal(body.strategy.freshnessStatus, "fresh");
    assert.equal(body.strategy.initializationStatus, "uninitialized");
    assert.equal(body.strategy.currentPosition, null);
    assert.equal(body.strategy.latestClosePrice, 623.8);
    assert.equal(body.strategy.latestSma100, 613.9);
    assert.equal(body.strategy.qualifyingDirection, "above");
    assert.ok(body.strategy.qualifyingCloseCount > 0);
    assert.equal(body.chartStatus, "available");
    assert.equal(body.chartPoints.length, 21);
    assert.deepEqual(body.signalHistory, []);
    assert.deepEqual(fetched.sort(), ["SPXL", "VOO"]);
  });
});

test("slow backtest prices do not block dashboard access or obscure the chart", async () => {
  let ready = false;
  await withApi(async () => 600, () => "1234", async (baseUrl) => {
    const load = async () => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "1234" }),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, 200);
      return await response.json() as any;
    };
    const first = await load();
    assert.equal(first.chartStatus, "available");
    assert.equal(first.backtestLoading, true);
    assert.equal(first.backtest.status, "unavailable");
    ready = true;
    const second = await load();
    assert.equal(second.backtestLoading, false);
    assert.equal(second.backtest.status, "available");
  }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  async () => ready ? backtestHistoryFixture() : new Promise<ValidatedBacktestHistory>(() => {}));
});

test("authorized dashboard exposes saved AFTERBURNER state without placing trades", async () => {
  const state: AfterburnerStrategyState = {
    strategyId: "V5",
    initializationStatus: "initialized",
    dataStatus: "available",
    currentPosition: "SPXL",
    lastProcessedSession: "2026-12-02",
    pendingDirection: "below",
    pendingSession: "2026-12-02",
    latestCompletedSession: "2026-12-02",
    lastSignal: null,
    updatedAt: "2026-12-03T15:00:00.000Z",
  };
  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "7373" }),
      });
      assert.equal(response.status, 200);
      const body = await response.json() as any;
      assert.equal(body.strategy.status, "ready");
      assert.equal(body.strategy.initializationStatus, "initialized");
      assert.equal(body.strategy.currentPosition, "SPXL");
      assert.equal(body.strategy.pendingDirection, "below");
      assert.equal(body.strategy.freshnessStatus, "fresh");
      assert.equal(body.strategy.qualifyingDirection, "above");
      assert.equal(body.quotes.every((quote: any) => quote.currentPrice === null), true);
    },
    DEFAULT_NOW,
    async () => state,
  );
});

test("dashboard returns newest-first ledger records and separates validated daily chart data from quotes", async () => {
  const signals = signalHistoryFixture();
  const history = dashboardHistory();
  const state: AfterburnerStrategyState = {
    ...unavailableState(),
    initializationStatus: "initialized",
    dataStatus: "available",
    currentPosition: "VOO",
    lastProcessedSession: history.latestCompletedSession,
    latestCompletedSession: history.latestCompletedSession,
  };
  await withApi(
    async (symbol) => symbol === "VOO" ? 700 : 180,
    () => "7373",
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "7373" }),
      });
      const body = await response.json() as any;
      assert.equal(body.chartStatus, "available");
      assert.equal(body.strategy.status, "ready");
      assert.equal(body.strategy.currentPosition, "VOO");
      assert.equal(body.chartPoints.at(-1).sessionDate, history.latestCompletedSession);
      assert.equal(body.chartPoints.at(-1).closePrice, history.candles.at(-1)?.close);
      assert.equal(body.signalHistory[0].source, "reconstructed_audit");
      assert.equal(body.signalHistory[0].type, "SELL");
      assert.equal(body.signalHistory[0].firstQualifyingSession, "2026-11-30");
      assert.equal(body.signalHistory[0].confirmationSession, "2026-12-01");
      assert.equal(body.signalHistory[0].executionSession, "2026-12-02");
      assert.equal(body.backtest.status, "available");
      assert.equal(body.backtest.startingCapital, 100_000);
      assert.equal(body.backtest.signalMarkers[0].executionSession, "2026-12-02");
      assert.equal(body.backtest.signalMarkers[0].executionPrice, backtestHistoryFixture().spxlCandles.at(-1)?.open);
      assert.equal(body.backtest.signalMarkers[0].outcome, "UNRESOLVED");
      assert.equal(body.quotes[0].currentPrice, 700);
      assert.equal(body.quotes[0].currentPrice === body.chartPoints.at(-1).closePrice, false);
    },
    DEFAULT_NOW,
    async () => state,
    undefined,
    async () => history,
    async () => signals,
  );
});

test("dashboard exposes one pending qualifying close and next session without predicting a transition", async () => {
  const history = dashboardHistory([...Array(100).fill(100), 101]);
  const pendingSession = history.candles.at(-1)!.sessionDate;
  const state: AfterburnerStrategyState = {
    ...unavailableState(),
    initializationStatus: "initialized",
    dataStatus: "available",
    currentPosition: "VOO",
    pendingDirection: "above",
    pendingSession,
    lastProcessedSession: pendingSession,
    latestCompletedSession: pendingSession,
  };
  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "7373" }),
      });
      const body = await response.json() as any;
      assert.equal(body.strategy.currentPosition, "VOO");
      assert.equal(body.strategy.qualifyingDirection, "above");
      assert.equal(body.strategy.qualifyingCloseCount, 1);
      assert.equal(body.strategy.nextSessionOpenAt, history.candles.at(-1)?.nextSessionOpenAt);
      assert.equal(body.strategy.pendingDirection, "above");
    },
    DEFAULT_NOW,
    async () => state,
    undefined,
    async () => history,
  );
});

test("an unpublished newest official close shows prior-session data as stale, not current", async () => {
  const history = {
    ...dashboardHistory(),
    awaitingOfficialCloseSession: "2026-12-04",
  } as ValidatedAfterburnerHistory;
  const state: AfterburnerStrategyState = {
    ...unavailableState(),
    initializationStatus: "initialized",
    dataStatus: "available",
    currentPosition: "VOO",
    lastProcessedSession: history.latestCompletedSession,
    latestCompletedSession: history.latestCompletedSession,
  };
  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "7373" }),
      });
      const body = await response.json() as any;
      assert.equal(body.chartStatus, "available");
      assert.ok(body.chartPoints.length > 0);
      assert.equal(body.strategy.status, "data_unavailable");
      assert.equal(body.strategy.freshnessStatus, "stale");
      assert.equal(body.strategy.awaitingOfficialCloseSession, "2026-12-04");
      assert.equal(body.strategy.currentPosition, null);
      assert.equal(body.strategy.lastKnownPosition, "VOO");
      assert.equal(body.strategy.positionAsOfSession, history.latestCompletedSession);
      assert.equal(body.strategy.latestClosePrice, history.candles.at(-1)?.close);
    },
    DEFAULT_NOW,
    async () => state,
    undefined,
    async () => history,
  );
});

test("the app-recorded close is current without a Yahoo daily bar, with explicit provenance", async () => {
  const history: ValidatedAfterburnerHistory = {
    ...dashboardHistory(), source: "Meisner Method recorded closes",
    priceBasis: "live_quote_cutoff", baselineThroughSession: "2026-12-01",
    latestPriceSource: "closing_minute",
    latestPriceObservedAt: "2026-12-02T20:59:00Z", latestPriceCapturedAt: "2026-12-02T21:00:02Z",
  };
  const state: AfterburnerStrategyState = {
    ...unavailableState(), initializationStatus: "initialized", dataStatus: "available", currentPosition: "VOO",
    lastProcessedSession: history.latestCompletedSession, latestCompletedSession: history.latestCompletedSession,
  };
  await withApi(async () => 999, () => "7373", async (baseUrl) => {
    const request = () => fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST", headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
      body: JSON.stringify({ pin: "7373" }),
    });
    const body = await (await request()).json() as any;
    assert.equal(body.strategy.freshnessStatus, "fresh");
    assert.equal(body.strategy.currentPosition, "VOO");
    assert.equal(body.strategy.priceBasis, "live_quote_cutoff");
    assert.equal(body.strategy.latestPriceSource, "closing_minute");
    assert.equal(body.strategy.latestPriceCapturedAt, history.latestPriceCapturedAt);
    assert.equal(body.strategy.latestClosePrice, history.candles.at(-1)!.close);
    assert.notEqual(body.strategy.latestClosePrice, 999, "new live quotes must not replace the recorded close");
    history.awaitingSnapshotSession = "2026-12-03";
    const missing = await (await request()).json() as any;
    assert.equal(missing.strategy.freshnessStatus, "stale");
    assert.equal(missing.strategy.currentPosition, null);
    assert.equal(missing.strategy.lastKnownPosition, "VOO");
    assert.equal(missing.strategy.awaitingSnapshotSession, "2026-12-03");
  }, DEFAULT_NOW, async () => state, undefined, async () => history);
});

test("a health issue is shown as checking for five minutes, then becomes stale", async () => {
  const history = {
    ...dashboardHistory(),
    awaitingSnapshotSession: "2026-12-03",
  } as ValidatedAfterburnerHistory;
  const state: AfterburnerStrategyState = {
    ...unavailableState(),
    initializationStatus: "initialized",
    dataStatus: "available",
    currentPosition: "VOO",
    lastProcessedSession: history.latestCompletedSession,
    latestCompletedSession: history.latestCompletedSession,
  };
  const openedAt = new Date(DEFAULT_NOW() - 4 * 60_000).toISOString();
  const request = (baseUrl: string) => fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
    body: JSON.stringify({ pin: "7373" }),
  });

  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const body = await (await request(baseUrl)).json() as any;
      assert.equal(body.strategy.freshnessStatus, "checking");
      assert.equal(body.strategy.currentPosition, null);
      assert.equal(body.strategy.lastKnownPosition, "VOO");
      assert.equal(body.chartStatus, "available", "validated prior daily closes remain a valid historical chart");
    },
    DEFAULT_NOW,
    async () => state,
    undefined,
    async () => history,
    async () => [],
    undefined,
    undefined,
    undefined,
    async () => openedAt,
  );

  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const body = await (await request(baseUrl)).json() as any;
      assert.equal(body.strategy.freshnessStatus, "stale");
      assert.equal(body.chartStatus, "available", "strategy freshness does not invalidate verified historical chart data");
      assert.equal(body.strategy.lastKnownPosition, "VOO");
    },
    DEFAULT_NOW,
    async () => state,
    undefined,
    async () => history,
    async () => [],
    undefined,
    undefined,
    undefined,
    async () => new Date(DEFAULT_NOW() - 5 * 60_000).toISOString(),
  );
});

test("stale and missing history never exposes an old position as current", async () => {
  const history = dashboardHistory();
  const staleState: AfterburnerStrategyState = {
    ...unavailableState(),
    initializationStatus: "initialized",
    dataStatus: "available",
    currentPosition: "SPXL",
    lastProcessedSession: history.latestCompletedSession,
    latestCompletedSession: history.latestCompletedSession,
  };
  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "7373" }),
      });
      const body = await response.json() as any;
      assert.equal(body.chartStatus, "stale");
      assert.equal(body.strategy.freshnessStatus, "stale");
      assert.equal(body.strategy.currentPosition, null);
      assert.equal(body.strategy.lastKnownPosition, "SPXL");
      assert.equal(body.strategy.positionAsOfSession, history.latestCompletedSession);
      assert.deepEqual(body.chartPoints, []);
      assert.equal(body.signalHistory[0].type, "SELL");
    },
    DEFAULT_NOW,
    async () => staleState,
    undefined,
    async () => { throw new InvalidAfterburnerHistoryError("The VOO history response is invalid or stale."); },
    async () => signalHistoryFixture(),
  );

  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "7373" }),
      });
      const body = await response.json() as any;
      assert.equal(body.chartStatus, "unavailable");
      assert.equal(body.strategy.freshnessStatus, "unavailable");
      assert.equal(body.strategy.currentPosition, null);
      assert.equal(body.strategy.lastKnownPosition, "SPXL");
      assert.equal(body.strategy.positionAsOfSession, staleState.lastProcessedSession);
      assert.deepEqual(body.chartPoints, []);
    },
    DEFAULT_NOW,
    async () => staleState,
    undefined,
    async () => { throw new Error("provider offline"); },
  );
});

test("dashboard reports signal-history API failure rather than returning a false empty history", async () => {
  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "7373" }),
      });
      assert.equal(response.status, 503);
      assert.equal((await response.json() as any).error, "SIGNAL_HISTORY_UNAVAILABLE");
    },
    DEFAULT_NOW,
    async () => unavailableState(),
    undefined,
    async () => dashboardHistory(),
    async () => { throw new Error("ledger unavailable"); },
  );
});

test("manual initialization requires the dashboard PIN and sets only the shared V5 baseline", async () => {
  const calls: string[] = [];
  const state: AfterburnerStrategyState = {
    ...unavailableState(),
    initializationStatus: "initialized",
    currentPosition: "VOO",
    dataStatus: "available",
    lastProcessedSession: "2026-12-02",
    latestCompletedSession: "2026-12-02",
  };
  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/initialize`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "7373", initialPosition: "VOO" }),
      });
      assert.equal(response.status, 200);
      const body = await response.json() as any;
      assert.equal(body.strategy.status, "ready");
      assert.equal(body.strategy.currentPosition, "VOO");
      assert.equal(body.strategy.lastSignal, null);
    },
    DEFAULT_NOW,
    async () => unavailableState(),
    async (position) => {
      calls.push(position);
      return state;
    },
  );
  assert.deepEqual(calls, ["VOO"]);
});

test("manual initialization rejects invalid positions before touching strategy state", async () => {
  let called = false;
  await withApi(
    async () => null,
    () => "7373",
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/operation-fast-and-furious/initialize`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
        body: JSON.stringify({ pin: "7373", initialPosition: "cash" }),
      });
      assert.equal(response.status, 400);
    },
    DEFAULT_NOW,
    async () => unavailableState(),
    async () => {
      called = true;
      return unavailableState();
    },
  );
  assert.equal(called, false);
});

test("incorrect PIN is rejected and locks repeated attempts", async () => {
  let currentTime = Date.parse("2026-12-03T16:00:00.000Z");
  await withApi(async () => 500, () => "7373", async (baseUrl) => {
    const sendPin = (pin: string) => fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
      body: JSON.stringify({ pin }),
    });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal((await sendPin("0000")).status, 401);
    }
    assert.equal((await sendPin("7373")).status, 429);
    currentTime += 15 * 60_000 + 1;
    assert.equal((await sendPin("7373")).status, 200);
  }, () => currentTime);
});

test("one unavailable fund quote is reported without inventing a price", async () => {
  await withApi(async (symbol) => symbol === "VOO" ? 601.23 : null, () => "7373", async (baseUrl) => {
    const response = await fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": CLIENT_ID },
      body: JSON.stringify({ pin: "7373" }),
    });
    const body = await response.json() as any;
    assert.equal(body.quotes[0].currentPrice, 601.23);
    assert.equal(body.quotes[1].currentPrice, null);
    assert.equal(body.quotes[1].observedAt, null);
  });
});

test("rotating installation IDs and spoofed forwarding headers cannot bypass network lockout", async () => {
  await withApi(async () => 500, () => "7373", async (baseUrl) => {
    const sendPin = (pin: string, clientId: string) => fetch(`${baseUrl}/operation-fast-and-furious/dashboard`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-operation-client-id": clientId, "x-forwarded-for": `198.51.100.${clientId.endsWith("0") ? 1 : 2}` },
      body: JSON.stringify({ pin }),
    });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal((await sendPin("0000", `${CLIENT_ID}-${attempt}`)).status, 401);
    }
    assert.equal((await sendPin("7373", "another-installation-67890")).status, 429);
  });
});
