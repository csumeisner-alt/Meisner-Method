import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { CHART_RANGES, type ChartRange, type ChartVisibility } from "@/lib/afterburnerChartModel";
import type { ChartPalette } from "./types";

interface Props {
  range: ChartRange; zoomed: boolean; canZoomIn: boolean; canZoomOut: boolean;
  visibility: ChartVisibility; colors: ChartPalette;
  onRange: (r: ChartRange) => void; onZoom: (factor: number) => void; onFullHistory: () => void;
  onToggle: (key: keyof ChartVisibility) => void;
}

export function ChartRangeBar({ range, zoomed, canZoomIn, canZoomOut, colors, onRange, onZoom, onFullHistory }: Props) {
  return (
    <View style={s.row}>
      <View style={[s.seg, { borderColor: colors.border, backgroundColor: colors.muted }]}>
        {CHART_RANGES.map(r => {
          const active = r === range && !zoomed;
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
        {zoomed && <IconBtn id="reset" label="Reset to full history" icon="maximize-2" colors={colors} onPress={onFullHistory} />}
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
    { key: "buy", label: "BUY", color: colors.buyColor, shape: "up" },
    { key: "sell", label: "SELL", color: colors.sellColor, shape: "down" },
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

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 },
  seg: { flexDirection: "row", borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, padding: 2, flexShrink: 1 },
  segBtn: { minWidth: 36, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: "transparent", alignItems: "center" },
  segText: { fontFamily: "Inter_600SemiBold", fontSize: 11, letterSpacing: 0.4 },
  zoom: { flexDirection: "row", gap: 6 },
  icon: { width: 28, height: 28, borderRadius: 7, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  toggles: { flexDirection: "row", flexWrap: "wrap", columnGap: 14, rowGap: 6, paddingTop: 6 },
  toggle: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 3 },
  toggleText: { fontFamily: "Inter_500Medium", fontSize: 11 },
  tri: { width: 0, height: 0, borderLeftWidth: 4.5, borderRightWidth: 4.5, borderLeftColor: "transparent", borderRightColor: "transparent" },
});
