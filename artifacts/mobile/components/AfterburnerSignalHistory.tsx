import React, { useEffect, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { AfterburnerSignalHistoryEntry } from '@workspace/api-client-react';

type SignalHistoryColors = {
  background: string;
  border: string;
  buyBg: string;
  buyColor: string;
  card: string;
  foreground: string;
  mutedForeground: string;
  primary: string;
  sellBg: string;
  sellColor: string;
};

export function AfterburnerSignalHistory({
  signals,
  colors,
  formatSessionDate,
}: {
  signals: AfterburnerSignalHistoryEntry[];
  colors: SignalHistoryColors;
  formatSessionDate: (value: string | null) => string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [yearFilter, setYearFilter] = useState('all');
  const newestFirstSignals = [...signals].sort((left, right) =>
    right.confirmationSession.localeCompare(left.confirmationSession),
  );
  const availableYears = [...new Set(signals.flatMap((signal) => {
    const year = signal.confirmationSession?.slice(0, 4);
    return year && /^\d{4}$/.test(year) ? [year] : [];
  }))].sort((left, right) => right.localeCompare(left));
  const activeYearFilter = yearFilter === 'all' || availableYears.includes(yearFilter)
    ? yearFilter
    : 'all';
  useEffect(() => {
    if (activeYearFilter !== yearFilter) setYearFilter(activeYearFilter);
  }, [activeYearFilter, yearFilter]);
  const filteredSignals = activeYearFilter === 'all'
    ? newestFirstSignals
    : newestFirstSignals.filter((signal) => signal.confirmationSession?.startsWith(activeYearFilter));
  const visibleSignals = showAll ? filteredSignals : filteredSignals.slice(0, 5);

  return (
    <View testID="afterburner1-signal-history" style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Pressable
        testID="afterburner1-signal-history-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        style={styles.panelToggle}
      >
        <View style={styles.panelHeadingCopy}>
          <Text style={[styles.sectionTitle, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]}>AFTERBURNER 1 SIGNAL HISTORY</Text>
          <Text style={[styles.sectionCaption, { color: colors.mutedForeground }]}>
            {expanded
              ? `${filteredSignals.length} ${activeYearFilter === 'all' ? 'saved transitions' : `in ${activeYearFilter}`} · newest first`
              : `${signals.length} saved transitions · tap to expand`}
          </Text>
        </View>
        <Feather name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={colors.primary} />
      </Pressable>
      {expanded && (
        signals.length === 0 ? (
          <View style={styles.emptyHistory}>
            <Text style={[styles.body, { color: colors.mutedForeground }]}>No confirmed signal records are available.</Text>
          </View>
        ) : (
          <>
            <View style={styles.yearFilterSection}>
              <Text style={[styles.filterLabel, { color: colors.mutedForeground, fontFamily: 'Inter_600SemiBold' }]}>FILTER BY YEAR</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.yearFilters}
                testID="afterburner1-history-year-filters"
              >
                {['all', ...availableYears].map((year) => {
                  const selected = activeYearFilter === year;
                  return (
                    <Pressable
                      key={year}
                      testID={`afterburner1-history-year-${year}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      onPress={() => {
                        setYearFilter(year);
                        setShowAll(false);
                      }}
                      style={[
                        styles.yearChip,
                        {
                          backgroundColor: selected ? colors.primary : colors.background,
                          borderColor: selected ? colors.primary : colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.yearChipText,
                          {
                            color: selected ? colors.background : colors.foreground,
                            fontFamily: selected ? 'Inter_700Bold' : 'Inter_600SemiBold',
                          },
                        ]}
                      >
                        {year === 'all' ? 'All years' : year}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
            {filteredSignals.length === 0 ? (
              <View style={styles.emptyHistory}>
                <Text style={[styles.body, { color: colors.mutedForeground }]}>No signals are available for this year.</Text>
              </View>
            ) : (
              <>
                {visibleSignals.map((signal) => (
                  <SignalHistoryCard
                    key={signal.signalId}
                    signal={signal}
                    colors={colors}
                    formatSessionDate={formatSessionDate}
                  />
                ))}
                {filteredSignals.length > 5 && (
                  <Pressable
                    testID="afterburner1-history-toggle"
                    accessibilityRole="button"
                    onPress={() => setShowAll((value) => !value)}
                    style={[styles.historyToggle, { borderColor: colors.border }]}
                  >
                    <Text style={[styles.historyToggleText, { color: colors.primary, fontFamily: 'Inter_600SemiBold' }]}>
                      {showAll ? 'SHOW RECENT FIVE' : `SHOW ALL ${filteredSignals.length} SIGNALS`}
                    </Text>
                    <Feather name={showAll ? 'chevron-up' : 'chevron-down'} size={16} color={colors.primary} />
                  </Pressable>
                )}
              </>
            )}
            <Text style={[styles.chartCaption, { color: colors.mutedForeground }]}>
              Reconstructed audit records are historical calculations, not live notifications or executed trades.
            </Text>
          </>
        )
      )}
    </View>
  );
}

function SignalHistoryCard({
  signal,
  colors,
  formatSessionDate,
}: {
  signal: AfterburnerSignalHistoryEntry;
  colors: SignalHistoryColors;
  formatSessionDate: (value: string | null) => string;
}) {
  const accent = signal.type === 'BUY' ? colors.buyColor : colors.sellColor;
  return (
    <View
      testID={`afterburner1-signal-${signal.signalId}`}
      style={[styles.historyCard, { borderColor: colors.border, backgroundColor: colors.background }]}
    >
      <View style={styles.historyCardHeader}>
        <View style={[styles.signalPill, { backgroundColor: signal.type === 'BUY' ? colors.buyBg : colors.sellBg }]}>
          <Text style={[styles.signalPillText, { color: accent, fontFamily: 'Inter_700Bold' }]}>{signal.type}</Text>
        </View>
        <Text style={[styles.historyPosition, { color: colors.foreground, fontFamily: 'Inter_600SemiBold' }]}>
          100% {signal.previousPosition} → 100% {signal.newPosition}
        </Text>
        <Text style={[styles.historySource, { color: colors.mutedForeground }]}>
          {signal.source === 'reconstructed_audit' ? 'RECONSTRUCTED AUDIT' : 'LIVE WORKER'}
        </Text>
      </View>
      <View style={styles.historyMetrics}>
        <HistoryFact label="FIRST QUALIFYING" value={formatSessionDate(signal.firstQualifyingSession)} colors={colors} />
        <HistoryFact label="CONFIRMED" value={formatSessionDate(signal.confirmationSession)} colors={colors} />
        <HistoryFact label="VOO CLOSE / SMA100" value={`${formatPrice(signal.closePrice)} / ${formatPrice(signal.sma100)}`} colors={colors} />
        <HistoryFact label="NEXT SESSION" value={formatSessionDate(signal.executionSession)} colors={colors} />
      </View>
    </View>
  );
}

function HistoryFact({
  label,
  value,
  colors,
}: {
  label: string;
  value: string;
  colors: SignalHistoryColors;
}) {
  return (
    <View style={styles.historyFact}>
      <Text style={[styles.historyFactLabel, { color: colors.mutedForeground }]}>{label}</Text>
      <Text style={[styles.historyFactValue, { color: colors.foreground, fontFamily: 'Inter_600SemiBold' }]}>{value}</Text>
    </View>
  );
}

function formatPrice(price: number | null) {
  return price == null
    ? 'Unavailable'
    : `$${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const styles = StyleSheet.create({
  panel: { width: '100%', maxWidth: 720, borderWidth: 1, borderRadius: 17, padding: 15, gap: 14 },
  panelToggle: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  panelHeadingCopy: { flex: 1, gap: 3 },
  sectionTitle: { fontSize: 12, letterSpacing: 0.7 },
  sectionCaption: { fontSize: 11, lineHeight: 16, marginTop: 3 },
  yearFilterSection: { gap: 8 },
  filterLabel: { fontSize: 9, letterSpacing: 0.7 },
  yearFilters: { flexDirection: 'row', gap: 8, paddingRight: 2 },
  yearChip: { minHeight: 32, borderWidth: 1, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  yearChipText: { fontSize: 10, letterSpacing: 0.2 },
  emptyHistory: { minHeight: 68, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  body: { fontSize: 12, lineHeight: 18 },
  historyCard: { borderWidth: 1, borderRadius: 13, padding: 12, gap: 11 },
  historyCardHeader: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  signalPill: { minWidth: 46, minHeight: 25, borderRadius: 13, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  signalPillText: { fontSize: 10, letterSpacing: 0.4 },
  historyPosition: { flexShrink: 1, fontSize: 11 },
  historySource: { width: '100%', fontSize: 8, letterSpacing: 0.7 },
  historyMetrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  historyFact: { flexBasis: '47%', flexGrow: 1, gap: 4, minWidth: 120 },
  historyFactLabel: { fontSize: 8, letterSpacing: 0.6 },
  historyFactValue: { fontSize: 11, lineHeight: 16 },
  historyToggle: { minHeight: 40, borderTopWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingTop: 8 },
  historyToggleText: { fontSize: 10, letterSpacing: 0.5 },
  chartCaption: { fontSize: 10, lineHeight: 15 },
});
