import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import type { AfterburnerBacktestTrade } from "@workspace/api-client-react";
import type { ChartPoint, PositionedSignal } from "@/lib/afterburnerChartModel";
import { fmt2, fmtDate, fmtDateTime, type ChartPalette, type LedgerSignal } from "./types";

const dirColor = (s: LedgerSignal, c: ChartPalette) => (s.type === "BUY" ? c.buyColor : c.sellColor);

export function CrosshairPanel({ point, savedSignals, position, colors, onOpenSignal, onClose }: {
  point: ChartPoint; savedSignals: LedgerSignal[]; position: "SPXL" | "VOO" | null; colors: ChartPalette;
  onOpenSignal: (s: LedgerSignal) => void; onClose: () => void;
}) {
  const diff = point.closePrice - point.sma100;
  const rel = diff > 0 ? "Above SMA100" : diff < 0 ? "Below SMA100" : "Equal to SMA100";
  return (
    <View testID="afterburner-chart-crosshair-panel" style={[s.panel, { borderColor: colors.border, backgroundColor: colors.muted }]}>
      <View style={s.head}>
        <Text style={[s.title, { color: colors.foreground }]}>{fmtDate(point.sessionDate)}</Text>
        <Pressable testID="afterburner-chart-crosshair-close" accessibilityRole="button" accessibilityLabel="Clear selection" onPress={onClose} hitSlop={8}>
          <Feather name="x" size={14} color={colors.mutedForeground} />
        </Pressable>
      </View>
      <View style={s.grid}>
        <Cell label="Close" value={fmt2(point.closePrice)} colors={colors} />
        <Cell label="SMA100" value={fmt2(point.sma100)} colors={colors} valueColor={colors.gold} />
        <Cell label="Relation" value={rel} colors={colors} />
        <Cell label="Resulting position" value={position ? `100% ${position}` : "Before saved ledger"} colors={colors} />
      </View>
      {savedSignals.length > 0 ? savedSignals.map(sig => (
        <Pressable key={sig.signalId} testID={`afterburner-chart-crosshair-signal-${sig.signalId}`} accessibilityRole="button"
          accessibilityLabel={`Open saved ${sig.type} signal confirmed ${sig.confirmationSession}`} onPress={() => onOpenSignal(sig)}
          style={[s.sigRow, { borderColor: dirColor(sig, colors) }]}>
          <Text style={[s.sigText, { color: dirColor(sig, colors) }]}>Saved {sig.type} confirmed</Text>
          <Feather name="chevron-right" size={13} color={colors.mutedForeground} />
        </Pressable>
      )) : <Text style={[s.note, { color: colors.mutedForeground }]}>No saved signal on this session.</Text>}
    </View>
  );
}

export function SignalDetailPanel({ signal, colors, onClose }: { signal: LedgerSignal; colors: ChartPalette; onClose: () => void }) {
  const c = dirColor(signal, colors);
  return (
    <View testID="afterburner-chart-signal-detail" style={[s.panel, { borderColor: c, backgroundColor: colors.muted }]}>
      <View style={s.head}>
        <Text style={[s.title, { color: c }]}>Saved {signal.type} · {fmtDate(signal.confirmationSession)}</Text>
        <Pressable testID="afterburner-chart-signal-detail-close" accessibilityRole="button" accessibilityLabel="Close signal detail" onPress={onClose} hitSlop={8}>
          <Feather name="x" size={14} color={colors.mutedForeground} />
        </Pressable>
      </View>
      <View style={s.grid}>
        <Cell label="First qualifying" value={fmtDate(signal.firstQualifyingSession)} colors={colors} />
        <Cell label="Confirmed" value={fmtDate(signal.confirmationSession)} colors={colors} />
        <Cell label="Saved close" value={fmt2(signal.closePrice)} colors={colors} />
        <Cell label="Saved SMA100" value={fmt2(signal.sma100)} colors={colors} valueColor={colors.gold} />
        <Cell label="Next trading date" value={fmtDate(signal.executionSession)} colors={colors} />
        <Cell label="Core open" value={fmtDateTime(signal.executionAt)} colors={colors} />
        <Cell label="Previous position" value={`100% ${signal.previousPosition}`} colors={colors} />
        <Cell label="New recommendation" value={`100% ${signal.newPosition}`} colors={colors} />
      </View>
    </View>
  );
}

export function TradeDetailPanel({ trade, colors, onClose }: {
  trade: AfterburnerBacktestTrade;
  colors: ChartPalette;
  onClose: () => void;
}) {
  const outcomeColor = trade.outcome === "WIN" ? colors.buyColor
    : trade.outcome === "LOSS" ? colors.sellColor : colors.mutedForeground;
  const outcomeTitle = trade.outcome === "UNRESOLVED" && trade.tradeNumber == null
    ? "UNRESOLVED SIGNAL"
    : trade.outcome;
  return (
    <View testID="afterburner-chart-trade-detail" style={[s.panel, { borderColor: outcomeColor, backgroundColor: colors.muted }]}>
      <View style={s.head}>
        <View style={s.tradeTitleRow}>
          <Text style={[s.title, { color: colors.foreground }]}>
            {trade.tradeNumber == null ? "Unpaired signal" : `Trade #${trade.tradeNumber}`}
          </Text>
          <Text testID="afterburner-chart-trade-outcome" style={[s.outcome, { color: outcomeColor }]}>
            {outcomeTitle}
          </Text>
        </View>
        <Pressable testID="afterburner-chart-trade-detail-close" accessibilityRole="button"
          accessibilityLabel="Close trade details" onPress={onClose} hitSlop={8}>
          <Feather name="x" size={14} color={colors.mutedForeground} />
        </Pressable>
      </View>
      <View style={s.grid}>
        <Cell label="BUY SPXL · OPEN" value={`${fmtDate(trade.entryDate ?? undefined)} · ${fmt2(trade.entryPrice ?? undefined)}`} colors={colors} />
        <Cell label="SELL SPXL · OPEN" value={`${fmtDate(trade.exitDate ?? undefined)} · ${fmt2(trade.exitPrice ?? undefined)}`} colors={colors} />
        <Cell label="HOLDING" value={trade.holdingSessions == null ? "--" : `${trade.holdingSessions} sessions`} colors={colors} />
        <Cell label="RETURN" value={formatSignedPercent(trade.returnPercent)} colors={colors} valueColor={outcomeColor} />
        <Cell label="MODELED P/L" value={formatSignedMoney(trade.profitLoss)} colors={colors} valueColor={outcomeColor} />
        <Cell label="COSTS" value={trade.transactionCost === 0 ? "$0.00 · excluded" : fmt2(trade.transactionCost)} colors={colors} />
      </View>
      <Text style={[s.note, { color: colors.mutedForeground }]}>
        {trade.buySignalId == null
          ? "This SELL has no matching BUY in the saved signal history, so it is not scored."
          : trade.outcome === "OPEN"
            ? "No matching SELL is recorded yet. This position is not scored as a win or loss."
            : "Modeled from next-session SPXL opens; this is not a recorded fill."}
      </Text>
    </View>
  );
}

export function ClusterPanel({ members, colors, onSelect, onClose }: {
  members: PositionedSignal<LedgerSignal>[]; colors: ChartPalette; onSelect: (s: LedgerSignal) => void; onClose: () => void;
}) {
  return (
    <View testID="afterburner-chart-cluster-panel" style={[s.panel, { borderColor: colors.border, backgroundColor: colors.muted }]}>
      <View style={s.head}>
        <Text style={[s.title, { color: colors.foreground }]}>{members.length} grouped saved signals</Text>
        <Pressable testID="afterburner-chart-cluster-close" accessibilityRole="button" accessibilityLabel="Close grouped signals" onPress={onClose} hitSlop={8}>
          <Feather name="x" size={14} color={colors.mutedForeground} />
        </Pressable>
      </View>
      <Text style={[s.note, { color: colors.mutedForeground, marginBottom: 4 }]}>Zoom in to separate these marks on the plot.</Text>
      {members.map(({ signal }) => <SignalRow key={signal.signalId} signal={signal} colors={colors} onPress={() => onSelect(signal)} />)}
    </View>
  );
}

export function SignalRow({ signal, colors, onPress, testPrefix = "afterburner-chart-signal" }: { signal: LedgerSignal; colors: ChartPalette; onPress: () => void; testPrefix?: string }) {
  const c = dirColor(signal, colors);
  return (
    <Pressable testID={`${testPrefix}-${signal.signalId}`} accessibilityRole="button"
      accessibilityLabel={`${signal.type} signal confirmed ${signal.confirmationSession}, close ${fmt2(signal.closePrice)}`}
      onPress={onPress} style={[s.ledgerRow, { borderBottomColor: colors.border }]}>
      <View style={[s.tri, signal.type === "BUY" ? { borderBottomColor: c, borderBottomWidth: 7 } : { borderTopColor: c, borderTopWidth: 7 }]} />
      <Text style={[s.ledgerType, { color: c }]}>{signal.type}</Text>
      <Text style={[s.ledgerDate, { color: colors.foreground }]} numberOfLines={1}>{fmtDate(signal.confirmationSession)}</Text>
      <Text style={[s.ledgerVal, { color: colors.mutedForeground }]} numberOfLines={1}>{fmt2(signal.closePrice)}</Text>
      <Feather name="chevron-right" size={13} color={colors.mutedForeground} />
    </Pressable>
  );
}

function Cell({ label, value, colors, valueColor }: { label: string; value: string; colors: ChartPalette; valueColor?: string }) {
  return (
    <View style={s.cell}>
      <Text style={[s.label, { color: colors.mutedForeground }]}>{label}</Text>
      <Text style={[s.value, { color: valueColor ?? colors.foreground }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  panel: { marginTop: 8, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, padding: 10 },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6, gap: 8 },
  tradeTitleRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontFamily: "Inter_600SemiBold", fontSize: 13, flexShrink: 1 },
  outcome: { fontFamily: "Inter_700Bold", fontSize: 10, letterSpacing: 0.4 },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 6 },
  cell: { width: "50%", paddingRight: 6 },
  label: { fontFamily: "Inter_500Medium", fontSize: 10, letterSpacing: 0.3, textTransform: "uppercase" },
  value: { fontFamily: "Inter_600SemiBold", fontSize: 12, marginTop: 1, fontVariant: ["tabular-nums"] },
  note: { fontFamily: "Inter_400Regular", fontSize: 11, marginTop: 4 },
  sigRow: { marginTop: 8, flexDirection: "row", justifyContent: "space-between", alignItems: "center", borderLeftWidth: 2, paddingLeft: 8, paddingVertical: 4 },
  sigText: { fontFamily: "Inter_600SemiBold", fontSize: 12 },
  ledgerRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  ledgerType: { fontFamily: "Inter_700Bold", fontSize: 11, width: 32 },
  ledgerDate: { fontFamily: "Inter_500Medium", fontSize: 12, flex: 1 },
  ledgerVal: { fontFamily: "Inter_500Medium", fontSize: 12, fontVariant: ["tabular-nums"] },
  tri: { width: 0, height: 0, borderLeftWidth: 4.5, borderRightWidth: 4.5, borderLeftColor: "transparent", borderRightColor: "transparent" },
});

function formatSignedPercent(value: number | null) {
  if (value == null || !Number.isFinite(value)) return "--";
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function formatSignedMoney(value: number | null) {
  if (value == null || !Number.isFinite(value)) return "--";
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}$${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
