import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { CHART_RANGES, type ChartMarkerFilter, type ChartRange, type ChartVisibility } from "@/lib/afterburnerChartModel";
import type { ChartPalette } from "./types";

interface Props {
  range: ChartRange; zoomed: boolean; canZoomIn: boolean; canZoomOut: boolean;
  visibility: ChartVisibility; colors: ChartPalette;
  onRange: (r: ChartRange) => void; onZoom: (factor: number) => void; onFullHistory: () => void;
  onResetZoom: () => void;
  onToggle: (key: keyof ChartVisibility) => void;
}

export function ChartRangeBar({ range, zoomed, canZoomIn, canZoomOut, colors, onRange, onZoom, onFullHistory, onResetZoom }: Props) {
  return (
    <View style={s.row}>
      <View style={[s.seg, { borderColor: colors.border, backgroundColor: colors.muted }]}>
        {CHART_RANGES.map(r => {
          const active = r === range;
          return (
            <Pressable key={r} testID={`afterburner-chart-range-${r}`} accessibilityRole="button"
              accessibilityLabel={r === "ALL" ? "Show full history" : `Show ${r} range`} accessibilityState={{ selected: r === range }}
              onPress={() => onRange(r)} hitSlop={4}
              style={[s.segBtn, r === range && { backgroundColor: colors.secondary, borderColor: active ? colors.gold : colors.border }]}>
              <Text style={[s.segText, { color: r === range ? colors.foreground : colors.mutedForeground }]}>{r}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={s.zoom}>
        <IconBtn id="zoom-out" label="Zoom out" icon="minus" disabled={!canZoomOut} colors={colors} onPress={() => onZoom(2)} />
        <IconBtn id="zoom-in" label="Zoom in" icon="plus" disabled={!canZoomIn} colors={colors} onPress={() => onZoom(0.5)} />
        {zoomed && (
          <Pressable testID="afterburner-chart-reset-zoom" accessibilityRole="button" accessibilityLabel="Reset zoom"
            onPress={onResetZoom} style={[s.reset, { borderColor: colors.border }]}>
            <Feather name="rotate-ccw" size={12} color={colors.foreground} />
            <Text style={[s.resetText, { color: colors.foreground }]}>Reset</Text>
          </Pressable>
        )}
        <Pressable testID="afterburner-chart-full-history" accessibilityRole="button" accessibilityLabel="Show full history"
          onPress={onFullHistory} style={[s.fullHistory, { borderColor: colors.border }]}>
          <Text style={[s.resetText, { color: colors.mutedForeground }]}>ALL</Text>
        </Pressable>
      </View>
    </View>
  );
}

function IconBtn({ id, label, icon, disabled, colors, onPress }: { id: string; label: string; icon: React.ComponentProps<typeof Feather>["name"]; disabled?: boolean; colors: ChartPalette; onPress: () => void }) {
  return (
    <Pressable testID={`afterburner-chart-${id}`} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} hitSlop={6}
      style={[s.icon, { borderColor: colors.border, opacity: disabled ? 0.35 : 1 }]}>
      <Feather name={icon} size={14} color={colors.foreground} />
    </Pressable>
  );
}

export function ChartSeriesToggles({ visibility, colors, onToggle }: Pick<Props, "visibility" | "colors" | "onToggle">) {
  const items: Array<{ key: keyof ChartVisibility; label: string; color: string; shape: "line" | "up" | "down" }> = [
    { key: "close", label: "VOO", color: colors.foreground, shape: "line" },
    { key: "sma", label: "SMA100", color: colors.gold, shape: "line" },
  ];
  return (
    <View style={s.toggles}>
      {items.map(it => {
        const on = visibility[it.key];
        return (
          <Pressable key={it.key} testID={`afterburner-chart-toggle-${it.key}`} accessibilityRole="switch"
            accessibilityLabel={`${on ? "Hide" : "Show"} ${it.label}`} accessibilityState={{ checked: on }}
            onPress={() => onToggle(it.key)} hitSlop={4} style={[s.toggle, { opacity: on ? 1 : 0.4 }]}>
            {it.shape === "line"
              ? <View style={{ width: 12, height: 2, borderRadius: 1, backgroundColor: it.color }} />
              : <View style={[s.tri, it.shape === "up" ? { borderBottomColor: it.color, borderBottomWidth: 7 } : { borderTopColor: it.color, borderTopWidth: 7 }]} />}
            <Text style={[s.toggleText, { color: on ? colors.foreground : colors.mutedForeground, textDecorationLine: on ? "none" : "line-through" }]}>{it.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const FILTERS: Array<{ key: ChartMarkerFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "winners", label: "Winners" },
  { key: "losers", label: "Losers" },
  { key: "open", label: "Open" },
  { key: "buy", label: "BUY" },
  { key: "sell", label: "SELL" },
];

export function ChartMarkerFilters({
  selected,
  colors,
  onChange,
}: {
  selected: ChartMarkerFilter;
  colors: ChartPalette;
  onChange: (filter: ChartMarkerFilter) => void;
}) {
  return (
    <View testID="afterburner-chart-marker-filters" style={s.filters}>
      {FILTERS.map(({ key, label }) => {
        const active = selected === key;
        return (
          <Pressable key={key} testID={`afterburner-chart-filter-${key}`} accessibilityRole="button"
            accessibilityState={{ selected: active }} onPress={() => onChange(key)}
            style={[s.filterChip, { borderColor: active ? colors.gold : colors.border, backgroundColor: active ? colors.secondary : "transparent" }]}>
            <Text style={[s.filterText, { color: active ? colors.foreground : colors.mutedForeground }]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 7, marginBottom: 7 },
  seg: { flexDirection: "row", borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, padding: 2, flexShrink: 1 },
  segBtn: { minWidth: 34, paddingHorizontal: 7, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: "transparent", alignItems: "center" },
  segText: { fontFamily: "Inter_600SemiBold", fontSize: 11, letterSpacing: 0.4 },
  zoom: { flexDirection: "row", gap: 5, alignItems: "center" },
  icon: { width: 32, height: 32, borderRadius: 7, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  reset: { height: 32, borderWidth: StyleSheet.hairlineWidth, borderRadius: 7, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 7 },
  fullHistory: { width: 32, height: 32, borderWidth: StyleSheet.hairlineWidth, borderRadius: 7, alignItems: "center", justifyContent: "center" },
  resetText: { fontFamily: "Inter_600SemiBold", fontSize: 9 },
  toggles: { flexDirection: "row", flexWrap: "wrap", columnGap: 14, rowGap: 6, paddingTop: 6 },
  toggle: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 3 },
  toggleText: { fontFamily: "Inter_500Medium", fontSize: 11 },
  filters: { flexDirection: "row", flexWrap: "wrap", columnGap: 5, rowGap: 5, marginBottom: 4 },
  filterChip: { minHeight: 27, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, alignItems: "center", justifyContent: "center", paddingHorizontal: 9 },
  filterText: { fontFamily: "Inter_600SemiBold", fontSize: 9 },
  tri: { width: 0, height: 0, borderLeftWidth: 4.5, borderRightWidth: 4.5, borderLeftColor: "transparent", borderRightColor: "transparent" },
});
