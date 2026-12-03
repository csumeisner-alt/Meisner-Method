import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  useGetOperationFastAndFuriousDashboard,
  type OperationFastAndFuriousDashboard,
} from '@workspace/api-client-react';
import { useColors } from '@/hooks/useColors';
import { AmericanSteelBackground } from '@/components/AmericanSteelBackground';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { getInstallationId } from '@/lib/installation';

const REFRESH_INTERVAL_MS = 2 * 60_000;

function formatPrice(price: number | null) {
  return price == null
    ? 'Unavailable'
    : `$${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatCheckedAt(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Not available';
  return new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export default function OperationFastAndFuriousScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const [focused, setFocused] = useState(false);
  const [installationId, setInstallationId] = useState('');
  const { mutateAsync: fetchDashboard, reset: resetDashboardMutation } = useGetOperationFastAndFuriousDashboard({
    request: installationId
      ? { headers: { 'X-Operation-Client-Id': installationId } }
      : undefined,
  });
  const [pin, setPin] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const [quotes, setQuotes] = useState<OperationFastAndFuriousDashboard['quotes']>([]);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const refreshBusyRef = useRef(false);
  const lastRefreshAtRef = useRef(0);
  const topInset = Platform.OS === 'web' ? 67 : insets.top;
  const bottomInset = Platform.OS === 'web' ? 34 : insets.bottom;

  useEffect(() => {
    let active = true;
    void getInstallationId()
      .then((id) => { if (active) setInstallationId(id); })
      .catch(() => { if (active) setError('Could not prepare secure access on this device. Please try again.'); });
    return () => { active = false; };
  }, []);

  const refreshPrices = useCallback(async (pinValue: string): Promise<boolean> => {
    if (refreshBusyRef.current || pinValue.length !== 4 || !installationId) return false;
    refreshBusyRef.current = true;
    setRefreshing(true);
    setError('');
    try {
      const response = await fetchDashboard({ data: { pin: pinValue } });
      setQuotes(response.quotes);
      const latestObservation = response.quotes
        .map((quote) => quote.observedAt)
        .filter((value): value is string => value != null)
        .sort()
        .at(-1) ?? null;
      setCheckedAt(latestObservation);
      lastRefreshAtRef.current = Date.now();
      if (response.quotes.every((quote) => quote.currentPrice == null)) {
        setError('Live prices are temporarily unavailable. Try refreshing again.');
      }
      return true;
    } catch (requestError) {
      const status = typeof requestError === 'object' && requestError !== null && 'status' in requestError
        ? Number((requestError as { status?: unknown }).status)
        : null;
      if (!authorized && status === 401) {
        setError('That PIN did not match. Try again.');
      } else if (status === 429) {
        setError('Too many attempts. Please wait before trying again.');
      } else {
        setError('Could not load current prices. Check your connection and try again.');
      }
      if (status === 401) setAuthorized(false);
      return false;
    } finally {
      setRefreshing(false);
      refreshBusyRef.current = false;
    }
  }, [authorized, fetchDashboard, installationId]);

  const submitPin = useCallback(async () => {
    if (pin.length !== 4 || !installationId) {
      setError('Enter the four-digit PIN to continue.');
      return;
    }
    const accepted = await refreshPrices(pin);
    // A response with usable data, including one temporarily unavailable fund,
    // authorizes this in-memory view. Invalid PINs reset authorized in catch.
    if (accepted) setAuthorized(true);
  }, [installationId, pin, refreshPrices]);

  useEffect(() => {
    if (focused) return;
    setPin('');
    setAuthorized(false);
    setQuotes([]);
    setCheckedAt(null);
    setError('');
    resetDashboardMutation();
  }, [focused, resetDashboardMutation]);

  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));

  useEffect(() => {
    if (!focused || !authorized) return;
    const timer = setInterval(() => {
      void refreshPrices(pin);
    }, REFRESH_INTERVAL_MS);
    const subscription = AppState.addEventListener('change', (state) => {
      if (
        state === 'active'
        && Date.now() - lastRefreshAtRef.current >= REFRESH_INTERVAL_MS
      ) void refreshPrices(pin);
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [authorized, focused, pin, refreshPrices]);

  return (
    <AmericanSteelBackground>
      <KeyboardAwareScrollViewCompat
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          { paddingTop: topInset + 12, paddingBottom: bottomInset + 28 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.header}>
          <Pressable
            testID="operation-fast-and-furious-back"
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() => router.back()}
            style={[styles.backButton, { borderColor: colors.border, backgroundColor: colors.card }]}
          >
            <Feather name="arrow-left" size={20} color={colors.foreground} />
          </Pressable>
          <View style={styles.headerCopy}>
            <Text style={[styles.kicker, { color: colors.primary }]}>MARKET DASHBOARD</Text>
            <Text style={[styles.title, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]}>
              Operation Fast and Furious
            </Text>
          </View>
        </View>

        {!authorized ? (
          <View style={[styles.accessCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={[styles.accessIcon, { backgroundColor: colors.primary + '20' }]}>
              <Feather name="lock" size={22} color={colors.primary} />
            </View>
            <Text style={[styles.cardTitle, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]}>
              Enter access PIN
            </Text>
            <Text style={[styles.body, { color: colors.mutedForeground }]}>
              Use the four-digit PIN to open this dashboard.
            </Text>
            <TextInput
              testID="operation-fast-and-furious-pin"
              accessibilityLabel="Four-digit access PIN"
              value={pin}
              onChangeText={(value) => {
                setPin(value.replace(/\D/g, '').slice(0, 4));
                setError('');
              }}
              keyboardType="number-pad"
              secureTextEntry
              maxLength={4}
              autoFocus={Platform.OS !== 'web'}
              returnKeyType="done"
              onSubmitEditing={() => { void submitPin(); }}
              placeholder="••••"
              placeholderTextColor={colors.mutedForeground}
              style={[styles.pinInput, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.background }]}
            />
            {!installationId && !error && (
              <View style={styles.preparingRow}>
                <ActivityIndicator size="small" color={colors.primary} />
                <Text style={[styles.quoteCaption, { color: colors.mutedForeground }]}>Preparing this device…</Text>
              </View>
            )}
            {!!error && <Text testID="operation-fast-and-furious-error" style={styles.error}>{error}</Text>}
            <Pressable
              testID="operation-fast-and-furious-unlock"
              accessibilityRole="button"
              accessibilityState={{ disabled: pin.length !== 4 || refreshing || !installationId }}
              disabled={pin.length !== 4 || refreshing || !installationId}
              onPress={() => { void submitPin(); }}
              style={[
                styles.primaryButton,
                { backgroundColor: colors.primary, opacity: pin.length === 4 && !refreshing && installationId ? 1 : 0.48 },
              ]}
            >
              {refreshing
                ? <ActivityIndicator color={colors.background} />
                : <Text style={[styles.primaryButtonText, { color: colors.background, fontFamily: 'Inter_700Bold' }]}>UNLOCK DASHBOARD</Text>}
            </Pressable>
          </View>
        ) : (
          <>
            <View style={[styles.statusCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={styles.statusHeader}>
                <View style={styles.statusDot} />
                <Text style={[styles.statusLabel, { color: colors.foreground, fontFamily: 'Inter_600SemiBold' }]}>
                  CURRENT MARKET PRICES
                </Text>
              </View>
              <Text style={[styles.updatedAt, { color: colors.mutedForeground }]}>
                Checked {formatCheckedAt(checkedAt)}
              </Text>
            </View>

            <View style={styles.quoteRow}>
              {quotes.map((quote) => (
                <View
                  key={quote.symbol}
                  testID={`operation-fast-and-furious-${quote.symbol.toLowerCase()}-quote`}
                  style={[styles.quoteCard, { backgroundColor: colors.card, borderColor: colors.border }]}
                >
                  <Text style={[styles.symbol, { color: colors.primary, fontFamily: 'Inter_700Bold' }]}>
                    {quote.symbol}
                  </Text>
                  <Text style={[styles.price, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]} numberOfLines={1} adjustsFontSizeToFit>
                    {formatPrice(quote.currentPrice)}
                  </Text>
                  <Text style={[styles.quoteCaption, { color: colors.mutedForeground }]}>Current price</Text>
                </View>
              ))}
            </View>

            {!!error && <Text testID="operation-fast-and-furious-error" style={styles.error}>{error}</Text>}
            <Pressable
              testID="operation-fast-and-furious-refresh"
              accessibilityRole="button"
              accessibilityState={{ disabled: refreshing }}
              disabled={refreshing}
              onPress={() => { void refreshPrices(pin); }}
              style={[styles.primaryButton, { backgroundColor: colors.primary, marginTop: 18 }]}
            >
              {refreshing
                ? <ActivityIndicator color={colors.background} />
                : <><Feather name="refresh-cw" size={16} color={colors.background} /><Text style={[styles.primaryButtonText, { color: colors.background, fontFamily: 'Inter_700Bold' }]}>REFRESH PRICES</Text></>}
            </Pressable>
            <Text style={[styles.refreshNote, { color: colors.mutedForeground }]}>
              Prices refresh automatically every two minutes while this screen is open.
            </Text>

            <View style={[styles.noticeCard, { borderColor: colors.border, backgroundColor: colors.card }]}>
              <Feather name="info" size={17} color={colors.primary} />
              <Text style={[styles.noticeText, { color: colors.mutedForeground }]}>
                This first version displays prices only. Buy and sell signals or alerts are not active yet. Prices are informational, not financial advice.
              </Text>
            </View>
          </>
        )}
      </KeyboardAwareScrollViewCompat>
    </AmericanSteelBackground>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: 18, gap: 16 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 13, marginBottom: 10 },
  backButton: { width: 42, height: 42, borderRadius: 21, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  headerCopy: { flex: 1, gap: 3 },
  kicker: { fontSize: 10, letterSpacing: 1.4, fontFamily: 'Inter_700Bold' },
  title: { fontSize: 22, lineHeight: 28 },
  accessCard: { borderRadius: 18, borderWidth: 1, alignItems: 'center', padding: 22, gap: 12, marginTop: 22 },
  accessIcon: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
  cardTitle: { fontSize: 20 },
  body: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  pinInput: { width: '100%', minHeight: 56, borderRadius: 12, borderWidth: 1, textAlign: 'center', fontSize: 26, letterSpacing: 14, fontFamily: 'Inter_700Bold', marginTop: 4 },
  primaryButton: { minHeight: 52, borderRadius: 12, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  primaryButtonText: { fontSize: 13, letterSpacing: 0.7 },
  error: { color: '#ff717a', fontSize: 13, textAlign: 'center', lineHeight: 18 },
  statusCard: { borderWidth: 1, borderRadius: 14, padding: 15, gap: 6 },
  statusHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#45D6A0' },
  statusLabel: { fontSize: 11, letterSpacing: 0.8 },
  updatedAt: { fontSize: 12, marginLeft: 16 },
  quoteRow: { flexDirection: 'row', gap: 12 },
  quoteCard: { flex: 1, minWidth: 0, minHeight: 158, borderWidth: 1, borderRadius: 16, paddingHorizontal: 15, paddingVertical: 17, justifyContent: 'center', gap: 11 },
  symbol: { fontSize: 22, letterSpacing: 1 },
  price: { fontSize: 27, lineHeight: 34 },
  quoteCaption: { fontSize: 12 },
  preparingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  refreshNote: { textAlign: 'center', fontSize: 12, lineHeight: 18 },
  noticeCard: { flexDirection: 'row', gap: 11, borderWidth: 1, borderRadius: 14, padding: 14, marginTop: 8 },
  noticeText: { flex: 1, fontSize: 12, lineHeight: 18 },
});
