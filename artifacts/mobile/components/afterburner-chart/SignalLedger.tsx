import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import type { MarkerCluster } from "@/lib/afterburnerChartModel";
import { SignalRow } from "./ChartInspector";
import { fmtDate, type ChartPalette, type LedgerSignal } from "./types";

interface Props {
  inRange: readonly LedgerSignal[]; shownCount: number; filteredCount: number;
  unaligned: readonly LedgerSignal[]; clusters: readonly MarkerCluster<LedgerSignal>[];
  visibility: { buy: boolean; sell: boolean }; colors: ChartPalette;
  onSelectSignal: (s: LedgerSignal) => void; onSelectCluster: (c: MarkerCluster<LedgerSignal>) => void;
  open: boolean; onToggleOpen: () => void;
}

export function SignalLedger({ inRange, shownCount, filteredCount, unaligned, clusters, visibility, colors, onSelectSignal, onSelectCluster, open, onToggleOpen }: Props) {
  const [groupsOpen, setGroupsOpen] = useState(false);
  const grouped = clusters.filter(c => c.members.length > 1);
  const groupedMarks = grouped.reduce((n, c) => n + c.members.length, 0);
  const listed = inRange.filter(s => (s.type === "BUY" ? visibility.buy : visibility.sell))
    .slice().sort((a, b) => b.confirmationSession.localeCompare(a.confirmationSession) || b.signalId - a.signalId);
  const unalignedIds = new Set(unaligned.map(s => s.signalId));

  return (
    <View style={s.wrap}>
      {unaligned.length > 0 && (
        <Pressable testID="afterburner-chart-unaligned-warning" accessibilityRole="button"
          accessibilityLabel={`${unaligned.length} saved signals could not be placed on the chart. Open ledger`}
          onPress={() => { if (!open) onToggleOpen(); }} style={[s.warn, { borderColor: colors.sellColor }]}>
          <Feather name="alert-triangle" size={13} color={colors.sellColor} />
          <Text style={[s.warnText, { color: colors.foreground }]}>
            {unaligned.length} saved signal{unaligned.length > 1 ? "s" : ""} not plotted (no matching session). Listed in ledger.
          </Text>
        </Pressable>
      )}
      <View style={s.footer}>
        <Pressable testID="afterburner-chart-ledger-toggle" accessibilityRole="button" accessibilityState={{ expanded: open }}
          accessibilityLabel={`${open ? "Hide" : "Show"} signal ledger, ${inRange.length} in range`} onPress={onToggleOpen} style={s.footBtn} hitSlop={4}>
          <Feather name={open ? "chevron-up" : "chevron-down"} size={13} color={colors.mutedForeground} />
          <Text style={[s.foot, { color: colors.mutedForeground }]}>
            {inRange.length} in range · {clusters.length} marks{filteredCount ? ` · ${filteredCount} hidden` : ""}
          </Text>
        </Pressable>
        {grouped.length > 0 && (
          <Pressable testID="afterburner-chart-groups-toggle" accessibilityRole="button" accessibilityState={{ expanded: groupsOpen }}
            accessibilityLabel={`${groupedMarks} signals in ${grouped.length} overlapping groups`} onPress={() => setGroupsOpen(v => !v)} hitSlop={4}>
            <Text style={[s.foot, { color: colors.gold }]}>{groupedMarks} grouped</Text>
          </Pressable>
        )}
      </View>
      {groupsOpen && grouped.map(c => {
        const first = c.members[0]!.signal, last = c.members.at(-1)!.signal;
        return (
          <Pressable key={`${first.signalId}-${last.signalId}`} testID={`afterburner-chart-group-${c.representative.signal.signalId}`}
            accessibilityRole="button" accessibilityLabel={`Group of ${c.members.length} signals from ${first.confirmationSession} to ${last.confirmationSession}`}
            onPress={() => onSelectCluster(c)} style={[s.group, { borderBottomColor: colors.border }]}>
            <Text style={[s.groupCount, { color: colors.gold }]}>{c.members.length}</Text>
            <Text style={[s.groupText, { color: colors.foreground }]} numberOfLines={1}>{fmtDate(first.confirmationSession)} – {fmtDate(last.confirmationSession)}</Text>
            <Feather name="list" size={13} color={colors.mutedForeground} />
          </Pressable>
        );
      })}
      {open && (
        <View testID="afterburner-chart-ledger">
          {listed.length === 0
            ? <Text style={[s.empty, { color: colors.mutedForeground }]}>{inRange.length ? "All signals hidden by filters." : "No saved signals in this range."}</Text>
            : listed.map(sig => (
              <View key={sig.signalId}>
                <SignalRow signal={sig} colors={colors} onPress={() => onSelectSignal(sig)} testPrefix="afterburner-chart-ledger-signal" />
                {unalignedIds.has(sig.signalId) && <Text style={[s.unal, { color: colors.sellColor }]}>Not plotted: no matching chart session</Text>}
              </View>
            ))}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginTop: 6 },
  warn: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, padding: 8, marginBottom: 6 },
  warnText: { fontFamily: "Inter_500Medium", fontSize: 11, flex: 1 },
  footer: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  footBtn: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 },
  foot: { fontFamily: "Inter_500Medium", fontSize: 11 },
  group: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth },
  groupCount: { fontFamily: "Inter_700Bold", fontSize: 12, width: 22 },
  groupText: { fontFamily: "Inter_500Medium", fontSize: 12, flex: 1 },
  empty: { fontFamily: "Inter_400Regular", fontSize: 12, paddingVertical: 10 },
  unal: { fontFamily: "Inter_500Medium", fontSize: 10, paddingBottom: 6 },
});
