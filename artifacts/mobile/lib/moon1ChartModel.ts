/** Display-only date/window helpers for MOON 1's saved chart history. */
export type Moon1Range = "1Y" | "3Y" | "5Y" | "ALL";
export type Moon1Window = { start: number; end: number };
const DAY = 86_400_000;

export function moon1SessionTime(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const value = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(value) && new Date(value).toISOString().slice(0, 10) === date ? value : NaN;
}

export function moon1RangeWindow<T extends { sessionDate: string }>(
  points: readonly T[], range: Moon1Range,
): Moon1Window | null {
  if (!points.length) return null;
  const start = moon1SessionTime(points[0]!.sessionDate);
  const end = moon1SessionTime(points.at(-1)!.sessionDate);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (range === "ALL") return { start, end };
  const years = Number.parseInt(range, 10);
  const endDate = new Date(end);
  const year = endDate.getUTCFullYear() - years;
  const day = Math.min(endDate.getUTCDate(), new Date(Date.UTC(year, endDate.getUTCMonth() + 1, 0)).getUTCDate());
  return { start: Math.max(start, Date.UTC(year, endDate.getUTCMonth(), day)), end };
}

export function moon1RangePreservingAnchor<T extends { sessionDate: string }>(
  points: readonly T[], range: Moon1Range, anchor: number, previous: Moon1Window | null,
): Moon1Window | null {
  const next = moon1RangeWindow(points, range);
  const domain = moon1RangeWindow(points, "ALL");
  if (!next || !domain || !Number.isFinite(anchor) || anchor < domain.start || anchor > domain.end) return next;
  const ratio = previous && previous.end > previous.start
    ? Math.max(0, Math.min(1, (anchor - previous.start) / (previous.end - previous.start))) : 0.5;
  const span = next.end - next.start;
  const start = Math.max(domain.start, Math.min(domain.end - span, anchor - span * ratio));
  return { start, end: start + span };
}

export function moon1PanWindow(window: Moon1Window, deltaX: number, plotWidth: number, domain: Moon1Window): Moon1Window {
  if (!Number.isFinite(deltaX) || !Number.isFinite(plotWidth) || plotWidth <= 0) return window;
  const span = window.end - window.start;
  const start = Math.max(domain.start, Math.min(domain.end - span, window.start - deltaX / plotWidth * span));
  return { start, end: start + span };
}

export function moon1ZoomWindow(window: Moon1Window, factor: number, anchor: number, domain: Moon1Window): Moon1Window {
  if (!Number.isFinite(factor) || factor <= 0) return window;
  const domainSpan = domain.end - domain.start;
  const span = Math.min(domainSpan, Math.max(Math.min(7 * DAY, domainSpan), (window.end - window.start) * factor));
  const ratio = Math.max(0, Math.min(1, (anchor - window.start) / (window.end - window.start || 1)));
  const start = Math.max(domain.start, Math.min(domain.end - span, anchor - span * ratio));
  return { start, end: start + span };
}

export function moon1NearestPointIndex<T extends { sessionDate: string }>(points: readonly T[], timestamp: number): number {
  if (!points.length || !Number.isFinite(timestamp)) return -1;
  let low = 0, high = points.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (moon1SessionTime(points[mid]!.sessionDate) < timestamp) low = mid + 1;
    else high = mid;
  }
  return low > 0 && Math.abs(moon1SessionTime(points[low - 1]!.sessionDate) - timestamp)
    <= Math.abs(moon1SessionTime(points[low]!.sessionDate) - timestamp) ? low - 1 : low;
}

