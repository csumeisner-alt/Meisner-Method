import React, { useCallback, useMemo, useRef, useState } from "react";
import { PanResponder, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import Svg, { Circle, Line, Path, Text as SvgText } from "react-native-svg";
import type {
  AfterburnerDailyChartPoint,
  AfterburnerSignalHistoryEntry,
} from "@workspace/api-client-react";
import type { ColorScheme } from "@/constants/colors";
import {
  CHART_PADDING, DEFAULT_CHART_VISIBILITY, buildChartGeometry, nearestPointIndex, orderedChartPoints,
  rangeWindow, savedPositionAt, sessionTime, signalsOnDate, zoomChartWindow,
  type ChartRange, type ChartVisibility, type ChartWindow, type MarkerCluster,
} from "@/lib/afterburnerChartModel";
import { ChartRangeBar, ChartSeriesToggles } from "@/components/afterburner-chart/ChartControls";
import { ClusterPanel, CrosshairPanel, SignalDetailPanel } from "@/components/afterburner-chart/ChartInspector";
import { SignalLedger } from "@/components/afterburner-chart/SignalLedger";
import { fmtDate, type ChartStatus, type LedgerSignal } from "@/components/afterburner-chart/types";

const PLOT_HEIGHT = 236;
const HIT_RADIUS = 16;
const TRI = 5;

interface Props {
  width: number;
  points: readonly AfterburnerDailyChartPoint[];
  signals: readonly AfterburnerSignalHistoryEntry[];
  colors: ColorScheme;
  status?: ChartStatus;
}

type Selection =
  | { kind: "point"; index: number }
  | { kind: "signal"; signal: LedgerSignal }
  | { kind: "cluster"; cluster: MarkerCluster<LedgerSignal> }
  | null;

export function AfterburnerStrategyChart({ width, points, signals, colors, status = "available" }: Props) {
  const ordered = useMemo(() => orderedChartPoints(points), [points]);
  const ledger = signals as readonly LedgerSignal[];
  const [range, setRange] = useState<ChartRange>("1Y");
  const [zoomWindow, setZoomWindow] = useState<ChartWindow | null>(null);
  const [visibility, setVisibility] = useState<ChartVisibility>(DEFAULT_CHART_VISIBILITY);
  const [selection, setSelection] = useState<Selection>(null);
  const [ledgerOpen, setLedgerOpen] = useState(false);
  // New data or status: drop any selection/zoom that referred to the previous dataset.
  const dataToken = useRef<{ ordered: typeof ordered; status: ChartStatus }>({ ordered, status });
  if (dataToken.current.ordered !== ordered || dataToken.current.status !== status) {
    dataToken.current = { ordered, status };
    if (selection) setSelection(null);
    if (zoomWindow) setZoomWindow(null);
  }

  const domain = useMemo(() => rangeWindow(ordered, "ALL"), [ordered]);
  const baseWindow = useMemo(() => rangeWindow(ordered, range), [ordered, range]);
  const window = zoomWindow ?? baseWindow;
  const height = CHART_PADDING.top + PLOT_HEIGHT + CHART_PADDING.bottom;

  const geo = useMemo(
    () => (window ? buildChartGeometry(ordered, ledger, window, width, height, visibility) : null),
    [ordered, ledger, window, width, height, visibility],
  );

  // Pointer refs: keep gesture handling independent of geometry re-creation.
  const geoRef = useRef(geo); geoRef.current = geo;
  const origin = useRef({ x: 0, y: 0 });
  const start = useRef({ x: 0, y: 0 });
  const viewRef = useRef<View>(null);
  const measure = useCallback(() => {
    viewRef.current?.measure?.((_x, _y, _w, _h, px, py) => {
      if (Number.isFinite(px)) origin.current = { x: px, y: py };
    });
  }, []);

  const localXY = (e: GestureResponderEvent) => {
    // React Native Web can omit locationX/Y. Measure the CURRENT target here:
    // its onLayout position may be stale after scrolling down the dashboard.
    const target = e.currentTarget as unknown as { getBoundingClientRect?: () => { left: number; top: number } };
    if (target?.getBoundingClientRect) {
      const bounds = target.getBoundingClientRect();
      const n = e.nativeEvent as typeof e.nativeEvent & { clientX?: number; clientY?: number };
      const viewport = (globalThis as typeof globalThis & { window?: { scrollX: number; scrollY: number } }).window;
      const scrollX = viewport?.scrollX ?? 0;
      const scrollY = viewport?.scrollY ?? 0;
      return {
        x: (Number.isFinite(n.clientX) ? n.clientX! : n.pageX - scrollX) - bounds.left,
        y: (Number.isFinite(n.clientY) ? n.clientY! : n.pageY - scrollY) - bounds.top,
      };
    }
    const n = e.nativeEvent;
    const x = typeof n.locationX === "number" && Number.isFinite(n.locationX) ? n.locationX : n.pageX - origin.current.x;
    const y = typeof n.locationY === "number" && Number.isFinite(n.locationY) ? n.locationY : n.pageY - origin.current.y;
    return { x, y };
  };

  const inspectAt = (x: number) => {
    const g = geoRef.current;
    if (!g || !g.visiblePoints.length) return;
    const idx = nearestPointIndex(g.visiblePoints, g.timeForX(x));
    if (idx >= 0) setSelection(prev => (prev?.kind === "point" && prev.index === idx ? prev : { kind: "point", index: idx }));
  };

  const hitCluster = (x: number, y: number) => {
    const g = geoRef.current;
    if (!g) return null;
    let best: MarkerCluster<LedgerSignal> | null = null, bestD = HIT_RADIUS;
    for (const c of g.clusters) for (const m of c.members) {
      const d = Math.hypot(m.x - x, m.y - y);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  };

  const handleTap = (x: number, y: number) => {
    const c = hitCluster(x, y);
    if (c) setSelection(c.members.length > 1 ? { kind: "cluster", cluster: c } : { kind: "signal", signal: c.representative.signal });
    else inspectAt(x);
  };
  const touchStart = useRef({ x: 0, y: 0 });
  const gestureClaimed = useRef(false);

  const pan = useMemo(() => PanResponder.create({
    // Let the dashboard ScrollView own vertical gestures; claim horizontal drags only.
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 6 && Math.abs(g.dx) > Math.abs(g.dy) * 1.2,
    onPanResponderTerminationRequest: () => true,
    onShouldBlockNativeResponder: () => false,
    onPanResponderGrant: (e) => {
      const p = localXY(e);
      start.current = p;
      gestureClaimed.current = true;
      measure();
    },
    onPanResponderMove: (_e, g) => {
      if (Math.abs(g.dx) > 4 && Math.abs(g.dx) >= Math.abs(g.dy)) inspectAt(start.current.x + g.dx);
    },
    onPanResponderRelease: (_e, g) => {
      if (Math.abs(g.dx) > 4) return;
      handleTap(start.current.x, start.current.y);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [measure]);

  const resetView = (next: ChartRange, nextZoom: ChartWindow | null) => {
    setRange(next); setZoomWindow(nextZoom); setSelection(null);
  };

  const anchorTime = () => {
    if (!window) return NaN;
    if (selection?.kind === "point" && geo) return sessionTime(geo.visiblePoints[selection.index]?.sessionDate ?? "");
    if (selection?.kind === "signal") return sessionTime(selection.signal.confirmationSession);
    return (window.start + window.end) / 2;
  };
  const onZoom = (factor: number) => {
    if (!window || !domain) return;
    const a = anchorTime();
    const next = zoomChartWindow(window, factor, Number.isFinite(a) ? a : (window.start + window.end) / 2, domain);
    const full = next.start <= domain.start && next.end >= domain.end;
    resetView(full ? "ALL" : range, full ? null : next);
  };
  const span = window ? window.end - window.start : 0;
  const canZoomIn = span > 7 * 86400_000 + 1;
  const canZoomOut = !!domain && !!window && (window.start > domain.start || window.end < domain.end);

  const staticLayer = useMemo(() => {
    if (!geo || !window) return null;
    const { minPrice, maxPrice, plotWidth, xForTime } = geo;
    const left = CHART_PADDING.left, right = left + plotWidth;
    const top = CHART_PADDING.top, bottom = top + PLOT_HEIGHT;
    const grid = [0, 0.25, 0.5, 0.75, 1].map(f => ({ y: top + PLOT_HEIGHT * f, price: maxPrice - (maxPrice - minPrice) * f }));
    const ticks = [0, 0.5, 1].map(f => window.start + (window.end - window.start) * f);
    const priceLabel = (v: number) => `$${v.toLocaleString("en-US", { maximumFractionDigits: v < 100 ? 2 : 0 })}`;
    return (
      <>
          {grid.map(({ y, price }) => (
            <React.Fragment key={y}>
              <Line x1={left} y1={y} x2={right} y2={y} stroke={colors.border} strokeOpacity={0.22} strokeWidth={StyleSheet.hairlineWidth || 0.5} />
              <SvgText x={right + 5} y={y + 3} fontSize={9} fill={colors.mutedForeground} textAnchor="start">{priceLabel(price)}</SvgText>
            </React.Fragment>
          ))}
          {ticks.map((t, i) => (
            <SvgText key={t} x={xForTime(t)} y={bottom + 17} fontSize={9} fill={colors.mutedForeground}
              textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}>{fmtDate(new Date(t).toISOString().slice(0, 10), true)}</SvgText>
          ))}
          {visibility.sma && <Path d={geo.smaPath} stroke={colors.gold} strokeWidth={1.4} fill="none" strokeLinejoin="round" />}
          {visibility.close && <Path d={geo.closePath} stroke={colors.foreground} strokeWidth={1.8} fill="none" strokeLinejoin="round" />}
      </>
    );
  }, [geo, window, colors, visibility]);
  const selSignalId = selection?.kind === "signal" ? selection.signal.signalId : null;
  const markerLayer = useMemo(() => {
    if (!geo) return null;
    const { clusters } = geo;
    return (
      <>
          {clusters.map(c => {
            const { signal, x, y } = c.representative;
            const buy = signal.type === "BUY";
            const col = buy ? colors.buyColor : colors.sellColor;
            // Tip sits exactly on (x, y); BUY points up from below, SELL points down from above.
            const d = buy
              ? `M${x},${y} L${x - TRI},${y + TRI * 1.6} L${x + TRI},${y + TRI * 1.6} Z`
              : `M${x},${y} L${x - TRI},${y - TRI * 1.6} L${x + TRI},${y - TRI * 1.6} Z`;
            const active = selSignalId != null && c.members.some(m => m.signal.signalId === selSignalId);
            return (
              <React.Fragment key={`c-${signal.signalId}`}>
                {(c.members.length > 1 || active) && (
                  <Circle cx={x} cy={buy ? y + TRI * 0.9 : y - TRI * 0.9} r={active ? 9 : 8} fill={col} fillOpacity={active ? 0.28 : 0.14} stroke={col} strokeOpacity={0.5} strokeWidth={0.6} />
                )}
                <Path d={d} fill={col} stroke={colors.background} strokeWidth={0.8} />
              </React.Fragment>
            );
          })}
      </>
    );
  }, [geo, colors, selSignalId]);

  const unavailable = status === "unavailable" || ordered.length < 2 || !geo;

  if (status === "checking") {
    return (
      <View testID="afterburner1-chart-checking" accessibilityLabel="Checking VOO chart data" style={[st.empty, { borderColor: colors.border, height }]}>
        <Text style={[st.emptyTitle, { color: colors.primary }]}>Checking latest VOO data</Text>
        <Text style={[st.emptyBody, { color: colors.mutedForeground }]}>
          The chart will update when the strategy confirms the latest close. No prices are estimated.
        </Text>
      </View>
    );
  }

  if (unavailable) {
    return (
      <View testID="afterburner1-chart-unavailable" accessibilityLabel="VOO chart unavailable" style={[st.empty, { borderColor: colors.border, height }]}>
        <Text style={[st.emptyTitle, { color: colors.foreground }]}>Chart data unavailable</Text>
        <Text style={[st.emptyBody, { color: colors.mutedForeground }]}>
          {status === "unavailable" ? "Market data is unavailable right now." : "Not enough completed VOO sessions to draw a chart."} No prices are estimated.
        </Text>
      </View>
    );
  }

  const { visiblePoints, inRangeSignals, unalignedSignals, markers, clusters, plotWidth, xForTime, yForPrice } = geo;
  const left = CHART_PADDING.left, right = left + plotWidth;
  const top = CHART_PADDING.top, bottom = top + PLOT_HEIGHT;
  const filteredCount = inRangeSignals.length - unalignedSignals.length - markers.length;
  const zoomed = zoomWindow != null;

  const selPoint = selection?.kind === "point" ? visiblePoints[selection.index] : undefined;
  const selX = selPoint ? xForTime(sessionTime(selPoint.sessionDate)) : null;

  return (
    <View testID="afterburner1-voo-chart" accessibilityLabel="VOO completed daily closes with SMA100 and saved signal markers">
      <ChartRangeBar range={range} zoomed={zoomed} canZoomIn={canZoomIn} canZoomOut={canZoomOut} visibility={visibility} colors={colors}
        onRange={r => resetView(r, null)} onZoom={onZoom} onFullHistory={() => resetView("ALL", null)} onToggle={() => {}} />
      {status === "stale" && (
        <Text testID="afterburner-chart-stale" style={[st.stale, { color: colors.gold, borderColor: colors.goldMuted }]}>
          Stale data · last completed session {fmtDate(ordered.at(-1)!.sessionDate)}
        </Text>
      )}
      <View ref={viewRef} onLayout={measure} {...pan.panHandlers}
        onTouchStart={e => { touchStart.current = localXY(e); gestureClaimed.current = false; }}
        onTouchEnd={e => {
          if (gestureClaimed.current) return;
          const p = localXY(e);
          if (Math.hypot(p.x - touchStart.current.x, p.y - touchStart.current.y) <= 8) handleTap(p.x, p.y);
        }}
        testID="afterburner-chart-plot" accessible accessibilityRole="adjustable"
        accessibilityLabel={`Plot ${fmtDate(visiblePoints[0]?.sessionDate)} to ${fmtDate(visiblePoints.at(-1)?.sessionDate)}. Tap or drag horizontally to inspect a session.`}>
        <Svg width={width} height={height}>
          {staticLayer}
          {selX != null && selPoint && (
            <>
              <Line x1={selX} y1={top} x2={selX} y2={bottom} stroke={colors.mutedForeground} strokeOpacity={0.7} strokeWidth={0.8} strokeDasharray="3,3" />
              {visibility.close && <Circle cx={selX} cy={yForPrice(selPoint.closePrice)} r={3} fill={colors.foreground} stroke={colors.background} strokeWidth={1} />}
              {visibility.sma && <Circle cx={selX} cy={yForPrice(selPoint.sma100)} r={2.6} fill={colors.gold} stroke={colors.background} strokeWidth={1} />}
            </>
          )}
          {markerLayer}
        </Svg>
      </View>
      <ChartSeriesToggles visibility={visibility} colors={colors}
        onToggle={k => { setVisibility(v => ({ ...v, [k]: !v[k] })); setSelection(null); }} />
      {selPoint && (
        <CrosshairPanel point={selPoint} savedSignals={signalsOnDate(ledger, selPoint.sessionDate)}
          position={savedPositionAt(ledger, selPoint.sessionDate)} colors={colors}
          onOpenSignal={sig => setSelection({ kind: "signal", signal: sig })} onClose={() => setSelection(null)} />
      )}
      {selection?.kind === "signal" && <SignalDetailPanel signal={selection.signal} colors={colors} onClose={() => setSelection(null)} />}
      {selection?.kind === "cluster" && (
        <ClusterPanel members={selection.cluster.members} colors={colors}
          onSelect={sig => setSelection({ kind: "signal", signal: sig })} onClose={() => setSelection(null)} />
      )}
      <SignalLedger inRange={inRangeSignals} shownCount={markers.length} filteredCount={filteredCount}
        unaligned={unalignedSignals} clusters={clusters} visibility={visibility} colors={colors}
        open={ledgerOpen} onToggleOpen={() => setLedgerOpen(o => !o)}
        onSelectSignal={sig => setSelection({ kind: "signal", signal: sig })}
        onSelectCluster={c => setSelection({ kind: "cluster", cluster: c })} />
    </View>
  );
}

const st = StyleSheet.create({
  empty: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, alignItems: "center", justifyContent: "center", padding: 20, gap: 6 },
  emptyTitle: { fontFamily: "Inter_600SemiBold", fontSize: 14 },
  emptyBody: { fontFamily: "Inter_400Regular", fontSize: 12, textAlign: "center" },
  stale: { fontFamily: "Inter_500Medium", fontSize: 11, borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4, marginBottom: 6, alignSelf: "flex-start" },
});
