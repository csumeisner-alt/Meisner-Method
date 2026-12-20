import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mobileDir = resolve(scriptDir, "..");
const entry = join(scriptDir, "meisner-experimental-dashboard", "entry.tsx");
const screen = await readFile(resolve(mobileDir, "app/operation-fast-and-furious.tsx"), "utf8");
const dashboard = await readFile(resolve(mobileDir, "components/MeisnerExperimentalDashboard.tsx"), "utf8");
const require = createRequire(import.meta.url);
const reactNativeWebEntry = require.resolve("react-native-web", { paths: [mobileDir] });

function browserExecutable() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  if (existsSync("/repl/tools/bin/chromium")) return "/repl/tools/bin/chromium";
  return "chromium";
}

async function buildFixture() {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
      global: "globalThis",
    },
    loader: { ".js": "jsx" },
    resolveExtensions: [".web.tsx", ".web.ts", ".web.jsx", ".web.js", ".tsx", ".ts", ".jsx", ".js", ".json"],
    mainFields: ["browser", "module", "main"],
    conditions: ["browser"],
    plugins: [{
      name: "meisner-dashboard-test-aliases",
      setup(buildApi) {
        buildApi.onResolve({ filter: /^react-native$/ }, () => ({ path: reactNativeWebEntry }));
        buildApi.onResolve({ filter: /^@\/hooks\/useColors$/ }, () => ({
          path: "meisner-test-colors",
          namespace: "meisner-test",
        }));
        buildApi.onLoad({ filter: /^meisner-test-colors$/, namespace: "meisner-test" }, () => ({
          loader: "tsx",
          resolveDir: mobileDir,
          contents: `export function useColors() {
            return {
              background: "#101419", card: "#1b2026", border: "#3b4653",
              foreground: "#f5f7fa", mutedForeground: "#9ca8b5",
              buyColor: "#00e5a0", sellColor: "#ff4545", vaultBlue: "#25a9ff",
              secondary: "#223342", gold: "#e5bd59",
            };
          }`,
        }));
        buildApi.onResolve({ filter: /^@expo\/vector-icons$/ }, () => ({
          path: "meisner-test-icons",
          namespace: "meisner-test",
        }));
        buildApi.onLoad({ filter: /^meisner-test-icons$/, namespace: "meisner-test" }, () => ({
          loader: "tsx",
          resolveDir: mobileDir,
          contents: `import React from "react";
            import { View } from "react-native";
            const Icon = ({ size = 16, color }) => <View style={{ width: size, height: size, backgroundColor: color, borderRadius: 4 }} />;
            export const Feather = Icon;
            export const Ionicons = Icon;`,
        }));
      },
    }],
  });
  return result.outputFiles[0].text;
}

async function renderAtWidth(bundle, width) {
  const tempDir = await mkdtemp(join(tmpdir(), "meisner-dashboard-"));
  const profileDir = join(tempDir, "profile");
  const htmlPath = join(tempDir, "dashboard.html");
  const html = `<!doctype html>
    <html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <style>html,body,#root{margin:0;width:100%;min-height:100%;background:#101419}</style></head>
    <body><div id="root"></div><script>${bundle}</script></body></html>`;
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
    const portFile = join(profileDir, "DevToolsActivePort");
    let port;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (chrome.exitCode !== null) throw new Error("Chromium exited before its debugging port was ready.");
      try {
        [port] = (await readFile(portFile, "utf8")).split("\n");
        if (port) break;
      } catch {
        // Chromium writes the debugging port after its listener starts.
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!port) throw new Error("Timed out waiting for Chromium's debugging port.");

    const targetResponse = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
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
      height: 1000,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await command("Page.navigate", { url: pathToFileURL(htmlPath).href });

    for (let attempt = 0; attempt < 100; attempt += 1) {
      const evaluation = await command("Runtime.evaluate", {
        expression: 'document.querySelector("#meisner-dashboard-test-results")?.textContent ?? null',
        returnByValue: true,
      });
      const output = evaluation.result?.value;
      if (output) return JSON.parse(output);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out waiting for dashboard layout results. ${stderr}`);
  } finally {
    socket?.close();
    if (chrome.exitCode === null) {
      await new Promise((resolve) => {
        chrome.once("exit", resolve);
        chrome.kill("SIGTERM");
      });
    }
    await rm(tempDir, { recursive: true, force: true });
  }
}

test("Operation Fast and Furious navigation switches between isolated dashboards", () => {
  assert.match(screen, /testID="afterburner1-dashboard-tab"[\s\S]*?onPress=\{\(\) => setActiveDashboard\('afterburner'\)\}/);
  assert.match(screen, /testID="meisner-experimental-dashboard-tab"[\s\S]*?onPress=\{\(\) => setActiveDashboard\('meisner'\)\}/);
  assert.match(screen, /activeDashboard === 'meisner' \? \([\s\S]*?<MeisnerExperimentalDashboard \/>/);
  assert.match(screen, /setActiveDashboard\('afterburner'\);/);
});

test("Meisner dashboard is a no-data shell with all requested sections", () => {
  for (const section of [
    "meisner-header",
    "meisner-next-session-prediction",
    "meisner-market-snapshot",
    "meisner-prediction-history",
    "meisner-model-performance",
    "meisner-model-statistics",
    "meisner-model-insight",
    "meisner-prediction-notifications",
  ]) {
    assert.ok(dashboard.includes(`testID="${section}"`), `Missing dashboard section: ${section}`);
  }
  assert.match(dashboard, /DEMO SHELL \/ NO LIVE DATA/);
  assert.match(dashboard, /Date · Direction · Predicted change · Actual change · Result/);
  assert.match(dashboard, /PREDICTION GENERATED/);
  assert.match(dashboard, /TARGET TRADING SESSION/);
  assert.match(dashboard, /disabled/);
  assert.doesNotMatch(dashboard, /apiFetch|useQuery|fetch\(|axios|openai/i);
});

test("dashboard sections stay inside narrow phone widths and notifications remain disabled", async () => {
  const bundle = await buildFixture();
  for (const width of [320, 390]) {
    const result = await renderAtWidth(bundle, width);
    assert.equal(result.hasDashboard, true);
    assert.equal(result.viewportWidth, width, `Browser fixture did not emulate the requested ${width}px viewport`);
    assert.ok(
      result.dashboardWidth <= width + 1,
      `Dashboard exceeded ${width}px (viewport ${result.viewportWidth}, page ${result.documentWidth}): ${JSON.stringify(result.overflowing)}`,
    );
    assert.ok(result.documentWidth <= width + 1, `Page overflowed ${width}px: ${result.documentWidth}px`);
    assert.equal(result.disabledNotification, true);
    assert.ok(result.sections.every(Boolean), `A dashboard section did not render at ${width}px`);
  }
});
