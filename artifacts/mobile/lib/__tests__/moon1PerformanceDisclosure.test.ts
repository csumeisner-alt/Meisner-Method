import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";

const dashboardSource = readFileSync(new URL(
  "../../components/Moon1StrategyDashboard.tsx",
  import.meta.url,
), "utf8");
const routeSource = readFileSync(new URL(
  "../../../api-server/src/routes/operationFastAndFuriousRoutes.ts",
  import.meta.url,
), "utf8");

test("MOON 1 replay performance visibly discloses its price-only simulation basis", () => {
  const disclosureStart = dashboardSource.indexOf('testID="moon1-performance-disclosure"');
  assert.notEqual(disclosureStart, -1, "performance disclosure remains in the dashboard");
  const disclosure = dashboardSource.slice(disclosureStart, dashboardSource.indexOf("</View>", disclosureStart));

  assert.match(disclosure, /Price-only simulation/);
  assert.match(disclosure, /split-adjusted daily OHLC prices/);
  assert.match(disclosure, /excludes dividends/);
  assert.match(disclosure, /simulated recommendation series/);
  assert.match(disclosure, /not actual account performance/);
  assert.match(disclosure, /No real orders are placed/);
});

test("MOON 1 dashboard price basis matches the dividend disclosure", () => {
  assert.match(routeSource, /priceBasis: "Yahoo split-adjusted daily OHLC; dividends excluded from modeled performance\."/);
});
