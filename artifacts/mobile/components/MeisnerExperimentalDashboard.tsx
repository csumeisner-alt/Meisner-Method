import React from 'react';
import { View, Text, StyleSheet, Switch } from 'react-native';
import { Feather, Ionicons } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';

const DASH = '—';

export default function MeisnerExperimentalDashboard() {
  const colors = useColors();
  const palette = {
    bg: colors.background,
    card: colors.card,
    border: colors.border,
    text: colors.foreground,
    muted: colors.mutedForeground,
    buy: colors.buyColor,
    sell: colors.sellColor,
    blue: colors.vaultBlue,
    soft: colors.secondary,
    gold: colors.gold,
  };

  const performance = [
    ['Directional accuracy', DASH],
    ['Magnitude error', DASH],
    ['Directional bias', DASH],
    ['Calibration', DASH],
  ];
  const statistics = [
    ['Total predictions', DASH],
    ['Correct predictions', DASH],
    ['Incorrect predictions', DASH],
  ];

  const SectionTitle = ({ icon, title, right }: { icon: React.ComponentProps<typeof Feather>['name']; title: string; right?: string }) => (
    <View style={styles.sectionHeading}>
      <View style={styles.sectionTitleGroup}>
        <Feather name={icon} size={15} color={palette.blue} />
        <Text style={[styles.sectionTitle, { color: palette.text }]}>{title}</Text>
      </View>
      {right ? <Text style={[styles.smallLabel, { color: palette.muted }]}>{right}</Text> : null}
    </View>
  );

  const EmptyState = ({ label }: { label: string }) => (
    <View style={[styles.emptyState, { borderColor: palette.border, backgroundColor: palette.bg }]}>
      <Feather name="link-2" size={17} color={palette.muted} />
      <Text style={[styles.emptyTitle, { color: palette.text }]}>{label}</Text>
      <Text style={[styles.emptyCopy, { color: palette.muted }]}>No predictions or market data have been connected yet.</Text>
    </View>
  );

  return (
    <View style={styles.container} testID="meisner-experimental-dashboard">
      <View style={[styles.header, { borderColor: palette.border, backgroundColor: palette.card }]} testID="meisner-header">
        <View style={styles.headerTop}>
          <View style={[styles.brandMark, { backgroundColor: palette.blue + '18', borderColor: palette.blue + '55' }]}>
            <Ionicons name="flask-outline" size={21} color={palette.blue} />
          </View>
          <View style={styles.headerCopy}>
            <Text style={[styles.eyebrow, { color: palette.blue }]}>MEISNER EXPERIMENTAL</Text>
            <Text style={[styles.subtitle, { color: palette.muted }]}>GPT-6 Astra AI · VOO next-trading-day model</Text>
          </View>
        </View>
        <View style={[styles.statusRow, { borderColor: palette.border, backgroundColor: palette.bg }]}>
          <View style={[styles.statusDot, { backgroundColor: palette.gold }]} />
          <Text style={[styles.statusText, { color: palette.gold }]}>MODEL SHELL · NOT CONNECTED</Text>
        </View>
        <View style={[styles.demoBanner, { backgroundColor: palette.gold + '12', borderColor: palette.gold + '55' }]}>
          <Feather name="alert-triangle" size={13} color={palette.gold} />
          <Text style={[styles.demoText, { color: palette.gold }]}>DEMO SHELL / NO LIVE DATA</Text>
        </View>
      </View>

      <View style={[styles.predictionCard, { backgroundColor: palette.card, borderColor: palette.blue }]} testID="meisner-next-session-prediction">
        <SectionTitle icon="target" title="NEXT-SESSION PREDICTION" right="NEXT TRADING DAY" />
        <View style={styles.predictionMain}>
          <View style={styles.directionBlock}>
            <Text style={[styles.directionPlaceholder, { color: palette.muted }]}>UP / DOWN</Text>
            <Text style={[styles.mutedCaption, { color: palette.muted }]}>Awaiting first prediction</Text>
          </View>
          <View style={[styles.predictionDivider, { backgroundColor: palette.border }]} />
          <View style={styles.changeBlock}>
            <Text style={[styles.changePlaceholder, { color: palette.muted }]}>{DASH}</Text>
            <Text style={[styles.mutedCaption, { color: palette.muted }]}>Predicted change</Text>
          </View>
        </View>
        <View style={[styles.dateGrid, { borderTopColor: palette.border }]}>
          <View style={styles.dateItem}>
            <Text style={[styles.dateLabel, { color: palette.muted }]}>PREDICTION GENERATED</Text>
            <Text style={[styles.dateValue, { color: palette.text }]}>{DASH}</Text>
          </View>
          <View style={styles.dateItem}>
            <Text style={[styles.dateLabel, { color: palette.muted }]}>TARGET TRADING SESSION</Text>
            <Text style={[styles.dateValue, { color: palette.text }]}>{DASH}</Text>
          </View>
        </View>
        <Text style={[styles.probabilityHeading, { color: palette.muted }]}>PROBABILITY OUTLOOK</Text>
        <View style={[styles.probabilityRow, { borderTopColor: palette.border }]}>
          <Probability label="UP probability" tone={palette.buy} />
          <Probability label="DOWN probability" tone={palette.sell} />
        </View>
        <Text style={[styles.noEstimate, { color: palette.muted }]}>No forecast has been generated in this demo shell.</Text>
      </View>

      <View style={[styles.marketCard, { backgroundColor: palette.card, borderColor: palette.border }]} testID="meisner-market-snapshot">
        <SectionTitle icon="activity" title="VOO MARKET SNAPSHOT" right="UNAVAILABLE" />
        <View style={styles.marketGrid}>
          <MarketValue label="VOO live price" value={DASH} icon="trending-up" colors={palette} />
          <MarketValue label="Previous close" value={DASH} icon="minus" colors={palette} />
          <MarketValue label="Next session" value={DASH} icon="calendar" colors={palette} />
        </View>
        <Text style={[styles.marketNote, { color: palette.muted }]}>Market data feed has not been connected.</Text>
      </View>

      <View style={[styles.panel, { backgroundColor: palette.card, borderColor: palette.border }]} testID="meisner-prediction-history">
        <SectionTitle icon="clock" title="PREDICTION HISTORY" right="NO RECORDS" />
        <Text style={[styles.historyFields, { color: palette.muted }]}>
          Date · Direction · Predicted change · Actual change · Result
        </Text>
        <EmptyState label="History is empty" />
      </View>

      <View style={[styles.panel, { backgroundColor: palette.card, borderColor: palette.border }]} testID="meisner-model-performance">
        <SectionTitle icon="bar-chart-2" title="MODEL PERFORMANCE" right="NOT MEASURED" />
        <View style={styles.metricGrid}>
          {performance.map(([label, value]) => <Metric key={label} label={label} value={value} colors={palette} />)}
        </View>
        <Text style={[styles.panelNote, { color: palette.muted }]}>Performance metrics require connected predictions and verified outcomes.</Text>
      </View>

      <View style={[styles.panel, { backgroundColor: palette.card, borderColor: palette.border }]} testID="meisner-model-statistics">
        <SectionTitle icon="database" title="MODEL STATISTICS" right="ALL TIME" />
        {statistics.map(([label, value], index) => (
          <View key={label} style={[styles.statRow, index < statistics.length - 1 && { borderBottomColor: palette.border, borderBottomWidth: StyleSheet.hairlineWidth }]}>
            <Text style={[styles.statLabel, { color: palette.muted }]}>{label}</Text>
            <Text style={[styles.statValue, { color: palette.text }]}>{value}</Text>
          </View>
        ))}
      </View>

      <View style={[styles.insightPanel, { backgroundColor: palette.card, borderColor: palette.border }]} testID="meisner-model-insight">
        <View style={styles.insightHeader}>
          <Feather name="cpu" size={16} color={palette.blue} />
          <Text style={[styles.sectionTitle, { color: palette.text }]}>MODEL INSIGHT</Text>
        </View>
        <Text style={[styles.insightCopy, { color: palette.muted }]}>No model insight available. Astra is not connected and has not produced analysis.</Text>
      </View>

      <View style={[styles.notificationPanel, { backgroundColor: palette.card, borderColor: palette.border }]} testID="meisner-prediction-notifications">
        <View style={styles.notificationCopy}>
          <View style={styles.insightHeader}>
            <Feather name="bell" size={16} color={palette.muted} />
            <Text style={[styles.notificationTitle, { color: palette.text }]}>Prediction notifications</Text>
          </View>
          <Text style={[styles.notificationHint, { color: palette.muted }]}>Unavailable in this demo shell</Text>
        </View>
        <Switch
          testID="meisner-notifications-disabled"
          value={false}
          disabled
          accessibilityLabel="Prediction notifications unavailable"
          accessibilityState={{ disabled: true }}
          trackColor={{ false: palette.soft, true: palette.buy }}
          thumbColor={palette.muted}
          style={styles.switch}
        />
      </View>
      <Text style={[styles.footer, { color: palette.muted }]}>Visual preview only · no live market connection</Text>
    </View>
  );
}

function Probability({ label, tone }: { label: string; tone: string }) {
  const colors = useColors();
  return (
    <View style={styles.probability}>
      <View style={[styles.gauge, { borderColor: tone }]}>
        <Text style={[styles.gaugeValue, { color: colors.mutedForeground }]}>—</Text>
      </View>
      <View style={styles.probabilityCopy}>
        <Text style={[styles.probabilityLabel, { color: colors.mutedForeground }]}>{label}</Text>
        <Text style={[styles.probabilityMeta, { color: colors.mutedForeground }]}>Not available</Text>
      </View>
    </View>
  );
}

function MarketValue({ label, value, icon, colors }: { label: string; value: string; icon: React.ComponentProps<typeof Feather>['name']; colors: { text: string; muted: string; border: string; blue: string } }) {
  return (
    <View style={[styles.marketItem, { borderColor: colors.border }]}>
      <View style={styles.marketLabelRow}>
        <Feather name={icon} size={13} color={colors.blue} />
        <Text style={[styles.marketLabel, { color: colors.muted }]}>{label}</Text>
      </View>
      <Text style={[styles.marketValue, { color: colors.text }]}>{value}</Text>
    </View>
  );
}

function Metric({ label, value, colors }: { label: string; value: string; colors: { text: string; muted: string; border: string } }) {
  return (
    <View style={[styles.metric, { borderColor: colors.border }]}>
      <Text style={[styles.metricLabel, { color: colors.muted }]}>{label}</Text>
      <Text style={[styles.metricValue, { color: colors.text }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { width: '100%', alignSelf: 'center', maxWidth: 760, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 24, gap: 12 },
  header: { width: '100%', borderWidth: 1, borderRadius: 16, padding: 15, gap: 12 },
  headerTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  brandMark: { width: 42, height: 42, borderWidth: 1, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  headerCopy: { flex: 1, gap: 4, minWidth: 0 },
  eyebrow: { fontSize: 16, lineHeight: 21, letterSpacing: 0.7, fontFamily: 'Inter_700Bold' },
  subtitle: { fontSize: 11, lineHeight: 16, fontFamily: 'Inter_400Regular' },
  statusRow: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderRadius: 20, paddingVertical: 6, paddingHorizontal: 10 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: 9, letterSpacing: 0.8, fontFamily: 'Inter_700Bold' },
  demoBanner: { minHeight: 33, borderWidth: 1, borderRadius: 9, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10 },
  demoText: { fontSize: 10, letterSpacing: 0.9, fontFamily: 'Inter_700Bold' },
  predictionCard: { width: '100%', borderWidth: 1.5, borderRadius: 16, padding: 15, gap: 14 },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  sectionTitleGroup: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  sectionTitle: { fontSize: 11, lineHeight: 16, letterSpacing: 0.65, fontFamily: 'Inter_700Bold', flexShrink: 1 },
  smallLabel: { fontSize: 8, letterSpacing: 0.7, fontFamily: 'Inter_600SemiBold', textAlign: 'right' },
  predictionMain: { minHeight: 95, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around' },
  directionBlock: { flex: 1, alignItems: 'center', gap: 1 },
  directionPlaceholder: { fontSize: 24, lineHeight: 30, letterSpacing: -0.6, fontFamily: 'Inter_700Bold' },
  mutedCaption: { fontSize: 10, lineHeight: 14, fontFamily: 'Inter_500Medium' },
  predictionDivider: { width: StyleSheet.hairlineWidth, height: 52 },
  changeBlock: { flex: 1.2, alignItems: 'center', gap: 2 },
  changePlaceholder: { fontSize: 32, lineHeight: 39, fontFamily: 'Inter_700Bold' },
  dateGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 11 },
  dateItem: { flex: 1, minWidth: 125, gap: 4 },
  dateLabel: { fontSize: 8, lineHeight: 12, letterSpacing: 0.55, fontFamily: 'Inter_600SemiBold' },
  dateValue: { fontSize: 12, lineHeight: 17, fontFamily: 'Inter_600SemiBold' },
  probabilityHeading: { fontSize: 8, letterSpacing: 0.8, fontFamily: 'Inter_700Bold', marginBottom: -8 },
  probabilityRow: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, flexDirection: 'row', gap: 10 },
  probability: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  gauge: { width: 43, height: 43, borderWidth: 4, borderStyle: 'dashed', borderRadius: 22, alignItems: 'center', justifyContent: 'center', opacity: 0.75 },
  gaugeValue: { fontSize: 13, fontFamily: 'Inter_700Bold' },
  probabilityCopy: { flex: 1, minWidth: 0, gap: 2 },
  probabilityLabel: { fontSize: 9, lineHeight: 13, fontFamily: 'Inter_600SemiBold', flexShrink: 1 },
  probabilityMeta: { fontSize: 8, lineHeight: 12 },
  noEstimate: { fontSize: 10, lineHeight: 15, textAlign: 'center' },
  marketCard: { width: '100%', borderWidth: 1, borderRadius: 15, padding: 14, gap: 13 },
  marketGrid: { flexDirection: 'row', gap: 7 },
  marketItem: { flex: 1, minWidth: 0, borderLeftWidth: 1, paddingLeft: 8, gap: 8 },
  marketLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  marketLabel: { fontSize: 9, lineHeight: 12, fontFamily: 'Inter_500Medium', flexShrink: 1 },
  marketValue: { fontSize: 22, lineHeight: 28, fontFamily: 'Inter_700Bold' },
  marketNote: { fontSize: 10, lineHeight: 14 },
  panel: { width: '100%', borderWidth: 1, borderRadius: 15, padding: 14, gap: 13 },
  emptyState: { minHeight: 118, borderWidth: 1, borderStyle: 'dashed', borderRadius: 11, alignItems: 'center', justifyContent: 'center', gap: 7, padding: 14 },
  emptyTitle: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  emptyCopy: { fontSize: 10, lineHeight: 15, textAlign: 'center', maxWidth: 260 },
  historyFields: { fontSize: 9, lineHeight: 14 },
  metricGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metric: { flexBasis: '47%', flexGrow: 1, minWidth: 125, minHeight: 73, borderWidth: 1, borderRadius: 11, padding: 10, justifyContent: 'space-between', gap: 6 },
  metricLabel: { fontSize: 9, lineHeight: 13, fontFamily: 'Inter_500Medium' },
  metricValue: { fontSize: 19, lineHeight: 24, fontFamily: 'Inter_700Bold' },
  panelNote: { fontSize: 10, lineHeight: 15 },
  statRow: { minHeight: 35, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  statLabel: { fontSize: 11, lineHeight: 16, flex: 1 },
  statValue: { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_700Bold' },
  insightPanel: { width: '100%', borderWidth: 1, borderRadius: 15, padding: 14, gap: 10 },
  insightHeader: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  insightCopy: { fontSize: 11, lineHeight: 17 },
  notificationPanel: { width: '100%', borderWidth: 1, borderRadius: 15, padding: 14, minHeight: 76, flexDirection: 'row', alignItems: 'center', gap: 10 },
  notificationCopy: { flex: 1, gap: 5, minWidth: 0 },
  notificationTitle: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  notificationHint: { fontSize: 10, lineHeight: 14 },
  switch: { opacity: 0.55 },
  footer: { textAlign: 'center', fontSize: 9, lineHeight: 14, paddingTop: 2 },
});
