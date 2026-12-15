import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as Crypto from 'expo-crypto';
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  getOperationFastAndFuriousDashboard,
  getMoon1StrategyDashboard,
  updateMoon1NotificationPreferences,
  useInitializeAfterburnerV5ManualPosition,
  type Moon1Dashboard,
  type AfterburnerNotificationDeliveryStatusItem,
  type AfterburnerNotificationDeliveryStatusResponse,
  type AfterburnerDailyChartPoint,
  type AfterburnerSignalHistoryEntry,
  type AfterburnerStrategyStatus,
  type AfterburnerBacktest,
  type OperationFastAndFuriousDashboard,
} from '@workspace/api-client-react';
import { useColors } from '@/hooks/useColors';
import { AmericanSteelBackground } from '@/components/AmericanSteelBackground';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { getInstallationId } from '@/lib/installation';
import { AfterburnerStrategyChart, type AfterburnerStrategyChartHandle } from '@/components/AfterburnerStrategyChart';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { useApi } from '@/hooks/useApi';

import { AfterburnerSignalHistory } from '@/components/AfterburnerSignalHistory';
import { Moon1StrategyDashboard } from '@/components/Moon1StrategyDashboard';

const REFRESH_INTERVAL_MS = 2 * 60_000;
const CHECKING_REFRESH_INTERVAL_MS = 15_000;
const timingNow = () => globalThis.performance?.now?.() ?? Date.now();

type UnlockTimingContext = {
  requestId: string;
  tappedAt: number;
  validationMs: number;
};

type PendingUnlockUiTiming = UnlockTimingContext & {
  requestStartedAt: number;
  networkApiMs: number;
};

type StrategyId = 'afterburner1' | 'moon1';

const EMPTY_AFTERBURNER_BACKTEST: AfterburnerBacktest = {
  status: 'unavailable',
  startingCapital: 100_000,
  sourceLabel: 'Validated historical daily opens',
  costLabel: 'Transaction costs excluded',
  latestPriceSession: null,
  summary: null,
  trades: [],
  signalMarkers: [],
};

const STRATEGIES: { id: StrategyId; label: string; subtitle: string }[] = [
  { id: 'afterburner1', label: 'AFTERBURNER 1', subtitle: 'V5 · VOO 100-day trend strategy' },
  { id: 'moon1', label: 'MOON 1', subtitle: 'VOO trend + SPXL recovery strategy' },
];

function formatPrice(price: number | null) {
  return price == null
    ? 'Unavailable'
    : `$${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatCheckedAt(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Not available';
  return new Date(value).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatSessionDate(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'Unavailable';
  const date = new Date(`${value}T12:00:00.000Z`);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
    : 'Unavailable';
}

function formatExecutionTime(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : 'next trading session open';
}

function formatDeliveryAt(value: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Time unavailable';
  return new Date(value).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function OperationFastAndFuriousScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const window = useWindowDimensions();
  const { apiFetch } = useApi();
  const {
    status: pushPermissionStatus,
    registrationError: pushRegistrationError,
    requestPermissionAndGetToken,
    openNotificationSettings,
  } = usePushNotifications();
  const [focused, setFocused] = useState(false);
  const [installationId, setInstallationId] = useState('');
  const [selectedStrategy, setSelectedStrategy] = useState<StrategyId>('afterburner1');
  const { mutateAsync: initializeStrategy } = useInitializeAfterburnerV5ManualPosition({
    request: installationId
      ? { headers: { 'X-Operation-Client-Id': installationId } }
      : undefined,
  });
  const [pin, setPin] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const [quotes, setQuotes] = useState<OperationFastAndFuriousDashboard['quotes']>([]);
  const [strategy, setStrategy] = useState<AfterburnerStrategyStatus | null>(null);
  const [chartStatus, setChartStatus] = useState<OperationFastAndFuriousDashboard['chartStatus']>('unavailable');
  const [chartPoints, setChartPoints] = useState<AfterburnerDailyChartPoint[]>([]);
  const [signalHistory, setSignalHistory] = useState<AfterburnerSignalHistoryEntry[]>([]);
  const [backtest, setBacktest] = useState<AfterburnerBacktest>(EMPTY_AFTERBURNER_BACKTEST);
  const chartRef = useRef<AfterburnerStrategyChartHandle>(null);
  const [moon1Dashboard, setMoon1Dashboard] = useState<Moon1Dashboard | null>(null);
  const [moon1Loading, setMoon1Loading] = useState(false);
  const [moon1Error, setMoon1Error] = useState('');
  const [moon1NotificationSaving, setMoon1NotificationSaving] = useState(false);
  const [moon1NotificationError, setMoon1NotificationError] = useState('');
  const [notificationPreferences, setNotificationPreferences] = useState({
    signalsEnabled: false,
    healthEnabled: false,
  });
  const [notificationPreferencesStatus, setNotificationPreferencesStatus] = useState<'available' | 'unavailable'>('unavailable');
  const [notificationSaving, setNotificationSaving] = useState(false);
  const [notificationError, setNotificationError] = useState('');
  const [deliveryStatusItems, setDeliveryStatusItems] = useState<AfterburnerNotificationDeliveryStatusItem[]>([]);
  const [deliveryStatusState, setDeliveryStatusState] = useState<'idle' | 'loading' | 'available' | 'unavailable'>('idle');
  const [deliveryStatusHasMore, setDeliveryStatusHasMore] = useState(false);
  const deliveryStatusBusyRef = useRef(false);
  const moon1RefreshBusyRef = useRef(false);
  const notificationMutationVersionRef = useRef(0);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [unlockUiRequestId, setUnlockUiRequestId] = useState<string | null>(null);
  const pendingUnlockUiTimingRef = useRef<PendingUnlockUiTiming | null>(null);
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

  const refreshDeliveryStatus = useCallback(async (pinValue: string) => {
    if (deliveryStatusBusyRef.current || pinValue.length !== 4 || !installationId) return;
    deliveryStatusBusyRef.current = true;
    setDeliveryStatusState('loading');
    try {
      const response = await apiFetch<AfterburnerNotificationDeliveryStatusResponse>(
        '/api/operation-fast-and-furious/notification-delivery-status',
        {
          method: 'POST',
          headers: { 'X-Operation-Client-Id': installationId },
          body: JSON.stringify({ pin: pinValue }),
        },
      );
      setDeliveryStatusItems(response.items);
      setDeliveryStatusHasMore(response.hasMore);
      setDeliveryStatusState('available');
    } catch {
      setDeliveryStatusItems([]);
      setDeliveryStatusHasMore(false);
      setDeliveryStatusState('unavailable');
    } finally {
      deliveryStatusBusyRef.current = false;
    }
  }, [apiFetch, installationId]);

  const refreshPrices = useCallback(async (
    pinValue: string,
    unlockTiming?: UnlockTimingContext,
  ): Promise<boolean> => {
    if (refreshBusyRef.current || pinValue.length !== 4 || !installationId) return false;
    refreshBusyRef.current = true;
    setRefreshing(true);
    setError('');
    const notificationVersion = notificationMutationVersionRef.current;
    const requestStartedAt = timingNow();
    try {
      if (unlockTiming) {
        console.info('[afterburner-unlock-timing]', {
          requestId: unlockTiming.requestId,
          stage: 'request_start',
          clientValidationMs: unlockTiming.validationMs,
          elapsedSinceTapMs: requestStartedAt - unlockTiming.tappedAt,
        });
      }
      const response = await getOperationFastAndFuriousDashboard(
        { pin: pinValue },
        {
          headers: {
            'X-Operation-Client-Id': installationId,
            ...(unlockTiming ? { 'X-Afterburner-Request-Id': unlockTiming.requestId } : {}),
          },
        },
      );
      // The installed app and API can briefly be on different release versions.
      // Keep an older/partial dashboard payload from reaching array-based views.
      const quotes = Array.isArray(response?.quotes) ? response.quotes : [];
      const chartPoints = Array.isArray(response?.chartPoints) ? response.chartPoints : [];
      const signalHistory = Array.isArray(response?.signalHistory) ? response.signalHistory : [];
      const backtest = response?.backtest && typeof response.backtest === 'object'
        ? {
          ...EMPTY_AFTERBURNER_BACKTEST,
          ...response.backtest,
          trades: Array.isArray(response.backtest.trades) ? response.backtest.trades : [],
          signalMarkers: Array.isArray(response.backtest.signalMarkers) ? response.backtest.signalMarkers : [],
        }
        : EMPTY_AFTERBURNER_BACKTEST;
      const responseReceivedAt = timingNow();
      if (unlockTiming) {
        console.info('[afterburner-unlock-timing]', {
          requestId: unlockTiming.requestId,
          stage: 'request_end',
          networkApiMs: responseReceivedAt - requestStartedAt,
          httpResult: 'success',
        });
      }
      void refreshDeliveryStatus(pinValue);
      setQuotes(quotes);
      setStrategy(response.strategy ?? null);
      setChartStatus(response.chartStatus ?? 'unavailable');
      setChartPoints(chartPoints);
      setSignalHistory(signalHistory);
      setBacktest(backtest);
      if (notificationMutationVersionRef.current === notificationVersion) {
        setNotificationPreferences(response.notificationPreferences ?? {
          signalsEnabled: false,
          healthEnabled: false,
        });
        setNotificationPreferencesStatus(response.notificationPreferencesStatus ?? 'unavailable');
      }
      const latestObservation = quotes
        .map((quote) => quote.observedAt)
        .filter((value): value is string => value != null)
        .sort()
        .at(-1) ?? null;
      setCheckedAt(latestObservation);
      lastRefreshAtRef.current = Date.now();
      if (unlockTiming) {
        pendingUnlockUiTimingRef.current = {
          ...unlockTiming,
          requestStartedAt,
          networkApiMs: responseReceivedAt - requestStartedAt,
        };
      }
      if (quotes.length === 0 || quotes.every((quote) => quote.currentPrice == null)) {
        setError('Live prices are temporarily unavailable. Try refreshing again.');
      }
      return true;
    } catch (requestError) {
      if (unlockTiming) {
        console.info('[afterburner-unlock-timing]', {
          requestId: unlockTiming.requestId,
          stage: 'request_end',
          networkApiMs: timingNow() - requestStartedAt,
          httpResult: 'error',
        });
      }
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
      setQuotes([]);
      setStrategy((previous) => status === 401 ? null : previous ? {
        ...previous,
        status: 'data_unavailable',
        freshnessStatus: 'unavailable',
        currentPosition: null,
        pendingDirection: null,
        pendingSession: null,
      } : null);
      setChartStatus('unavailable');
      setChartPoints([]);
      if (status === 401) {
        setSignalHistory([]);
        setBacktest(EMPTY_AFTERBURNER_BACKTEST);
      }
      setCheckedAt(null);
      if (status === 401) setAuthorized(false);
      return false;
    } finally {
      setRefreshing(false);
      refreshBusyRef.current = false;
    }
  }, [apiFetch, authorized, installationId, refreshDeliveryStatus]);

  const refreshMoon1Dashboard = useCallback(async () => {
    if (moon1RefreshBusyRef.current || pin.length !== 4 || !installationId || !authorized) return;
    moon1RefreshBusyRef.current = true;
    setMoon1Loading(true);
    setMoon1Error('');
    try {
      const dashboard = await getMoon1StrategyDashboard(
        { pin },
        { headers: { 'X-Operation-Client-Id': installationId } },
      );
      setMoon1Dashboard(dashboard);
      lastRefreshAtRef.current = Date.now();
    } catch (requestError) {
      const status = typeof requestError === 'object' && requestError !== null && 'status' in requestError
        ? Number((requestError as { status?: unknown }).status)
        : null;
      setMoon1Error(status === 401
        ? 'Your access PIN has expired. Enter it again to view MOON 1.'
        : status === 429
          ? 'Too many PIN attempts. Please wait before trying again.'
          : 'MOON 1 records are temporarily unavailable. No new recommendation is being shown.');
      if (status === 401) {
        setAuthorized(false);
        setMoon1Dashboard(null);
      }
    } finally {
      setMoon1Loading(false);
      moon1RefreshBusyRef.current = false;
    }
  }, [authorized, installationId, pin]);

  const updateMoon1NotificationPreference = useCallback(async (
    preference: 'signalsEnabled' | 'healthEnabled',
    enabled: boolean,
  ) => {
    if (moon1NotificationSaving || !authorized || !installationId || pin.length !== 4) return;
    setMoon1NotificationError('');
    setMoon1NotificationSaving(true);
    try {
      if (enabled) {
        const token = await requestPermissionAndGetToken();
        if (!token) {
          setMoon1NotificationError(
            pushPermissionStatus === 'denied'
              ? 'Notifications are blocked. Open device settings to allow them.'
              : pushRegistrationError || 'Notification permission or push registration is unavailable on this device.',
          );
          return;
        }
      }
      const current = moon1Dashboard?.notificationPreferences ?? {
        signalsEnabled: false,
        healthEnabled: false,
      };
      const response = await updateMoon1NotificationPreferences(
        { pin, ...current, [preference]: enabled },
        { headers: { 'X-Operation-Client-Id': installationId } },
      );
      setMoon1Dashboard((previous) => previous
        ? { ...previous, notificationPreferences: response.preferences }
        : previous);
    } catch {
      setMoon1NotificationError('Could not confirm MOON 1 notification settings. Refresh before trying again.');
    } finally {
      setMoon1NotificationSaving(false);
    }
  }, [
    authorized,
    installationId,
    moon1Dashboard?.notificationPreferences,
    moon1NotificationSaving,
    pin,
    pushPermissionStatus,
    pushRegistrationError,
    requestPermissionAndGetToken,
  ]);

  const updateNotificationPreference = useCallback(async (
    preference: 'signalsEnabled' | 'healthEnabled',
    enabled: boolean,
  ) => {
    if (notificationSaving || !authorized || !installationId || pin.length !== 4) return;
    notificationMutationVersionRef.current += 1;
    setNotificationError('');
    setNotificationSaving(true);
    try {
      if (enabled) {
        const token = await requestPermissionAndGetToken();
        if (!token) {
          setNotificationError(
            pushPermissionStatus === 'denied'
              ? 'Notifications are blocked. Open device settings to allow them.'
              : pushRegistrationError || 'Notification permission or push registration is unavailable on this device.',
          );
          return;
        }
      }
      const next = { ...notificationPreferences, [preference]: enabled };
      const response = await apiFetch<{
        preferences: { signalsEnabled: boolean; healthEnabled: boolean };
      }>('/api/operation-fast-and-furious/notification-preferences', {
        method: 'PUT',
        headers: { 'X-Operation-Client-Id': installationId },
        body: JSON.stringify({ pin, ...next }),
      });
      setNotificationPreferences(response.preferences);
      setNotificationPreferencesStatus('available');
    } catch {
      setNotificationError('Could not confirm notification settings. Refresh the dashboard before trying again.');
    } finally {
      notificationMutationVersionRef.current += 1;
      setNotificationSaving(false);
    }
  }, [
    apiFetch,
    authorized,
    installationId,
    notificationPreferences,
    notificationSaving,
    pin,
    pushPermissionStatus,
    pushRegistrationError,
    requestPermissionAndGetToken,
  ]);

  const submitPin = useCallback(async (source: 'button' | 'keyboard' = 'button') => {
    const tappedAt = timingNow();
    const requestId = Crypto.randomUUID();
    console.info('[afterburner-unlock-timing]', {
      requestId,
      stage: source === 'button' ? 'button_tap' : 'keyboard_submit',
    });
    const validationStartedAt = timingNow();
    if (pin.length !== 4 || !installationId) {
      console.info('[afterburner-unlock-timing]', {
        requestId,
        stage: 'client_validation',
        valid: false,
        clientValidationMs: timingNow() - validationStartedAt,
      });
      setError('Enter the four-digit PIN to continue.');
      return;
    }
    const validationMs = timingNow() - validationStartedAt;
    console.info('[afterburner-unlock-timing]', {
      requestId,
      stage: 'client_validation',
      valid: true,
      clientValidationMs: validationMs,
    });
    const accepted = await refreshPrices(pin, { requestId, tappedAt, validationMs });
    // A response with usable data, including one temporarily unavailable fund,
    // authorizes this in-memory view. Invalid PINs reset authorized in catch.
    if (accepted) {
      setAuthorized(true);
      setUnlockUiRequestId(requestId);
    }
  }, [installationId, pin, refreshPrices]);

  useEffect(() => {
    if (!authorized || !unlockUiRequestId) return;
    const timing = pendingUnlockUiTimingRef.current;
    if (!timing || timing.requestId !== unlockUiRequestId) return;
    console.info('[afterburner-unlock-timing]', {
      requestId: timing.requestId,
      stage: 'dashboard_visible',
      clientValidationMs: timing.validationMs,
      networkApiMs: timing.networkApiMs,
      tapToVisibleMs: timingNow() - timing.tappedAt,
      responseToVisibleMs: timingNow() - (timing.requestStartedAt + timing.networkApiMs),
    });
    pendingUnlockUiTimingRef.current = null;
  }, [authorized, unlockUiRequestId]);

  const manuallyInitializePosition = useCallback(async (position: 'SPXL' | 'VOO') => {
    if (refreshBusyRef.current || pin.length !== 4 || !installationId) return;
    refreshBusyRef.current = true;
    setRefreshing(true);
    setError('');
    try {
      const response = await initializeStrategy({ data: { pin, initialPosition: position } });
      setStrategy(response.strategy);
    } catch (requestError) {
      const status = typeof requestError === 'object' && requestError !== null && 'status' in requestError
        ? Number((requestError as { status?: unknown }).status)
        : null;
      setError(status === 409
        ? 'The shared V5 position is already initialized and cannot be changed here.'
        : status === 503
          ? 'Validated VOO history is unavailable. The shared position was not changed.'
          : 'Could not initialize the shared V5 position. Please try again.');
    } finally {
      setRefreshing(false);
      refreshBusyRef.current = false;
    }
  }, [initializeStrategy, installationId, pin]);

  useEffect(() => {
    if (focused) return;
    setPin('');
    setAuthorized(false);
    setSelectedStrategy('afterburner1');
    setQuotes([]);
    setStrategy(null);
    setChartStatus('unavailable');
    setChartPoints([]);
    setSignalHistory([]);
    setBacktest(EMPTY_AFTERBURNER_BACKTEST);
    setMoon1Dashboard(null);
    setMoon1Error('');
    setMoon1NotificationError('');
    setNotificationPreferences({ signalsEnabled: false, healthEnabled: false });
    setNotificationPreferencesStatus('unavailable');
    setNotificationError('');
    setDeliveryStatusItems([]);
    setDeliveryStatusState('idle');
    setDeliveryStatusHasMore(false);
    setCheckedAt(null);
    setError('');
    setUnlockUiRequestId(null);
    pendingUnlockUiTimingRef.current = null;
  }, [focused]);

  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));

  useEffect(() => {
    if (!focused || !authorized) return;
    const refreshInterval = selectedStrategy === 'moon1'
      ? REFRESH_INTERVAL_MS
      : strategy?.freshnessStatus === 'checking'
        ? CHECKING_REFRESH_INTERVAL_MS
        : REFRESH_INTERVAL_MS;
    const timer = setInterval(() => {
      if (selectedStrategy === 'moon1') void refreshMoon1Dashboard();
      else void refreshPrices(pin);
    }, refreshInterval);
    const subscription = AppState.addEventListener('change', (state) => {
      if (
        state === 'active'
        && Date.now() - lastRefreshAtRef.current >= refreshInterval
      ) {
        if (selectedStrategy === 'moon1') void refreshMoon1Dashboard();
        else void refreshPrices(pin);
      }
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [authorized, focused, pin, refreshMoon1Dashboard, refreshPrices, selectedStrategy, strategy?.freshnessStatus]);

  useEffect(() => {
    if (selectedStrategy !== 'moon1' || !focused || !authorized) return;
    void refreshMoon1Dashboard();
  }, [authorized, focused, refreshMoon1Dashboard, selectedStrategy]);

  const contentWidth = Math.min(window.width - 36, 720);
  const strategyIsCurrent = strategy?.status === 'ready'
    && strategy.freshnessStatus === 'fresh'
    && strategy.currentPosition !== null;
  return (
    <AmericanSteelBackground>
      <KeyboardAwareScrollViewCompat
        style={styles.scroll}
        showsVerticalScrollIndicator={false}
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
            <Text style={[styles.kicker, { color: colors.primary }]}>MARKET COMMAND</Text>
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
              onSubmitEditing={() => { void submitPin('keyboard'); }}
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
            {!!error && <Text testID="operation-fast-and-furious-error" style={[styles.error, { color: colors.destructive }]}>{error}</Text>}
            <Pressable
              testID="operation-fast-and-furious-unlock"
              accessibilityRole="button"
              accessibilityState={{ disabled: pin.length !== 4 || refreshing || !installationId }}
              disabled={pin.length !== 4 || refreshing || !installationId}
              onPress={() => { void submitPin('button'); }}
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
            <StrategySelector
              selected={selectedStrategy}
              onSelect={setSelectedStrategy}
              colors={colors}
            />
            {selectedStrategy === 'afterburner1' ? (
              <>
            <View
              testID="afterburner1-strategy-status"
              accessibilityLiveRegion="polite"
              style={[
                styles.positionHero,
                { backgroundColor: colors.card, borderColor: strategyIsCurrent ? colors.primary : colors.border },
              ]}
            >
              <View style={styles.heroTopline}>
                <View style={styles.heroHeading}>
                  <Text style={[styles.kicker, { color: colors.primary }]}>AFTERBURNER 1 · V5</Text>
                  <Text style={[styles.strategyMeta, { color: colors.mutedForeground }]}>VOO 100-day trend strategy</Text>
                </View>
                <View style={[
                  styles.freshnessBadge,
                  {
                    backgroundColor: strategy?.freshnessStatus === 'checking'
                      ? colors.primary + '20'
                      : strategy?.freshnessStatus === 'stale' ? colors.sellBg : colors.secondary,
                  },
                ]}>
                  {strategy?.freshnessStatus === 'checking'
                    ? <ActivityIndicator testID="afterburner1-checking-indicator" size="small" color={colors.primary} />
                    : <View style={[
                      styles.freshnessDot,
                      { backgroundColor: strategy?.freshnessStatus === 'fresh' ? colors.buyColor : colors.destructive },
                    ]} />}
                  <Text style={[
                    styles.freshnessLabel,
                    {
                      color: strategy?.freshnessStatus === 'checking'
                        ? colors.primary
                        : strategy?.freshnessStatus === 'fresh' ? colors.buyColor : colors.destructive,
                    },
                  ]}>
                    {strategy?.freshnessStatus === 'fresh'
                      ? 'FRESH DATA'
                      : strategy?.freshnessStatus === 'checking'
                        ? 'CHECKING DATA'
                      : strategy?.freshnessStatus === 'stale'
                        ? 'STALE DATA'
                        : 'DATA UNAVAILABLE'}
                  </Text>
                </View>
              </View>
              {strategyIsCurrent ? (
                <>
                  <Text style={[styles.positionEyebrow, { color: colors.mutedForeground }]}>CURRENT RECOMMENDED POSITION</Text>
                  <Text
                    testID="afterburner1-current-position"
                    style={[
                      styles.positionValue,
                      {
                        color: strategy.currentPosition === 'SPXL' ? colors.buyColor : colors.primary,
                        fontFamily: 'Inter_700Bold',
                      },
                    ]}
                  >
                    100% {strategy.currentPosition}
                  </Text>
                  <Text style={[styles.heroFootnote, { color: colors.mutedForeground }]}>
                    Shared strategy recommendation · not a statement of anyone’s holdings
                  </Text>
                  <Text style={[styles.heroFootnote, { color: colors.mutedForeground }]}>
                    V5 data through {formatSessionDate(strategy.latestCompletedSession)}
                  </Text>
                  {!!strategy.pendingDirection && (
                    <View style={[styles.pendingNotice, { borderColor: colors.border }]}>
                      <Feather name="clock" size={16} color={colors.primary} />
                      <View style={styles.pendingCopy}>
                        <Text style={[styles.pendingTitle, { color: colors.foreground, fontFamily: 'Inter_600SemiBold' }]}>
                          Confirmation pending · {strategy.qualifyingCloseCount ?? 1} of 2 closes
                        </Text>
                        <Text style={[styles.strategyMeta, { color: colors.mutedForeground }]}>
                          VOO closed {strategy.pendingDirection} SMA100 on {formatSessionDate(strategy.pendingSession)}. Next check: {formatExecutionTime(strategy.nextSessionOpenAt ?? '')}.
                        </Text>
                      </View>
                    </View>
                  )}
                </>
              ) : (
                <View style={styles.unavailableBlock}>
                  <Text style={[styles.unavailableTitle, {
                    color: strategy?.freshnessStatus === 'checking'
                      ? colors.primary
                      : strategy?.freshnessStatus === 'stale' ? colors.gradeCaution : colors.destructive,
                    fontFamily: 'Inter_700Bold',
                  }]}>
                    {strategy?.freshnessStatus === 'checking'
                      ? 'CHECKING LATEST DATA'
                      : strategy?.freshnessStatus === 'stale' ? 'STALE DATA' : 'DATA UNAVAILABLE'}
                  </Text>
                  <Text style={[styles.body, { color: colors.mutedForeground }]}>
                    {strategy?.freshnessStatus === 'checking'
                      ? strategy.awaitingSnapshotSession
                        ? `Checking for the 3:00 p.m. Central VOO snapshot for ${formatSessionDate(strategy.awaitingSnapshotSession)}. Your last saved position stays visible while we retry.`
                        : 'Checking the latest validated VOO close and strategy state. Your last saved position stays visible during this short retry.'
                      : strategy?.awaitingSnapshotSession
                      ? `The 3:00 p.m. Central live-price snapshot for ${formatSessionDate(strategy.awaitingSnapshotSession)} has not been recorded. Retrying the timestamped live feed; a later price will not be substituted.`
                      : strategy?.awaitingOfficialCloseSession
                      ? `Waiting for Yahoo to publish the official VOO close for ${formatSessionDate(strategy.awaitingOfficialCloseSession)}. Validated data runs through ${formatSessionDate(strategy.latestCompletedSession)}; no close is being estimated.`
                      : strategy?.initializationStatus === 'manual_initialization_required'
                      ? 'Historical VOO data could not establish a confirmed V5 starting position. Choose the shared baseline manually; this does not describe anyone’s holdings.'
                      : strategy?.freshnessStatus === 'stale'
                        ? 'The saved position is not current. Waiting for validated daily VOO data and strategy state to catch up.'
                        : 'A current strategy position cannot be verified. No price, SMA100, or position is being estimated.'}
                  </Text>
                  {strategy?.lastKnownPosition && (
                    <View
                      testID="afterburner1-last-known-position"
                      accessibilityLabel={`Last saved strategy position: 100% ${strategy.lastKnownPosition}, as of ${formatSessionDate(strategy.positionAsOfSession)}. This is not a current recommendation.`}
                      style={[styles.lastKnownPosition, { borderColor: colors.border }]}
                    >
                      <Text style={[styles.lastKnownLabel, { color: colors.gradeCaution, fontFamily: 'Inter_700Bold' }]}>
                        LAST SAVED STRATEGY POSITION
                      </Text>
                      <Text style={[
                        styles.lastKnownValue,
                        {
                          color: strategy.lastKnownPosition === 'SPXL' ? colors.buyColor : colors.primary,
                          fontFamily: 'Inter_700Bold',
                        },
                      ]}>
                        100% {strategy.lastKnownPosition}
                      </Text>
                      <Text style={[styles.strategyMeta, { color: colors.mutedForeground }]}>
                        {strategy.freshnessStatus === 'checking'
                          ? `Last processed session: ${formatSessionDate(strategy.positionAsOfSession)}. Checking whether a newer recommendation is ready.`
                          : `Last processed session: ${formatSessionDate(strategy.positionAsOfSession)}. This may not be today’s recommendation.`}
                      </Text>
                    </View>
                  )}
                  {strategy?.initializationStatus === 'manual_initialization_required'
                    && strategy.freshnessStatus === 'fresh' && (
                    <>
                      <Text style={[styles.strategyMeta, { color: colors.mutedForeground }]}>
                        Manual initialization sets the shared strategy baseline only. It creates no signal or notification.
                      </Text>
                      <View style={styles.manualPositionRow}>
                        {(['SPXL', 'VOO'] as const).map((position) => (
                          <Pressable
                            key={position}
                            testID={`afterburner1-manual-initialize-${position.toLowerCase()}`}
                            accessibilityRole="button"
                            accessibilityState={{ disabled: refreshing }}
                            disabled={refreshing}
                            onPress={() => { void manuallyInitializePosition(position); }}
                            style={[
                              styles.manualPositionButton,
                              { borderColor: colors.primary, backgroundColor: colors.primary, opacity: refreshing ? 0.55 : 1 },
                            ]}
                          >
                            {refreshing
                              ? <ActivityIndicator color={colors.background} />
                              : <Text style={[styles.primaryButtonText, { color: colors.background, fontFamily: 'Inter_700Bold' }]}>100% {position}</Text>}
                          </Pressable>
                        ))}
                      </View>
                    </>
                  )}
                </View>
              )}
              {strategy?.priceBasis === 'live_quote_cutoff' && (
                <View testID="afterburner1-price-basis" style={[styles.lastKnownPosition, { borderColor: colors.border }]}>
                  <Text style={[styles.strategyMeta, { color: colors.mutedForeground }]}>
                    Strategy close: VOO’s live-feed price at 3:00 p.m. Central on trading days—not Yahoo’s published daily close.
                    {' '}Historical daily closes are the baseline through {formatSessionDate(strategy.baselineThroughSession ?? null)}.
                  </Text>
                  {strategy.latestPriceObservedAt && (
                    <Text style={[styles.heroFootnote, { color: colors.mutedForeground }]}>
                      Price observed {formatCheckedAt(strategy.latestPriceObservedAt)} · saved {formatCheckedAt(strategy.latestPriceCapturedAt ?? null)}
                      {strategy.latestPriceSource === 'closing_minute' ? ' · recovered from the final regular-session minute' : ' · live cutoff snapshot'}
                    </Text>
                  )}
                </View>
              )}
            </View>

            {!!error && <Text testID="operation-fast-and-furious-error" style={[styles.error, { color: colors.destructive }]}>{error}</Text>}

            <View style={styles.sectionHeading}>
              <View>
                <Text style={[styles.sectionTitle, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]}>LIVE MARKET</Text>
                <Text style={[styles.sectionCaption, { color: colors.mutedForeground }]}>
                  Live quotes are separate from completed daily signals; only the saved cutoff price updates V5
                </Text>
              </View>
              <Text style={[styles.updatedAt, { color: colors.mutedForeground }]}>Checked {formatCheckedAt(checkedAt)}</Text>
            </View>
            <View style={styles.quoteRow}>
              {(['VOO', 'SPXL'] as const).map((symbol) => {
                const quote = quotes.find((entry) => entry.symbol === symbol);
                const observed = quote?.observedAt ? Date.parse(quote.observedAt) : NaN;
                const isQuoteFresh = quote?.currentPrice != null
                  && Number.isFinite(observed)
                  && Date.now() - observed <= 5 * 60_000
                  && observed <= Date.now() + 60_000;
                const isQuoteStale = quote?.currentPrice != null && !isQuoteFresh;
                return (
                  <View
                    key={symbol}
                    testID={`operation-fast-and-furious-${symbol.toLowerCase()}-quote`}
                    style={[styles.quoteCard, { backgroundColor: colors.card, borderColor: colors.border }]}
                  >
                    <View style={styles.quoteTopline}>
                      <Text style={[styles.symbol, { color: colors.primary, fontFamily: 'Inter_700Bold' }]}>{symbol}</Text>
                      {isQuoteFresh && <View style={[styles.liveDot, { backgroundColor: colors.buyColor }]} />}
                    </View>
                    <Text
                      testID={`afterburner1-${symbol.toLowerCase()}-price`}
                      style={[
                        styles.price,
                        { color: isQuoteFresh ? colors.foreground : isQuoteStale ? colors.gradeCaution : colors.mutedForeground, fontFamily: 'Inter_700Bold' },
                      ]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                    >
                      {isQuoteFresh
                        ? formatPrice(quote?.currentPrice ?? null)
                        : isQuoteStale ? 'STALE DATA' : 'DATA UNAVAILABLE'}
                    </Text>
                    <Text style={[styles.quoteCaption, { color: colors.mutedForeground }]}>
                      {isQuoteFresh
                        ? `Live quote · ${formatCheckedAt(quote?.observedAt ?? null)}`
                        : isQuoteStale
                          ? `Last seen ${formatPrice(quote?.currentPrice ?? null)} · ${formatCheckedAt(quote?.observedAt ?? null)}`
                          : 'Live quote unavailable'}
                    </Text>
                  </View>
                );
              })}
            </View>

            <View style={styles.metricsGrid}>
              <MetricCard
                label={strategy?.priceBasis === 'live_quote_cutoff' ? 'VOO STRATEGY CLOSE' : 'LATEST VOO CLOSE'}
                value={chartStatus === 'available' && strategy?.latestClosePrice != null
                  ? formatPrice(strategy.latestClosePrice)
                  : chartStatus === 'stale' ? 'STALE DATA' : 'DATA UNAVAILABLE'}
                detail={chartStatus === 'available'
                  ? formatSessionDate(strategy?.latestCompletedSession ?? null)
                  : 'Completed daily candle only'}
                colors={colors}
              />
              <MetricCard
                label="SMA100"
                value={chartStatus === 'available' && strategy?.latestSma100 != null
                  ? formatPrice(strategy.latestSma100)
                  : chartStatus === 'stale' ? 'STALE DATA' : 'DATA UNAVAILABLE'}
                detail="100 completed VOO closes"
                colors={colors}
              />
              <MetricCard
                label="QUALIFYING CLOSES"
                value={chartStatus === 'available' && strategy?.qualifyingCloseCount != null
                  ? `${strategy.qualifyingCloseCount} ${strategy.qualifyingDirection ?? 'neutral'}`
                  : chartStatus === 'stale' ? 'STALE DATA' : 'DATA UNAVAILABLE'}
                detail={strategy?.pendingDirection ? 'One more close confirms' : 'Consecutive completed sessions'}
                colors={colors}
              />
              <MetricCard
                label="LAST CONFIRMED SIGNAL"
                value={signalHistory[0]
                  ? `${signalHistory[0].type}\n${formatSessionDate(signalHistory[0].confirmationSession)}`
                  : 'No saved signal'}
                valueLines={2}
                detail={signalHistory[0]
                  ? `Next session ${formatSessionDate(signalHistory[0].executionSession)}`
                  : 'No signal record is available'}
                colors={colors}
                accent={signalHistory[0]?.type === 'BUY' ? colors.buyColor : signalHistory[0] ? colors.sellColor : colors.mutedForeground}
              />
            </View>

            <View style={[styles.panel, styles.chartPanel, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={styles.panelHeading}>
                <View>
                  <Text style={[styles.sectionTitle, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]}>VOO STRATEGY CHART</Text>
                  <Text style={[styles.sectionCaption, { color: colors.mutedForeground }]}>Daily VOO closes · SMA100 · modeled SPXL executions</Text>
                </View>
              </View>
              <AfterburnerStrategyChart
                ref={chartRef}
                width={contentWidth - 20}
                points={chartPoints}
                signals={signalHistory}
                backtest={backtest}
                status={chartStatus}
                colors={colors}
              />
              <Text style={[styles.chartCaption, { color: colors.mutedForeground }]}>
                Markers use modeled next-session SPXL opens; both markers in a completed round trip share its result. Prices are not recorded fills; dividends and transaction costs are excluded.
              </Text>
            </View>

            <AfterburnerSignalHistory
              signals={signalHistory}
              backtest={backtest}
              colors={colors}
              onSelectTrade={(trade) => chartRef.current?.focusTrade(trade)}
            />

            <StrategyRules colors={colors} />

            <View
              testID="afterburner1-notification-preferences"
              style={[styles.notificationPanel, { backgroundColor: colors.card, borderColor: colors.border }]}
            >
              <View style={styles.panelHeading}>
                <View>
                  <Text style={[styles.sectionTitle, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]}>
                    NOTIFICATIONS
                  </Text>
                  <Text style={[styles.sectionCaption, { color: colors.mutedForeground }]}>
                    Separate controls · device permission required
                  </Text>
                </View>
                <Feather name="bell" size={17} color={colors.primary} />
              </View>
              {notificationPreferencesStatus === 'unavailable' ? (
                <Text testID="afterburner1-notification-settings-unavailable" style={[styles.body, { color: colors.gradeCaution }]}>
                  Notification settings are unavailable. Try refreshing the dashboard before changing them.
                </Text>
              ) : (
                <>
                  <NotificationPreferenceRow
                    title="Confirmed BUY / SELL signals"
                    detail="Only live V5 position transitions; no preliminary or reconstructed signals."
                    enabled={notificationPreferences.signalsEnabled}
                    disabled={notificationSaving || Platform.OS === 'web'}
                    onToggle={(enabled) => { void updateNotificationPreference('signalsEnabled', enabled); }}
                    colors={colors}
                    testID="afterburner1-signal-notifications"
                  />
                  <NotificationPreferenceRow
                    title="Data-health alerts"
                    detail="One alert when stale data, unavailable data, or an evaluation failure begins."
                    enabled={notificationPreferences.healthEnabled}
                    disabled={notificationSaving || Platform.OS === 'web'}
                    onToggle={(enabled) => { void updateNotificationPreference('healthEnabled', enabled); }}
                    colors={colors}
                    testID="afterburner1-health-notifications"
                  />
                  {Platform.OS === 'web' && (
                    <Text style={[styles.notificationHint, { color: colors.mutedForeground }]}>
                      Push notifications can be enabled from the installed mobile app.
                    </Text>
                  )}
                </>
              )}
              {!!notificationError && (
                <Text testID="afterburner1-notification-error" accessibilityRole="alert" style={[styles.error, { color: colors.destructive }]}>
                  {notificationError}
                </Text>
              )}
              {(notificationError.includes('Open device settings') || pushPermissionStatus === 'denied') && Platform.OS !== 'web' && (
                <Pressable
                  testID="afterburner1-open-notification-settings"
                  accessibilityRole="button"
                  onPress={openNotificationSettings}
                  style={[styles.notificationSettingsButton, { borderColor: colors.border }]}
                >
                  <Text style={[styles.notificationSettingsText, { color: colors.primary, fontFamily: 'Inter_600SemiBold' }]}>
                    OPEN DEVICE SETTINGS
                  </Text>
                </Pressable>
              )}
            </View>

            <View
              testID="afterburner1-notification-delivery-status"
              style={[styles.deliveryStatusPanel, { backgroundColor: colors.card, borderColor: colors.border }]}
            >
              <View style={styles.panelHeading}>
                <Text style={[styles.sectionTitle, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]}>
                  ALERT DELIVERY STATUS
                </Text>
                <Pressable
                  testID="afterburner1-refresh-delivery-status"
                  accessibilityRole="button"
                  accessibilityLabel="Refresh alert delivery status"
                  accessibilityState={{ disabled: deliveryStatusState === 'loading' }}
                  disabled={deliveryStatusState === 'loading'}
                  onPress={() => { void refreshDeliveryStatus(pin); }}
                  style={[styles.deliveryRefreshButton, { borderColor: colors.border }]}
                >
                  {deliveryStatusState === 'loading'
                    ? <ActivityIndicator size="small" color={colors.primary} />
                    : <Feather name="refresh-cw" size={15} color={colors.primary} />}
                </Pressable>
              </View>
              {deliveryStatusState === 'idle' || deliveryStatusState === 'loading' ? (
                <View style={styles.deliveryStatusMessage}>
                  {deliveryStatusState === 'loading' && <ActivityIndicator size="small" color={colors.primary} />}
                  <Text style={[styles.body, { color: colors.mutedForeground }]}>
                    {deliveryStatusState === 'loading'
                      ? 'Checking saved delivery records…'
                      : 'Delivery records will load after PIN verification.'}
                  </Text>
                </View>
              ) : deliveryStatusState === 'unavailable' ? (
                <Text
                  testID="afterburner1-delivery-status-unavailable"
                  accessibilityRole="alert"
                  style={[styles.body, { color: colors.gradeCaution }]}
                >
                  Saved delivery records could not be loaded. Use the refresh button to try again.
                </Text>
              ) : deliveryStatusItems.length === 0 ? (
                <View
                  testID="afterburner1-delivery-status-empty"
                  accessibilityRole="summary"
                  accessibilityLabel="Everything is working normally. No failed or uncertain alerts are recorded for this device."
                  style={[styles.deliveryStatusSuccess, { backgroundColor: colors.buyBg, borderColor: colors.buyColor + '40' }]}
                >
                  <Feather name="check-circle" size={15} color={colors.buyColor} />
                  <Text style={[styles.deliveryStatusSuccessText, { color: colors.buyColor, fontFamily: 'Inter_600SemiBold' }]}>
                    Everything is working normally
                  </Text>
                </View>
              ) : (
                <>
                  <Text style={[styles.notificationHint, { color: colors.mutedForeground }]}>
                    These records show what the delivery service reported—not whether an alert appeared on your phone.
                  </Text>
                  {deliveryStatusItems.map((item, index) => {
                    const uncertain = item.status === 'uncertain';
                    const accent = uncertain ? colors.gradeCaution : colors.destructive;
                    return (
                      <View
                        key={`${item.createdAt}-${item.category}-${item.eventType}-${index}`}
                        testID={`afterburner1-delivery-status-${index}`}
                        style={[styles.deliveryStatusCard, { borderColor: colors.border, backgroundColor: colors.background }]}
                      >
                        <View style={styles.deliveryStatusHeader}>
                          <Text style={[styles.deliveryStatusBadge, { color: accent, backgroundColor: uncertain ? colors.sellBg : colors.destructive + '18' }]}>
                            {uncertain ? 'UNCERTAIN' : 'FAILED'}
                          </Text>
                          <Text style={[styles.deliveryStatusMeta, { color: colors.mutedForeground }]}>
                            {item.category === 'signal' ? 'SIGNAL' : 'DATA HEALTH'} · {item.eventType.toUpperCase()}
                          </Text>
                        </View>
                        <Text style={[styles.notificationTitle, { color: colors.foreground, fontFamily: 'Inter_600SemiBold' }]}>
                          {item.title}
                        </Text>
                        <Text style={[styles.notificationHint, { color: colors.mutedForeground }]}>{item.body}</Text>
                        <Text style={[styles.deliveryStatusExplanation, { color: accent }]}>
                          {uncertain
                            ? 'The submission outcome is unknown. Expo may have accepted it; this ambiguous alert will not be sent again automatically.'
                            : 'The provider reported a failure. This does not confirm whether anything appeared on the phone.'}
                        </Text>
                        {!!item.lastError && (
                          <Text style={[styles.deliveryStatusReason, { color: colors.mutedForeground }]}>
                            Recorded reason: {item.lastError}
                          </Text>
                        )}
                        <Text style={[styles.deliveryStatusMeta, { color: colors.mutedForeground }]}>
                          Created {formatDeliveryAt(item.createdAt)} · Updated {formatDeliveryAt(item.updatedAt)} · {item.attemptCount} provider {item.attemptCount === 1 ? 'attempt' : 'attempts'} recorded
                        </Text>
                      </View>
                    );
                  })}
                  {deliveryStatusHasMore && (
                    <Text style={[styles.notificationHint, { color: colors.mutedForeground }]}>
                      Showing the 100 most recently updated records.
                    </Text>
                  )}
                </>
              )}
            </View>

            <Pressable
              testID="operation-fast-and-furious-refresh"
              accessibilityRole="button"
              accessibilityLabel="Refresh live prices and strategy data"
              accessibilityState={{ disabled: refreshing }}
              disabled={refreshing}
              onPress={() => { void refreshPrices(pin); }}
              style={[styles.refreshButton, { backgroundColor: colors.primary, opacity: refreshing ? 0.65 : 1 }]}
            >
              {refreshing
                ? <ActivityIndicator color={colors.background} />
                : <><Feather name="refresh-cw" size={16} color={colors.background} /><Text style={[styles.primaryButtonText, { color: colors.background, fontFamily: 'Inter_700Bold' }]}>REFRESH DASHBOARD</Text></>}
            </Pressable>
            <Text style={[styles.refreshNote, { color: colors.mutedForeground }]}>
              Live quotes refresh every two minutes. V5 evaluates completed daily closes in the background.
            </Text>
            <View style={[styles.noticeCard, { borderColor: colors.border, backgroundColor: colors.card }]}>
              <Feather name="info" size={17} color={colors.primary} />
              <Text style={[styles.noticeText, { color: colors.mutedForeground }]}>
                Recommendations are not executed trades. This dashboard does not place orders or change user portfolios.
              </Text>
            </View>
              </>
            ) : (
              <Moon1StrategyDashboard
                dashboard={moon1Dashboard}
                width={contentWidth}
                colors={colors}
                loading={moon1Loading}
                error={moon1Error || null}
                notificationSaving={moon1NotificationSaving}
                notificationError={moon1NotificationError}
                onRefresh={() => { void refreshMoon1Dashboard(); }}
                onSetNotificationPreference={(key, enabled) => {
                  void updateMoon1NotificationPreference(key, enabled);
                }}
              />
            )}
          </>
        )}
      </KeyboardAwareScrollViewCompat>
    </AmericanSteelBackground>
  );
}

function NotificationPreferenceRow({
  title,
  detail,
  enabled,
  disabled,
  onToggle,
  colors,
  testID,
}: {
  title: string;
  detail: string;
  enabled: boolean;
  disabled: boolean;
  onToggle: (enabled: boolean) => void;
  colors: ReturnType<typeof useColors>;
  testID: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={title}
      accessibilityState={{ checked: enabled, disabled }}
      disabled={disabled}
      onPress={() => onToggle(!enabled)}
      style={[styles.notificationRow, { borderColor: colors.border, opacity: disabled ? 0.56 : 1 }]}
    >
      <View style={styles.notificationCopy}>
        <Text style={[styles.notificationTitle, { color: colors.foreground, fontFamily: 'Inter_600SemiBold' }]}>
          {title}
        </Text>
        <Text style={[styles.notificationHint, { color: colors.mutedForeground }]}>
          {detail}
        </Text>
      </View>
      <View
        style={[
          styles.notificationSwitch,
          { backgroundColor: enabled ? colors.primary : colors.background, borderColor: enabled ? colors.primary : colors.border },
        ]}
      >
        <View
          style={[
            styles.notificationThumb,
            {
              backgroundColor: enabled ? colors.background : colors.mutedForeground,
              alignSelf: enabled ? 'flex-end' : 'flex-start',
            },
          ]}
        />
      </View>
    </Pressable>
  );
}

function MetricCard({
  label,
  value,
  detail,
  colors,
  accent,
  valueLines = 1,
}: {
  label: string;
  value: string;
  detail: string;
  colors: ReturnType<typeof useColors>;
  accent?: string;
  valueLines?: number;
}) {
  return (
    <View style={[styles.metricCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={[styles.metricLabel, { color: colors.mutedForeground }]}>{label}</Text>
      <Text
        style={[
          styles.metricValue,
          valueLines > 1 && styles.metricValueMultiLine,
          { color: accent ?? colors.foreground, fontFamily: 'Inter_700Bold' },
        ]}
        numberOfLines={valueLines}
        adjustsFontSizeToFit={valueLines === 1}
      >
        {value}
      </Text>
      <Text style={[styles.metricDetail, { color: colors.mutedForeground }]} numberOfLines={2}>{detail}</Text>
    </View>
  );
}

function StrategySelector({
  selected,
  onSelect,
  colors,
}: {
  selected: StrategyId;
  onSelect: (strategy: StrategyId) => void;
  colors: ReturnType<typeof useColors>;
}) {
  const [expanded, setExpanded] = useState(false);
  const selectedOption = STRATEGIES.find((strategy) => strategy.id === selected) ?? STRATEGIES[0];

  return (
    <View testID="operation-fast-and-furious-strategy-selector" style={styles.strategySelector}>
      <Text style={[styles.selectorLabel, { color: colors.mutedForeground, fontFamily: 'Inter_600SemiBold' }]}>
        STRATEGY
      </Text>
      <Pressable
        testID="operation-fast-and-furious-strategy-dropdown"
        accessibilityRole="button"
        accessibilityLabel={`Selected strategy: ${selectedOption.label}`}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        style={[styles.strategySelectorButton, { backgroundColor: colors.card, borderColor: colors.border }]}
      >
        <View style={styles.selectorCopy}>
          <Text style={[styles.selectorValue, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]}>
            {selectedOption.label}
          </Text>
          <Text style={[styles.selectorSubtitle, { color: colors.mutedForeground }]}>
            {selectedOption.subtitle}
          </Text>
        </View>
        <Feather name={expanded ? 'chevron-up' : 'chevron-down'} size={19} color={colors.primary} />
      </Pressable>
      {expanded && (
        <View
          testID="operation-fast-and-furious-strategy-options"
          accessibilityRole="list"
          style={[styles.strategyOptions, { backgroundColor: colors.card, borderColor: colors.border }]}
        >
          {STRATEGIES.map((strategy) => {
            const isSelected = strategy.id === selected;
            return (
              <Pressable
                key={strategy.id}
                testID={`operation-fast-and-furious-strategy-option-${strategy.id}`}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                onPress={() => {
                  onSelect(strategy.id);
                  setExpanded(false);
                }}
                style={[
                  styles.strategyOption,
                  { borderColor: colors.border, backgroundColor: isSelected ? colors.primary + '14' : 'transparent' },
                ]}
              >
                <View style={styles.selectorCopy}>
                  <Text style={[
                    styles.selectorValue,
                    { color: isSelected ? colors.primary : colors.foreground, fontFamily: 'Inter_700Bold' },
                  ]}>
                    {strategy.label}
                  </Text>
                  <Text style={[styles.selectorSubtitle, { color: colors.mutedForeground }]}>
                    {strategy.subtitle}
                  </Text>
                </View>
                {isSelected && <Feather name="check" size={17} color={colors.primary} />}
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

function StrategyRules({ colors }: { colors: ReturnType<typeof useColors> }) {
  const [expanded, setExpanded] = useState(false);
  const rules = [
    'VOO is the signal source.',
    'SMA100 is calculated from the latest 100 completed daily VOO closes.',
    'Two consecutive closes below SMA100 recommend 100% VOO.',
    'Two consecutive closes above SMA100 recommend 100% SPXL.',
    'A close equal to SMA100 resets the confirmation count.',
    'Intraday prices never trigger V5 signals before the 3:00 p.m. Central cutoff.',
    'Each trading day’s 3:00 p.m. Central live-feed price is saved once as the strategy close; later Yahoo daily bars do not replace it.',
  ];
  return (
    <View style={[styles.rulesPanel, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Pressable
        testID="afterburner1-rules-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        style={styles.rulesToggle}
      >
        <View style={styles.rulesTitleGroup}>
          <Feather name="book-open" size={18} color={colors.primary} />
          <Text style={[styles.sectionTitle, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]}>V5 STRATEGY RULES</Text>
        </View>
        <Feather name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={colors.mutedForeground} />
      </Pressable>
      {expanded && (
        <View testID="afterburner1-rules-content" style={styles.rulesContent}>
          {rules.map((rule, index) => (
            <View key={rule} style={styles.ruleRow}>
              <Text style={[styles.ruleIndex, { color: colors.primary, fontFamily: 'Inter_700Bold' }]}>{String(index + 1).padStart(2, '0')}</Text>
              <Text style={[styles.ruleText, { color: colors.mutedForeground }]}>{rule}</Text>
            </View>
          ))}
          <Text style={[
            styles.ruleDisclaimer,
            { color: colors.foreground, borderTopColor: colors.border, fontFamily: 'Inter_600SemiBold' },
          ]}>
            Recommendations are not executed trades.
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: 18, gap: 15, alignItems: 'center' },
  header: { width: '100%', maxWidth: 720, flexDirection: 'row', alignItems: 'center', gap: 13, marginBottom: 5 },
  backButton: { width: 42, height: 42, borderRadius: 21, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  headerCopy: { flex: 1, gap: 3 },
  kicker: { fontSize: 10, letterSpacing: 1.4, fontFamily: 'Inter_700Bold' },
  title: { fontSize: 21, lineHeight: 27 },
  accessCard: { width: '100%', maxWidth: 520, borderRadius: 18, borderWidth: 1, alignItems: 'center', padding: 22, gap: 12, marginTop: 22 },
  accessIcon: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
  cardTitle: { fontSize: 20 },
  body: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  pinInput: { width: '100%', minHeight: 56, borderRadius: 12, borderWidth: 1, textAlign: 'center', fontSize: 26, letterSpacing: 14, fontFamily: 'Inter_700Bold', marginTop: 4 },
  primaryButton: { width: '100%', minHeight: 52, borderRadius: 12, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  primaryButtonText: { fontSize: 13, letterSpacing: 0.7 },
  error: { fontSize: 13, textAlign: 'center', lineHeight: 18, paddingHorizontal: 8 },
  positionHero: { width: '100%', maxWidth: 720, borderRadius: 20, borderWidth: 1.5, paddingHorizontal: 18, paddingVertical: 19, gap: 11 },
  heroTopline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  heroHeading: { flex: 1, gap: 4 },
  freshnessBadge: { minHeight: 28, borderRadius: 14, paddingHorizontal: 9, flexDirection: 'row', alignItems: 'center', gap: 6 },
  freshnessDot: { width: 7, height: 7, borderRadius: 4 },
  freshnessLabel: { fontSize: 9, letterSpacing: 0.5, fontFamily: 'Inter_700Bold' },
  positionEyebrow: { fontSize: 10, letterSpacing: 1.1, fontFamily: 'Inter_600SemiBold', marginTop: 8 },
  positionValue: { fontSize: 38, lineHeight: 46, letterSpacing: -0.7 },
  heroFootnote: { fontSize: 11, lineHeight: 16 },
  pendingNotice: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderTopWidth: 1, paddingTop: 12, marginTop: 3 },
  pendingCopy: { flex: 1, gap: 3 },
  pendingTitle: { fontSize: 12 },
  unavailableBlock: { gap: 8, paddingTop: 7 },
  unavailableTitle: { fontSize: 12, letterSpacing: 0.8 },
  lastKnownPosition: { borderTopWidth: 1, borderRadius: 10, paddingTop: 11, marginTop: 3, gap: 4 },
  lastKnownLabel: { fontSize: 9, letterSpacing: 0.7 },
  lastKnownValue: { fontSize: 30, lineHeight: 37 },
  manualPositionRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  manualPositionButton: { flex: 1, minHeight: 46, borderWidth: 1, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  sectionHeading: { width: '100%', maxWidth: 720, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 1 },
  sectionTitle: { fontSize: 12, letterSpacing: 0.7 },
  sectionCaption: { fontSize: 11, lineHeight: 16, marginTop: 3 },
  updatedAt: { fontSize: 10, textAlign: 'right' },
  quoteRow: { width: '100%', maxWidth: 720, flexDirection: 'row', gap: 10 },
  quoteCard: { flex: 1, minWidth: 0, minHeight: 114, borderWidth: 1, borderRadius: 15, paddingHorizontal: 13, paddingVertical: 13, justifyContent: 'center', gap: 8 },
  quoteTopline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  liveDot: { width: 7, height: 7, borderRadius: 4 },
  symbol: { fontSize: 17, letterSpacing: 0.9 },
  price: { fontSize: 23, lineHeight: 29 },
  quoteCaption: { fontSize: 12 },
  preparingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  metricsGrid: { width: '100%', maxWidth: 720, flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  metricCard: { flexBasis: '48%', flexGrow: 1, minWidth: 130, minHeight: 96, borderWidth: 1, borderRadius: 14, padding: 12, justifyContent: 'space-between', gap: 7 },
  metricLabel: { fontSize: 9, letterSpacing: 0.65, fontFamily: 'Inter_600SemiBold' },
  metricValue: { fontSize: 18, lineHeight: 23 },
  metricValueMultiLine: { fontSize: 15, lineHeight: 19 },
  metricDetail: { fontSize: 10, lineHeight: 14 },
  panel: { width: '100%', maxWidth: 720, borderWidth: 1, borderRadius: 17, padding: 15, gap: 14 },
  chartPanel: { paddingHorizontal: 8, paddingVertical: 10, gap: 8 },
  panelHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 9 },
  rangeTag: { fontSize: 9, letterSpacing: 0.9, fontFamily: 'Inter_700Bold' },
  chartCaption: { fontSize: 10, lineHeight: 15 },
  emptyChart: { minHeight: 130, alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 15 },
  rulesPanel: { width: '100%', maxWidth: 720, borderWidth: 1, borderRadius: 16, paddingHorizontal: 15, paddingVertical: 14 },
  rulesToggle: { minHeight: 28, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  rulesTitleGroup: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rulesContent: { gap: 12, paddingTop: 15 },
  ruleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  ruleIndex: { width: 22, fontSize: 10, paddingTop: 2 },
  ruleText: { flex: 1, fontSize: 12, lineHeight: 18 },
  ruleDisclaimer: { fontSize: 12, lineHeight: 18, borderTopWidth: 1, paddingTop: 11, marginTop: 2 },
  notificationPanel: { width: '100%', maxWidth: 720, borderWidth: 1, borderRadius: 16, padding: 15, gap: 10 },
  notificationRow: { minHeight: 70, borderWidth: 1, borderRadius: 12, padding: 11, flexDirection: 'row', alignItems: 'center', gap: 12 },
  notificationCopy: { flex: 1, gap: 4 },
  notificationTitle: { fontSize: 12, lineHeight: 17 },
  notificationHint: { fontSize: 10, lineHeight: 14 },
  notificationSwitch: { width: 43, height: 25, borderWidth: 1, borderRadius: 13, padding: 3, justifyContent: 'center' },
  notificationThumb: { width: 17, height: 17, borderRadius: 9 },
  notificationSettingsButton: { minHeight: 42, borderWidth: 1, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  notificationSettingsText: { fontSize: 10, letterSpacing: 0.5 },
  deliveryRefreshButton: { width: 36, height: 36, borderWidth: 1, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  deliveryStatusPanel: { width: '100%', maxWidth: 720, borderWidth: 1, borderRadius: 16, padding: 11, gap: 8 },
  deliveryStatusMessage: { minHeight: 38, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 8 },
  deliveryStatusSuccess: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1, borderRadius: 11, paddingHorizontal: 10, paddingVertical: 8 },
  deliveryStatusSuccessText: { fontSize: 12, lineHeight: 16 },
  deliveryStatusCard: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
  deliveryStatusHeader: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  deliveryStatusBadge: { overflow: 'hidden', borderRadius: 9, paddingHorizontal: 8, paddingVertical: 4, fontSize: 9, letterSpacing: 0.5, fontFamily: 'Inter_700Bold' },
  deliveryStatusMeta: { fontSize: 9, lineHeight: 14 },
  deliveryStatusExplanation: { fontSize: 11, lineHeight: 16, fontFamily: 'Inter_600SemiBold' },
  deliveryStatusReason: { fontSize: 10, lineHeight: 14 },
  refreshButton: { width: '100%', maxWidth: 720, minHeight: 49, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  refreshNote: { width: '100%', maxWidth: 720, textAlign: 'center', fontSize: 11, lineHeight: 17 },
  noticeCard: { width: '100%', maxWidth: 720, flexDirection: 'row', gap: 11, borderWidth: 1, borderRadius: 14, padding: 14, marginTop: 1 },
  noticeText: { flex: 1, fontSize: 12, lineHeight: 18 },
  strategySelector: { width: '100%', maxWidth: 720, gap: 7, zIndex: 2 },
  selectorLabel: { fontSize: 9, letterSpacing: 1 },
  strategySelectorButton: { minHeight: 60, width: '100%', borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  selectorCopy: { flex: 1, gap: 3 },
  selectorValue: { fontSize: 12, letterSpacing: 0.55 },
  selectorSubtitle: { fontSize: 10, lineHeight: 14 },
  strategyOptions: { width: '100%', borderWidth: 1, borderRadius: 14, paddingHorizontal: 9, paddingVertical: 5 },
  strategyOption: { minHeight: 58, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 9, borderBottomWidth: StyleSheet.hairlineWidth },
  strategyMeta: { fontSize: 11, lineHeight: 16 },
});
