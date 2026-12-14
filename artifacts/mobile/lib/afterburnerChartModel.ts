/**
 * Read-only chart geometry. This module never calculates an SMA or generates a
 * signal. Inputs are completed chart points and entries from the saved ledger.
 * Structural inputs keep the renderer usable by additional strategies later.
 */
export interface ChartPoint {
  sessionDate: string;
  closePrice: number;
  sma100: number;
}

export interface ChartSignal {
  signalId: number;
  type: "BUY" | "SELL";
  confirmationSession: string;
  closePrice: number;
  sma100: number;
  previousPosition: "SPXL" | "VOO";
  newPosition: "SPXL" | "VOO";
}

export const CHART_RANGES = ["1Y", "3Y", "5Y", "ALL"] as const;
export type ChartRange = typeof CHART_RANGES[number];
export interface ChartWindow { start: number; end: number }
export interface ChartVisibility { close: boolean; sma: boolean; buy: boolean; sell: boolean }
export const DEFAULT_CHART_VISIBILITY: ChartVisibility = { close: true, sma: true, buy: true, sell: true };
export const CHART_PADDING = { left: 9, right: 51, top: 18, bottom: 30 };
export const CHART_MAIN_PLOT_HEIGHT = 252;
export const CHART_EXECUTION_PANE_HEIGHT = 106;
export const CHART_EXECUTION_PANE_GAP = 24;
export const CHART_TOTAL_HEIGHT =
  CHART_PADDING.top + CHART_MAIN_PLOT_HEIGHT + CHART_EXECUTION_PANE_GAP
  + CHART_EXECUTION_PANE_HEIGHT + CHART_PADDING.bottom;

export type ChartTradeOutcome = "WIN" | "LOSS" | "OPEN" | "UNRESOLVED";
export type ChartMarkerFilter = "all" | "winners" | "losers" | "open" | "buy" | "sell";
export interface TradeMarkerDetails {
  signalId: number;
  type: "BUY" | "SELL";
  executionSession: string;
  executionPrice: number | null;
  outcome: ChartTradeOutcome;
  tradeNumber: number | null;
}

export function sessionTime(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date ? timestamp : NaN;
}

/** Sort a COPY, keeping original objects and all authoritative values intact. */
export function orderedChartPoints<T extends ChartPoint>(points: readonly T[]): T[] {
  return points.filter(point => Number.isFinite(sessionTime(point.sessionDate))
    && Number.isFinite(point.closePrice) && point.closePrice > 0
    && Number.isFinite(point.sma100) && point.sma100 > 0)
    .slice().sort((a, b) => a.sessionDate.localeCompare(b.sessionDate));
}

export function rangeWindow(points: readonly ChartPoint[], range: ChartRange): ChartWindow | null {
  if (!points.length) return null;
  const start = sessionTime(points[0]!.sessionDate);
  const end = sessionTime(points.at(-1)!.sessionDate);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (range === "ALL") return { start, end };
  const last = new Date(end);
  const years = Number.parseInt(range, 10);
  const year = last.getUTCFullYear() - years;
  // Clamp Feb 29 to Feb 28 instead of rolling to March.
  const day = Math.min(last.getUTCDate(), new Date(Date.UTC(year, last.getUTCMonth() + 1, 0)).getUTCDate());
  return { start: Math.max(start, Date.UTC(year, last.getUTCMonth(), day)), end };
}

/** Move to another preset while keeping the selected date at the same relative x-position. */
export function rangeWindowPreservingAnchor(
  points: readonly ChartPoint[],
  range: ChartRange,
  anchor: number,
  previousWindow: ChartWindow | null,
): ChartWindow | null {
  const next = rangeWindow(points, range);
  const domain = rangeWindow(points, "ALL");
  if (!next || !domain || !Number.isFinite(anchor)
    || anchor < domain.start || anchor > domain.end) return next;
  const previousSpan = previousWindow ? previousWindow.end - previousWindow.start : 0;
  const ratio = previousSpan > 0
    ? Math.max(0, Math.min(1, (anchor - previousWindow!.start) / previousSpan))
    : 0.5;
  const span = next.end - next.start;
  const start = Math.max(domain.start, Math.min(domain.end - span, anchor - span * ratio));
  return { start, end: start + span };
}

export function pointsInWindow<T extends ChartPoint>(points: readonly T[], window: ChartWindow): T[] {
  return points.filter(point => {
    const time = sessionTime(point.sessionDate);
    return time >= window.start && time <= window.end;
  });
}

/** Zoom the display only. The source arrays and SMA values are never changed. */
export function zoomChartWindow(
  window: ChartWindow, factor: number, anchor: number, domain: ChartWindow,
): ChartWindow {
  if (!Number.isFinite(factor) || factor <= 0 || !Number.isFinite(anchor)) return window;
  const domainSpan = domain.end - domain.start;
  if (domainSpan <= 0) return domain;
  const span = Math.min(domainSpan, Math.max(Math.min(7 * 86400_000, domainSpan), (window.end - window.start) * factor));
  const ratio = Math.max(0, Math.min(1, (anchor - window.start) / (window.end - window.start || 1)));
  const start = Math.max(domain.start, Math.min(domain.end - span, anchor - span * ratio));
  return { start, end: start + span };
}

/** Horizontal drag moves the visible time window without changing its scale. */
export function panChartWindow(
  window: ChartWindow,
  horizontalDelta: number,
  plotWidth: number,
  domain: ChartWindow,
): ChartWindow {
  if (!Number.isFinite(horizontalDelta) || !Number.isFinite(plotWidth) || plotWidth <= 0) return window;
  const span = window.end - window.start;
  const delta = -horizontalDelta / plotWidth * span;
  const start = Math.max(domain.start, Math.min(domain.end - span, window.start + delta));
  return { start, end: start + span };
}

export function filterChartSignals<T extends ChartSignal>(
  signals: readonly T[],
  markers: ReadonlyMap<number, TradeMarkerDetails>,
  filter: ChartMarkerFilter,
): T[] {
  if (filter === "buy" || filter === "sell") {
    return signals.filter((signal) => signal.type === filter.toUpperCase());
  }
  return signals.filter((signal) => {
    const outcome = markers.get(signal.signalId)?.outcome ?? "UNRESOLVED";
    if (filter === "winners") return outcome === "WIN";
    if (filter === "losers") return outcome === "LOSS";
    if (filter === "open") return outcome === "OPEN" || outcome === "UNRESOLVED";
    return true;
  });
}

export function tradeHasVisibleSignal(
  signalIds: readonly (number | null)[],
  visibleSignalIds: ReadonlySet<number>,
): boolean {
  return signalIds.some((signalId) => signalId != null && visibleSignalIds.has(signalId));
}

export function tradeAllSignalsVisible(
  signalIds: readonly (number | null)[],
  visibleSignalIds: ReadonlySet<number>,
): boolean {
  const present = signalIds.filter((signalId): signalId is number => signalId != null);
  return present.length > 0 && present.every((signalId) => visibleSignalIds.has(signalId));
}

/**
 * Places trade markers on their exact next-session SPXL open in a separate
 * price pane so those fills never distort the VOO/SMA price scale.
 */
export function buildTradeMarkerGeometry<T extends ChartSignal>(
  signals: readonly T[],
  markerDetails: ReadonlyMap<number, TradeMarkerDetails>,
  availableSessionDates: ReadonlySet<string>,
  window: ChartWindow,
  width: number,
  paneHeight: number,
  paneTop: number,
  filter: ChartMarkerFilter = "all",
) {
  const inRangeSignals = signals.filter((signal) => {
    const detail = markerDetails.get(signal.signalId);
    const time = sessionTime(detail?.executionSession ?? signal.confirmationSession);
    return time >= window.start && time <= window.end;
  });
  const visibleSignals = filterChartSignals(inRangeSignals, markerDetails, filter);
  const eligible = visibleSignals.filter((signal) => {
    const detail = markerDetails.get(signal.signalId);
    return !!detail && Number.isFinite(sessionTime(detail.executionSession))
      && detail.executionPrice != null && Number.isFinite(detail.executionPrice)
      && detail.executionPrice > 0 && availableSessionDates.has(detail.executionSession);
  });
  const unalignedSignals = visibleSignals.filter((signal) => !eligible.includes(signal));
  const values = eligible.map((signal) => markerDetails.get(signal.signalId)!.executionPrice!);
  let minPrice = values.length ? Math.min(...values) : 0;
  let maxPrice = values.length ? Math.max(...values) : 1;
  const margin = Math.max((maxPrice - minPrice) * 0.16, maxPrice * 0.004, 0.01);
  minPrice = Math.max(0, minPrice - margin);
  maxPrice += margin;
  const plotWidth = Math.max(1, width - CHART_PADDING.left - CHART_PADDING.right);
  const plotHeight = Math.max(1, paneHeight - 12);
  const xForTime = (time: number) => CHART_PADDING.left
    + (time - window.start) / (window.end - window.start || 1) * plotWidth;
  const yForPrice = (price: number) => paneTop + 6
    + (maxPrice - price) / (maxPrice - minPrice) * plotHeight;
  const markers = eligible.map((signal) => {
    const detail = markerDetails.get(signal.signalId)!;
    return {
      signal, detail, x: xForTime(sessionTime(detail.executionSession)),
      y: yForPrice(detail.executionPrice!),
    };
  });
  return {
    inRangeSignals,
    visibleSignals,
    unalignedSignals,
    markers,
    clusters: clusterChartMarkers(markers),
    minPrice,
    maxPrice,
    plotWidth,
    plotHeight,
    xForTime,
    yForPrice,
  };
}

export function nearestPointIndex(points: readonly ChartPoint[], timestamp: number): number {
  if (!points.length || !Number.isFinite(timestamp)) return -1;
  let lo = 0, hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sessionTime(points[mid]!.sessionDate) < timestamp) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && Math.abs(sessionTime(points[lo - 1]!.sessionDate) - timestamp)
    <= Math.abs(sessionTime(points[lo]!.sessionDate) - timestamp) ? lo - 1 : lo;
}

export function signalsOnDate<T extends ChartSignal>(signals: readonly T[], date: string): T[] {
  return signals.filter(signal => signal.confirmationSession === date);
}

export function savedPositionAt(signals: readonly ChartSignal[], date: string): ChartSignal["newPosition"] | null {
  let latest: ChartSignal | null = null;
  for (const signal of signals) {
    if (signal.confirmationSession <= date && (!latest
      || signal.confirmationSession > latest.confirmationSession
      || (signal.confirmationSession === latest.confirmationSession && signal.signalId > latest.signalId))) latest = signal;
  }
  return latest?.newPosition ?? null;
}

export interface PositionedSignal<T extends ChartSignal = ChartSignal> {
  signal: T;
  x: number;
  y: number;
}
export interface MarkerCluster<T extends ChartSignal = ChartSignal> {
  /** A real member at its actual date and saved price, never a synthetic centroid. */
  representative: PositionedSignal<T>;
  members: PositionedSignal<T>[];
}

/** Connected collision groups retain EVERY input marker, including duplicate dates. */
export function clusterChartMarkers<T extends ChartSignal>(
  markers: readonly PositionedSignal<T>[], radius = 13,
): MarkerCluster<T>[] {
  const sorted = [...markers].sort((a, b) => a.x - b.x || a.y - b.y || a.signal.signalId - b.signal.signalId);
  const parents = sorted.map((_, index) => index);
  const root = (index: number): number => {
    while (parents[index] !== index) { parents[index] = parents[parents[index]!]!; index = parents[index]!; }
    return index;
  };
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length && sorted[j]!.x - sorted[i]!.x < radius; j++) {
      if (Math.abs(sorted[j]!.y - sorted[i]!.y) < radius) parents[root(j)] = root(i);
    }
  }
  const groups = new Map<number, PositionedSignal<T>[]>();
  sorted.forEach((marker, index) => {
    const key = root(index), members = groups.get(key) ?? [];
    members.push(marker); groups.set(key, members);
  });
  return [...groups.values()].map(members => ({ representative: members.at(-1)!, members }));
}

export function buildChartGeometry<T extends ChartSignal>(
  points: readonly ChartPoint[], signals: readonly T[], window: ChartWindow,
  width: number, height: number, visibility: ChartVisibility = DEFAULT_CHART_VISIBILITY,
) {
  const visiblePoints = pointsInWindow(points, window);
  const inRangeSignals = signals.filter(signal => {
    const time = sessionTime(signal.confirmationSession);
    return time >= window.start && time <= window.end;
  });
  const pointDates = new Set(points.map(point => point.sessionDate));
  const unalignedSignals = inRangeSignals.filter(signal => !pointDates.has(signal.confirmationSession)
    || !Number.isFinite(signal.closePrice) || signal.closePrice <= 0);
  const eligibleSignals = inRangeSignals.filter(signal => pointDates.has(signal.confirmationSession)
    && Number.isFinite(signal.closePrice) && signal.closePrice > 0);
  const shownSignals = eligibleSignals.filter(signal => signal.type === "BUY" ? visibility.buy : visibility.sell);
  const values: number[] = [];
  visiblePoints.forEach(point => {
    if (visibility.close) values.push(point.closePrice);
    if (visibility.sma) values.push(point.sma100);
  });
  shownSignals.forEach(signal => values.push(signal.closePrice));
  if (!values.length) visiblePoints.forEach(point => values.push(point.closePrice, point.sma100));
  let min = Infinity, max = -Infinity;
  values.forEach(value => { min = Math.min(min, value); max = Math.max(max, value); });
  if (!Number.isFinite(min)) { min = 0; max = 1; }
  const margin = Math.max((max - min) * 0.12, max * 0.003, 0.01);
  const minPrice = min - margin, maxPrice = max + margin;
  const plotWidth = Math.max(1, width - CHART_PADDING.left - CHART_PADDING.right);
  const plotHeight = Math.max(1, height - CHART_PADDING.top - CHART_PADDING.bottom);
  const xForTime = (time: number) => CHART_PADDING.left + (time - window.start) / (window.end - window.start || 1) * plotWidth;
  const yForPrice = (price: number) => CHART_PADDING.top + (maxPrice - price) / (maxPrice - minPrice) * plotHeight;
  const timeForX = (x: number) => window.start + Math.max(0, Math.min(1, (x - CHART_PADDING.left) / plotWidth)) * (window.end - window.start);
  const markers = shownSignals.map(signal => ({
    signal, x: xForTime(sessionTime(signal.confirmationSession)), y: yForPrice(signal.closePrice),
  }));
  const pathFor = (field: "closePrice" | "sma100") => visiblePoints.map((point, index) => (
    `${index === 0 ? "M" : "L"}${xForTime(sessionTime(point.sessionDate)).toFixed(2)},${yForPrice(point[field]).toFixed(2)}`
  )).join(" ");
  return {
    visiblePoints, inRangeSignals, unalignedSignals, markers,
    clusters: clusterChartMarkers(markers), minPrice, maxPrice, plotWidth, plotHeight,
    xForTime, yForPrice, timeForX, closePath: pathFor("closePrice"), smaPath: pathFor("sma100"),
  };
}
