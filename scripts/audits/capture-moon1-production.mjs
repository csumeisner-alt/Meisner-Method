// Evaluate the pure production functions against the archived snapshot.
// Do not import strategy-store, notification, or worker entry points.
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import {
  buildMoon1PriceChart,
  replayMoon1History,
  validateMoon1History,
} from "../../artifacts/api-server/src/lib/moon1Strategy.ts";

const dir = resolve(process.argv[2] ?? "generated-artifacts/moon1-audit");
const snapshot = JSON.parse(await readFile(resolve(dir, "ohlc.json"), "utf8"));
// An archived response must be assessed at its recorded response time, not
// made artificially fresh for current live trading.
const history = validateMoon1History(snapshot, Date.parse(snapshot.sourceResponseAt));
const result = replayMoon1History(history);
const chart = buildMoon1PriceChart(history);
await writeFile(resolve(dir, "production-replay.json"), JSON.stringify({ result, chart }));
const manifestPath = resolve(dir, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
manifest.productionSourceHashes = {};
for (const path of [
  "artifacts/api-server/src/lib/moon1Strategy.ts",
  "artifacts/api-server/src/lib/moon1StrategyStore.ts",
  "artifacts/api-server/src/lib/fetch_moon1_history.py",
  "artifacts/api-server/src/lib/afterburnerV5.ts",
]) {
  manifest.productionSourceHashes[path] = createHash("sha256")
    .update(await readFile(resolve(path))).digest("hex");
}
await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({
  dailyPoints: result.chartPoints.length,
  priceChartPoints: chart.length,
  signals: result.signals.length,
  trades: result.trades.length,
}));
