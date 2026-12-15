import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const screen = readFileSync(new URL("../components/Moon1StrategyDashboard.tsx", import.meta.url), "utf8");
const chartModel = readFileSync(new URL("../lib/moon1ChartModel.ts", import.meta.url), "utf8");
const parent = readFileSync(new URL("../app/operation-fast-and-furious.tsx", import.meta.url), "utf8");
const push = readFileSync(new URL("../hooks/usePushNotifications.ts", import.meta.url), "utf8");

test("MOON 1 consumes its own protected dashboard and notification preferences", () => {
  assert.match(parent, /await getMoon1StrategyDashboard\(/);
  assert.match(parent, /await updateMoon1NotificationPreferences\(/);
  assert.match(parent, /dashboard=\{moon1Dashboard\}/);
  assert.doesNotMatch(screen, /AfterburnerSignalHistory|AfterburnerStrategyChart|afterburner1-/);
  assert.match(push, /setNotificationChannelAsync\('moon1-alerts'/);
});

test("MOON 1 safely renders partial dashboard payloads without array or nested-field crashes", () => {
  assert.match(screen, /Array\.isArray\(dashboard\?\.chartPoints\)/);
  assert.match(screen, /Array\.isArray\(dashboard\?\.signalHistory\)/);
  assert.match(screen, /Array\.isArray\(dashboard\?\.tradeHistory\)/);
  assert.match(screen, /Array\.isArray\(dashboard\?\.notificationDeliveryStatus\?\.items\)/);
  assert.match(screen, /dashboard\?\.notificationDeliveryStatus\?\.hasMore/);
  assert.match(screen, /dashboard && notificationPreferences/);
});

test("MOON 1 ranges only filter display data and retain full history", () => {
  assert.match(screen, /useState<ChartRange>\("1Y"\)/);
  assert.match(screen, /\["1Y", "3Y", "5Y", "ALL"\]/);
  assert.match(screen, /FULL HISTORY/);
  assert.match(screen, /points\.filter/);
  assert.match(chartModel, /range === "ALL"/);
  assert.match(screen, /moon1RangePreservingAnchor/);
  assert.doesNotMatch(screen, /calculateSma|replayMoon1|generateSignal/);
  assert.match(screen, /const sma100|p\.sma100/);
});

test("MOON 1 chart has independent navigation controls, reset and saved-date links", () => {
  for (const id of ["zoom-in", "zoom-out", "reset-zoom", "clear-selection"]) {
    assert.match(screen, new RegExp(`moon1-chart-${id}`));
  }
  assert.match(screen, /moon1PanWindow/);
  assert.match(screen, /moon1ZoomWindow/);
  assert.match(screen, /touchDistance/);
  assert.match(screen, /lastTapAt\.current < 320/);
  assert.match(screen, /moon1-signal-history-year-filters/);
  assert.match(screen, /moon1-trade-history-year-filters/);
  assert.match(screen, /onPress=\{\(\) => focusSignal\(signal\)\}/);
  assert.match(screen, /onPress=\{\(\) => focusTrade\(trade\)\}/);
  assert.match(screen, /moon1-chart-trade-detail/);
  assert.match(screen, /No win\/loss outcome is inferred/);
  assert.doesNotMatch(screen, /afterburner1-|AfterburnerBacktest|winningTrades|losingTrades/);
});

test("MOON 1 marker clusters keep saved coordinates and individual ledger access", () => {
  assert.match(screen, /for \(const signal of history\)/);
  assert.match(screen, /pointByDate\.get\(signal\.confirmationSession\)/);
  assert.match(screen, /geometry\.xFor\(point\.sessionDate\)/);
  assert.match(screen, /geometry\.yFor\(point\.vooClose\)/);
  assert.match(screen, /moon1-confirmation-signal-/);
  assert.match(screen, /r=\{3\.5\} fill=\{color\}/);
  assert.match(screen, /Math\.abs\(g\.x - marker\.x\) < 13/);
  assert.match(screen, /signals: cluster\.signals\.filter/);
  assert.match(screen, /selection\.signals\.map\(signal => <SignalCard/);
  for (const key of ["close", "sma", "buy", "sell"]) {
    assert.match(screen, new RegExp(`testID="moon1-chart-toggle-${key}"`));
  }
});

test("MOON 1 crosshair reads original daily values and positions only after execution", () => {
  assert.match(screen, /PanResponder\.create/);
  assert.match(screen, /selectedPoint\.vooClose/);
  assert.match(screen, /selectedPoint\.sma100/);
  assert.match(screen, /sig\.executionSession <= selectedPoint\.sessionDate/);
  assert.match(screen, /sig\.confirmationSession === selectedPoint\.sessionDate/);
  assert.match(screen, /No saved signal on this session/);
  assert.match(screen, /touchStartX\.current = localX\(e\)/);
});

test("MOON 1 never treats stale or uninitialized state as a current recommendation", () => {
  assert.match(screen, /dashboard\?\.strategyFreshness === "current"/);
  assert.match(screen, /dashboard\?\.historyStatus === "fresh"/);
  assert.match(screen, /!loading && !error/);
  assert.match(screen, /strategy\?\.currentPosition \?\? null/);
  assert.match(screen, /LAST KNOWN POSITION/);
  assert.match(screen, /NEXT-OPEN RECOMMENDATION/);
  assert.match(screen, /no next-open fill is recorded yet/);
  assert.match(screen, /moon1-chart-unavailable/);
});

test("MOON 1 follows AFTERBURNER section order with collapsed saved history and rules", () => {
  const chart = screen.indexOf('eyebrow="PRICE HISTORY"');
  const history = screen.indexOf('testID="moon1-signal-history-toggle"');
  const rules = screen.indexOf('testID="moon1-strategy-rules-toggle"');
  const performance = screen.indexOf('eyebrow="PAPER MODEL"');
  const notifications = screen.indexOf('eyebrow="CONTROL ROOM"');
  assert.ok(chart >= 0 && history > chart && rules > history);
  assert.ok(performance > rules && notifications > performance);
  assert.match(screen, /accessibilityState=\{\{ expanded: signalHistoryExpanded \}\}/);
  assert.match(screen, /accessibilityState=\{\{ expanded: strategyRulesExpanded \}\}/);
  assert.match(screen, /useState\(false\)/);
  assert.match(screen, /moon1-signal-history-content/);
  assert.match(screen, /moon1-strategy-rules-content/);
  assert.match(screen, /\$\{history\.length\} saved transitions/);
  assert.match(screen, /FIXED MODEL RULES/);
  assert.match(screen, /next regular session open/);
});
