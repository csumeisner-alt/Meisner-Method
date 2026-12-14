import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import test from "node:test";
import {
  CHART_PADDING, CHART_RANGES, DEFAULT_CHART_VISIBILITY,
  buildChartGeometry, buildTradeMarkerGeometry, clusterChartMarkers, filterChartSignals,
  nearestPointIndex, orderedChartPoints, panChartWindow, pointsInWindow, rangeWindow,
  rangeWindowPreservingAnchor, savedPositionAt, sessionTime, signalsOnDate,
  tradeAllSignalsVisible, tradeHasVisibleSignal, zoomChartWindow,
  type ChartPoint, type ChartSignal,
} from "../afterburnerChartModel.ts";

// Existing, immutable audit ledger; no strategy replay or generated signals.
const audit = readFileSync(new URL(
  "../../../api-server/src/lib/afterburner-v5-history-seed.csv", import.meta.url,
), "utf8").trim().split(/\r?\n/).slice(1).map((line, index) => {
  const [type, first, confirmation, firstClose, firstSma, close, sma, previous, next, execution, executionAt] = line.split(",");
  return {
    signalId: index + 1, type, firstQualifyingSession: first, confirmationSession: confirmation!,
    firstQualifyingClose: Number(firstClose), firstQualifyingSma100: Number(firstSma),
    closePrice: Number(close), sma100: Number(sma),
    previousPosition: previous, newPosition: next, executionSession: execution, executionAt,
  } as ChartSignal & { firstQualifyingSession: string; executionSession: string };
});
const historicalPoints: ChartPoint[] = [
  { sessionDate: "2013-04-18", closePrice: 141, sma100: 140 },
  ...audit.map(signal => ({ sessionDate: signal.confirmationSession, closePrice: signal.closePrice, sma100: signal.sma100 })),
  { sessionDate: "2026-12-03", closePrice: 679.38, sma100: 696.81 },
];
const ordered = orderedChartPoints(historicalPoints);
const all = rangeWindow(ordered, "ALL")!;

test("ALL retains all 89 existing ledger records exactly once, including clustered members", () => {
  assert.equal(audit.length, 89);
  const sourceBefore = JSON.stringify({ audit, historicalPoints });
  for (const width of [252, 279, 334, 650]) {
    const geometry = buildChartGeometry(ordered, audit, all, width, 256);
    assert.equal(geometry.markers.length, 89);
    const clustered = geometry.clusters.flatMap(cluster => cluster.members);
    assert.equal(clustered.length, 89);
    assert.deepEqual(clustered.map(marker => marker.signal.signalId).sort((a, b) => a - b), audit.map(signal => signal.signalId));
    assert.equal(geometry.unalignedSignals.length, 0);
    assert.ok(geometry.clusters.length < 89, "full history should declutter crowded signals");
  }
  assert.equal(JSON.stringify({ audit, historicalPoints }), sourceBefore);
});

test("all four ranges are relative to the latest completed session, not today's clock", () => {
  assert.deepEqual(CHART_RANGES, ["1Y", "3Y", "5Y", "ALL"]);
  for (const [range, date] of [["1Y", "2025-12-03"], ["3Y", "2023-12-03"], ["5Y", "2021-12-03"], ["ALL", "2013-04-18"]] as const) {
    const window = rangeWindow(ordered, range)!;
    assert.equal(window.start, sessionTime(date));
    assert.equal(window.end, sessionTime("2026-12-03"));
    const expected = audit.filter(signal => signal.confirmationSession >= date);
    const geometry = buildChartGeometry(ordered, audit, window, 334, 256);
    assert.deepEqual(geometry.inRangeSignals, expected);
    assert.ok(geometry.visiblePoints.every(point => point.sessionDate >= date));
    // Never recompute an SMA or mutate values on range changes.
    for (const point of geometry.visiblePoints) assert.equal(point, ordered.find(p => p.sessionDate === point.sessionDate));
  }
});

test("range subtraction clamps leap dates and empty inputs safely", () => {
  const points = [{ sessionDate: "2020-01-01", closePrice: 100, sma100: 90 }, { sessionDate: "2024-02-29", closePrice: 110, sma100: 105 }];
  assert.equal(rangeWindow(points, "1Y")!.start, sessionTime("2023-02-28"));
  assert.equal(rangeWindow([], "ALL"), null);
  assert.ok(Number.isNaN(sessionTime("2026-02-30")));
  assert.ok(Number.isNaN(sessionTime("nonsense")));
});

test("signal dot geometry equals the exact saved date and VOO price, never a lane or centroid", () => {
  const geometry = buildChartGeometry(ordered, audit, all, 334, 256);
  for (const marker of geometry.markers) {
    const expectedX = CHART_PADDING.left + (sessionTime(marker.signal.confirmationSession) - all.start) / (all.end - all.start) * geometry.plotWidth;
    const expectedY = CHART_PADDING.top + (geometry.maxPrice - marker.signal.closePrice) / (geometry.maxPrice - geometry.minPrice) * geometry.plotHeight;
    assert.equal(marker.x, expectedX);
    assert.equal(marker.y, expectedY);
    assert.equal("displayY" in marker, false);
    assert.equal(marker.signal, audit.find(signal => signal.signalId === marker.signal.signalId));
  }
  for (const cluster of geometry.clusters) assert.ok(cluster.members.includes(cluster.representative));
});

test("collision grouping keeps transitive overlaps inspectable with no duplicate or lost signals", () => {
  const markers = audit.slice(0, 4).map((signal, index) => ({ signal, x: index * 10, y: 50 }));
  const groups = clusterChartMarkers(markers);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.members.length, 4);
  assert.equal(groups[0]!.representative, markers[3]);
  assert.deepEqual(markers.map(marker => marker.x), [0, 10, 20, 30]);
});

test("zoom reveals individual saved markers without moving their underlying coordinates", () => {
  const targets = audit.filter(signal => signal.confirmationSession.startsWith("2014-10"));
  const points = ordered;
  const fullGeometry = buildChartGeometry(points, targets, all, 334, 256);
  const narrow = { start: sessionTime("2014-09-28"), end: sessionTime("2014-11-04") };
  const zoomed = buildChartGeometry(points, targets, narrow, 334, 256);
  assert.equal(fullGeometry.markers.length, zoomed.markers.length);
  assert.ok(zoomed.clusters.length > fullGeometry.clusters.length);
  for (const marker of zoomed.markers) assert.equal(marker.y, zoomed.yForPrice(marker.signal.closePrice));
});

test("zoom is bounded and anchored and never changes source data", () => {
  const window = rangeWindow(ordered, "1Y")!;
  const before = JSON.stringify(ordered);
  const zoomed = zoomChartWindow(window, 0.5, window.end, all);
  assert.equal(zoomed.end, window.end);
  assert.equal(zoomed.end - zoomed.start, (window.end - window.start) / 2);
  const zoomedOut = zoomChartWindow(window, 1000, window.end, all);
  assert.deepEqual(zoomedOut, all);
  assert.equal(zoomChartWindow(window, NaN, window.end, all), window);
  assert.equal(JSON.stringify(ordered), before);
});

test("horizontal panning moves through history without changing zoom scale", () => {
  const window = rangeWindow(ordered, "1Y")!;
  const back = panChartWindow(window, 40, 300, all);
  assert.ok(back.start < window.start);
  assert.equal(back.end - back.start, window.end - window.start);
  assert.deepEqual(panChartWindow(back, -10_000, 300, all), window);
  assert.deepEqual(panChartWindow(all, -10_000, 300, all), all);
  assert.deepEqual(panChartWindow(window, 10_000, 300, all), {
    start: all.start,
    end: all.start + (window.end - window.start),
  });
});

test("changing a time preset keeps an in-range selected date at the same horizontal position", () => {
  const previous = { start: sessionTime("2019-01-01"), end: sessionTime("2020-01-01") };
  const anchor = sessionTime("2019-07-01");
  const oldRatio = (anchor - previous.start) / (previous.end - previous.start);
  const next = rangeWindowPreservingAnchor(ordered, "3Y", anchor, previous)!;
  assert.ok(next.start <= anchor && anchor <= next.end);
  const nextRatio = (anchor - next.start) / (next.end - next.start);
  assert.ok(Math.abs(nextRatio - oldRatio) < 0.01);
  const preset = rangeWindow(ordered, "3Y")!;
  assert.equal(next.end - next.start, preset.end - preset.start);
});

test("trade filters use paired outcomes and keep unresolved signals in the open filter", () => {
  const sample = audit.slice(0, 4);
  const outcomes = new Map([
    [sample[0]!.signalId, { signalId: sample[0]!.signalId, type: sample[0]!.type, executionSession: "2025-01-02", executionPrice: 180, outcome: "WIN" as const, tradeNumber: 1 }],
    [sample[1]!.signalId, { signalId: sample[1]!.signalId, type: sample[1]!.type, executionSession: "2025-01-03", executionPrice: 181, outcome: "WIN" as const, tradeNumber: 1 }],
    [sample[2]!.signalId, { signalId: sample[2]!.signalId, type: sample[2]!.type, executionSession: "2025-01-06", executionPrice: 170, outcome: "LOSS" as const, tradeNumber: 2 }],
    [sample[3]!.signalId, { signalId: sample[3]!.signalId, type: sample[3]!.type, executionSession: "2025-01-07", executionPrice: 169, outcome: "UNRESOLVED" as const, tradeNumber: null }],
  ]);
  assert.deepEqual(filterChartSignals(sample, outcomes, "winners").map((signal) => signal.signalId), [sample[0]!.signalId, sample[1]!.signalId]);
  assert.deepEqual(filterChartSignals(sample, outcomes, "losers").map((signal) => signal.signalId), [sample[2]!.signalId]);
  assert.deepEqual(filterChartSignals(sample, outcomes, "open").map((signal) => signal.signalId), [sample[3]!.signalId]);
  assert.ok(filterChartSignals(sample, outcomes, "buy").every((signal) => signal.type === "BUY"));
  assert.ok(filterChartSignals(sample, outcomes, "sell").every((signal) => signal.type === "SELL"));
  const visibleWinners = new Set(filterChartSignals(sample, outcomes, "winners").map((signal) => signal.signalId));
  assert.equal(tradeHasVisibleSignal([sample[2]!.signalId, sample[3]!.signalId], visibleWinners), false,
    "a losing trade detail cannot remain visible under the winners filter");
  assert.equal(tradeHasVisibleSignal([sample[0]!.signalId, sample[1]!.signalId], visibleWinners), true,
    "either visible signal keeps its paired trade detail available");
  assert.equal(tradeAllSignalsVisible([sample[0]!.signalId, sample[1]!.signalId], visibleWinners), true,
    "both signals of a winning trade are visible under the winners filter");
  assert.equal(tradeAllSignalsVisible([sample[0]!.signalId, sample[2]!.signalId], visibleWinners), false,
    "a trade with any hidden signal requires resetting the active filter on focus");
  assert.equal(tradeAllSignalsVisible([null, null], visibleWinners), false);
});

test("execution markers use the exact next-open date and price in the separate SPXL pane", () => {
  const signal = audit[0]!;
  const executionSession = signal.executionSession!;
  const detail = {
    signalId: signal.signalId,
    type: signal.type,
    executionSession,
    executionPrice: 93.75,
    outcome: "UNRESOLVED" as const,
    tradeNumber: null,
  };
  const markerGeometry = buildTradeMarkerGeometry(
    [signal], new Map([[signal.signalId, detail]]),
    new Set([...ordered.map((point) => point.sessionDate), executionSession]),
    all, 334, 106, 320,
  );
  assert.equal(markerGeometry.markers.length, 1);
  const marker = markerGeometry.markers[0]!;
  assert.equal(marker.detail.executionPrice, 93.75);
  assert.equal(marker.x, CHART_PADDING.left
    + (sessionTime(executionSession) - all.start) / (all.end - all.start) * markerGeometry.plotWidth);
  assert.equal(marker.y, markerGeometry.yForPrice(93.75));
  assert.notEqual(executionSession, signal.confirmationSession);
});

test("crosshair resolves the nearest true completed session with exact supplied close/SMA", () => {
  const sample = [
    { sessionDate: "2026-11-27", closePrice: 677.1234, sma100: 690.4321 },
    { sessionDate: "2026-11-30", closePrice: 678.5678, sma100: 691.8765 },
    { sessionDate: "2026-12-01", closePrice: 679.9988, sma100: 692.1122 },
  ];
  assert.equal(nearestPointIndex(sample, sessionTime("2026-11-29")), 1);
  assert.equal(nearestPointIndex(sample, sessionTime("2026-11-27")), 0);
  assert.deepEqual(sample[nearestPointIndex(sample, sessionTime("2026-11-30"))]!, sample[1]);
  assert.equal(nearestPointIndex([], sessionTime("2026-11-30")), -1);
  assert.equal(nearestPointIndex(sample, NaN), -1);
});

test("crosshair signal information exists ONLY for matching saved confirmation dates", () => {
  assert.deepEqual(signalsOnDate(audit, "2026-12-03"), []);
  const signal = audit.at(-1)!;
  assert.deepEqual(signalsOnDate(audit, signal.confirmationSession), [signal]);
  assert.equal(savedPositionAt(audit, "2013-04-18"), null, "no inferred position before saved ledger");
  assert.equal(savedPositionAt(audit, "2026-12-03"), "VOO");
  assert.equal(savedPositionAt([...audit].reverse(), "2026-12-03"), "VOO", "does not depend on input ordering");
});

test("series and direction controls affect display only, while every record stays in range inventory", () => {
  const before = JSON.stringify(audit);
  const buys = buildChartGeometry(ordered, audit, all, 334, 256, { ...DEFAULT_CHART_VISIBILITY, sell: false });
  assert.ok(buys.markers.every(marker => marker.signal.type === "BUY"));
  assert.equal(buys.inRangeSignals.length, 89);
  const hidden = buildChartGeometry(ordered, audit, all, 334, 256, { close: false, sma: false, buy: false, sell: false });
  assert.equal(hidden.markers.length, 0);
  assert.equal(hidden.inRangeSignals.length, 89);
  assert.ok(Number.isFinite(hidden.minPrice));
  assert.equal(JSON.stringify(audit), before);
});

test("missing chart dates are disclosed instead of shifting or silently dropping ledger signals", () => {
  const signal = audit[0]!;
  const missing = ordered.filter(point => point.sessionDate !== signal.confirmationSession);
  const geometry = buildChartGeometry(missing, audit, all, 334, 256);
  assert.deepEqual(geometry.unalignedSignals, [signal]);
  assert.equal(geometry.inRangeSignals.length, 89);
  assert.equal(geometry.markers.length, 88);
});

test("all invalid, empty, and single-point geometries remain finite", () => {
  const invalid = orderedChartPoints([
    { sessionDate: "2026-12-02", closePrice: NaN, sma100: 5 },
    { sessionDate: "invalid", closePrice: 5, sma100: 5 },
  ]);
  assert.deepEqual(invalid, []);
  for (const points of [[], [{ sessionDate: "2026-12-03", closePrice: 100, sma100: 100 }]]) {
    const geometry = buildChartGeometry(points, [], all, 252, 256);
    assert.ok(Number.isFinite(geometry.yForPrice(100)));
    assert.ok(Number.isFinite(geometry.xForTime(all.start)));
  }
  assert.deepEqual(pointsInWindow(ordered, { start: 0, end: 1 }), []);
});
