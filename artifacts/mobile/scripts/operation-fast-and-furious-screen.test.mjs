import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const readSource = (path) => readFileSync(resolve(scriptDir, path), "utf8");
const settings = readSource("../components/DonationSidebar.tsx");
const screen = readSource("../app/operation-fast-and-furious.tsx");
const layout = readSource("../app/_layout.tsx");
const home = readSource("../app/(tabs)/index.tsx");

test("Operation Fast and Furious appears immediately below Achievements and opens its route", () => {
  const achievementsAt = settings.indexOf("accessibilityLabel={`Achievements,");
  const operationAt = settings.indexOf('testID="settings-operation-fast-and-furious"');
  const dividerAt = settings.indexOf('testID="settings-bottom-divider"');
  assert.ok(achievementsAt >= 0 && operationAt > achievementsAt && dividerAt > operationAt);
  assert.match(settings.slice(operationAt, dividerAt), /onClose\(\);[\s\S]*?setTimeout\(onOpenOperationFastAndFurious, 240\)/);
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
  assert.match(screen, /useGetOperationFastAndFuriousDashboard/);
  assert.match(screen, /useInitializeAfterburnerV5ManualPosition/);
  assert.match(screen, /fetchDashboard\(\{ data: \{ pin: pinValue \} \}\)/);
  assert.match(screen, /keyboardType="number-pad"/);
  assert.match(screen, /secureTextEntry/);
  assert.doesNotMatch(screen, /7373|OPERATION_FAST_AND_FURIOUS_PIN|AsyncStorage/);
});

test("dashboard displays both prices and V5 status without enabling account actions", () => {
  assert.match(screen, /REFRESH_INTERVAL_MS = 2 \* 60_000/);
  assert.match(screen, /AppState\.addEventListener/);
  assert.match(screen, /testID=\{`operation-fast-and-furious-\$\{quote\.symbol\.toLowerCase\(\)\}-quote`\}/);
  assert.match(screen, /quote\.symbol/);
  assert.match(screen, /afterburner1-strategy-status/);
  assert.match(screen, /DATA UNAVAILABLE/);
  assert.match(screen, /Official V5 strategy · VOO SMA100/);
  assert.match(screen, /afterburner1-manual-initialize-\$\{position\.toLowerCase\(\)\}/);
  assert.match(screen, /Choose the shared strategy baseline manually/);
  assert.match(screen, /does not place trades, change account balances, or send notifications/);
});
