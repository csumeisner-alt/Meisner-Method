import type { AfterburnerSignalHistoryEntry } from "./afterburnerSignalLedger.ts";
import type { BacktestDailyBar, BacktestPosition, ValidatedBacktestHistory } from "./afterburnerDailyPrices.ts";

export type AfterburnerTradeOutcome = "WIN" | "LOSS" | "OPEN" | "UNRESOLVED";

export interface AfterburnerBacktestTrade {
  tradeNumber: number | null;
  outcome: AfterburnerTradeOutcome;
  buySignalId: number | null;
  sellSignalId: number | null;
  entryDate: string | null;
  entryPrice: number | null;
  exitDate: string | null;
  exitPrice: number | null;
  holdingSessions: number | null;
  returnPercent: number | null;
  profitLoss: number | null;
  transactionCost: number;
}

export interface AfterburnerBacktestSignalMarker {
  signalId: number;
  type: "BUY" | "SELL";
  executionSession: string;
  executionPrice: number | null;
  outcome: AfterburnerTradeOutcome;
  tradeNumber: number | null;
}

export interface AfterburnerBacktestSummary {
  totalCompletedTrades: number;
  winningTrades: number;
  losingTrades: number;
  flatTrades: number;
  winRatePercent: number | null;
  averageWinningReturnPercent: number | null;
  averageLosingReturnPercent: number | null;
  totalRealizedReturnPercent: number;
  totalRealizedProfitLoss: number;
  currentOpenPosition: {
    position: BacktestPosition;
    openedAt: string;
    entryPrice: number;
    asOfSession: string;
    currentPrice: number;
    unrealizedReturnPercent: number;
    unrealizedProfitLoss: number;
  } | null;
}

export interface AfterburnerBacktest {
  status: "available" | "unavailable";
  startingCapital: number;
  sourceLabel: string;
  costLabel: string;
  latestPriceSession: string | null;
  summary: AfterburnerBacktestSummary | null;
  trades: AfterburnerBacktestTrade[];
  signalMarkers: AfterburnerBacktestSignalMarker[];
}

interface InternalTrade extends AfterburnerBacktestTrade {
  entryEquity: number | null;
}

const STARTING_CAPITAL = 100_000;
const SOURCE_LABEL = "Yahoo split-adjusted daily opens · dividends excluded";
const COST_LABEL = "Transaction costs excluded · no saved cost assumption";

function priceAt(
  position: BacktestPosition,
  sessionDate: string,
  barsByDate: ReadonlyMap<string, { voo: BacktestDailyBar; spxl: BacktestDailyBar }>,
  field: "open" | "close",
): number | null {
  const bars = barsByDate.get(sessionDate);
  return bars ? (position === "VOO" ? bars.voo[field] : bars.spxl[field]) : null;
}

function unavailableResult(
  signals: readonly AfterburnerSignalHistoryEntry[],
  history: ValidatedBacktestHistory | null,
): AfterburnerBacktest {
  const spxlOpenByDate = new Map((history?.spxlCandles ?? []).map((bar) => [bar.sessionDate, bar.open]));
  return {
    status: "unavailable",
    startingCapital: STARTING_CAPITAL,
    sourceLabel: SOURCE_LABEL,
    costLabel: COST_LABEL,
    latestPriceSession: history?.latestCompletedSession ?? null,
    summary: null,
    trades: [],
    signalMarkers: signals.map((signal) => ({
      signalId: signal.signalId,
      type: signal.type,
      executionSession: signal.executionSession,
      executionPrice: spxlOpenByDate.get(signal.executionSession) ?? null,
      outcome: "UNRESOLVED",
      tradeNumber: null,
    })),
  };
}

/**
 * Read-only estimate based on saved position transitions and validated daily
 * next-session opens. This does not create or modify strategy signals/fills.
 */
export function buildAfterburnerBacktest(
  signalHistory: readonly AfterburnerSignalHistoryEntry[],
  history: ValidatedBacktestHistory | null,
  startingCapital = STARTING_CAPITAL,
): AfterburnerBacktest {
  if (!history || !Number.isFinite(startingCapital) || startingCapital <= 0) {
    return unavailableResult(signalHistory, history);
  }

  const vooByDate = new Map(history.vooCandles.map((bar) => [bar.sessionDate, bar]));
  const spxlByDate = new Map(history.spxlCandles.map((bar) => [bar.sessionDate, bar]));
  const barsByDate = new Map<string, { voo: BacktestDailyBar; spxl: BacktestDailyBar }>();
  for (const date of history.expectedSessions) {
    const voo = vooByDate.get(date);
    const spxl = spxlByDate.get(date);
    if (!voo || !spxl) return unavailableResult(signalHistory, history);
    barsByDate.set(date, { voo, spxl });
  }

  const ordered = [...signalHistory].sort((a, b) => (
    a.executionSession.localeCompare(b.executionSession) || a.signalId - b.signalId
  ));
  if (ordered.some((signal) => priceAt(signal.newPosition, signal.executionSession, barsByDate, "open") == null)) {
    return unavailableResult(signalHistory, history);
  }

  const sessionIndex = new Map(history.expectedSessions.map((date, index) => [date, index]));
  const tradeRows: InternalTrade[] = [];
  const signalOutcomes = new Map<number, { outcome: AfterburnerTradeOutcome; tradeNumber: number | null }>();
  let equity = startingCapital;
  let previousSignal: AfterburnerSignalHistoryEntry | null = null;
  let openTrade: InternalTrade | null = null;
  let nextTradeNumber = 1;

  for (const signal of ordered) {
    if (previousSignal) {
      const fromPrice = priceAt(
        previousSignal.newPosition, previousSignal.executionSession, barsByDate, "open",
      );
      const toPrice = priceAt(
        previousSignal.newPosition, signal.executionSession, barsByDate, "open",
      );
      if (fromPrice == null || toPrice == null || fromPrice <= 0 || toPrice <= 0) {
        return unavailableResult(signalHistory, history);
      }
      equity *= toPrice / fromPrice;
      if (!Number.isFinite(equity) || equity <= 0) return unavailableResult(signalHistory, history);
    }

    const executionPrice = spxlByDate.get(signal.executionSession)?.open ?? null;
    if (signal.type === "BUY") {
      if (openTrade) {
        openTrade.outcome = "OPEN";
        signalOutcomes.set(openTrade.buySignalId!, {
          outcome: "OPEN",
          tradeNumber: openTrade.tradeNumber,
        });
      }
      openTrade = {
        tradeNumber: nextTradeNumber++,
        outcome: "OPEN",
        buySignalId: signal.signalId,
        sellSignalId: null,
        entryDate: signal.executionSession,
        entryPrice: executionPrice,
        exitDate: null,
        exitPrice: null,
        holdingSessions: null,
        returnPercent: null,
        profitLoss: null,
        transactionCost: 0,
        entryEquity: equity,
      };
      tradeRows.push(openTrade);
      signalOutcomes.set(signal.signalId, { outcome: "OPEN", tradeNumber: openTrade.tradeNumber });
    } else if (openTrade) {
      const trade = openTrade;
      const entryIndex = sessionIndex.get(trade.entryDate!);
      const exitIndex = sessionIndex.get(signal.executionSession);
      const validPrices = trade.entryPrice != null && executionPrice != null && trade.entryPrice > 0;
      const returnPercent = validPrices
        ? (executionPrice! / trade.entryPrice! - 1) * 100
        : null;
      const profitLoss = returnPercent == null || trade.entryEquity == null
        ? null
        : trade.entryEquity * returnPercent / 100;
      const outcome: AfterburnerTradeOutcome = returnPercent == null
        ? "UNRESOLVED"
        : returnPercent > 0 ? "WIN" : returnPercent < 0 ? "LOSS" : "UNRESOLVED";
      trade.sellSignalId = signal.signalId;
      trade.exitDate = signal.executionSession;
      trade.exitPrice = executionPrice;
      trade.holdingSessions = entryIndex == null || exitIndex == null ? null : exitIndex - entryIndex;
      trade.returnPercent = returnPercent;
      trade.profitLoss = profitLoss;
      trade.outcome = outcome;
      signalOutcomes.set(trade.buySignalId!, { outcome, tradeNumber: trade.tradeNumber });
      signalOutcomes.set(signal.signalId, { outcome, tradeNumber: trade.tradeNumber });
      openTrade = null;
    } else {
      tradeRows.push({
        tradeNumber: null,
        outcome: "UNRESOLVED",
        buySignalId: null,
        sellSignalId: signal.signalId,
        entryDate: null,
        entryPrice: null,
        exitDate: signal.executionSession,
        exitPrice: executionPrice,
        holdingSessions: null,
        returnPercent: null,
        profitLoss: null,
        transactionCost: 0,
        entryEquity: null,
      });
      signalOutcomes.set(signal.signalId, { outcome: "UNRESOLVED", tradeNumber: null });
    }
    previousSignal = signal;
  }

  const completed = tradeRows.filter((trade) => (
    trade.buySignalId != null && trade.sellSignalId != null && trade.returnPercent != null
  ));
  const winners = completed.filter((trade) => trade.outcome === "WIN");
  const losers = completed.filter((trade) => trade.outcome === "LOSS");
  const flats = completed.filter((trade) => trade.outcome === "UNRESOLVED");
  const mean = (rows: InternalTrade[]) => rows.length
    ? rows.reduce((sum, trade) => sum + (trade.returnPercent ?? 0), 0) / rows.length
    : null;

  let currentOpenPosition: AfterburnerBacktestSummary["currentOpenPosition"] = null;
  if (previousSignal) {
    const entryPrice = priceAt(previousSignal.newPosition, previousSignal.executionSession, barsByDate, "open");
    const currentPrice = priceAt(previousSignal.newPosition, history.latestCompletedSession, barsByDate, "close");
    if (entryPrice != null && currentPrice != null && entryPrice > 0) {
      const unrealizedReturnPercent = (currentPrice / entryPrice - 1) * 100;
      currentOpenPosition = {
        position: previousSignal.newPosition,
        openedAt: previousSignal.executionSession,
        entryPrice,
        asOfSession: history.latestCompletedSession,
        currentPrice,
        unrealizedReturnPercent,
        unrealizedProfitLoss: equity * unrealizedReturnPercent / 100,
      };
    }
  }

  const signalMarkers: AfterburnerBacktestSignalMarker[] = ordered.map((signal) => {
    const result = signalOutcomes.get(signal.signalId);
    return {
      signalId: signal.signalId,
      type: signal.type,
      executionSession: signal.executionSession,
      executionPrice: spxlByDate.get(signal.executionSession)?.open ?? null,
      outcome: result?.outcome ?? "UNRESOLVED",
      tradeNumber: result?.tradeNumber ?? null,
    };
  });

  return {
    status: "available",
    startingCapital,
    sourceLabel: SOURCE_LABEL,
    costLabel: COST_LABEL,
    latestPriceSession: history.latestCompletedSession,
    summary: {
      totalCompletedTrades: completed.length,
      winningTrades: winners.length,
      losingTrades: losers.length,
      flatTrades: flats.length,
      winRatePercent: completed.length ? winners.length / completed.length * 100 : null,
      averageWinningReturnPercent: mean(winners),
      averageLosingReturnPercent: mean(losers),
      totalRealizedReturnPercent: (equity / startingCapital - 1) * 100,
      totalRealizedProfitLoss: equity - startingCapital,
      currentOpenPosition,
    },
    trades: tradeRows.map(({ entryEquity: _entryEquity, ...trade }) => trade),
    signalMarkers,
  };
}
