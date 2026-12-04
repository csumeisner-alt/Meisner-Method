import React from "react";
import "./_group.css";

// Extracted verbatim from artifacts/mobile/components/AfterburnerStrategyChart.tsx
// (RN View/Text and react-native-svg wrappers swapped for HTML/SVG).
type Point = { sessionDate: string; closePrice: number; sma100: number };
type Signal = { signalId: number; type: "BUY" | "SELL"; confirmationSession: string; closePrice: number; sma100: number };
type ColorScheme = typeof colors;
const colors = { background: "#111419", foreground: "#FFFFFF", border: "#555e68", mutedForeground: "#a9adb2", gold: "#D6AD54", buyColor: "#00E5A0", sellColor: "#FF3B3B" };

// ---- inlined from artifacts/mobile/lib/afterburnerChartLayout.ts ----
interface SignalMarkerPosition {
  x: number;
  y: number;
}

const MARKER_WIDTH = 18;
const MARKER_HEIGHT = 14;
const MARKER_GAP = 4;
const LANE_SPACING = MARKER_HEIGHT + MARKER_GAP;
const MIN_PLOT_HEIGHT = 186;

function getSignalMarkerPlotHeight(markerXs: readonly number[]): number {
  const sorted = [...markerXs].sort((a, b) => a - b);
  let left = 0;
  let densestColumn = 0;
  for (let right = 0; right < sorted.length; right += 1) {
    while (sorted[right]! - sorted[left]! >= MARKER_WIDTH + MARKER_GAP) left += 1;
    densestColumn = Math.max(densestColumn, right - left + 1);
  }
  // Leave several spare lanes so arbitrary close-price y values cannot consume
  // adjacent grid slots before a dense cluster has been laid out.
  return Math.max(MIN_PLOT_HEIGHT, densestColumn * LANE_SPACING + MARKER_HEIGHT + 54);
}

function spreadSignalMarkers<T extends SignalMarkerPosition>(
  markers: readonly T[],
  minY: number,
  maxY: number,
): Array<T & { displayY: number }> {
  const halfHeight = MARKER_HEIGHT / 2;
  const top = minY + halfHeight;
  const bottom = maxY - halfHeight;
  const laneYs = [top];
  for (let y = top + LANE_SPACING; y <= bottom; y += LANE_SPACING) {
    laneYs.push(y);
  }
  if (bottom - laneYs.at(-1)! > MARKER_GAP) laneYs.push(bottom);

  const placed: Array<T & { displayY: number }> = [];
  for (const marker of [...markers].sort((a, b) => a.x - b.x)) {
    const candidates = [...new Set([marker.y, ...laneYs])].sort(
      (a, b) => Math.abs(a - marker.y) - Math.abs(b - marker.y),
    );
    let bestY = marker.y;
    let fewestCollisions = Number.POSITIVE_INFINITY;

    for (const displayY of candidates) {
      const collisions = placed.filter((prior) => (
        Math.abs(prior.x - marker.x) < MARKER_WIDTH + MARKER_GAP
        && Math.abs(prior.displayY - displayY) < MARKER_HEIGHT + MARKER_GAP
      )).length;
      if (collisions < fewestCollisions) {
        bestY = displayY;
        fewestCollisions = collisions;
      }
      if (collisions === 0) break;
    }
    placed.push({ ...marker, displayY: bestY });
  }
  return placed;
}

// ---- component ----
const PAD = { top: 16, right: 45, bottom: 30, left: 4 };

interface Props {
  width: number;
  points: Point[];
  signals: Signal[];
  colors: ColorScheme;
}

function formatPrice(value: number) {
  return `$${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function formatDate(value: string) {
  const parsed = new Date(`${value}T12:00:00.000Z`);
  return Number.isFinite(parsed.getTime())
    ? parsed.toLocaleDateString([], { month: "short", year: "2-digit", timeZone: "UTC" })
    : value;
}

function AfterburnerStrategyChart({ width, points, signals, colors }: Props) {
  if (points.length < 2) return null;
  const chartWidth = Math.max(width - PAD.left - PAD.right, 1);
  const xStep = chartWidth / (points.length - 1);
  const values = points.flatMap((point) => [point.closePrice, point.sma100]);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const padding = Math.max((rawMax - rawMin) * 0.12, rawMax * 0.005);
  const minPrice = rawMin - padding;
  const maxPrice = rawMax + padding;
  const priceRange = maxPrice - minPrice || 1;
  const xForIndex = (index: number) => PAD.left + xStep * index;
  const pointIndex = new Map(points.map((point, index) => [point.sessionDate, index]));
  const markers = signals.flatMap((signal) => {
    const index = pointIndex.get(signal.confirmationSession);
    return index == null
      ? []
      : [{
        signal,
        index,
        x: xForIndex(index),
        color: signal.type === "BUY" ? colors.buyColor : colors.sellColor,
      }];
  });
  const chartHeight = getSignalMarkerPlotHeight(markers.map((marker) => marker.x));
  const height = PAD.top + chartHeight + PAD.bottom;
  const yForPrice = (price: number) => (
    PAD.top + chartHeight - ((price - minPrice) / priceRange) * chartHeight
  );
  const closePath = points
    .map((point, index) => `${index === 0 ? "M" : "L"}${xForIndex(index).toFixed(1)},${yForPrice(point.closePrice).toFixed(1)}`)
    .join(" ");
  const smaPath = points
    .map((point, index) => `${index === 0 ? "M" : "L"}${xForIndex(index).toFixed(1)},${yForPrice(point.sma100).toFixed(1)}`)
    .join(" ");
  const markerPositions = markers.map((marker) => ({
    ...marker,
    y: yForPrice(points[marker.index]!.closePrice),
  }));
  const spreadMarkers = spreadSignalMarkers(
    markerPositions,
    PAD.top + 7,
    PAD.top + chartHeight - 7,
  );
  const gridLines = [0, 0.5, 1].map((fraction) => {
    const price = maxPrice - priceRange * fraction;
    return { price, y: PAD.top + chartHeight * fraction };
  });

  return (
    <div data-testid="afterburner1-voo-chart" aria-label="VOO completed daily closes with SMA100 and historical signal markers">
      <svg width={width} height={height}>
        {gridLines.map(({ price, y }) => (
          <React.Fragment key={price}>
            <line
              x1={PAD.left}
              y1={y}
              x2={PAD.left + chartWidth}
              y2={y}
              stroke={colors.border}
              strokeOpacity={0.28}
              strokeWidth={1}
            />
            <text
              x={PAD.left + chartWidth + 4}
              y={y + 3}
              fontSize={9}
              fill={colors.mutedForeground}
              textAnchor="start"
            >
              {formatPrice(price)}
            </text>
          </React.Fragment>
        ))}
        <path d={closePath} stroke={colors.foreground} strokeWidth={1.7} fill="none" />
        <path d={smaPath} stroke={colors.gold} strokeWidth={2} fill="none" />
        {spreadMarkers.map(({ signal, index, x, y, displayY, color }) => (
          <React.Fragment key={`${signal.type}-${signal.confirmationSession}`}>
            {Math.abs(displayY - y) > 8 && (
              <line
                x1={x}
                y1={y}
                x2={x}
                y2={displayY}
                stroke={color}
                strokeOpacity={0.58}
                strokeWidth={0.8}
              />
            )}
            <circle
              cx={x}
              cy={y}
              r={2.5}
              fill={color}
            />
            <rect
              x={x - 9}
              y={displayY - 7}
              width={18}
              height={14}
              rx={4}
              fill={color}
              stroke={colors.background}
              strokeWidth={0.8}
            />
            <text
              x={x}
              y={displayY + 2.7}
              fontSize={8}
              fontWeight="bold"
              fill="#FFFFFF"
              textAnchor="middle"
            >
              {signal.type === "BUY" ? "B" : "S"}
            </text>
          </React.Fragment>
        ))}
        <text
          x={PAD.left}
          y={height - 6}
          fontSize={9}
          fill={colors.mutedForeground}
          textAnchor="start"
        >
          {formatDate(points[0]!.sessionDate)}
        </text>
        <text
          x={PAD.left + chartWidth}
          y={height - 6}
          fontSize={9}
          fill={colors.mutedForeground}
          textAnchor="end"
        >
          {formatDate(points.at(-1)!.sessionDate)}
        </text>
      </svg>
      <div style={{ display: "flex", flexDirection: "row", flexWrap: "wrap", gap: 12, paddingTop: 8 }}>
        <Legend color={colors.foreground} label="VOO close" />
        <Legend color={colors.gold} label="SMA100" />
        <Legend color={colors.buyColor} label="BUY" />
        <Legend color={colors.sellColor} label="SELL" />
      </div>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 6 }}>
      <div style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
      <span style={{ fontSize: 11, color, fontFamily: "Inter", fontWeight: 500 }}>{label}</span>
    </div>
  );
}

function samplePoints(): Point[] {
  const out: Point[] = []; let p = 380; const closes: number[] = [];
  const d = new Date(Date.UTC(2024, 4, 1));
  for (let i = 0; i < 260; i++) {
    d.setUTCDate(d.getUTCDate() + (d.getUTCDay() === 5 ? 3 : 1));
    p *= 1 + Math.sin(i / 9) * 0.006 + 0.0007; closes.push(p);
    const w = closes.slice(-100); out.push({ sessionDate: d.toISOString().slice(0, 10), closePrice: +p.toFixed(2), sma100: +(w.reduce((a, b) => a + b, 0) / w.length).toFixed(2) });
  }
  return out;
}
const pts = samplePoints();
const sigs: Signal[] = [40, 44, 90, 150, 152, 210].map((i, k) => ({ signalId: k + 1, type: k % 2 ? "SELL" : "BUY", confirmationSession: pts[i]!.sessionDate, closePrice: pts[i]!.closePrice, sma100: pts[i]!.sma100 }));

export default function Current() {
  return <div className="abc-root"><AfterburnerStrategyChart width={390} points={pts} signals={sigs} colors={colors} /></div>;
}
