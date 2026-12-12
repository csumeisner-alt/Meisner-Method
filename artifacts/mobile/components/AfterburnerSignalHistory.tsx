import React, { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import type { AfterburnerBacktest, AfterburnerBacktestTrade, AfterburnerSignalHistoryEntry } from "@workspace/api-client-react";

type SignalHistoryColors = {
  background: string;
  border: string;
  buyColor: string;
  card: string;
  foreground: string;
  mutedForeground: string;
  primary: string;
  sellColor: string;
};

export function AfterburnerSignalHistory({
  signals,
  backtest,
  colors,
  onSelectTrade,
}: {
  signals: AfterburnerSignalHistoryEntry[];
  backtest: AfterburnerBacktest;
  colors: SignalHistoryColors;
  onSelectTrade: (trade: AfterburnerBacktestTrade) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [yearFilter, setYearFilter] = useState("all");
  const rows = useMemo(() => {
    if (backtest.status === "available") return [...backtest.trades];
    return signals.map((signal) => ({
      tradeNumber: null,
      outcome: "UNRESOLVED" as const,
      buySignalId: signal.type === "BUY" ? signal.signalId : null,
      sellSignalId: signal.type === "SELL" ? signal.signalId : null,
      entryDate: signal.type === "BUY" ? signal.executionSession : null,
      entryPrice: null,
      exitDate: signal.type === "SELL" ? signal.executionSession : null,
      exitPrice: null,
      holdingSessions: null,
      returnPercent: null,
      profitLoss: null,
      transactionCost: 0,
    }));
  }, [backtest, signals]);
  const newestFirst = useMemo(() => [...rows].sort((a, b) => {
    const left = a.exitDate ?? a.entryDate ?? "";
    const right = b.exitDate ?? b.entryDate ?? "";
    return right.localeCompare(left) || (b.tradeNumber ?? 0) - (a.tradeNumber ?? 0);
  }), [rows]);
  const years = useMemo(() => [...new Set(newestFirst.flatMap((trade) => {
    const year = (trade.exitDate ?? trade.entryDate)?.slice(0, 4);
    return year && /^\d{4}$/.test(year) ? [year] : [];
  }))].sort((a, b) => b.localeCompare(a)), [newestFirst]);
  const activeYear = yearFilter === "all" || years.includes(yearFilter) ? yearFilter : "all";
  useEffect(() => {
    if (activeYear !== yearFilter) setYearFilter(activeYear);
  }, [activeYear, yearFilter]);
  const filtered = activeYear === "all"
    ? newestFirst
    : newestFirst.filter((trade) => (trade.exitDate ?? trade.entryDate)?.startsWith(activeYear));
  const visible = showAll ? filtered : filtered.slice(0, 5);
  const completedCount = backtest.status === "available"
    ? backtest.summary?.totalCompletedTrades ?? 0
    : 0;

  return (
    <View testID="afterburner1-signal-history" style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Pressable
        testID="afterburner1-signal-history-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        style={styles.panelToggle}
      >
        <View style={styles.headingCopy}>
          <Text style={[styles.sectionTitle, { color: colors.foreground, fontFamily: "Inter_700Bold" }]}>AFTERBURNER 1 TRADE HISTORY</Text>
          <Text style={[styles.caption, { color: colors.mutedForeground }]}>
            {expanded
              ? `${completedCount} modeled round trips · ${filtered.length} rows`
              : `${completedCount} modeled round trips · tap to review`}
          </Text>
        </View>
        <Feather name={expanded ? "chevron-up" : "chevron-down"} size={18} color={colors.primary} />
      </Pressable>
      {expanded && (
        signals.length === 0 ? (
          <Text style={[styles.empty, { color: colors.mutedForeground }]}>No confirmed signal records are available.</Text>
        ) : (
          <>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.yearFilters}
              testID="afterburner1-history-year-filters"
            >
              {["all", ...years].map((year) => {
                const selected = activeYear === year;
                return (
                  <Pressable
                    key={year}
                    testID={`afterburner1-history-year-${year}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => { setYearFilter(year); setShowAll(false); }}
                    style={[styles.yearChip, {
                      backgroundColor: selected ? colors.primary : colors.background,
                      borderColor: selected ? colors.primary : colors.border,
                    }]}
                  >
                    <Text style={[styles.yearText, {
                      color: selected ? colors.background : colors.foreground,
                      fontFamily: selected ? "Inter_700Bold" : "Inter_600SemiBold",
                    }]}>
                      {year === "all" ? "All years" : year}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            {visible.map((trade, index) => (
              <TradeHistoryRow
                key={`${trade.tradeNumber ?? "unpaired"}-${trade.buySignalId ?? trade.sellSignalId ?? index}`}
                trade={trade}
                colors={colors}
                onPress={() => onSelectTrade(trade)}
              />
            ))}
            {filtered.length > 5 && (
              <Pressable testID="afterburner1-history-toggle" accessibilityRole="button"
                onPress={() => setShowAll((value) => !value)} style={[styles.more, { borderColor: colors.border }]}>
                <Text style={[styles.moreText, { color: colors.primary, fontFamily: "Inter_600SemiBold" }]}>
                  {showAll ? "SHOW RECENT FIVE" : `SHOW ALL ${filtered.length} ROWS`}
                </Text>
                <Feather name={showAll ? "chevron-up" : "chevron-down"} size={15} color={colors.primary} />
              </Pressable>
            )}
            <Text style={[styles.disclosure, { color: colors.mutedForeground }]}>
              Modeled from next-session SPXL opens. These are not actual fills; dividends and transaction costs are excluded.
            </Text>
          </>
        )
      )}
    </View>
  );
}

function TradeHistoryRow({
  trade,
  colors,
  onPress,
}: {
  trade: AfterburnerBacktestTrade;
  colors: SignalHistoryColors;
  onPress: () => void;
}) {
  const color = trade.outcome === "WIN" ? colors.buyColor
    : trade.outcome === "LOSS" ? colors.sellColor : colors.mutedForeground;
  const outcome = trade.outcome === "UNRESOLVED" && trade.tradeNumber == null
    ? "UNRESOLVED"
    : trade.outcome;
  const dates = trade.entryDate && trade.exitDate
    ? `${shortDate(trade.entryDate)} → ${shortDate(trade.exitDate)}`
    : `${shortDate(trade.entryDate ?? trade.exitDate)} · ${trade.outcome}`;
  return (
    <Pressable
      testID={`afterburner1-trade-${trade.tradeNumber ?? trade.buySignalId ?? trade.sellSignalId ?? "unknown"}`}
      accessibilityRole="button"
      accessibilityLabel={`Open ${outcome} ${trade.tradeNumber == null ? "unpaired signal" : `trade ${trade.tradeNumber}`}`}
      onPress={onPress}
      style={[styles.tradeRow, { borderBottomColor: colors.border }]}
    >
      <View style={[styles.outcomeDot, { backgroundColor: color }]} />
      <View style={styles.tradeCopy}>
        <View style={styles.tradeTitleLine}>
          <Text style={[styles.tradeTitle, { color: colors.foreground, fontFamily: "Inter_600SemiBold" }]}>
            {trade.tradeNumber == null ? "Unpaired signal" : `Trade #${trade.tradeNumber}`}
          </Text>
          <Text style={[styles.outcome, { color }]}>{outcome}</Text>
        </View>
        <Text style={[styles.tradeDates, { color: colors.mutedForeground }]} numberOfLines={1}>{dates}</Text>
      </View>
      <View style={styles.tradeResult}>
        <Text style={[styles.tradeReturn, { color }]}>{signedPercent(trade.returnPercent)}</Text>
        <Text style={[styles.tradePnl, { color: colors.mutedForeground }]}>{signedMoney(trade.profitLoss)}</Text>
      </View>
      <Feather name="chevron-right" size={14} color={colors.mutedForeground} />
    </Pressable>
  );
}

function shortDate(value: string | null) {
  if (!value) return "--";
  const date = new Date(`${value}T12:00:00.000Z`);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit", timeZone: "UTC" })
    : value;
}

function signedPercent(value: number | null) {
  if (value == null || !Number.isFinite(value)) return "--";
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function signedMoney(value: number | null) {
  if (value == null || !Number.isFinite(value)) return "--";
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}$${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const styles = StyleSheet.create({
  panel: { width: "100%", maxWidth: 720, borderWidth: 1, borderRadius: 14, padding: 11, gap: 9 },
  panelToggle: { minHeight: 40, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  headingCopy: { flex: 1, gap: 3 },
  sectionTitle: { fontSize: 11, letterSpacing: 0.7 },
  caption: { fontSize: 10, lineHeight: 14 },
  yearFilters: { flexDirection: "row", gap: 7, paddingVertical: 1, paddingRight: 2 },
  yearChip: { minHeight: 30, borderWidth: 1, borderRadius: 15, alignItems: "center", justifyContent: "center", paddingHorizontal: 11 },
  yearText: { fontSize: 10 },
  empty: { fontSize: 11, lineHeight: 16, paddingVertical: 8 },
  tradeRow: { minHeight: 52, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 7 },
  outcomeDot: { width: 7, height: 7, borderRadius: 4 },
  tradeCopy: { flex: 1, minWidth: 0, gap: 3 },
  tradeTitleLine: { flexDirection: "row", alignItems: "center", gap: 7 },
  tradeTitle: { fontSize: 11 },
  outcome: { fontFamily: "Inter_700Bold", fontSize: 8, letterSpacing: 0.4 },
  tradeDates: { fontSize: 9 },
  tradeResult: { alignItems: "flex-end", minWidth: 64, gap: 2 },
  tradeReturn: { fontFamily: "Inter_700Bold", fontSize: 11, fontVariant: ["tabular-nums"] },
  tradePnl: { fontFamily: "Inter_500Medium", fontSize: 8, fontVariant: ["tabular-nums"] },
  more: { minHeight: 36, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 6, paddingTop: 5 },
  moreText: { fontSize: 9, letterSpacing: 0.4 },
  disclosure: { fontSize: 8, lineHeight: 12 },
});
