import React, { useMemo, useRef, useState } from "react";
import {
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
} from "react-native";
import Svg, { Circle, Line, Path, Text as SvgText } from "react-native-svg";
import { Feather } from "@expo/vector-icons";
import type {
  Moon1Dashboard,
  Moon1DailyChartPoint,
  Moon1SignalHistoryEntry,
  Moon1TradeHistoryEntry,
} from "@workspace/api-client-react";
import type { ColorScheme } from "@/constants/colors";

type Props = {
  dashboard: Moon1Dashboard | null;
  width: number;
  colors: ColorScheme;
  loading: boolean;
  error: string | null;
  notificationSaving: boolean;
  notificationError: string;
  onRefresh: () => void;
  onSetNotificationPreference: (key: "signalsEnabled" | "healthEnabled", enabled: boolean) => void;
};

type ChartRange = "1Y" | "3Y" | "5Y" | "ALL";
type Selection = { kind: "point"; index: number } | { kind: "signals"; signals: Moon1SignalHistoryEntry[] } | null;
type Point = Moon1DailyChartPoint;
type SeriesVisibility = { close: boolean; sma: boolean; buy: boolean; sell: boolean };

const CHART_H = 224;
const PAD = { left: 8, right: 48, top: 14, bottom: 28 };
const TRI = 4;
const money = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value)
    ? "Unavailable"
    : `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dateLabel = (value: string | null | undefined) => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "Unavailable";
  const d = new Date(`${value}T12:00:00.000Z`);
  return Number.isFinite(d.getTime())
    ? d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    : "Unavailable";
};
const stamp = (value: string | null | undefined) => {
  if (!value || !Number.isFinite(Date.parse(value))) return "Unavailable";
  return new Date(value).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
};
const fmtPercent = (n: number | null | undefined) => n == null || !Number.isFinite(n) ? "Unavailable" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
const dayTime = (d: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return NaN;
  const n = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === d ? n : NaN;
};
const sortedPoints = (points: readonly Point[]) => points
  .filter(p => Number.isFinite(dayTime(p.sessionDate)) && Number.isFinite(p.vooClose) && p.vooClose > 0)
  .slice().sort((a, b) => a.sessionDate.localeCompare(b.sessionDate));

function SectionTitle({ eyebrow, title, colors, right }: { eyebrow?: string; title: string; colors: ColorScheme; right?: React.ReactNode }) {
  return <View style={s.sectionHeading}>
    <View style={{ flex: 1 }}>
      {!!eyebrow && <Text style={[s.eyebrow, { color: colors.primary }]}>{eyebrow}</Text>}
      <Text style={[s.sectionTitle, { color: colors.foreground }]}>{title}</Text>
    </View>
    {right}
  </View>;
}

function Metric({ label, value, colors, tint }: { label: string; value: string; colors: ColorScheme; tint?: string }) {
  return <View style={s.metric}>
    <Text style={[s.metricLabel, { color: colors.mutedForeground }]}>{label}</Text>
    <Text style={[s.metricValue, { color: tint ?? colors.foreground }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
  </View>;
}

function Badge({ text, color, colors }: { text: string; color: string; colors: ColorScheme }) {
  return <View style={[s.badge, { borderColor: color, backgroundColor: colors.muted }]}>
    <View style={[s.dot, { backgroundColor: color }]} />
    <Text style={[s.badgeText, { color }]}>{text}</Text>
  </View>;
}

function SignalCard({ signal, colors }: { signal: Moon1SignalHistoryEntry; colors: ColorScheme }) {
  const tone = signal.type === "BUY" ? colors.buyColor : colors.sellColor;
  return <View testID={`moon1-signal-${signal.signalId}`} style={[s.signalCard, { borderColor: colors.border, backgroundColor: colors.card }]}>
    <View style={s.signalTop}>
      <View style={[s.signalMark, { borderColor: tone }]}>
        <Text style={[s.signalMarkText, { color: tone }]}>{signal.type}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[s.signalTitle, { color: colors.foreground }]}>{signal.type === "BUY" ? "Move to SPXL" : "Return to VOO"}</Text>
        <Text style={[s.smallText, { color: colors.mutedForeground }]}>{signal.reason === "recovery_override" ? "Recovery override" : "SMA100 confirmation"}</Text>
      </View>
      <Text style={[s.signalDate, { color: colors.foreground }]}>{dateLabel(signal.confirmationSession)}</Text>
    </View>
    <View style={s.dataGrid}>
      <Metric label="First qualifying" value={signal.firstQualifyingSession ? dateLabel(signal.firstQualifyingSession) : signal.reason === "recovery_override" ? "Recovery rule" : "Not recorded"} colors={colors} />
      <Metric label="Confirmed close" value={money(signal.confirmationVooClose)} colors={colors} />
      <Metric label="SMA100" value={money(signal.sma100)} colors={colors} tint={colors.gold} />
      <Metric label="Next regular session" value={dateLabel(signal.executionSession)} colors={colors} />
      <Metric label="Recorded fill" value={money(signal.executionPrice)} colors={colors} />
      <Metric label="Prior position" value={`100% ${signal.previousPosition}`} colors={colors} />
      <Metric label="Recorded position" value={`100% ${signal.newPosition}`} colors={colors} tint={tone} />
    </View>
    {signal.reason === "recovery_override" && signal.recoveryDeclineSession && (
      <Text style={[s.ruleNote, { color: colors.mutedForeground, borderTopColor: colors.border }]}>
        Recovery decline recorded {dateLabel(signal.recoveryDeclineSession)}. Simulated fill: {signal.executionPrice == null ? "not recorded" : money(signal.executionPrice)} at next session open.
      </Text>
    )}
  </View>;
}

function ToggleRow({ label, detail, enabled, saving, colors, testID, onPress }: {
  label: string; detail: string; enabled: boolean; saving: boolean; colors: ColorScheme;
  testID: string; onPress: () => void;
}) {
  return <Pressable testID={testID} accessibilityRole="switch" accessibilityState={{ checked: enabled, disabled: saving }}
    accessibilityLabel={`${label} notifications`} disabled={saving} onPress={onPress}
    style={[s.toggleRow, { borderBottomColor: colors.border, opacity: saving ? 0.55 : 1 }]}>
    <View style={{ flex: 1, paddingRight: 14 }}>
      <Text style={[s.toggleTitle, { color: colors.foreground }]}>{label}</Text>
      <Text style={[s.smallText, { color: colors.mutedForeground }]}>{detail}</Text>
    </View>
    <View style={[s.switchTrack, { backgroundColor: enabled ? colors.primary : colors.secondary, borderColor: enabled ? colors.primary : colors.border }]}>
      <View style={[s.switchKnob, { backgroundColor: enabled ? colors.primaryForeground : colors.mutedForeground, transform: [{ translateX: enabled ? 16 : 0 }] }]} />
    </View>
  </Pressable>;
}

function SeriesToggle({ testID, label, enabled, color, colors, onPress }: {
  testID: string; label: string; enabled: boolean; color: string; colors: ColorScheme; onPress: () => void;
}) {
  return <Pressable testID={testID} accessibilityRole="switch" accessibilityLabel={`${enabled ? "Hide" : "Show"} ${label}`}
    accessibilityState={{ checked: enabled }} onPress={onPress} style={[s.seriesToggle, { borderColor: colors.border, opacity: enabled ? 1 : 0.48 }]}>
    <View style={[s.seriesSwatch, { backgroundColor: color }]} />
    <Text style={[s.seriesToggleText, { color: enabled ? colors.foreground : colors.mutedForeground }]}>{label}</Text>
  </Pressable>;
}

export function Moon1StrategyDashboard({
  dashboard, width, colors, loading, error, notificationSaving, notificationError,
  onRefresh, onSetNotificationPreference,
}: Props) {
  const [range, setRange] = useState<ChartRange>("1Y");
  const [selection, setSelection] = useState<Selection>(null);
  const [visibility, setVisibility] = useState<SeriesVisibility>({ close: true, sma: true, buy: true, sell: true });
  const [signalHistoryExpanded, setSignalHistoryExpanded] = useState(false);
  const [strategyRulesExpanded, setStrategyRulesExpanded] = useState(false);
  const plotWidth = Math.max(220, width - 36);
  const points = useMemo(() => sortedPoints(dashboard?.chartPoints ?? []), [dashboard?.chartPoints]);
  const history = dashboard?.signalHistory ?? [];
  const trades = dashboard?.tradeHistory ?? [];
  const rangeWindow = useMemo(() => {
    if (!points.length) return null;
    const end = dayTime(points[points.length - 1]!.sessionDate);
    if (range === "ALL") return { start: dayTime(points[0]!.sessionDate), end };
    const years = Number.parseInt(range, 10);
    const endDate = new Date(end);
    const y = endDate.getUTCFullYear() - years;
    const day = Math.min(endDate.getUTCDate(), new Date(Date.UTC(y, endDate.getUTCMonth() + 1, 0)).getUTCDate());
    return { start: Math.max(dayTime(points[0]!.sessionDate), Date.UTC(y, endDate.getUTCMonth(), day)), end };
  }, [points, range]);
  const visiblePoints = useMemo(() => rangeWindow ? points.filter(p => {
    const t = dayTime(p.sessionDate);
    return t >= rangeWindow.start && t <= rangeWindow.end;
  }) : [], [points, rangeWindow]);
  const geometry = useMemo(() => {
    if (!visiblePoints.length || !rangeWindow) return null;
    const left = PAD.left, right = plotWidth - PAD.right;
    let min = Infinity, max = -Infinity;
    visiblePoints.forEach(p => {
      min = Math.min(min, p.vooClose);
      max = Math.max(max, p.vooClose);
      if (p.sma100 != null && Number.isFinite(p.sma100)) {
        min = Math.min(min, p.sma100);
        max = Math.max(max, p.sma100);
      }
    });
    const margin = Math.max((max - min) * 0.12, max * 0.003, 0.01);
    const lo = min - margin, hi = max + margin;
    const xFor = (d: string) => left + (dayTime(d) - rangeWindow.start) / (rangeWindow.end - rangeWindow.start || 1) * (right - left);
    const yFor = (price: number) => PAD.top + (hi - price) / (hi - lo) * CHART_H;
    const closePath = visiblePoints.map((p, i) => `${i ? "L" : "M"}${xFor(p.sessionDate).toFixed(1)},${yFor(p.vooClose).toFixed(1)}`).join(" ");
    let smaPath = "";
    let smaContinues = false;
    visiblePoints.forEach(p => {
      if (p.sma100 == null || !Number.isFinite(p.sma100)) {
        smaContinues = false;
        return;
      }
      smaPath += `${smaContinues ? "L" : "M"}${xFor(p.sessionDate).toFixed(1)},${yFor(p.sma100).toFixed(1)} `;
      smaContinues = true;
    });
    return { left, right, lo, hi, xFor, yFor, closePath, smaPath };
  }, [visiblePoints, rangeWindow, plotWidth]);
  const markers = useMemo(() => {
    if (!geometry) return [];
    // Ledger records are authoritative markers; the chart only supplies the
    // actual VOO close at that saved confirmation date.
    const pointByDate = new Map(visiblePoints.map(point => [point.sessionDate, point]));
    const result: Array<{ signal: Moon1SignalHistoryEntry; x: number; y: number }> = [];
    for (const signal of history) {
      const point = pointByDate.get(signal.confirmationSession);
      if (!point) continue;
      result.push({ signal, x: geometry.xFor(point.sessionDate), y: geometry.yFor(point.vooClose) });
    }
    return result;
  }, [geometry, visiblePoints, history]);
  const clusters = useMemo(() => {
    const groups: Array<{
      x: number;
      y: number;
      signals: Moon1SignalHistoryEntry[];
      positions: Array<{ signal: Moon1SignalHistoryEntry; x: number; y: number }>;
    }> = [];
    markers.forEach(marker => {
      let group = groups.find(g => Math.abs(g.x - marker.x) < 13 && Math.abs(g.y - marker.y) < 13);
      if (!group) { group = { x: marker.x, y: marker.y, signals: [], positions: [] }; groups.push(group); }
      group.signals.push(marker.signal);
      group.positions.push(marker);
    });
    return groups;
  }, [markers]);
  const visibleClusters = useMemo(() => clusters.map(cluster => ({
    ...cluster,
    signals: cluster.signals.filter(signal => signal.type === "BUY" ? visibility.buy : visibility.sell),
    positions: cluster.positions.filter(marker => marker.signal.type === "BUY" ? visibility.buy : visibility.sell),
  })).filter(cluster => cluster.signals.length > 0).map(cluster => ({
    ...cluster,
    x: cluster.positions[0]!.x,
    y: cluster.positions[0]!.y,
  })), [clusters, visibility.buy, visibility.sell]);
  const geoRef = useRef(geometry); geoRef.current = geometry;
  const pointsRef = useRef(visiblePoints); pointsRef.current = visiblePoints;
  const origin = useRef({ x: 0 });
  const touchStartX = useRef(0);
  const viewRef = useRef<View>(null);
  const localX = (e: GestureResponderEvent) => {
    const target = e.currentTarget as unknown as { getBoundingClientRect?: () => { left: number } };
    if (target?.getBoundingClientRect) {
      const rect = target.getBoundingClientRect();
      const event = e.nativeEvent as typeof e.nativeEvent & { clientX?: number };
      const win = (globalThis as typeof globalThis & { window?: { scrollX: number } }).window;
      return (event.clientX ?? e.nativeEvent.pageX - (win?.scrollX ?? 0)) - rect.left;
    }
    return e.nativeEvent.locationX ?? e.nativeEvent.pageX - origin.current.x;
  };
  const inspectAt = (x: number) => {
    const geo = geoRef.current;
    if (!geo || !pointsRef.current.length || !rangeWindow) return;
    const t = rangeWindow.start + Math.max(0, Math.min(1, (x - geo.left) / (geo.right - geo.left))) * (rangeWindow.end - rangeWindow.start);
    let lo = 0, hi = pointsRef.current.length - 1;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (dayTime(pointsRef.current[mid]!.sessionDate) < t) lo = mid + 1; else hi = mid; }
    if (lo > 0 && Math.abs(dayTime(pointsRef.current[lo - 1]!.sessionDate) - t) <= Math.abs(dayTime(pointsRef.current[lo]!.sessionDate) - t)) lo--;
    setSelection({ kind: "point", index: lo });
  };
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 6 && Math.abs(g.dx) > Math.abs(g.dy) * 1.15,
    onPanResponderGrant: e => {
      const x = localX(e);
      viewRef.current?.measure?.((_x, _y, _w, _h, px) => { origin.current.x = px; });
      inspectAt(x);
    },
    onPanResponderMove: (e, g) => inspectAt(localX(e)),
    onPanResponderRelease: (e, g) => { if (Math.abs(g.dx) <= 5) inspectAt(localX(e)); },
    onPanResponderTerminationRequest: () => true,
    onShouldBlockNativeResponder: () => false,
  }), [rangeWindow]);
  const selectedPoint = selection?.kind === "point" ? visiblePoints[selection.index] : undefined;
  const selectedSignals = selectedPoint ? history.filter(sig => sig.confirmationSession === selectedPoint.sessionDate) : [];
  const positionOnDate = selectedPoint
    ? history.filter(sig => sig.executionSession <= selectedPoint.sessionDate)
      .sort((a, b) => a.executionSession.localeCompare(b.executionSession) || a.signalId - b.signalId).at(-1)?.newPosition ?? "VOO"
    : null;
  const strategy = dashboard?.strategy;
  const sourceFresh = dashboard?.historyStatus === "fresh" && strategy?.dataStatus === "available";
  const isFresh = !loading && !error && dashboard?.strategyFreshness === "current" && sourceFresh && strategy?.currentPosition != null;
  const freshness = dashboard?.strategyFreshness;
  const statusText = loading ? "CHECKING SOURCE"
    : error ? "CHECK FAILED"
    : freshness === "initializing" ? "INITIALIZING"
      : freshness === "catching_up" ? "CATCHING UP"
        : freshness === "stale" || dashboard?.historyStatus === "stale" ? "STALE SOURCE DATA"
          : isFresh ? "CURRENT · SOURCE FRESH" : "SOURCE UNAVAILABLE";
  const statusColor = loading || freshness === "initializing" || freshness === "catching_up"
    ? colors.primary
    : isFresh ? colors.buyColor
      : freshness === "stale" || dashboard?.historyStatus === "stale" ? colors.gradeCaution
        : colors.destructive;
  const sourceMessage = loading
    ? "Checking validated market data. Any displayed position is last known, not current."
    : error
      ? "The latest data check failed. Any displayed records are last known and are not a verified current recommendation."
    : freshness === "initializing"
      ? "Strategy history is initializing. The saved position is last known and is not current."
      : freshness === "catching_up"
        ? "Strategy history is catching up with completed market sessions. The saved position is last known, not current."
        : freshness === "stale" || dashboard?.historyStatus === "stale"
          ? "Source data is stale. The saved position below is last known and must not be treated as current."
          : dashboard
            ? "Source data or strategy status is unavailable. The saved position below is last known, not current."
            : "Waiting for the protected dashboard payload.";
  const lastKnown = strategy?.currentPosition ?? null;
  const recommendation = strategy?.pendingSignal?.newPosition ?? lastKnown;

  return <View testID="moon1-strategy-dashboard" style={[s.root, { width: plotWidth + 36 }]}>
    <View style={[s.identity, { borderColor: colors.border, backgroundColor: colors.card }]}>
      <View style={s.identityTop}>
        <View>
          <Text style={[s.eyebrow, { color: colors.primary }]}>OPERATION FAST AND FURIOUS</Text>
          <Text style={[s.title, { color: colors.foreground }]}>MOON 1</Text>
          <Text style={[s.subtitle, { color: colors.mutedForeground }]}>Independent paper-strategy recommendation</Text>
        </View>
        <Pressable testID="moon1-refresh" accessibilityRole="button" accessibilityLabel="Refresh MOON 1 data" onPress={onRefresh}
          style={[s.refresh, { borderColor: colors.border }]}><Feather name="refresh-cw" size={16} color={colors.foreground} /></Pressable>
      </View>
      <View style={s.statusLine}><Badge text={statusText} color={statusColor} colors={colors} />
        <Text style={[s.smallText, { color: colors.mutedForeground }]} numberOfLines={1}>Through {dateLabel(dashboard?.latestCompletedSession)}</Text>
      </View>
      {!isFresh && <View testID="moon1-source-warning" style={[s.warning, { borderColor: statusColor, backgroundColor: colors.muted }]}>
        <Feather name={freshness === "stale" || dashboard?.historyStatus === "stale" ? "alert-triangle" : "alert-circle"} size={15} color={statusColor} />
        <Text style={[s.warningText, { color: colors.foreground }]}>{sourceMessage}</Text>
      </View>}
      <Text style={[s.positionLabel, { color: colors.mutedForeground }]}>{isFresh ? strategy?.pendingSignal ? "NEXT-OPEN RECOMMENDATION" : "CURRENT RECOMMENDED POSITION" : "LAST KNOWN POSITION"}</Text>
      <Text testID="moon1-position" style={[s.position, { color: (isFresh ? recommendation : lastKnown) === "SPXL" ? colors.buyColor : colors.primary }]}>
        {(isFresh ? recommendation : lastKnown) ? `100% ${isFresh ? recommendation : lastKnown}` : "Unavailable"}
      </Text>
      <Text style={[s.smallText, { color: colors.mutedForeground }]}>
        {isFresh ? "Shared strategy recommendation · not anyone’s holdings" : "Last saved recommendation only · not a current signal"}
      </Text>
      {strategy?.pendingSignal && <View style={[s.pendingBox, { borderColor: colors.border }]}>
        <Feather name="clock" size={14} color={colors.gold} />
        <Text style={[s.smallText, { color: colors.foreground, flex: 1 }]}>
          Confirmed {strategy.pendingSignal.type} on {dateLabel(strategy.pendingSignal.confirmationSession)}. Target: 100% {strategy.pendingSignal.newPosition} at the {dateLabel(strategy.pendingSignal.executionSession)} regular open. The replay still holds 100% {strategy.currentPosition} through its last completed close; no next-open fill is recorded yet.
        </Text>
      </View>}
      {!!error && <Text testID="moon1-error" style={[s.errorText, { color: colors.destructive }]}>{error}</Text>}
    </View>

    <View style={[s.panel, { borderColor: colors.border, backgroundColor: colors.card }]}>
      <SectionTitle eyebrow="PRICE HISTORY" title="VOO close / SMA100" colors={colors}
        right={<Text style={[s.smallText, { color: colors.mutedForeground }]}>{visiblePoints.length.toLocaleString()} sessions</Text>} />
      <View style={s.rangeRow}>
        {(["1Y", "3Y", "5Y", "ALL"] as ChartRange[]).map(r => <Pressable key={r} testID={`moon1-chart-range-${r}`}
          accessibilityRole="button" accessibilityState={{ selected: range === r }} onPress={() => { setRange(r); setSelection(null); }}
          style={[s.rangeButton, { borderColor: range === r ? colors.gold : colors.border, backgroundColor: range === r ? colors.secondary : colors.muted }]}>
          <Text style={[s.rangeText, { color: range === r ? colors.foreground : colors.mutedForeground }]}>{r === "ALL" ? "FULL HISTORY" : r}</Text>
        </Pressable>)}
      </View>
      {dashboard?.historyStatus === "stale" && <Text testID="moon1-chart-stale" style={[s.chartNotice, { color: colors.gradeCaution }]}>
        Stale chart source · last completed session {dateLabel(points.at(-1)?.sessionDate)}
      </Text>}
      {loading && !dashboard ? <View testID="moon1-chart-loading" style={[s.chartEmpty, { borderColor: colors.border }]}><View style={[s.skeletonLine, { backgroundColor: colors.muted }]} /><View style={[s.skeletonLine, { backgroundColor: colors.muted, width: "58%" }]} /><Text style={[s.smallText, { color: colors.mutedForeground }]}>Loading saved market history…</Text></View>
        : !dashboard || dashboard.historyStatus === "unavailable" || !points.length || !geometry ? <View testID="moon1-chart-unavailable" style={[s.chartEmpty, { borderColor: colors.border }]}>
          <Feather name="bar-chart-2" size={20} color={colors.mutedForeground} />
          <Text style={[s.signalTitle, { color: colors.foreground }]}>Chart history unavailable</Text>
          <Text style={[s.smallText, { color: colors.mutedForeground, textAlign: "center" }]}>No prices or SMA values are estimated. Refresh to inspect the saved source again.</Text>
        </View> : <>
          <View ref={viewRef} onLayout={() => viewRef.current?.measure?.((_x, _y, _w, _h, px) => { origin.current.x = px; })}
            {...pan.panHandlers} testID="moon1-chart-plot" accessible accessibilityRole="adjustable"
            accessibilityLabel={`VOO daily close and saved SMA100 from ${dateLabel(visiblePoints[0]?.sessionDate)} to ${dateLabel(visiblePoints.at(-1)?.sessionDate)}. Tap or drag to inspect.`}
            onTouchStart={e => { touchStartX.current = localX(e); }}
            onTouchEnd={e => {
              const x = localX(e);
              if (Math.abs(x - touchStartX.current) >= 7) return;
              const y = e.nativeEvent.locationY ?? 0;
              const cluster = visibleClusters.find(item => item.positions.some(marker => Math.hypot(marker.x - x, marker.y - y) < 16));
              if (cluster) setSelection({ kind: "signals", signals: cluster.signals });
              else inspectAt(x);
            }}>
            <Svg width={plotWidth} height={CHART_H + PAD.top + PAD.bottom}>
              {[0, .25, .5, .75, 1].map(f => {
                const y = PAD.top + CHART_H * f;
                const v = geometry.hi - (geometry.hi - geometry.lo) * f;
                return <React.Fragment key={f}>
                  <Line x1={PAD.left} y1={y} x2={geometry.right} y2={y} stroke={colors.border} strokeOpacity={0.4} strokeWidth={StyleSheet.hairlineWidth || 0.5} />
                  <SvgText x={geometry.right + 4} y={y + 3} fontSize={8} fill={colors.mutedForeground}>{money(v).replace("$", "")}</SvgText>
                </React.Fragment>;
              })}
              {[0, .5, 1].map((f, i) => {
                const t = rangeWindow!.start + (rangeWindow!.end - rangeWindow!.start) * f;
                const date = new Date(t).toISOString().slice(0, 10);
                return <SvgText key={i} x={PAD.left + (geometry.right - PAD.left) * f} y={CHART_H + PAD.top + 18} fontSize={8} fill={colors.mutedForeground} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}>{date.slice(0, 7)}</SvgText>;
              })}
              {visibility.close && <Path d={geometry.closePath} stroke={colors.foreground} strokeWidth={1.5} fill="none" strokeLinejoin="round" />}
              {visibility.sma && !!geometry.smaPath && <Path d={geometry.smaPath} stroke={colors.gold} strokeWidth={1.35} fill="none" strokeLinejoin="round" />}
              {selectedPoint && <Line x1={geometry.xFor(selectedPoint.sessionDate)} y1={PAD.top} x2={geometry.xFor(selectedPoint.sessionDate)} y2={CHART_H + PAD.top} stroke={colors.mutedForeground} strokeDasharray="3,3" strokeWidth={0.8} />}
              {visibleClusters.map((cluster, i) => {
                const buy = cluster.signals[0]!.type === "BUY";
                const color = buy ? colors.buyColor : colors.sellColor;
                const path = buy ? `M${cluster.x},${cluster.y} L${cluster.x - TRI},${cluster.y + TRI * 1.6} L${cluster.x + TRI},${cluster.y + TRI * 1.6} Z`
                  : `M${cluster.x},${cluster.y} L${cluster.x - TRI},${cluster.y - TRI * 1.6} L${cluster.x + TRI},${cluster.y - TRI * 1.6} Z`;
                return <React.Fragment key={`mark-${i}`}>
                  {cluster.signals.length > 1 && <Circle cx={cluster.x} cy={cluster.y} r={8} fill={color} fillOpacity={0.16} stroke={color} strokeOpacity={0.5} strokeWidth={0.7} />}
                  <Path d={path} fill={color} stroke={colors.background} strokeWidth={0.7} />
                </React.Fragment>;
              })}
              {selectedPoint && <Circle cx={geometry.xFor(selectedPoint.sessionDate)} cy={geometry.yFor(selectedPoint.vooClose)} r={3} fill={colors.foreground} stroke={colors.background} strokeWidth={1} />}
            </Svg>
          </View>
          <View style={s.legend}>
            <SeriesToggle testID="moon1-chart-toggle-close" label="VOO close" enabled={visibility.close} color={colors.foreground} colors={colors}
              onPress={() => setVisibility(previous => ({ ...previous, close: !previous.close }))} />
            <SeriesToggle testID="moon1-chart-toggle-sma" label="SMA100" enabled={visibility.sma} color={colors.gold} colors={colors}
              onPress={() => setVisibility(previous => ({ ...previous, sma: !previous.sma }))} />
            <SeriesToggle testID="moon1-chart-toggle-buy" label="BUY markers" enabled={visibility.buy} color={colors.buyColor} colors={colors}
              onPress={() => setVisibility(previous => ({ ...previous, buy: !previous.buy }))} />
            <SeriesToggle testID="moon1-chart-toggle-sell" label="SELL markers" enabled={visibility.sell} color={colors.sellColor} colors={colors}
              onPress={() => setVisibility(previous => ({ ...previous, sell: !previous.sell }))} />
          </View>
          {selectedPoint && <View testID="moon1-chart-inspector" style={[s.inspector, { borderColor: colors.border, backgroundColor: colors.muted }]}>
            <View style={s.inspectorHead}><Text style={[s.signalTitle, { color: colors.foreground }]}>{dateLabel(selectedPoint.sessionDate)}</Text>
              <Pressable testID="moon1-chart-clear-selection" accessibilityRole="button" accessibilityLabel="Clear chart selection" onPress={() => setSelection(null)}><Feather name="x" size={15} color={colors.mutedForeground} /></Pressable></View>
            <View style={s.dataGrid}>
              <Metric label="VOO close" value={money(selectedPoint.vooClose)} colors={colors} />
              <Metric label="SMA100" value={money(selectedPoint.sma100)} colors={colors} tint={colors.gold} />
              <Metric label="Relation" value={selectedPoint.sma100 == null ? "Unavailable" : selectedPoint.vooClose > selectedPoint.sma100 ? "Above SMA100" : selectedPoint.vooClose < selectedPoint.sma100 ? "Below SMA100" : "At SMA100"} colors={colors} />
              <Metric label="Recorded position" value={positionOnDate ? `100% ${positionOnDate}` : "No saved position yet"} colors={colors} />
            </View>
            {selectedSignals.length ? selectedSignals.map(sig => <Pressable key={sig.signalId} testID={`moon1-chart-saved-signal-${sig.signalId}`}
              accessibilityRole="button" onPress={() => setSelection({ kind: "signals", signals: [sig] })}
              style={[s.savedSignalLink, { borderColor: sig.type === "BUY" ? colors.buyColor : colors.sellColor }]}>
              <Text style={[s.smallText, { color: sig.type === "BUY" ? colors.buyColor : colors.sellColor }]}>Open saved {sig.type} · next session {dateLabel(sig.executionSession)}</Text><Feather name="chevron-right" size={14} color={colors.mutedForeground} />
            </Pressable>) : <Text style={[s.smallText, { color: colors.mutedForeground, marginTop: 8 }]}>No saved signal on this session.</Text>}
          </View>}
          {selection?.kind === "signals" && <View testID="moon1-chart-signal-detail" style={[s.inspector, { borderColor: colors.border, backgroundColor: colors.muted }]}>
            <View style={s.inspectorHead}><Text style={[s.signalTitle, { color: colors.foreground }]}>Saved signal detail</Text>
              <Pressable testID="moon1-chart-signal-detail-close" accessibilityRole="button" accessibilityLabel="Close signal detail" onPress={() => setSelection(selectedPoint ? { kind: "point", index: selection.signals[0] ? Math.max(0, visiblePoints.findIndex(p => p.sessionDate === selection.signals[0]!.confirmationSession)) : 0 } : null)}><Feather name="x" size={15} color={colors.mutedForeground} /></Pressable></View>
            {selection.signals.map(signal => <SignalCard key={signal.signalId} signal={signal} colors={colors} />)}
          </View>}
        </>}
      <Text style={[s.smallText, { color: colors.mutedForeground, marginTop: 8 }]}>SMA100 values and signal markers are only shown when present in saved dashboard history.</Text>
    </View>

    <View testID="moon1-signal-history" style={[s.accordionPanel, { borderColor: colors.border, backgroundColor: colors.card }]}>
      <Pressable
        testID="moon1-signal-history-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded: signalHistoryExpanded }}
        onPress={() => setSignalHistoryExpanded(value => !value)}
        style={s.accordionToggle}
      >
        <View style={s.accordionHeadingCopy}>
          <Text style={[s.accordionTitle, { color: colors.foreground }]}>MOON 1 SIGNAL HISTORY</Text>
          <Text style={[s.accordionCaption, { color: colors.mutedForeground }]}>
            {signalHistoryExpanded
              ? `${history.length} saved transitions · newest first`
              : `${history.length} saved transitions · tap to expand`}
          </Text>
        </View>
        <Feather name={signalHistoryExpanded ? "chevron-up" : "chevron-down"} size={18} color={colors.primary} />
      </Pressable>
      {signalHistoryExpanded && (
        <View testID="moon1-signal-history-content" style={s.accordionContent}>
          {history.length
            ? history.slice().sort((a, b) => b.confirmationSession.localeCompare(a.confirmationSession) || b.signalId - a.signalId)
              .map(signal => <SignalCard key={signal.signalId} signal={signal} colors={colors} />)
            : <View style={s.emptyLedger}>
              <Feather name="inbox" size={18} color={colors.mutedForeground} />
              <Text style={[s.smallText, { color: colors.mutedForeground }]}>No saved signals in the dashboard history.</Text>
            </View>}
        </View>
      )}
    </View>

    <View testID="moon1-strategy-rules" style={[s.accordionPanel, { borderColor: colors.border, backgroundColor: colors.card }]}>
      <Pressable
        testID="moon1-strategy-rules-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded: strategyRulesExpanded }}
        onPress={() => setStrategyRulesExpanded(value => !value)}
        style={s.accordionToggle}
      >
        <View style={s.accordionRuleIcon}>
          <Feather name="book-open" size={16} color={colors.foreground} />
        </View>
        <View style={s.accordionHeadingCopy}>
          <Text style={[s.accordionTitle, { color: colors.foreground }]}>MOON 1 STRATEGY RULES</Text>
        </View>
        <Feather name={strategyRulesExpanded ? "chevron-up" : "chevron-down"} size={18} color={colors.primary} />
      </Pressable>
      {strategyRulesExpanded && (
        <View testID="moon1-strategy-rules-content" style={[s.rules, { borderColor: colors.border, backgroundColor: colors.muted }]}>
          <Text style={[s.eyebrow, { color: colors.primary }]}>FIXED MODEL RULES</Text>
          <Text style={[s.ruleText, { color: colors.foreground }]}>Baseline: 100% VOO. Allocations are only 100% VOO or 100% SPXL.</Text>
          <Text style={[s.ruleText, { color: colors.foreground }]}>Normal entry and exit require two consecutive completed VOO closes against SMA100.</Text>
          <Text style={[s.ruleText, { color: colors.foreground }]}>Recovery: an 8% SPXL decline over five close-to-close intervals, then a close more than 1% above the prior two-close high within the next five sessions; once per VOO defensive episode.</Text>
          <Text style={[s.ruleText, { color: colors.foreground }]}>Execution is at the next regular session open. No brokerage orders, cash, partial allocations, or protective stops.</Text>
        </View>
      )}
    </View>

    <View style={[s.panel, { borderColor: colors.border, backgroundColor: colors.card }]}>
      <SectionTitle eyebrow="PAPER MODEL" title="Replay performance" colors={colors} />
      <Text style={[s.smallText, { color: colors.mutedForeground, marginTop: 3 }]}>Replay starts at 100% VOO and uses available saved history.</Text>
      <View testID="moon1-performance-disclosure" style={[s.warning, { borderColor: colors.gradeCaution, backgroundColor: colors.muted, marginTop: 8 }]}>
        <Feather name="info" size={15} color={colors.gradeCaution} />
        <Text style={[s.warningText, { color: colors.foreground }]}>
          Price-only simulation: uses split-adjusted daily OHLC prices and excludes dividends. Returns and drawdown describe this simulated recommendation series, not actual account performance. No real orders are placed.
        </Text>
      </View>
      <View style={s.dataGrid}>
        <Metric label="Starting value" value={money(dashboard?.performance?.startingValue)} colors={colors} />
        <Metric label="Model value" value={money(dashboard?.performance?.currentValue)} colors={colors} />
        <Metric label="Total return" value={fmtPercent(dashboard?.performance?.totalReturnPercent)} colors={colors} tint={dashboard?.performance?.totalReturnPercent != null && dashboard.performance.totalReturnPercent < 0 ? colors.sellColor : colors.buyColor} />
        <Metric label="Maximum drawdown" value={fmtPercent(dashboard?.performance?.maximumDrawdownPercent)} colors={colors} tint={colors.gradeCaution} />
      </View>
      {!!dashboard?.priceBasis && <Text style={[s.smallText, { color: colors.mutedForeground, marginTop: 9 }]}>Price basis · {dashboard.priceBasis}</Text>}
    </View>

    <View style={[s.panel, { borderColor: colors.border, backgroundColor: colors.card }]}>
      <SectionTitle eyebrow="EXECUTION RECORD" title={`Paper trades · ${trades.length}`} colors={colors} />
      {trades.length ? trades.slice().sort((a, b) => b.executionSession.localeCompare(a.executionSession) || b.tradeId - a.tradeId).map(trade =>
        <TradeRow key={trade.tradeId} trade={trade} colors={colors} />)
        : <View style={s.emptyLedger}><Feather name="activity" size={18} color={colors.mutedForeground} /><Text style={[s.smallText, { color: colors.mutedForeground }]}>No simulated executions recorded.</Text></View>}
      <Text style={[s.ruleNote, { color: colors.mutedForeground, borderTopColor: colors.border }]}>Fills are recorded at the next regular session open. No brokerage orders, cash, partial allocations, or protective stops.</Text>
    </View>

    <View style={[s.panel, { borderColor: colors.border, backgroundColor: colors.card }]}>
      <SectionTitle eyebrow="CONTROL ROOM" title="Notification settings" colors={colors} />
      {dashboard ? <>
        <ToggleRow testID="moon1-notifications-signals" label="Signal notifications" detail="Saved strategy BUY and SELL recommendations" enabled={dashboard.notificationPreferences.signalsEnabled} saving={notificationSaving} colors={colors}
          onPress={() => onSetNotificationPreference("signalsEnabled", !dashboard.notificationPreferences.signalsEnabled)} />
        <ToggleRow testID="moon1-notifications-health" label="Health notifications" detail="Source freshness and strategy health" enabled={dashboard.notificationPreferences.healthEnabled} saving={notificationSaving} colors={colors}
          onPress={() => onSetNotificationPreference("healthEnabled", !dashboard.notificationPreferences.healthEnabled)} />
      </> : <Text style={[s.smallText, { color: colors.mutedForeground, paddingVertical: 12 }]}>Settings unavailable until the protected dashboard loads.</Text>}
      {notificationSaving && <Text testID="moon1-notification-saving" style={[s.smallText, { color: colors.primary, marginTop: 8 }]}>Saving preference…</Text>}
      {!!notificationError && <Text testID="moon1-notification-error" style={[s.errorText, { color: colors.destructive }]}>{notificationError}</Text>}
      {dashboard?.activeHealthIssue && <View testID="moon1-active-health-issue" style={[s.healthIssue, { borderColor: colors.gradeCaution }]}>
        <Feather name="alert-triangle" size={15} color={colors.gradeCaution} />
        <View style={{ flex: 1 }}>
          <Text style={[s.toggleTitle, { color: colors.foreground }]}>{dashboard.activeHealthIssue.summary}</Text>
          <Text style={[s.smallText, { color: colors.mutedForeground }]}>{dashboard.activeHealthIssue.type.replace(/_/g, " ")} · opened {stamp(dashboard.activeHealthIssue.openedAt)}</Text>
        </View>
      </View>}
      {dashboard?.notificationDeliveryStatus.items.map((item, i) => <View key={`${item.category}-${item.updatedAt}-${i}`} style={[s.deliveryRow, { borderTopColor: colors.border }]}>
        <Feather name={item.status === "failed" ? "alert-circle" : "help-circle"} size={14} color={item.status === "failed" ? colors.destructive : colors.gradeCaution} />
        <View style={{ flex: 1 }}>
          <Text style={[s.toggleTitle, { color: colors.foreground }]}>{item.title}</Text>
          <Text style={[s.smallText, { color: colors.mutedForeground }]}>{item.category} notification · {stamp(item.updatedAt)}{item.lastError ? ` · ${item.lastError}` : ""}</Text>
        </View>
      </View>)}
      {!!dashboard?.notificationDeliveryStatus.hasMore && <Text style={[s.smallText, { color: colors.mutedForeground, marginTop: 8 }]}>Additional delivery records are not included in this dashboard payload.</Text>}
    </View>

  </View>;
}

function TradeRow({ trade, colors }: { trade: Moon1TradeHistoryEntry; colors: ColorScheme }) {
  const tone = trade.type === "BUY" ? colors.buyColor : colors.sellColor;
  return <View testID={`moon1-trade-${trade.tradeId}`} style={[s.tradeRow, { borderTopColor: colors.border }]}>
    <View style={[s.tradeType, { borderColor: tone }]}><Text style={[s.tradeTypeText, { color: tone }]}>{trade.type}</Text></View>
    <View style={{ flex: 1 }}>
      <Text style={[s.toggleTitle, { color: colors.foreground }]}>{trade.previousPosition} → {trade.newPosition}</Text>
      <Text style={[s.smallText, { color: colors.mutedForeground }]}>{trade.reason === "recovery_override" ? "Recovery override" : "SMA100"} · confirmed {dateLabel(trade.confirmationSession)}</Text>
      <Text style={[s.smallText, { color: colors.mutedForeground }]}>Model value after fill {money(trade.modelValueAfterExecution)}</Text>
    </View>
    <View style={{ alignItems: "flex-end" }}>
      <Text style={[s.tradePrice, { color: colors.foreground }]}>{money(trade.executionPrice)}</Text>
      <Text style={[s.smallText, { color: colors.mutedForeground }]}>{dateLabel(trade.executionSession)}</Text>
    </View>
  </View>;
}

const s = StyleSheet.create({
  root: { alignSelf: "center", gap: 12, paddingBottom: 18 },
  identity: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, padding: 16, gap: 10 },
  identityTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 8 },
  title: { fontSize: 29, lineHeight: 34, fontWeight: "800", letterSpacing: 1.2, marginTop: 2 },
  subtitle: { fontSize: 12, marginTop: 2 },
  eyebrow: { fontSize: 9, fontWeight: "700", letterSpacing: 1.3 },
  refresh: { width: 36, height: 36, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center", borderRadius: 9 },
  statusLine: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  badge: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: StyleSheet.hairlineWidth, borderRadius: 5, paddingHorizontal: 7, paddingVertical: 4 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  badgeText: { fontSize: 9, fontWeight: "800", letterSpacing: 0.6 },
  warning: { flexDirection: "row", gap: 8, alignItems: "flex-start", borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, padding: 9 },
  warningText: { fontSize: 11, lineHeight: 16, flex: 1 },
  positionLabel: { fontSize: 9, letterSpacing: 1, fontWeight: "700", marginTop: 3 },
  position: { fontSize: 28, lineHeight: 32, fontWeight: "800", letterSpacing: 0.3 },
  smallText: { fontSize: 10, lineHeight: 15 },
  pendingBox: { flexDirection: "row", gap: 8, padding: 9, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, alignItems: "flex-start" },
  errorText: { fontSize: 11, lineHeight: 16, marginTop: 4 },
  panel: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 12, overflow: "hidden" },
  accordionPanel: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 15, gap: 13 },
  accordionToggle: { minHeight: 40, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  accordionHeadingCopy: { flex: 1, gap: 3 },
  accordionTitle: { fontSize: 12, fontWeight: "800", letterSpacing: 0.65 },
  accordionCaption: { fontSize: 11, lineHeight: 16, marginTop: 3 },
  accordionContent: { gap: 2 },
  accordionRuleIcon: { width: 22, alignItems: "flex-start" },
  sectionHeading: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 10 },
  sectionTitle: { fontSize: 17, fontWeight: "700", letterSpacing: 0.1, marginTop: 2 },
  rangeRow: { flexDirection: "row", gap: 5, marginBottom: 7 },
  rangeButton: { flex: 1, minHeight: 31, borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
  rangeText: { fontSize: 9, fontWeight: "700", letterSpacing: 0.45 },
  chartNotice: { fontSize: 10, marginBottom: 5, fontWeight: "600" },
  chartEmpty: { minHeight: 180, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, alignItems: "center", justifyContent: "center", padding: 20, gap: 7 },
  skeletonLine: { height: 7, width: "78%", borderRadius: 4, marginVertical: 3 },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 6, rowGap: 6, marginTop: 7 },
  seriesToggle: { minHeight: 30, flexDirection: "row", alignItems: "center", gap: 5, borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 4 },
  seriesSwatch: { width: 8, height: 8, borderRadius: 4 },
  seriesToggleText: { fontSize: 9, fontWeight: "600" },
  inspector: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, marginTop: 9, padding: 10 },
  inspectorHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  dataGrid: { flexDirection: "row", flexWrap: "wrap", rowGap: 10, marginTop: 4 },
  metric: { width: "50%", paddingRight: 7 },
  metricLabel: { fontSize: 8, fontWeight: "700", letterSpacing: 0.55, textTransform: "uppercase" },
  metricValue: { fontSize: 11, lineHeight: 15, fontWeight: "600", marginTop: 2, fontVariant: ["tabular-nums"] },
  savedSignalLink: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderLeftWidth: 2, paddingVertical: 7, paddingLeft: 8, marginTop: 7 },
  signalCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 9, padding: 10, marginBottom: 8 },
  signalTop: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 },
  signalMark: { borderWidth: 1, borderRadius: 5, minWidth: 42, alignItems: "center", paddingVertical: 4, paddingHorizontal: 5 },
  signalMarkText: { fontSize: 9, fontWeight: "800", letterSpacing: 0.4 },
  signalTitle: { fontSize: 12, fontWeight: "700" },
  signalDate: { fontSize: 9, fontWeight: "600", maxWidth: 82, textAlign: "right" },
  ruleNote: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 8, paddingTop: 8, fontSize: 10, lineHeight: 15 },
  emptyLedger: { alignItems: "center", justifyContent: "center", padding: 14, gap: 6 },
  tradeRow: { borderTopWidth: StyleSheet.hairlineWidth, flexDirection: "row", gap: 8, alignItems: "center", paddingVertical: 9 },
  tradeType: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 3 },
  tradeTypeText: { fontSize: 8, fontWeight: "800" },
  tradePrice: { fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] },
  toggleRow: { flexDirection: "row", alignItems: "center", paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth },
  toggleTitle: { fontSize: 11, fontWeight: "700", lineHeight: 15 },
  switchTrack: { width: 42, height: 25, borderRadius: 14, borderWidth: 1, padding: 3, justifyContent: "center" },
  switchKnob: { width: 17, height: 17, borderRadius: 9 },
  healthIssue: { flexDirection: "row", gap: 8, alignItems: "flex-start", borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, marginTop: 10, padding: 9 },
  deliveryRow: { flexDirection: "row", gap: 8, alignItems: "flex-start", borderTopWidth: StyleSheet.hairlineWidth, marginTop: 8, paddingTop: 8 },
  rules: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, padding: 12, gap: 8 },
  ruleText: { fontSize: 10, lineHeight: 15 },
});
