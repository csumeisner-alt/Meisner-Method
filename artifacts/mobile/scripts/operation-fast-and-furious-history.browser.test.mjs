import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mobileDir = resolve(scriptDir, "..");
const fixtureDir = join(scriptDir, "operation-fast-and-furious-history");
const savedSignalSeedPath = resolve(
  mobileDir,
  "../api-server/src/lib/afterburner-v5-history-seed.csv",
);
const require = createRequire(import.meta.url);
const reactNativeWebEntry = require.resolve("react-native-web", { paths: [mobileDir] });

function browserExecutable() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  if (existsSync("/repl/tools/bin/chromium")) return "/repl/tools/bin/chromium";
  return "chromium";
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForDevToolsPort(profileDir, chrome) {
  const portFile = join(profileDir, "DevToolsActivePort");
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (chrome.exitCode !== null) throw new Error("Chromium exited before its debugging port was ready.");
    try {
      const [port] = (await readFile(portFile, "utf8")).split("\n");
      if (port) return port;
    } catch {
      // Chromium writes this file after the remote debugging listener starts.
    }
    await pause(50);
  }
  throw new Error("Timed out waiting for Chromium's debugging port.");
}

async function runBrowserFixture(bundle, { width, height }) {
  const html = `<!doctype html>
    <html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
    <body style="margin:0"><div id="root"></div><script>${bundle}</script></body></html>`;
  const fixtureTempDir = await mkdtemp(join(tmpdir(), "signal-history-browser-"));
  const profileDir = join(fixtureTempDir, "profile");
  const htmlPath = join(fixtureTempDir, "fixture.html");
  await writeFile(htmlPath, html);

  const chrome = spawn(browserExecutable(), [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--allow-file-access-from-files",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  chrome.stderr.setEncoding("utf8");
  chrome.stderr.on("data", (chunk) => { stderr += chunk; });

  let socket;
  try {
    const port = await waitForDevToolsPort(profileDir, chrome);
    const targetResponse = await fetch(
      `http://127.0.0.1:${port}/json/new?about:blank`,
      { method: "PUT" },
    );
    if (!targetResponse.ok) {
      throw new Error(`Could not create a Chromium page: ${await targetResponse.text()}`);
    }
    const target = await targetResponse.json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });

    let nextId = 0;
    const pending = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    });
    const command = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });

    await command("Page.enable");
    await command("Runtime.enable");
    await command("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await command("Page.navigate", { url: pathToFileURL(htmlPath).href });

    for (let attempt = 0; attempt < 100; attempt += 1) {
      const evaluation = await command("Runtime.evaluate", {
        expression: `document.querySelector("#signal-history-test-error")?.textContent
          || document.querySelector("#signal-history-test-results")?.textContent
          || null`,
        returnByValue: true,
      });
      const output = evaluation.result?.value;
      if (output) {
        const error = await command("Runtime.evaluate", {
          expression: 'document.querySelector("#signal-history-test-error")?.textContent ?? null',
          returnByValue: true,
        });
        assert.equal(error.result?.value, null, error.result?.value);
        return JSON.parse(output);
      }
      await pause(50);
    }
    throw new Error(`Timed out waiting for browser test results. ${stderr}`);
  } finally {
    socket?.close();
    if (chrome.exitCode === null) {
      await new Promise((resolve) => {
        chrome.once("exit", resolve);
        chrome.kill("SIGTERM");
      });
    }
    await rm(fixtureTempDir, { recursive: true, force: true });
  }
}

async function buildFixture() {
  const seedCsv = await readFile(savedSignalSeedPath, "utf8");
  const [headerLine, ...dataLines] = seedCsv.trim().split(/\r?\n/);
  const headers = headerLine.split(",");
  const fullSavedSignals = dataLines.map((line, index) => {
    const fields = Object.fromEntries(
      line.split(",").map((value, fieldIndex) => [headers[fieldIndex], value]),
    );
    return {
      signalId: index + 1,
      type: fields.signal,
      previousPosition: fields.prior_position,
      newPosition: fields.resulting_position,
      firstQualifyingSession: fields.first_qualifying_session,
      firstQualifyingClose: Number(fields.first_qualifying_voo_close),
      firstQualifyingSma100: Number(fields.first_qualifying_sma100),
      confirmationSession: fields.confirmation_session,
      executionSession: fields.next_session_execution_date,
      executionAt: fields.next_session_execution_at_utc,
      closePrice: Number(fields.confirmation_voo_close),
      sma100: Number(fields.confirmation_sma100),
      source: "reconstructed_audit",
      createdAt: fields.next_session_execution_at_utc,
    };
  });
  assert.equal(fullSavedSignals.length, 89, "the canonical saved audit seed contains 89 signals");
  const expectedFullHistoryIds = [...fullSavedSignals]
    .sort((left, right) => right.confirmationSession.localeCompare(left.confirmationSession))
    .map((signal) => `afterburner1-signal-${signal.signalId}`);
  const result = await build({
    entryPoints: [join(fixtureDir, "entry.tsx")],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
      global: "globalThis",
      __FULL_SAVED_SIGNALS__: JSON.stringify(fullSavedSignals),
    },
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
  return { bundle: result.outputFiles[0].text, expectedFullHistoryIds };
}

test("signal history works with many year filters on a narrow phone viewport", async () => {
  const { bundle, expectedFullHistoryIds } = await buildFixture();
  const result = await runBrowserFixture(bundle, { width: 320, height: 820 });

  assert.deepEqual(result.year2025Preview, [
    "afterburner1-signal-1",
    "afterburner1-signal-3",
    "afterburner1-signal-2",
    "afterburner1-signal-4",
    "afterburner1-signal-5",
  ]);
  assert.equal(result.year2025ShowAllLabel, "SHOW ALL 6 SIGNALS");
  assert.equal(result.year2025All.length, 6);
  assert.deepEqual(result.year2025All, [
    "afterburner1-signal-1",
    "afterburner1-signal-3",
    "afterburner1-signal-2",
    "afterburner1-signal-4",
    "afterburner1-signal-5",
    "afterburner1-signal-6",
  ]);
  assert.deepEqual(result.year2024, [
    "afterburner1-signal-8",
    "afterburner1-signal-7",
  ]);
  assert.equal(result.year2024ShowAllExists, false);
  assert.equal(result.allYearsPreview.length, 5);
  assert.equal(result.allYearsShowAllLabel, "SHOW ALL 8 SIGNALS");
  assert.deepEqual(result.allYearsExpanded, [
    "afterburner1-signal-1",
    "afterburner1-signal-3",
    "afterburner1-signal-2",
    "afterburner1-signal-4",
    "afterburner1-signal-5",
    "afterburner1-signal-6",
    "afterburner1-signal-8",
    "afterburner1-signal-7",
  ]);
  assert.deepEqual(result.allYearsRecentFive, result.allYearsPreview);
  assert.deepEqual(result.refreshed2025Signals, [
    "afterburner1-signal-9",
    "afterburner1-signal-1",
    "afterburner1-signal-3",
    "afterburner1-signal-2",
    "afterburner1-signal-4",
    "afterburner1-signal-5",
    "afterburner1-signal-6",
  ]);
  assert.equal(result.refreshed2025ShowAllLabel, "SHOW ALL 7 SIGNALS");
  assert.deepEqual(result.removedYearFallback.visibleSignals, [
    "afterburner1-signal-9",
    "afterburner1-signal-1",
    "afterburner1-signal-3",
    "afterburner1-signal-2",
    "afterburner1-signal-4",
  ]);
  assert.match(result.removedYearFallback.caption, /7 saved transitions/);
  assert.equal(result.removedYearFallback.removedYearChipExists, false);
  assert.equal(result.removedYearFallback.showAllLabel, "SHOW ALL 7 SIGNALS");
  assert.deepEqual(result.recoveredAllYears, [
    "afterburner1-signal-9",
    "afterburner1-signal-1",
    "afterburner1-signal-3",
    "afterburner1-signal-2",
    "afterburner1-signal-4",
    "afterburner1-signal-5",
    "afterburner1-signal-6",
  ]);
  assert.ok(result.narrowHistory.viewportWidth <= 320);
  assert.ok(result.narrowHistory.scrollsHorizontally);
  assert.ok(result.narrowHistory.scrollWidth > result.narrowHistory.scrollClientWidth);
  assert.ok(result.narrowHistory.allYearsVisible);
  assert.ok(result.narrowHistory.allYearsSelected);
  assert.ok(result.narrowHistory.allYearsSelectedAfterPress);
  assert.ok(result.narrowHistory.lastYearVisibleBeforePress);
  assert.ok(result.narrowHistory.lastYearSelectedAfterPress);
  assert.deepEqual(result.narrowHistory.narrowYearPreview, [
    "afterburner1-signal-135",
    "afterburner1-signal-134",
    "afterburner1-signal-133",
    "afterburner1-signal-132",
    "afterburner1-signal-131",
  ]);
  assert.equal(result.narrowHistory.narrowYearShowAllLabel, "SHOW ALL 6 SIGNALS");
  assert.deepEqual(result.narrowHistory.narrowYearExpanded, [
    "afterburner1-signal-135",
    "afterburner1-signal-134",
    "afterburner1-signal-133",
    "afterburner1-signal-132",
    "afterburner1-signal-131",
    "afterburner1-signal-130",
  ]);
  assert.deepEqual(
    result.narrowHistory.narrowYearRecentFive,
    result.narrowHistory.narrowYearPreview,
  );
  assert.ok(result.narrowHistory.signalCardsFitViewport);
  assert.ok(result.narrowHistory.pageFitsViewport);
  assert.deepEqual(result.fullSavedHistoryPreview, expectedFullHistoryIds.slice(0, 5));
  assert.equal(result.fullSavedHistoryShowAllLabel, "SHOW ALL 89 SIGNALS");
  assert.equal(result.fullSavedHistoryExpanded.length, 89);
  assert.equal(new Set(result.fullSavedHistoryExpanded).size, 89);
  assert.deepEqual(result.fullSavedHistoryExpanded, expectedFullHistoryIds);
});
