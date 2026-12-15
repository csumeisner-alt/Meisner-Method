import React, {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  PanResponder,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
} from "react-native";
import Svg, { Circle, Line, Path, Rect, Text as SvgText } from "react-native-svg";
import type {
  AfterburnerBacktest,
  AfterburnerBacktestTrade,
  AfterburnerDailyChartPoint,
  AfterburnerSignalHistoryEntry,
} from "@workspace/api-client-react";
import type { ColorScheme } from "@/constants/colors";
import {
  CHART_EXECUTION_PANE_GAP,
  CHART_EXECUTION_PANE_HEIGHT,
  CHART_MAIN_PLOT_HEIGHT,
  CHART_PADDING,
  CHART_TOTAL_HEIGHT,
  DEFAULT_CHART_VISIBILITY,
  buildChartGeometry,
  buildTradeMarkerGeometry,
  filterChartSignals,
  nearestPointIndex,
  orderedChartPoints,
  panChartWindow,
  rangeWindow,
  rangeWindowPreservingAnchor,
  savedPositionAt,
  sessionTime,
  signalsOnDate,
  tradeAllSignalsVisible,
  tradeHasVisibleSignal,
  zoomChartWindow,
  type ChartMarkerFilter,
  type ChartRange,
  type ChartVisibility,
  type ChartWindow,
  type MarkerCluster,
  type TradeMarkerDetails,
} from "@/lib/afterburnerChartModel";
import { ChartMarkerFilters, ChartRangeBar, ChartSeriesToggles } from "@/components/afterburner-chart/ChartControls";
import {
  ClusterPanel,
  CrosshairPanel,
  TradeDetailPanel,
} from "@/components/afterburner-chart/ChartInspector";
import { TradePerformanceSummary } from "@/components/afterburner-chart/TradePerformanceSummary";
import { fmtDate, type ChartStatus, type LedgerSignal } from "@/components/afterburner-chart/types";

const MAIN_SECTION_HEIGHT = CHART_PADDING.top + CHART_MAIN_PLOT_HEIGHT + CHART_PADDING.bottom;
const EXECUTION_PANE_TOP = CHART_PADDING.top + CHART_MAIN_PLOT_HEIGHT + CHART_EXECUTION_PANE_GAP;
const HIT_RADIUS = 19;
const TRI = 6;
const DAY = 86_400_000;
const EMPTY_BACKTEST: AfterburnerBacktest = {
  status: "unavailable",
  startingCapital: 100_000,
  sourceLabel: "Validated historical daily opens",
  costLabel: "Transaction costs excluded",
  latestPriceSession: null,
  summary: null,
  trades: [],
  signalMarkers: [],
};

interface Props {
  width: number;
  points: readonly AfterburnerDailyChartPoint[];
  signals: readonly AfterburnerSignalHistoryEntry[];
  backtest: AfterburnerBacktest;
  colors: ColorScheme;
  status?: ChartStatus;
  onSelectTrade?: (trade: AfterburnerBacktestTrade) => void;
}

export interface AfterburnerStrategyChartHandle {
  focusTrade: (trade: AfterburnerBacktestTrade) => void;
}

type Selection =
  | { kind: "point"; index: number }
  | { kind: "trade"; trade: AfterburnerBacktestTrade }
  | { kind: "cluster"; cluster: MarkerCluster<LedgerSignal> }
  | null;

type NativeTouch = {
  pageX?: number;
  pageY?: number;
  locationX?: number;
  locationY?: number;
};

export const AfterburnerStrategyChart = forwardRef<AfterburnerStrategyChartHandle, Props>(
  function AfterburnerStrategyChart(
    { width, points = [], signals = [], backtest = EMPTY_BACKTEST, colors, status = "available", onSelectTrade },
    forwardedRef,
  ) {
    const ordered = useMemo(
      () => orderedChartPoints(Array.isArray(points) ? points.filter((point) => point != null) : []),
      [points],
    );
    const ledger = (Array.isArray(signals) ? signals.filter((signal) => signal != null) : []) as readonly LedgerSignal[];
    const backtestTrades = Array.isArray(backtest?.trades) ? backtest.trades : [];
    const backtestSignalMarkers = Array.isArray(backtest?.signalMarkers) ? backtest.signalMarkers : [];
    const [range, setRange] = useState<ChartRange>("1Y");
    const [zoomWindow, setZoomWindow] = useState<ChartWindow | null>(null);
    const [visibility, setVisibility] = useState<ChartVisibility>(DEFAULT_CHART_VISIBILITY);
    const [filter, setFilter] = useState<ChartMarkerFilter>("all");
    const [selection, setSelection] = useState<Selection>(null);
    const markerDetails = useMemo(
      () => new Map<number, TradeMarkerDetails>(backtestSignalMarkers.map((marker) => [marker.signalId, marker])),
      [backtestSignalMarkers],
    );
    const domain = useMemo(() => rangeWindow(ordered, "ALL"), [ordered]);
    const baseWindow = useMemo(() => rangeWindow(ordered, range), [ordered, range]);
    const window = zoomWindow ?? baseWindow;
    const mainHeight = MAIN_SECTION_HEIGHT;
    const mainGeo = useMemo(
      () => window ? buildChartGeometry(ordered, ledger, window, width, mainHeight, visibility) : null,
      [ordered, ledger, window, width, mainHeight, visibility],
    );
    const availableDates = useMemo(() => new Set(ordered.map((point) => point.sessionDate)), [ordered]);
    const tradeGeo = useMemo(
      () => window
        ? buildTradeMarkerGeometry(
          ledger,
          markerDetails,
          availableDates,
          window,
          width,
          CHART_EXECUTION_PANE_HEIGHT,
          EXECUTION_PANE_TOP,
          filter,
        )
        : null,
      [ledger, markerDetails, availableDates, window, width, filter],
    );
    const visibleSignalIds = useMemo(
      () => new Set(filterChartSignals(ledger, markerDetails, filter).map((signal) => signal.signalId)),
      [ledger, markerDetails, filter],
    );
    const confirmationMarkers = useMemo(
      () => mainGeo?.markers.filter((marker) => visibleSignalIds.has(marker.signal.signalId)) ?? [],
      [mainGeo, visibleSignalIds],
    );
    const geoRef = useRef(mainGeo);
    geoRef.current = mainGeo;
    const tradeGeoRef = useRef(tradeGeo);
    tradeGeoRef.current = tradeGeo;
    const currentWindowRef = useRef(window);
    currentWindowRef.current = window;
    const domainRef = useRef(domain);
    domainRef.current = domain;
    const origin = useRef({ x: 0, y: 0 });
    const start = useRef({ x: 0, y: 0 });
    const gestureStartWindow = useRef<ChartWindow | null>(null);
    const gestureClaimed = useRef(false);
    const gestureUsed = useRef(false);
    const lastTapAt = useRef(0);
    const pinchStart = useRef<{ distance: number; anchor: number; window: ChartWindow } | null>(null);
    const viewRef = useRef<View>(null);

    const measure = useCallback(() => {
      viewRef.current?.measure?.((_x, _y, _w, _h, px, py) => {
        if (Number.isFinite(px)) origin.current = { x: px, y: py };
      });
    }, []);

    const localXY = useCallback((event: GestureResponderEvent) => {
      const target = event.currentTarget as unknown as {
        getBoundingClientRect?: () => { left: number; top: number };
      };
      if (target?.getBoundingClientRect) {
        const bounds = target.getBoundingClientRect();
        const native = event.nativeEvent as typeof event.nativeEvent & { clientX?: number; clientY?: number };
        const viewport = (globalThis as typeof globalThis & {
          window?: { scrollX: number; scrollY: number };
        }).window;
        const scrollX = viewport?.scrollX ?? 0;
        const scrollY = viewport?.scrollY ?? 0;
        return {
          x: (Number.isFinite(native.clientX) ? native.clientX! : native.pageX - scrollX) - bounds.left,
          y: (Number.isFinite(native.clientY) ? native.clientY! : native.pageY - scrollY) - bounds.top,
        };
      }
      const native = event.nativeEvent;
      return {
        x: typeof native.locationX === "number" && Number.isFinite(native.locationX)
          ? native.locationX : native.pageX - origin.current.x,
        y: typeof native.locationY === "number" && Number.isFinite(native.locationY)
          ? native.locationY : native.pageY - origin.current.y,
      };
    }, []);

    const findTrade = useCallback((signalId: number) => {
      const trade = backtestTrades.find((row) => row.buySignalId === signalId || row.sellSignalId === signalId);
      if (trade) return trade;
      const signal = signals.find((row) => row.signalId === signalId);
      return {
        tradeNumber: null,
        outcome: "UNRESOLVED" as const,
        buySignalId: signal?.type === "BUY" ? signal.signalId : null,
        sellSignalId: signal?.type === "SELL" ? signal.signalId : null,
        entryDate: signal?.type === "BUY" ? signal.executionSession : null,
        entryPrice: markerDetails.get(signalId)?.executionPrice ?? null,
        exitDate: signal?.type === "SELL" ? signal.executionSession : null,
        exitPrice: markerDetails.get(signalId)?.executionPrice ?? null,
        holdingSessions: null,
        returnPercent: null,
        profitLoss: null,
        transactionCost: 0,
      };
    }, [backtestTrades, signals, markerDetails]);

    const hitCluster = useCallback((x: number, y: number) => {
      const geometry = tradeGeoRef.current;
      if (!geometry) return null;
      let best: MarkerCluster<LedgerSignal> | null = null;
      let bestDistance = HIT_RADIUS;
      for (const cluster of geometry.clusters) {
        for (const marker of cluster.members) {
          const distance = Math.hypot(marker.x - x, marker.y - y);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = cluster as MarkerCluster<LedgerSignal>;
          }
        }
      }
      return best;
    }, []);

    const inspectAt = useCallback((x: number) => {
      const geometry = geoRef.current;
      if (!geometry || !geometry.visiblePoints.length) return;
      const index = nearestPointIndex(geometry.visiblePoints, geometry.timeForX(x));
      if (index >= 0) setSelection({ kind: "point", index });
    }, []);

    const handleTapAt = useCallback((x: number, y: number) => {
      const cluster = hitCluster(x, y);
      if (cluster) {
        if (cluster.members.length > 1) setSelection({ kind: "cluster", cluster });
        else setSelection({ kind: "trade", trade: findTrade(cluster.members[0]!.signal.signalId) });
        return;
      }
      const geometry = geoRef.current;
      const pointTop = CHART_PADDING.top;
      const pointBottom = pointTop + CHART_MAIN_PLOT_HEIGHT;
      if (y >= pointTop && y <= pointBottom) inspectAt(x);
    }, [findTrade, hitCluster, inspectAt]);

    const handleUserTap = useCallback((x: number, y: number) => {
      const now = Date.now();
      if (now - lastTapAt.current < 320) {
        setZoomWindow(null);
        setSelection(null);
        lastTapAt.current = 0;
        return;
      }
      lastTapAt.current = now;
      handleTapAt(x, y);
    }, [handleTapAt]);

    const handleRange = useCallback((nextRange: ChartRange) => {
      const currentSelectionDate = selection?.kind === "point" && mainGeo
        ? mainGeo.visiblePoints[selection.index]?.sessionDate
        : selection?.kind === "trade"
          ? selection.trade.entryDate ?? selection.trade.exitDate
          : null;
      const anchor = currentSelectionDate ? sessionTime(currentSelectionDate) : NaN;
      const anchored = rangeWindowPreservingAnchor(ordered, nextRange, anchor, window);
      const defaultWindow = rangeWindow(ordered, nextRange);
      setRange(nextRange);
      setZoomWindow(anchored && defaultWindow
        && (anchored.start !== defaultWindow.start || anchored.end !== defaultWindow.end)
        ? anchored : null);
    }, [selection, mainGeo, ordered, window]);

    const anchorTime = useCallback(() => {
      if (!window) return NaN;
      if (selection?.kind === "point" && mainGeo) {
        return sessionTime(mainGeo.visiblePoints[selection.index]?.sessionDate ?? "");
      }
      if (selection?.kind === "trade") {
        const date = selection.trade.entryDate ?? selection.trade.exitDate;
        if (date) return sessionTime(date);
      }
      return (window.start + window.end) / 2;
    }, [window, selection, mainGeo]);

    const onZoom = useCallback((factor: number) => {
      const current = currentWindowRef.current;
      const all = domainRef.current;
      if (!current || !all) return;
      const anchor = anchorTime();
      const next = zoomChartWindow(current, factor, Number.isFinite(anchor) ? anchor : (current.start + current.end) / 2, all);
      setZoomWindow(next.start <= all.start && next.end >= all.end ? null : next);
    }, [anchorTime]);

    const focusTrade = useCallback((trade: AfterburnerBacktestTrade) => {
      if (!domain) return;
      const dates = [trade.entryDate, trade.exitDate].filter((value): value is string => value != null)
        .map(sessionTime).filter(Number.isFinite);
      if (!dates.length) return;
      const left = Math.max(domain.start, Math.min(...dates) - 25 * DAY);
      const right = Math.min(domain.end, Math.max(...dates) + 25 * DAY);
      const span = Math.max(right - left, Math.min(60 * DAY, domain.end - domain.start));
      const startTime = Math.max(domain.start, Math.min(domain.end - span, (left + right - span) / 2));
      if (!tradeAllSignalsVisible([trade.buySignalId, trade.sellSignalId], visibleSignalIds)) {
        setFilter("all");
      }
      setRange("ALL");
      setZoomWindow({ start: startTime, end: startTime + span });
      setSelection({ kind: "trade", trade });
      onSelectTrade?.(trade);
    }, [domain, onSelectTrade, visibleSignalIds]);
    useImperativeHandle(forwardedRef, () => ({ focusTrade }), [focusTrade]);

    const touchList = (event: GestureResponderEvent) => (
      (event.nativeEvent as typeof event.nativeEvent & { touches?: NativeTouch[] }).touches ?? []
    );
    const touchXY = (touch: NativeTouch) => ({
      x: Number.isFinite(touch.locationX) ? touch.locationX! : (touch.pageX ?? 0) - origin.current.x,
      y: Number.isFinite(touch.locationY) ? touch.locationY! : (touch.pageY ?? 0) - origin.current.y,
    });
    const touchDistance = (touches: NativeTouch[]) => {
      if (touches.length < 2) return 0;
      const a = touchXY(touches[0]!);
      const b = touchXY(touches[1]!);
      return Math.hypot(b.x - a.x, b.y - a.y);
    };
    const touchMidpointX = (touches: NativeTouch[]) => {
      if (touches.length < 2) return 0;
      return (touchXY(touches[0]!).x + touchXY(touches[1]!).x) / 2;
    };

    const pan = useMemo(() => PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (event, gesture) => (
        touchList(event).length >= 2
        || (Math.abs(gesture.dx) > 6 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.2)
      ),
      onPanResponderTerminationRequest: () => true,
      onShouldBlockNativeResponder: () => false,
      onPanResponderGrant: (event) => {
        start.current = localXY(event);
        gestureStartWindow.current = currentWindowRef.current;
        gestureClaimed.current = true;
        gestureUsed.current = false;
        pinchStart.current = null;
        measure();
      },
      onPanResponderMove: (event, gesture) => {
        const touches = touchList(event);
        const startWindow = gestureStartWindow.current;
        const all = domainRef.current;
        if (!startWindow || !all) return;
        if (touches.length >= 2) {
          const distance = touchDistance(touches);
          if (distance <= 1) return;
          if (!pinchStart.current) {
            const x = touchMidpointX(touches);
            const plot = tradeGeoRef.current?.plotWidth ?? width - CHART_PADDING.left - CHART_PADDING.right;
            const ratio = Math.max(0, Math.min(1, (x - CHART_PADDING.left) / Math.max(1, plot)));
            pinchStart.current = {
              distance,
              anchor: startWindow.start + ratio * (startWindow.end - startWindow.start),
              window: startWindow,
            };
          } else {
            const initial = pinchStart.current;
            const next = zoomChartWindow(initial.window, initial.distance / distance, initial.anchor, all);
            setZoomWindow(next.start <= all.start && next.end >= all.end ? null : next);
          }
          gestureUsed.current = true;
          return;
        }
        if (pinchStart.current) {
          gestureUsed.current = true;
          return;
        }
        if (Math.abs(gesture.dx) > 4 && Math.abs(gesture.dx) >= Math.abs(gesture.dy)) {
          const plot = tradeGeoRef.current?.plotWidth ?? width - CHART_PADDING.left - CHART_PADDING.right;
          setZoomWindow(panChartWindow(startWindow, gesture.dx, plot, all));
          gestureUsed.current = true;
        }
      },
      onPanResponderRelease: (_event, gesture) => {
        const p = start.current;
        const moved = gestureUsed.current || Math.abs(gesture.dx) > 6 || Math.abs(gesture.dy) > 6;
        if (!moved) handleUserTap(p.x, p.y);
        gestureClaimed.current = false;
        if (!moved) gestureUsed.current = false;
        pinchStart.current = null;
        gestureStartWindow.current = null;
      },
      onPanResponderTerminate: () => {
        gestureClaimed.current = false;
        pinchStart.current = null;
        gestureStartWindow.current = null;
      },
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [localXY, measure, handleUserTap, width]);

    const chartHeight = CHART_TOTAL_HEIGHT;
    const mainGeoSafe = mainGeo;
    const unavailable = status === "unavailable" || ordered.length < 2 || !mainGeoSafe;
    const selectedPoint = selection?.kind === "point"
      ? mainGeoSafe?.visiblePoints[selection.index] : undefined;
    const selectedTradeIds = selection?.kind === "trade"
      ? new Set([selection.trade.buySignalId, selection.trade.sellSignalId].filter((id): id is number => id != null))
      : new Set<number>();
    const selectedTradeVisible = selection?.kind !== "trade"
      || tradeHasVisibleSignal(
        [selection.trade.buySignalId, selection.trade.sellSignalId],
        visibleSignalIds,
      );

    const staticLayer = useMemo(() => {
      if (!mainGeoSafe || !window) return null;
      const { minPrice, maxPrice, plotWidth, xForTime } = mainGeoSafe;
      const left = CHART_PADDING.left;
      const right = left + plotWidth;
      const top = CHART_PADDING.top;
      const bottom = top + CHART_MAIN_PLOT_HEIGHT;
      const grid = [0, 0.25, 0.5, 0.75, 1].map((fraction) => ({
        y: top + CHART_MAIN_PLOT_HEIGHT * fraction,
        price: maxPrice - (maxPrice - minPrice) * fraction,
      }));
      const tickTimes = [window.start, (window.start + window.end) / 2, window.end];
      const priceLabel = (value: number) => `$${value.toLocaleString("en-US", { maximumFractionDigits: value < 100 ? 2 : 0 })}`;
      const executionGeo = tradeGeo;
      const executionGrid = executionGeo && executionGeo.markers.length
        ? [0, 0.5, 1].map((fraction) => ({
          y: EXECUTION_PANE_TOP + 6 + executionGeo.plotHeight * fraction,
          price: executionGeo.maxPrice - (executionGeo.maxPrice - executionGeo.minPrice) * fraction,
        }))
        : [];
      return (
        <>
          <Rect x={left} y={top} width={plotWidth} height={CHART_MAIN_PLOT_HEIGHT}
            fill={colors.background} fillOpacity={0.5} />
          <SvgText x={left} y={12} fontSize={9} fontWeight="600" fill={colors.mutedForeground}>VOO · DAILY CLOSE</SvgText>
          {grid.map(({ y, price }) => (
            <React.Fragment key={`voo-grid-${y}`}>
              <Line x1={left} y1={y} x2={right} y2={y} stroke={colors.border} strokeOpacity={0.32} strokeWidth={StyleSheet.hairlineWidth || 0.5} />
              <SvgText x={right + 5} y={y + 3} fontSize={9} fill={colors.mutedForeground} textAnchor="start">{priceLabel(price)}</SvgText>
            </React.Fragment>
          ))}
          {visibility.sma && <Path d={mainGeoSafe.smaPath} stroke={colors.gold} strokeWidth={1.5} fill="none" strokeLinejoin="round" />}
          {visibility.close && <Path d={mainGeoSafe.closePath} stroke={colors.foreground} strokeWidth={1.9} fill="none" strokeLinejoin="round" />}
          {confirmationMarkers.map(({ signal, x, y }) => {
            const color = signal.type === "BUY" ? colors.buyColor : colors.sellColor;
            const active = selectedTradeIds.has(signal.signalId);
            return (
              <React.Fragment key={`confirmation-signal-${signal.signalId}`}>
                {active && (
                  <Circle cx={x} cy={y} r={7} fill={color} fillOpacity={0.22}
                    stroke={colors.foreground} strokeOpacity={0.75} strokeWidth={1.3} />
                )}
                <Circle
                  testID={`afterburner1-confirmation-signal-${signal.signalId}`}
                  accessibilityLabel={`Saved ${signal.type} signal confirmed ${signal.confirmationSession}`}
                  cx={x} cy={y} r={3.5} fill={color} stroke={colors.background} strokeWidth={1.2} />
              </React.Fragment>
            );
          })}
          <Rect x={left} y={EXECUTION_PANE_TOP} width={plotWidth} height={CHART_EXECUTION_PANE_HEIGHT}
            rx={5} fill={colors.muted} fillOpacity={0.28} />
          <SvgText x={left} y={EXECUTION_PANE_TOP - 6} fontSize={9} fontWeight="600" fill={colors.mutedForeground}>
            SPXL · EXECUTION OPENS
          </SvgText>
          {executionGrid.map(({ y, price }) => (
            <React.Fragment key={`spxl-grid-${y}`}>
              <Line x1={left} y1={y} x2={right} y2={y} stroke={colors.border} strokeOpacity={0.25} strokeWidth={StyleSheet.hairlineWidth || 0.5} />
              <SvgText x={right + 5} y={y + 3} fontSize={8} fill={colors.mutedForeground} textAnchor="start">{priceLabel(price)}</SvgText>
            </React.Fragment>
          ))}
          {tickTimes.map((time, index) => (
            <SvgText key={`date-${time}`} x={xForTime(time)} y={CHART_TOTAL_HEIGHT - 7} fontSize={9}
              fill={colors.mutedForeground} textAnchor={index === 0 ? "start" : index === 2 ? "end" : "middle"}>
              {fmtDate(new Date(time).toISOString().slice(0, 10), true)}
            </SvgText>
          ))}
        </>
      );
    }, [mainGeoSafe, tradeGeo, window, colors, visibility, confirmationMarkers, selectedTradeIds]);

    const markerLayer = useMemo(() => {
      if (!tradeGeo) return null;
      return (
        <>
          {tradeGeo.clusters.map((cluster) => {
            const { signal, x, y } = cluster.representative;
            const detail = markerDetails.get(signal.signalId);
            if (!detail) return null;
            const outcome = markerDetails.get(signal.signalId)?.outcome ?? "UNRESOLVED";
            const color = outcome === "WIN" ? colors.buyColor
              : outcome === "LOSS" ? colors.sellColor : colors.mutedForeground;
            const isBuy = signal.type === "BUY";
            const path = isBuy
              ? `M${x},${y} L${x - TRI},${y + TRI * 1.55} L${x + TRI},${y + TRI * 1.55} Z`
              : `M${x},${y} L${x - TRI},${y - TRI * 1.55} L${x + TRI},${y - TRI * 1.55} Z`;
            const active = cluster.members.some((member) => selectedTradeIds.has(member.signal.signalId));
            return (
              <React.Fragment key={`execution-marker-${signal.signalId}`}>
                {(cluster.members.length > 1 || active) && (
                  <Circle cx={x} cy={y} r={active ? 10 : 8} fill={color} fillOpacity={active ? 0.22 : 0.12}
                    stroke={active ? colors.foreground : color} strokeOpacity={0.7} strokeWidth={active ? 1.5 : 0.7} />
                )}
                <Path d={path} fill={color} stroke={colors.background} strokeWidth={1} />
                {cluster.members.length > 1 && (
                  <SvgText x={x + 8} y={y - 7} fontSize={8} fontWeight="700" fill={color}>
                    {cluster.members.length}
                  </SvgText>
                )}
              </React.Fragment>
            );
          })}
        </>
      );
      // Keep the marker color function derived from the latest ledger payload.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tradeGeo, markerDetails, selectedTradeIds, colors]);

    const span = window ? window.end - window.start : 0;
    const canZoomIn = span > 7 * DAY + 1;
    const canZoomOut = !!domain && !!window && (window.start > domain.start || window.end < domain.end);
    if (status === "checking") {
      return (
        <View testID="afterburner1-chart-checking" accessibilityLabel="Checking VOO chart data"
          style={[styles.empty, { borderColor: colors.border, height: chartHeight }]}>
          <Text style={[styles.emptyTitle, { color: colors.primary }]}>Checking latest VOO data</Text>
          <Text style={[styles.emptyBody, { color: colors.mutedForeground }]}>The chart updates from completed sessions. No prices are estimated.</Text>
        </View>
      );
    }
    if (unavailable) {
      return (
        <View testID="afterburner1-chart-unavailable" accessibilityLabel="VOO chart unavailable"
          style={[styles.empty, { borderColor: colors.border, height: chartHeight }]}>
          <Text style={[styles.emptyTitle, { color: colors.foreground }]}>Chart data unavailable</Text>
          <Text style={[styles.emptyBody, { color: colors.mutedForeground }]}>
            {status === "unavailable" ? "Market data is unavailable right now." : "Not enough completed VOO sessions to draw a chart."} No prices are estimated.
          </Text>
        </View>
      );
    }

    const selectedX = selectedPoint ? mainGeoSafe!.xForTime(sessionTime(selectedPoint.sessionDate)) : null;
    const filteredSignalCount = Math.max(0, tradeGeo!.inRangeSignals.length - tradeGeo!.visibleSignals.length);

    return (
      <View testID="afterburner1-voo-chart" accessibilityLabel="VOO and SMA100 with SPXL next-open trade markers">
        <TradePerformanceSummary backtest={backtest} colors={colors} />
        <ChartRangeBar
          range={range}
          zoomed={zoomWindow != null}
          canZoomIn={canZoomIn}
          canZoomOut={canZoomOut}
          visibility={visibility}
          colors={colors}
          onRange={handleRange}
          onZoom={onZoom}
          onFullHistory={() => { setRange("ALL"); setZoomWindow(null); }}
          onResetZoom={() => setZoomWindow(null)}
          onToggle={() => {}}
        />
        {status === "stale" && (
          <Text testID="afterburner-chart-stale" style={[styles.stale, { color: colors.gold, borderColor: colors.goldMuted }]}>
            Stale data · last completed session {fmtDate(ordered.at(-1)!.sessionDate)}
          </Text>
        )}
        <ChartMarkerFilters selected={filter} colors={colors} onChange={(next) => { setFilter(next); setSelection(null); }} />
        <View
          ref={viewRef}
          onLayout={measure}
          {...pan.panHandlers}
          onTouchStart={(event) => {
            if (touchList(event).length <= 1) {
              start.current = localXY(event);
              gestureClaimed.current = false;
              gestureUsed.current = false;
            }
          }}
          onTouchEnd={(event) => {
            if (gestureClaimed.current || gestureUsed.current) return;
            const point = localXY(event);
            if (Math.hypot(point.x - start.current.x, point.y - start.current.y) <= 8) {
              handleUserTap(point.x, point.y);
            }
          }}
          testID="afterburner-chart-plot"
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={`Swipe horizontally or pinch to navigate ${fmtDate(ordered[0]?.sessionDate)} to ${fmtDate(ordered.at(-1)?.sessionDate)}. Double tap to reset zoom.`}
          style={styles.plotTouch}
        >
          <Svg width={width} height={chartHeight}>
            {staticLayer}
            {selectedX != null && selectedPoint && (
              <>
                <Line x1={selectedX} y1={CHART_PADDING.top} x2={selectedX} y2={EXECUTION_PANE_TOP + CHART_EXECUTION_PANE_HEIGHT}
                  stroke={colors.mutedForeground} strokeOpacity={0.62} strokeWidth={0.8} strokeDasharray="3,3" />
                {visibility.close && <Circle cx={selectedX} cy={mainGeoSafe!.yForPrice(selectedPoint.closePrice)} r={3} fill={colors.foreground} stroke={colors.background} strokeWidth={1} />}
                {visibility.sma && <Circle cx={selectedX} cy={mainGeoSafe!.yForPrice(selectedPoint.sma100)} r={2.6} fill={colors.gold} stroke={colors.background} strokeWidth={1} />}
              </>
            )}
            {markerLayer}
            {backtest?.status !== "available" && (
              <SvgText x={CHART_PADDING.left + 4} y={EXECUTION_PANE_TOP + CHART_EXECUTION_PANE_HEIGHT / 2}
                fontSize={9} fill={colors.mutedForeground}>Execution prices unavailable · signals unscored</SvgText>
            )}
          </Svg>
        </View>
        <View style={styles.legendRow} accessibilityLabel="Chart series legend">
          <Text testID="afterburner-chart-marker-summary" style={[styles.markerCount, { color: colors.mutedForeground }]}>
            {confirmationMarkers.length} signal dots · {tradeGeo!.markers.length} execution arrows
            {filter !== "all" ? ` · ${filter[0]!.toUpperCase()}${filter.slice(1)} filter · ${filteredSignalCount} hidden` : ""}
          </Text>
        </View>
        <ChartSeriesToggles visibility={visibility} colors={colors}
          onToggle={(key) => { setVisibility((current) => ({ ...current, [key]: !current[key] })); setSelection(null); }} />
        {selectedPoint && (
          <CrosshairPanel
            point={selectedPoint}
            savedSignals={signalsOnDate(ledger, selectedPoint.sessionDate)}
            position={savedPositionAt(ledger, selectedPoint.sessionDate)}
            colors={colors}
            onOpenSignal={(signal) => setSelection({ kind: "trade", trade: findTrade(signal.signalId) })}
            onClose={() => setSelection(null)}
          />
        )}
        {selection?.kind === "trade" && selectedTradeVisible && (
          <TradeDetailPanel trade={selection.trade} colors={colors} onClose={() => setSelection(null)} />
        )}
        {selection?.kind === "cluster" && (
          <ClusterPanel
            members={selection.cluster.members}
            colors={colors}
            onSelect={(signal) => setSelection({ kind: "trade", trade: findTrade(signal.signalId) })}
            onClose={() => setSelection(null)}
          />
        )}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  plotTouch: { width: "100%", alignSelf: "stretch" },
  empty: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, alignItems: "center", justifyContent: "center", padding: 20, gap: 6 },
  emptyTitle: { fontFamily: "Inter_600SemiBold", fontSize: 14 },
  emptyBody: { fontFamily: "Inter_400Regular", fontSize: 12, textAlign: "center" },
  stale: { fontFamily: "Inter_500Medium", fontSize: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4, marginBottom: 6, alignSelf: "flex-start" },
  legendRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10, paddingTop: 5 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  legendLine: { width: 12, height: 2, borderRadius: 1 },
  legendText: { fontFamily: "Inter_500Medium", fontSize: 9 },
  markerCount: { marginLeft: "auto", fontFamily: "Inter_400Regular", fontSize: 8 },
});
