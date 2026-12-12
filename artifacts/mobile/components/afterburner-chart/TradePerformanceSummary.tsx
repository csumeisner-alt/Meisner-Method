import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { AfterburnerBacktest } from "@workspace/api-client-react";
import type { ColorScheme } from "@/constants/colors";

export function TradePerformanceSummary({
  backtest,
  colors,
}: {
  backtest: AfterburnerBacktest;
  colors: ColorScheme;
}) {
  const summary = backtest.status === "available" ? backtest.summary : null;
  const metrics = [
    { label: "CLOSED", value: summary ? String(summary.totalCompletedTrades) : "--" },
    { label: "WINS", value: summary ? String(summary.winningTrades) : "--", color: colors.buyColor },
    { label: "LOSSES", value: summary ? String(summary.losingTrades) : "--", color: colors.sellColor },
    { label: "WIN RATE", value: percent(summary?.winRatePercent ?? null) },
    { label: "AVG WIN", value: percent(summary?.averageWinningReturnPercent ?? null), color: colors.buyColor },
    { label: "AVG LOSS", value: percent(summary?.averageLosingReturnPercent ?? null), color: colors.sellColor },
    { label: "REALIZED", value: percent(summary?.totalRealizedReturnPercent ?? null) },
  ];

  return (
    <View testID="afterburner1-backtest-summary" style={[styles.wrap, { borderColor: colors.border, backgroundColor: colors.background }]}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={[styles.title, { color: colors.foreground }]}>TRADE PERFORMANCE</Text>
          <Text style={[styles.mode, { color: colors.gold }]}>MODELED</Text>
        </View>
        <Text style={[styles.disclosure, { color: colors.mutedForeground }]}>
          $100,000 normalized start · next-session opens · dividends and costs excluded
        </Text>
      </View>
      {summary ? (
        <>
          <View style={styles.grid}>
            {metrics.map((metric) => (
              <View key={metric.label} style={styles.metric}>
                <Text style={[styles.label, { color: colors.mutedForeground }]}>{metric.label}</Text>
                <Text style={[styles.value, { color: metric.color ?? colors.foreground }]} numberOfLines={1} adjustsFontSizeToFit>
                  {metric.value}
                </Text>
              </View>
            ))}
          </View>
          <View style={[styles.profitRow, { borderTopColor: colors.border }]}>
            <Text style={[styles.profitLabel, { color: colors.mutedForeground }]}>
              Realized P/L on $100,000
            </Text>
            <Text
              testID="afterburner1-realized-profit-loss"
              style={[styles.profitValue, { color: summary.totalRealizedProfitLoss >= 0 ? colors.buyColor : colors.sellColor }]}
            >
              {money(summary.totalRealizedProfitLoss)}
            </Text>
          </View>
          {summary.currentOpenPosition && (
            <Text testID="afterburner1-open-position" style={[styles.openPosition, { color: colors.mutedForeground }]}>
              OPEN {summary.currentOpenPosition.position} · {percent(summary.currentOpenPosition.unrealizedReturnPercent)} unrealized since {summary.currentOpenPosition.openedAt}
            </Text>
          )}
        </>
      ) : (
        <Text testID="afterburner1-backtest-unavailable" style={[styles.unavailable, { color: colors.mutedForeground }]}>
          Historical open prices are unavailable. Outcomes remain unresolved; no fills or returns are estimated.
        </Text>
      )}
      <Text style={[styles.source, { color: colors.mutedForeground }]}>
        {backtest.sourceLabel} · {backtest.costLabel}
      </Text>
    </View>
  );
}

function percent(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "--";
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function money(value: number) {
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}$${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const styles = StyleSheet.create({
  wrap: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 11, padding: 10, marginBottom: 8, gap: 7 },
  header: { gap: 3 },
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontFamily: "Inter_700Bold", fontSize: 11, letterSpacing: 0.6 },
  mode: { fontFamily: "Inter_700Bold", fontSize: 9, letterSpacing: 0.8 },
  disclosure: { fontFamily: "Inter_400Regular", fontSize: 9, lineHeight: 13 },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 8 },
  metric: { width: "25%", minWidth: 70, gap: 2 },
  label: { fontFamily: "Inter_500Medium", fontSize: 8, letterSpacing: 0.6 },
  value: { fontFamily: "Inter_700Bold", fontSize: 13, fontVariant: ["tabular-nums"] },
  profitRow: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 7, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  profitLabel: { fontFamily: "Inter_500Medium", fontSize: 9 },
  profitValue: { fontFamily: "Inter_700Bold", fontSize: 12, fontVariant: ["tabular-nums"] },
  openPosition: { fontFamily: "Inter_500Medium", fontSize: 9, lineHeight: 13 },
  unavailable: { fontFamily: "Inter_400Regular", fontSize: 10, lineHeight: 15, paddingVertical: 2 },
  source: { fontFamily: "Inter_400Regular", fontSize: 8, lineHeight: 12 },
});
