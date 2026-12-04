// Development evidence only: consumes a read-only public-market-data export.
// No network, database access, credential access, strategy replay, or writes to
// authoritative records. The resulting file stays in ignored generated output.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { calculateSma100 } from "../../api-server/src/lib/afterburnerV5.ts";

const dir = new URL("../../../generated-artifacts/afterburner-chart/", import.meta.url);
const raw = JSON.parse(readFileSync(new URL("raw-input.json", dir), "utf8"));
const candles = [...raw.baseline, ...raw.snapshots];
const sma = calculateSma100(candles);
const chartPoints = candles.flatMap((candle, index) => sma[index] == null ? [] : [{
  sessionDate: candle.sessionDate, closePrice: candle.close, sma100: sma[index],
}]);
const signalHistory = raw.signals.map(row => ({
  signalId: row.signal_id, type: row.signal_type,
  previousPosition: row.previous_position, newPosition: row.new_position,
  firstQualifyingSession: row.first_qualifying_session, firstQualifyingClose: row.first_qualifying_close,
  firstQualifyingSma100: row.first_qualifying_sma100,
  confirmationSession: row.confirmation_session, closePrice: row.close_price,
  sma100: row.sma100, executionSession: row.execution_session,
  executionAt: row.execution_at, source: row.source, createdAt: row.created_at,
}));
// The browser test intercepts only dashboard responses; production access stays
// PIN-protected. No secret or device-specific information is included here.
const fixture = {
  chartStatus: "available", chartPoints, signalHistory,
  quotes: [], checkedAt: "2026-12-03T22:00:00Z",
  notificationPreferences: { signalsEnabled: false, healthEnabled: false },
  notificationPreferencesStatus: "available",
  strategy: {
    strategyId: "V5", status: "ready", initializationStatus: "initialized",
    freshnessStatus: "fresh", dataStatus: "available", source: "Meisner Method recorded closes",
    sourceSymbol: "VOO", currentPosition: "VOO", lastKnownPosition: "VOO",
    latestCompletedSession: candles.at(-1).sessionDate, lastProcessedSession: candles.at(-1).sessionDate,
    positionAsOfSession: candles.at(-1).sessionDate,
    latestClosePrice: chartPoints.at(-1).closePrice, latestSma100: chartPoints.at(-1).sma100,
    qualifyingCloseCount: 20, qualifyingDirection: "below", pendingDirection: null,
    pendingSession: null, nextSessionOpenAt: "2026-12-04T14:30:00Z",
    priceBasis: "live_quote_cutoff", baselineThroughSession: raw.baseline.at(-1).sessionDate,
    lastSignal: null, awaitingSnapshotSession: null,
  },
};
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("dashboard.json", dir), JSON.stringify(fixture));
console.log(JSON.stringify({
  points: chartPoints.length, signals: signalHistory.length,
  from: chartPoints[0].sessionDate, to: chartPoints.at(-1).sessionDate,
  latestPrice: chartPoints.at(-1).closePrice, latestSma: chartPoints.at(-1).sma100,
}));
