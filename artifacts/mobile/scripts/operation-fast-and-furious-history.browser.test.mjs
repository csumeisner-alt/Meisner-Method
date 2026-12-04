import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";

const execFileAsync = promisify(execFile);
const scriptDir = dirname(fileURLToPath(import.meta.url));
const mobileDir = resolve(scriptDir, "..");
const fixtureDir = join(scriptDir, "operation-fast-and-furious-history");
const require = createRequire(import.meta.url);
const reactNativeWebEntry = require.resolve("react-native-web", { paths: [mobileDir] });

function browserExecutable() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  if (existsSync("/repl/tools/bin/chromium")) return "/repl/tools/bin/chromium";
  return "chromium";
}

async function buildFixture() {
  const result = await build({
    entryPoints: [join(fixtureDir, "entry.tsx")],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
    loader: { ".js": "jsx" },
    resolveExtensions: [".web.tsx", ".web.ts", ".web.jsx", ".web.js", ".tsx", ".ts", ".jsx", ".js", ".json"],
    mainFields: ["browser", "module", "main"],
    conditions: ["browser"],
    plugins: [{
      name: "operation-fast-and-furious-history-test-aliases",
      setup(buildApi) {
        buildApi.onResolve({ filter: /^react-native$/ }, () => ({ path: reactNativeWebEntry }));
        buildApi.onResolve({ filter: /^@expo\/vector-icons$/ }, () => ({
          path: join(fixtureDir, "mocks/vector-icons.tsx"),
        }));
        buildApi.onResolve({ filter: /^@workspace\/api-client-react$/ }, () => ({
          path: join(fixtureDir, "mocks/api-client.ts"),
        }));
      },
    }],
  });
  return result.outputFiles[0].text;
}

test("signal history filters years and restores newest-first records with recent-five controls", async () => {
  const bundle = await buildFixture();
  const html = `<!doctype html>
    <html><head><meta charset="utf-8"></head>
    <body style="margin:0"><div id="root"></div><script>${bundle}</script></body></html>`;
  const fixtureTempDir = await mkdtemp(join(tmpdir(), "signal-history-browser-"));
  const htmlPath = join(fixtureTempDir, "fixture.html");
  await writeFile(htmlPath, html);
  const url = pathToFileURL(htmlPath).href;
  let stdout;
  try {
    ({ stdout } = await execFileAsync(browserExecutable(), [
      "--headless",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--allow-file-access-from-files",
      "--virtual-time-budget=2500",
      "--dump-dom",
      url,
    ], { maxBuffer: 8 * 1024 * 1024 }));
  } finally {
    await rm(fixtureTempDir, { recursive: true, force: true });
  }
  const error = stdout.match(/<pre id="signal-history-test-error">([\s\S]*?)<\/pre>/);
  assert.equal(error, null, error?.[1]);
  const resultMatch = stdout.match(/<pre id="signal-history-test-results">([\s\S]*?)<\/pre>/);
  assert.ok(resultMatch, `Expected browser interaction results in Chromium output.\n${stdout}`);
  const result = JSON.parse(resultMatch[1]);

  assert.deepEqual(result.year2025Preview, [
    "afterburner1-signal-1",
    "afterburner1-signal-2",
    "afterburner1-signal-3",
    "afterburner1-signal-4",
    "afterburner1-signal-5",
  ]);
  assert.equal(result.year2025ShowAllLabel, "SHOW ALL 6 SIGNALS");
  assert.equal(result.year2025All.length, 6);
  assert.deepEqual(result.year2025All, [
    "afterburner1-signal-1",
    "afterburner1-signal-2",
    "afterburner1-signal-3",
    "afterburner1-signal-4",
    "afterburner1-signal-5",
    "afterburner1-signal-6",
  ]);
  assert.deepEqual(result.year2024, [
    "afterburner1-signal-7",
    "afterburner1-signal-8",
  ]);
  assert.equal(result.year2024ShowAllExists, false);
  assert.equal(result.allYearsPreview.length, 5);
  assert.equal(result.allYearsShowAllLabel, "SHOW ALL 8 SIGNALS");
  assert.deepEqual(result.allYearsExpanded, [
    "afterburner1-signal-1",
    "afterburner1-signal-2",
    "afterburner1-signal-3",
    "afterburner1-signal-4",
    "afterburner1-signal-5",
    "afterburner1-signal-6",
    "afterburner1-signal-7",
    "afterburner1-signal-8",
  ]);
  assert.deepEqual(result.allYearsRecentFive, result.allYearsPreview);
  assert.deepEqual(result.refreshed2025Signals, [
    "afterburner1-signal-1",
    "afterburner1-signal-2",
    "afterburner1-signal-3",
    "afterburner1-signal-4",
    "afterburner1-signal-5",
    "afterburner1-signal-6",
    "afterburner1-signal-9",
  ]);
  assert.equal(result.refreshed2025ShowAllLabel, "SHOW ALL 7 SIGNALS");
  assert.deepEqual(result.removedYearFallback.visibleSignals, [
    "afterburner1-signal-1",
    "afterburner1-signal-2",
    "afterburner1-signal-3",
    "afterburner1-signal-4",
    "afterburner1-signal-5",
  ]);
  assert.match(result.removedYearFallback.caption, /7 saved transitions/);
  assert.equal(result.removedYearFallback.removedYearChipExists, false);
  assert.equal(result.removedYearFallback.showAllLabel, "SHOW ALL 7 SIGNALS");
  assert.deepEqual(result.recoveredAllYears, [
    "afterburner1-signal-1",
    "afterburner1-signal-2",
    "afterburner1-signal-3",
    "afterburner1-signal-4",
    "afterburner1-signal-5",
    "afterburner1-signal-6",
    "afterburner1-signal-9",
  ]);
});
