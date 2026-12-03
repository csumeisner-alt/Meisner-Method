import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  calculateSma100,
  classifyV5Close,
} from "../src/lib/afterburnerV5.ts";
import { fetchAfterburnerHistory } from "../src/lib/afterburnerHistoryProvider.ts";
import { replayAfterburnerV5History } from "../src/lib/afterburnerReplay.ts";

const REFERENCE_START = "2013-04-18";
const REFERENCE_END = "2026-12-01";
const REFERENCE_SCRIPT = fileURLToPath(new URL("../src/lib/afterburner_reference.py", import.meta.url));
const WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const OUTPUT_DIR = resolve(WORKSPACE_ROOT, "generated-artifacts");
const OUTPUT_CSV = resolve(
  OUTPUT_DIR,
  `afterburner-v5-signal-audit-${REFERENCE_START}-to-${REFERENCE_END}.csv`,
);
const OUTPUT_REPORT = resolve(
  OUTPUT_DIR,
  `afterburner-v5-signal-audit-${REFERENCE_START}-to-${REFERENCE_END}.md`,
);
const EPSILON = 1e-8;

type ReferenceSignal = {
  type: "BUY" | "SELL";
  firstQualifyingSession: string;
  confirmationSession: string;
  firstQualifyingClose: string;
  firstQualifyingSma100: string;
  closePrice: string;
  sma100: string;
  priorPosition: "SPXL" | "VOO";
  targetPosition: "SPXL" | "VOO";
  executionAt: string;
};

type ReferenceResult = {
  baseline: {
    position: "SPXL" | "VOO";
    firstQualifyingSession: string;
    confirmationSession: string;
    firstQualifyingClose: string;
    firstQualifyingSma100: string;
    confirmationClose: string;
    confirmationSma100: string;
  } | null;
  signals: ReferenceSignal[];
  finalPosition: "SPXL" | "VOO" | null;
};

function runReference(candles: unknown[]): ReferenceResult {
  const stdout = execFileSync(
    "python3",
    [REFERENCE_SCRIPT],
    {
      encoding: "utf8",
      input: JSON.stringify({ candles }),
      maxBuffer: 12 * 1024 * 1024,
      timeout: 120_000,
    },
  );
  const result = JSON.parse(stdout) as ReferenceResult & { error?: string };
  if (result.error) throw new Error(`Independent V5 reference failed: ${result.error}`);
  return result;
}

function compareReplays(
  live: ReturnType<typeof replayAfterburnerV5History>,
  reference: ReferenceResult,
  candles: Awaited<ReturnType<typeof fetchAfterburnerHistory>>["candles"],
): string[] {
  const differences: string[] = [];
  const baseline = live.baseline;
  if (!baseline || !reference.baseline) {
    differences.push(`baseline mismatch: live=${JSON.stringify(baseline)} reference=${JSON.stringify(reference.baseline)}`);
  } else {
    for (const key of ["position", "firstQualifyingSession", "confirmationSession"] as const) {
      if (baseline[key] !== reference.baseline[key]) {
        differences.push(`baseline.${key}: live=${baseline[key]} reference=${reference.baseline[key]}`);
      }
    }
  }
  if (live.finalState?.currentPosition !== reference.finalPosition) {
    differences.push(
      `final position: live=${live.finalState?.currentPosition ?? "none"} reference=${reference.finalPosition ?? "none"}`,
    );
  }
  if (live.signals.length !== reference.signals.length) {
    differences.push(`signal count: live=${live.signals.length} reference=${reference.signals.length}`);
  }

  const smaValues = calculateSma100(candles);
  const byDate = new Map(candles.map((candle, index) => [candle.sessionDate, { candle, index }]));
  const count = Math.max(live.signals.length, reference.signals.length);
  for (let index = 0; index < count; index += 1) {
    const liveSignal = live.signals[index];
    const referenceSignal = reference.signals[index];
    if (!liveSignal || !referenceSignal) {
      differences.push(`event ${index + 1}: missing from ${liveSignal ? "reference" : "live replay"}`);
      continue;
    }
    const fields: Array<[string, string | number, string | number]> = [
      ["type", liveSignal.type, referenceSignal.type],
      ["confirmationSession", liveSignal.confirmationSession, referenceSignal.confirmationSession],
      ["closePrice", liveSignal.closePrice, Number(referenceSignal.closePrice)],
      ["sma100", liveSignal.sma100, Number(referenceSignal.sma100)],
      ["priorPosition", liveSignal.sellAsset, referenceSignal.priorPosition],
      ["targetPosition", liveSignal.targetPosition, referenceSignal.targetPosition],
      ["executionAt", liveSignal.executionAt, referenceSignal.executionAt],
    ];
    for (const [field, actual, expected] of fields) {
      const matches = typeof actual === "number" && typeof expected === "number"
        ? Math.abs(actual - expected) <= EPSILON
        : actual === expected;
      if (!matches) differences.push(`event ${index + 1} ${field}: live=${actual} reference=${expected}`);
    }

    const confirmed = byDate.get(referenceSignal.confirmationSession);
    if (!confirmed) {
      differences.push(`event ${index + 1}: confirmation date is not in the validated candle series`);
      continue;
    }
    const firstDate = candles[confirmed.index - 1]?.sessionDate;
    if (firstDate !== referenceSignal.firstQualifyingSession) {
      differences.push(
        `event ${index + 1} first qualifying date: adjacent live session=${firstDate} reference=${referenceSignal.firstQualifyingSession}`,
      );
    }
    const firstCandle = candles[confirmed.index - 1];
    const firstSma = smaValues[confirmed.index - 1] ?? null;
    const confirmationSma = smaValues[confirmed.index] ?? null;
    if (!firstCandle || firstSma === null) {
      differences.push(`event ${index + 1}: first qualifying close is missing its SMA100`);
    } else {
      if (Math.abs(firstCandle.close - Number(referenceSignal.firstQualifyingClose)) > EPSILON) {
        differences.push(`event ${index + 1} first qualifying close differs between replays`);
      }
      if (Math.abs(firstSma - Number(referenceSignal.firstQualifyingSma100)) > EPSILON) {
        differences.push(`event ${index + 1} first qualifying SMA100 differs between replays`);
      }
    }
    const expectedDirection = referenceSignal.type === "BUY" ? "above" : "below";
    if (
      !firstCandle
      || classifyV5Close(firstCandle.close, firstSma) !== expectedDirection
      || classifyV5Close(confirmed.candle.close, confirmationSma) !== expectedDirection
    ) {
      differences.push(`event ${index + 1}: live replay does not show two adjacent qualifying closes`);
    }
    if (liveSignal.sellAsset === liveSignal.targetPosition) {
      differences.push(`event ${index + 1}: signal did not change the live position`);
    }
  }
  return differences;
}

function csvCell(value: string | number) {
  const text = String(value);
  return /[,"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function writeAuditCsv(signals: ReferenceSignal[]) {
  const filtered = signals.filter(
    (signal) => signal.confirmationSession >= REFERENCE_START
      && signal.confirmationSession <= REFERENCE_END,
  );
  const columns = [
    "signal",
    "first_qualifying_session",
    "confirmation_session",
    "first_qualifying_voo_close",
    "first_qualifying_sma100",
    "confirmation_voo_close",
    "confirmation_sma100",
    "prior_position",
    "resulting_position",
    "next_session_execution_date",
    "next_session_execution_at_utc",
  ];
  const rows = filtered.map((signal) => {
    const values = [
      signal.type,
      signal.firstQualifyingSession,
      signal.confirmationSession,
      Number(signal.firstQualifyingClose).toFixed(6),
      Number(signal.firstQualifyingSma100).toFixed(6),
      Number(signal.closePrice).toFixed(6),
      Number(signal.sma100).toFixed(6),
      signal.priorPosition,
      signal.targetPosition,
      signal.executionAt.slice(0, 10),
      signal.executionAt,
    ];
    return values.map(csvCell).join(",");
  });
  return { filtered, csv: `${columns.join(",")}\n${rows.join("\n")}\n` };
}

function positionAt(date: string, baseline: ReferenceResult["baseline"], signals: ReferenceSignal[]) {
  if (!baseline) return null;
  let position = baseline.position;
  for (const signal of signals) {
    if (signal.confirmationSession >= date) break;
    position = signal.targetPosition;
  }
  return position;
}

async function main() {
  const history = await fetchAfterburnerHistory();
  const productionReplay = replayAfterburnerV5History(history);
  const reference = runReference(history.candles);
  const differences = compareReplays(productionReplay, reference, history.candles);
  if (differences.length) {
    throw new Error(
      `Live/reference replay mismatch (${differences.length} differences):\n${differences.join("\n")}`,
    );
  }

  const { filtered, csv } = writeAuditCsv(reference.signals);
  const prePeriodSignalCount = reference.signals.filter(
    (signal) => signal.confirmationSession < REFERENCE_START,
  ).length;
  const buyCount = filtered.filter((signal) => signal.type === "BUY").length;
  const sellCount = filtered.filter((signal) => signal.type === "SELL").length;
  const latestSession = history.latestCompletedSession;
  const report = [
    "# AFTERBURNER 1 / V5 historical signal audit",
    "",
    `Reference period: ${REFERENCE_START} through ${REFERENCE_END} (inclusive).`,
    `Historical data used for replay: ${history.candles[0]!.sessionDate} through ${latestSession}, ${history.candles.length} validated completed XNYS sessions.`,
    "",
    "## Reconstruction convention",
    "",
    "The source specification does not establish an original V5 backtest starting holding. This audit uses the user-approved reconstruction convention: after the 100-close SMA warm-up, the first two consecutive closes strictly above SMA100 silently establish 100% SPXL, or the first two strictly below silently establish 100% VOO. That baseline is not presented as the original backtest's convention and produces no signal or notification.",
    "",
    `First confirmed baseline: ${reference.baseline?.position ?? "unavailable"} on ${reference.baseline?.firstQualifyingSession ?? "n/a"} and ${reference.baseline?.confirmationSession ?? "n/a"} (first close/SMA100 ${reference.baseline?.firstQualifyingClose ?? "n/a"} / ${reference.baseline?.firstQualifyingSma100 ?? "n/a"}; confirmation close/SMA100 ${reference.baseline?.confirmationClose ?? "n/a"} / ${reference.baseline?.confirmationSma100 ?? "n/a"}).`,
    `Position at the start of the reference period: ${positionAt(REFERENCE_START, reference.baseline, reference.signals) ?? "unavailable"}.`,
    "",
    "## Reconciliation",
    "",
    `The live TypeScript replay and the independent Python Decimal/XNYS reference matched across ${reference.signals.length} confirmed transitions from the initial baseline through ${latestSession}. No transition discrepancies were found.`,
    `Signals before the reference period (used only to reconstruct the period-start position): ${prePeriodSignalCount}.`,
    `Confirmed BUY/SELL transitions in the official reference period: ${filtered.length}.`,
    `BUY transitions: ${buyCount}; SELL transitions: ${sellCount}.`,
    `Position after the reference-period end: ${positionAt("2026-12-02", reference.baseline, reference.signals) ?? "unavailable"}.`,
    "",
    "The CSV includes every BUY/SELL transition confirmed within the reference period, both qualifying close dates and values, the prior/resulting positions, and the independently verified next XNYS session open.",
    "",
    "## Yahoo freshness checks",
    "",
    `The Yahoo chart response was fetched at ${history.sourceResponseAt}; its HTTP Age header was ${history.sourceCacheAgeSeconds} second(s), with max-age=${history.sourceMaxAgeSeconds} and stale-while-revalidate=${history.sourceStaleWhileRevalidateSeconds}. The latest completed daily close was cross-checked against Yahoo's separate short-range daily chart response for ${history.crossCheckSession} (${history.crossCheckClose}).`,
    "The daily history is also rejected if its response timestamp/cache age is stale, its latest completed XNYS session is absent, sessions are missing or duplicated, a close is invalid, or the short-range daily close disagrees. In the direct response probe, Yahoo supplied Date/Age and Cache-Control headers but no ETag or Last-Modified header. Both daily-close requests use Yahoo, so the cross-check detects disagreement and cache staleness but is not an independent market-data source. Yahoo provides no per-candle last-modified timestamp or historical-data freshness guarantee; these checks cannot prove that Yahoo's origin data itself was refreshed before serving a recent response.",
    "",
    "## Original-source search",
    "",
    "No original V5 implementation or separate backtest starting-holding convention was found in the project or supplied strategy specification. The documented first-confirmed-regime baseline above is the approved reconstruction convention only.",
    "",
  ].join("\n");

  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(OUTPUT_CSV, csv);
  writeFileSync(OUTPUT_REPORT, report);
  console.log(JSON.stringify({
    csv: OUTPUT_CSV,
    report: OUTPUT_REPORT,
    bars: history.candles.length,
    firstDate: history.candles[0]!.sessionDate,
    latestDate: latestSession,
    baseline: reference.baseline,
    comparedSignals: reference.signals.length,
    auditSignals: filtered.length,
    buySignals: buyCount,
    sellSignals: sellCount,
    currentPosition: productionReplay.finalState?.currentPosition,
    discrepancies: 0,
    sourceResponseAt: history.sourceResponseAt,
    sourceCacheAgeSeconds: history.sourceCacheAgeSeconds,
  }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
