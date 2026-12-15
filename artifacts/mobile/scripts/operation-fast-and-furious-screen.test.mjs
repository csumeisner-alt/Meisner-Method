import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const readSource = (path) => readFileSync(resolve(scriptDir, path), "utf8");
const settings = readSource("../components/DonationSidebar.tsx");
const screen = readSource("../app/operation-fast-and-furious.tsx");
const signalHistory = readSource("../components/AfterburnerSignalHistory.tsx");
const layout = readSource("../app/_layout.tsx");
const home = readSource("../app/(tabs)/index.tsx");

test("Operation Fast and Furious appears immediately below Achievements and opens its route", () => {
  const achievementsAt = settings.indexOf("accessibilityLabel={`Achievements,");
  const operationAt = settings.indexOf('testID="settings-operation-fast-and-furious"');
  const dividerAt = settings.indexOf('testID="settings-bottom-divider"');
  assert.ok(achievementsAt >= 0 && operationAt > achievementsAt && dividerAt > operationAt);
  const operationRow = settings.slice(operationAt, dividerAt);
  assert.match(operationRow, /onPress=\{openOperationFastAndFurious\}/);
  assert.match(operationRow, /disabled=\{operationOpenPending\}/);
  assert.doesNotMatch(operationRow, /setTimeout/);
  assert.match(settings, /duration: 220,[\s\S]*?useNativeDriver: true,[\s\S]*?\}\);[\s\S]*?closing\.start\(\(\{ finished \}\) => \{[\s\S]*?if \(!finished\) return;[\s\S]*?setRendered\(false\);[\s\S]*?openOperationFastAndFuriousRef\.current\(\)/);
  assert.match(settings, /if \(operationOpenPendingRef\.current\) return;/);
  assert.match(home, /onOpenOperationFastAndFurious=\{\(\) => router\.push\('\/operation-fast-and-furious'\)\}/);
  assert.match(layout, /<Stack\.Screen name="operation-fast-and-furious"/);
});

test("settings row uses the supplied artwork and removes the VOO/SPXL dashboard subtitle", () => {
  assert.match(settings, /require\('\.\.\/assets\/images\/operation-fast-and-furious-icon\.png'\)/);
  assert.match(settings, /style=\{styles\.operationImage\}/);
  assert.match(settings, /PIN required/);
  assert.doesNotMatch(settings, /VOO and SPXL dashboard/);
});

test("dashboard checks the PIN through the API and never stores or ships it in the mobile bundle", () => {
  assert.match(screen, /getOperationFastAndFuriousDashboard/);
  assert.match(screen, /X-Afterburner-Request-Id/);
  assert.match(screen, /useInitializeAfterburnerV5ManualPosition/);
  assert.match(screen, /body: JSON\.stringify\(\{ pin: pinValue \}\)/);
  assert.match(screen, /keyboardType="number-pad"/);
  assert.match(screen, /secureTextEntry/);
  assert.doesNotMatch(screen, /7373|OPERATION_FAST_AND_FURIOUS_PIN|AsyncStorage/);
});

test("strategy selector keeps MOON 1 separate from AFTERBURNER data and controls", () => {
  assert.match(screen, /type StrategyId = 'afterburner1' \| 'moon1'/);
  assert.match(screen, /label: 'AFTERBURNER 1'/);
  assert.match(screen, /label: 'MOON 1'/);
  assert.match(screen, /testID="operation-fast-and-furious-strategy-dropdown"/);
  assert.match(screen, /testID=\{`operation-fast-and-furious-strategy-option-\$\{strategy\.id\}`\}/);
  assert.match(screen, /onSelect\(strategy\.id\)/);

  const strategyView = screen.slice(
    screen.indexOf("selectedStrategy === 'afterburner1' ?"),
    screen.indexOf("function NotificationPreferenceRow"),
  );
  assert.match(strategyView, /<AfterburnerStrategyChart/);
  assert.match(strategyView, /<AfterburnerSignalHistory/);
  assert.match(strategyView, /afterburner1-notification-preferences/);
  assert.match(strategyView, /<Moon1StrategyDashboard/);
  assert.match(strategyView, /dashboard=\{moon1Dashboard\}/);
  assert.match(strategyView, /onRefresh=\{\(\) => \{ void refreshMoon1Dashboard\(\); \}\}/);
  assert.match(screen, /await getMoon1StrategyDashboard/);
  assert.match(screen, /await updateMoon1NotificationPreferences/);
  assert.match(screen, /setMoon1Dashboard\(null\)/);
});

test("older or partial AFTERBURNER payloads cannot feed missing arrays into chart views", () => {
  assert.match(screen, /Array\.isArray\(response\?\.quotes\)/);
  assert.match(screen, /Array\.isArray\(response\?\.chartPoints\)/);
  assert.match(screen, /Array\.isArray\(response\?\.signalHistory\)/);
  assert.match(screen, /Array\.isArray\(response\.backtest\.signalMarkers\)/);
  assert.match(screen, /quotes\.length === 0 \|\| quotes\.every/);
  const chart = readSource("../components/AfterburnerStrategyChart.tsx");
  assert.match(chart, /Array\.isArray\(backtest\?\.signalMarkers\)/);
  assert.match(chart, /Array\.isArray\(backtest\?\.trades\)/);
});

test("unlock timing uses one opaque request ID without logging PIN or device identifiers", () => {
  assert.match(screen, /Crypto\.randomUUID\(\)/);
  assert.match(screen, /source === 'button' \? 'button_tap' : 'keyboard_submit'/);
  assert.match(screen, /stage: 'client_validation'/);
  assert.match(screen, /stage: 'request_start'/);
  assert.match(screen, /stage: 'request_end'/);
  assert.match(screen, /stage: 'dashboard_visible'/);
  assert.match(screen, /tapToVisibleMs:/);
  const timingPayloads = [...screen.matchAll(/console\.info\('\[afterburner-unlock-timing\]', \{([\s\S]*?)\}\);/g)]
    .map((match) => match[1]);
  assert.ok(timingPayloads.length >= 5);
  for (const payload of timingPayloads) {
    assert.doesNotMatch(payload, /\bpin\b|installationId|body:/i);
  }
});

test("dashboard prioritizes the verified shared position and separates live quotes from daily V5 data", () => {
  assert.match(screen, /REFRESH_INTERVAL_MS = 2 \* 60_000/);
  assert.match(screen, /CHECKING_REFRESH_INTERVAL_MS = 15_000/);
  assert.match(screen, /AppState\.addEventListener/);
  assert.match(screen, /testID=\{`operation-fast-and-furious-\$\{symbol\.toLowerCase\(\)\}-quote`\}/);
  assert.match(screen, /LIVE MARKET/);
  assert.match(screen, /Live quotes are separate from completed daily signals/);
  assert.match(screen, /afterburner1-strategy-status/);
  assert.match(screen, /CURRENT RECOMMENDED POSITION/);
  assert.match(screen, /afterburner1-last-known-position/);
  assert.match(screen, /LAST SAVED STRATEGY POSITION/);
  assert.match(screen, /This may not be today’s recommendation/);
  assert.match(screen, /afterburner1-price-basis/);
  assert.match(screen, /awaitingSnapshotSession/);
  assert.match(screen, /VOO STRATEGY CLOSE/);
  assert.match(screen, /not Yahoo’s published daily close/);
  assert.match(screen, /status === 401 \? null : previous/);
  assert.match(screen, /strategy\.freshnessStatus === 'fresh'/);
  assert.match(screen, /CHECKING DATA/);
  assert.match(screen, /CHECKING LATEST DATA/);
  assert.match(screen, /Your last saved position stays visible during this short retry/);
  assert.match(screen, /Last processed session:.*Checking whether a newer recommendation is ready/);
  assert.match(screen, /STALE DATA/);
  assert.match(screen, /DATA UNAVAILABLE/);
  assert.match(screen, /latestClosePrice/);
  assert.match(screen, /latestSma100/);
  assert.match(screen, /qualifyingCloseCount/);
  assert.match(screen, /afterburner1-manual-initialize-\$\{position\.toLowerCase\(\)\}/);
  assert.match(screen, /Choose the shared baseline manually/);
  assert.match(screen, /Recommendations are not executed trades/);
  assert.match(screen, /setQuotes\(\[\]\);[\s\S]*?setStrategy\(null\);[\s\S]*?setChartPoints\(\[\]\)/);
});

test("chart links modeled trade history to the saved signal ledger", () => {
  assert.match(screen, /AfterburnerStrategyChart/);
  assert.match(screen, /chartStatus === 'available'/);
  assert.match(screen, /<AfterburnerSignalHistory/);
  assert.match(screen, /setBacktest\(backtest\)/);
  assert.match(screen, /modeled next-session SPXL opens/);
  assert.match(signalHistory, /AFTERBURNER 1 TRADE HISTORY/);
  assert.match(signalHistory, /afterburner1-signal-history-toggle/);
  assert.match(signalHistory, /accessibilityState=\{\{ expanded \}\}/);
  assert.match(signalHistory, /afterburner1-history-year-filters/);
  assert.match(signalHistory, /const filtered = activeYear/);
  assert.match(signalHistory, /setYearFilter\(year\)/);
  assert.match(signalHistory, /showAll \? filtered : filtered\.slice\(0, 5\)/);
  assert.match(signalHistory, /setShowAll\(false\)/);
  assert.match(signalHistory, /afterburner1-history-toggle/);
  assert.match(signalHistory, /onSelectTrade\(trade\)/);
  assert.match(signalHistory, /WIN/);
  assert.match(signalHistory, /LOSS/);
  assert.match(signalHistory, /next-session SPXL opens/);
  assert.match(signalHistory, /not actual fills; dividends and transaction costs are excluded/);
});

test("V5 explanation is collapsible and lists strict completed-close rules", () => {
  assert.match(screen, /afterburner1-rules-toggle/);
  assert.match(screen, /VOO is the signal source/);
  assert.match(screen, /Two consecutive closes below SMA100 recommend 100% VOO/);
  assert.match(screen, /Two consecutive closes above SMA100 recommend 100% SPXL/);
  assert.match(screen, /A close equal to SMA100 resets the confirmation count/);
  assert.match(screen, /Intraday prices never trigger V5 signals/);
  assert.match(screen, /Recommendations are not executed trades/);
});

test("AFTERBURNER signal and health alerts have separate PIN-protected controls", () => {
  assert.match(screen, /afterburner1-notification-preferences/);
  assert.match(screen, /Confirmed BUY \/ SELL signals/);
  assert.match(screen, /Data-health alerts/);
  assert.match(screen, /requestPermissionAndGetToken\(\)/);
  assert.match(screen, /notification-preferences/);
  assert.match(screen, /notificationPreferencesStatus === 'unavailable'/);
  assert.match(screen, /afterburner1-open-notification-settings/);
  assert.match(screen, /accessibilityRole="switch"/);
});

test("delivery status is read-only, installation-scoped, and honest about phone display", () => {
  assert.match(screen, /notification-delivery-status/);
  assert.match(screen, /X-Operation-Client-Id': installationId/);
  assert.match(screen, /body: JSON\.stringify\(\{ pin: pinValue \}\)/);
  assert.match(screen, /These records show what the delivery service reported—not whether an alert appeared on your phone/);
  assert.match(screen, /Expo may have accepted it/);
  assert.match(screen, /will not be sent again automatically/);
  assert.match(screen, /provider reported a failure/);
  assert.match(screen, /Everything is working normally/);
  assert.match(screen, /Recorded reason: \{item\.lastError\}/);
  assert.match(screen, /afterburner1-refresh-delivery-status/);
  assert.match(screen, /deliveryStatusState === 'loading'/);
});

test("normal delivery status is compact and green while issue records keep their details", () => {
  const statusStart = screen.indexOf('testID="afterburner1-notification-delivery-status"');
  const statusEnd = screen.indexOf('testID="operation-fast-and-furious-refresh"', statusStart);
  const deliveryStatus = screen.slice(statusStart, statusEnd);
  const normalState = deliveryStatus.slice(
    deliveryStatus.indexOf("deliveryStatusItems.length === 0"),
    deliveryStatus.indexOf(") : (", deliveryStatus.indexOf("deliveryStatusItems.length === 0")),
  );
  assert.match(normalState, /deliveryStatusSuccess/);
  assert.match(normalState, /colors\.buyColor/);
  assert.match(normalState, /accessibilityRole="summary"/);
  assert.doesNotMatch(normalState, /notificationHint|deliveryStatusCard/);
  assert.match(deliveryStatus, /item\.title/);
  assert.match(deliveryStatus, /item\.body/);
  assert.match(deliveryStatus, /item\.attemptCount/);
  assert.match(deliveryStatus, /deliveryStatusState === 'unavailable'/);
  assert.match(deliveryStatus, /accessibilityRole="alert"/);
});

test("dashboard and chart adapt to compact mobile widths", () => {
  assert.match(screen, /useWindowDimensions/);
  assert.match(screen, /showsVerticalScrollIndicator=\{false\}/);
  assert.match(screen, /Math\.min\(window\.width - 36, 720\)/);
  assert.match(screen, /flexWrap: 'wrap'/);
  assert.match(screen, /maxWidth: 720/);
  assert.match(screen, /valueLines=\{2\}/);
  assert.match(screen, /metricValueMultiLine/);
  const chart = readSource("../components/AfterburnerStrategyChart.tsx");
  assert.match(chart, /buildChartGeometry/);
  assert.match(chart, /buildTradeMarkerGeometry/);
  assert.match(chart, /filterChartSignals/);
  assert.match(chart, /tradeAllSignalsVisible/);
  assert.match(chart, /afterburner1-confirmation-signal-/);
  assert.match(chart, /selectedTradeVisible/);
  assert.match(chart, /afterburner-chart-marker-summary/);
  assert.doesNotMatch(chart, /fullChartLabels/);
  assert.match(chart, /onTouchStart/);
  assert.match(chart, /onTouchEnd/);
  assert.match(chart, /focusTrade/);
  assert.match(chart, /lastTapAt/);
  assert.doesNotMatch(chart, /spreadSignalMarkers|displayY/);
  assert.match(chart, /useState<ChartRange>\("1Y"\)/);
  assert.match(chart, /PanResponder\.create/);
  assert.match(chart, /onStartShouldSetPanResponder: \(\) => false/);
  assert.match(chart, /Math\.abs\(gesture\.dx\) > 6/);
  assert.match(chart, /getBoundingClientRect/);
  assert.match(chart, /viewport\?\.scrollY/);
  assert.match(chart, /afterburner-chart-stale/);
  assert.match(chart, /afterburner1-chart-checking/);
  assert.match(chart, /afterburner1-chart-unavailable/);
  assert.match(screen, /status=\{chartStatus\}/);
  const controls = readSource("../components/afterburner-chart/ChartControls.tsx");
  assert.match(controls, /CHART_RANGES\.map/);
  assert.match(readSource("../lib/afterburnerChartModel.ts"), /CHART_RANGES = \["1Y", "3Y", "5Y", "ALL"\]/);
  assert.match(controls, /afterburner-chart-toggle-\$\{it\.key\}/);
  assert.match(controls, /Show full history/);
  assert.match(controls, /afterburner-chart-reset-zoom/);
  assert.match(controls, /Zoom in/);
  assert.match(controls, /Zoom out/);
  assert.match(controls, /Winners/);
  const inspector = readSource("../components/afterburner-chart/ChartInspector.tsx");
  for (const label of ["First qualifying", "Confirmed", "Saved close", "Saved SMA100", "Next trading date", "Previous position", "New recommendation"]) {
    assert.ok(inspector.includes(label));
  }
});
