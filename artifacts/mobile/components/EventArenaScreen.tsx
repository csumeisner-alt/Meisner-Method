import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  DeviceEventEmitter,
  Image,
  ImageBackground,
  Modal,
  Platform,
  ScrollView,
  Share,
  Text,
  TextInput,
  useWindowDimensions,
  TouchableOpacity,
  View,
} from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Network from 'expo-network';
import { Feather } from '@expo/vector-icons';
import ViewShot from 'react-native-view-shot';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getEventArenaLeaderboard } from '@workspace/api-client-react';
import { AmericanModeContext } from '@/contexts/AmericanModeContext';
import { useColors } from '@/hooks/useColors';
import { BottomTabBar } from '@/components/BottomTabBar';
import { EventArenaOverview } from '@/components/EventArenaOverview';
import { PortfolioLineChart } from '@/components/PaperCharts';
import { PaperChallengeLeaderboard } from '@/components/PaperChallengeLeaderboard';
import { PaperChallengeMilestoneBadges } from '@/components/PaperChallengeMilestoneBadges';
import { PaperEventShareCard } from '@/components/PaperEventShareCard';
import {
  getEventArenaCountdown,
  getEventArenaParticipation,
  getEventArenaPerformance,
  type EventArenaAccountData,
} from '@/lib/eventArenaHome';
import {
  getPaperChallengeMilestones,
  getPaperChallengeArchiveChartWidth,
  getCurrentUserEventArenaRank,
  getPaperChallengeWindow,
  isMountainChampionshipTransferLocked,
  isPaperChallengeConfiguration,
  LEGACY_PAPER_CHALLENGE_ARTWORK_ID,
  loadPaperChallengeStore,
  MOUNTAIN_CHAMPIONSHIP_TRANSFER_LOCK_MESSAGE,
  sortPaperChallengeHistory,
  ensurePaperChallengeAccount,
  updatePaperChallengeStore,
  updatePaperChallengeArchiveRank,
  withdrawUpcomingPaperChallenge,
  type PaperChallengeEnrollment,
  type PaperChallengeConfiguration,
  type PaperChallengeStore,
  type PaperChallengeSummary,
} from '@/lib/paperChallenge';
import { EVENT_ARENA_ARTWORK_SOURCES } from '@/lib/eventArenaArtwork';
import {
  INITIAL_BALANCE,
  createAccountValueSnapshot,
  parseAccountValueSnapshots,
  upsertAccountValueSnapshot,
  type PaperLot,
} from '@/lib/paperMath';
import {
  EVENT_ACCOUNT_VALUE_SNAPSHOT_INTERVAL_MS,
  PAPER_VALUE_SNAPSHOT_KEY,
  updatePaperAccountValueSnapshots,
} from '@/lib/paperValueSnapshotStore';
import {
  getEventArenaPreloadState,
  eventArenaQuotePrices,
  mergeEventArenaPreloadQuotes,
  subscribeEventArenaPreload,
  refreshEventArenaQuotes,
} from '@/lib/eventArenaPreload';
import {
  getPaperPortfolioPreloadState,
  mergePaperPreloadQuotes,
  PAPER_QUOTE_CACHE_KEY,
  parsePaperQuoteCache,
  persistPaperPreloadQuotes,
  requestPaperPreloadQuote,
} from '@/lib/paperPortfolioPreload';
import { applyEventCashTransfer } from '@/lib/eventArenaTransfers';
import { getInstallationId } from '@/lib/installation';
import {
  createEventArenaDeviceSyncSender,
  EVENT_ARENA_DEVICE_TOKEN_KEY,
  getEventArenaParticipantId,
  syncStoredEventArenaDeviceSnapshot,
} from '@/lib/eventArenaDeviceSync';
import { getRegularEventCalendarError } from '@/lib/paperChallengeCalendar';
import { LightningRoundInvitation } from '@/components/LightningRoundInvitation';
import { EventArenaTransferLockNotice } from '@/components/EventArenaTransferLockNotice';
import { useRetainedTabScroll } from '@/lib/useRetainedTabScroll';
import { didNetworkReconnect, isNetworkOffline } from '@/lib/networkConnectivity';

const PAPER_CACHE_KEY = '@stocksense/paper_v2';
const EVENT_ARENA_CASH_HISTORY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const EVENT_ARENA_RANK_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const EVENT_ARENA_CASH_REFRESH_INTERVAL_MS = 120_000;
const EVENT_ARENA_BACKGROUND_REFRESH_INTERVAL_MS = 60_000;
const BASE_URL = `https://${process.env.EXPO_PUBLIC_DOMAIN}`;

async function syncPairedEventArenaState(): Promise<boolean> {
  if (!await AsyncStorage.getItem(EVENT_ARENA_DEVICE_TOKEN_KEY)) return true;
  try {
    await syncStoredEventArenaDeviceSnapshot(
      AsyncStorage,
      createEventArenaDeviceSyncSender(BASE_URL),
    );
    return true;
  } catch {
    return false;
  }
}

type Section = 'competition' | 'leaderboard' | 'trades' | 'past';
type StoredPaperCache = Partial<EventArenaAccountData> & { activeId?: string; lots?: PaperLot[] };
type EventCashNotification = {
  id: string;
  eventId: string;
  senderAlias: string;
  amount: number;
  createdAt: string;
  readAt: string | null;
};
type EventCashSentTransfer = {
  id: string;
  eventId: string;
  recipientAlias: string;
  amount: number;
  createdAt: string;
  readAt: string | null;
};
type SavedEventConfiguration = PaperChallengeConfiguration & {
  eventId: string;
  startAtMs: number;
  endAtMs: number;
};

async function fetchSavedEventConfiguration(
  event: ReturnType<typeof getPaperChallengeWindow>,
): Promise<SavedEventConfiguration> {
  const response = await fetch(
    `${BASE_URL}/api/event-arena/${encodeURIComponent(event.id)}/config`,
    { method: 'POST' },
  );
  if (!response.ok) throw new Error('Event configuration could not be saved.');
  const payload = await response.json() as unknown;
  if (!isPaperChallengeConfiguration(payload)) {
    throw new Error('The saved event configuration is invalid.');
  }
  const saved = payload as SavedEventConfiguration;
  if (
    saved.eventId !== event.id
    || saved.artworkId !== (event.artworkId ?? LEGACY_PAPER_CHALLENGE_ARTWORK_ID)
    || saved.startAtMs !== event.startAtMs
    || saved.endAtMs !== event.endAtMs
  ) throw new Error('The saved event configuration does not match this event.');
  return saved as SavedEventConfiguration;
}

const SECTIONS: { id: Section; label: string }[] = [
  { id: 'competition', label: 'Competition' },
  { id: 'leaderboard', label: 'Leaderboard' },
  { id: 'trades', label: 'My Trades' },
  { id: 'past', label: 'Past Events' },
];
const EVENT_ARENA_SECTION_ICON_SOURCES = {
  default: {
    competition: require('../assets/event-arena-section-tabs/default-competition.png'),
    leaderboard: require('../assets/event-arena-section-tabs/default-leaderboard.png'),
    trades: require('../assets/event-arena-section-tabs/default-trades.png'),
    past: require('../assets/event-arena-section-tabs/default-past.png'),
  },
  patriot: {
    competition: require('../assets/event-arena-section-tabs/patriot-competition.png'),
    leaderboard: require('../assets/event-arena-section-tabs/patriot-leaderboard.png'),
    trades: require('../assets/event-arena-section-tabs/patriot-trades.png'),
    past: require('../assets/event-arena-section-tabs/patriot-past.png'),
  },
  neonGucci: {
    competition: require('../assets/event-arena-section-tabs/neon-gucci-competition.png'),
    leaderboard: require('../assets/event-arena-section-tabs/neon-gucci-leaderboard.png'),
    trades: require('../assets/event-arena-section-tabs/neon-gucci-trades.png'),
    past: require('../assets/event-arena-section-tabs/neon-gucci-past.png'),
  },
};
const SECTION_TAB_GAP = 4;
const SECTION_TAB_MIN_HEIGHT = 60;
const SECTION_TAB_ICON_SIZE = 36;
const SECTION_TAB_NEON_ART_HEIGHT = 56;
const SECTION_TAB_LABEL_SIZE = 10;

const money = (value: number) =>
  `${value < 0 ? '−' : ''}$${Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dateRange = (start: number, end: number) =>
  `${new Date(start).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}–${new Date(end).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;

async function ensureStoredEventAccount(enrollment: PaperChallengeEnrollment) {
  const raw = await AsyncStorage.getItem(PAPER_CACHE_KEY);
  const cache = raw ? JSON.parse(raw) as StoredPaperCache : {};
  const createdAt = new Date().toISOString();
  const accounts = Array.isArray(cache.accounts) && cache.accounts.length > 0
    ? cache.accounts
    : [1, 2, 3].map((number) => ({
        id: `paper-strategy-${number}`,
        name: `Strategy ${number}`,
        cash: INITIAL_BALANCE,
        createdAt,
      }));
  const state = ensurePaperChallengeAccount(enrollment, {
    accounts,
    positions: Array.isArray(cache.positions) ? cache.positions : [],
    transactions: Array.isArray(cache.transactions) ? cache.transactions : [],
    orders: Array.isArray(cache.orders) ? cache.orders : [],
    lots: Array.isArray(cache.lots) ? cache.lots : [],
  });
  await AsyncStorage.setItem(PAPER_CACHE_KEY, JSON.stringify({
    ...cache,
    ...state,
    activeId: enrollment.accountId,
  }));
}

export function EventArenaScreen() {
  const calendarError = getRegularEventCalendarError();
  if (calendarError) return <EventArenaCalendarUnavailable message={calendarError} />;
  return <EventArenaScreenContent />;
}

function EventArenaCalendarUnavailable({ message }: { message: string }) {
  const colors = useColors();
  return (
    <View style={{ flex: 1, justifyContent: 'space-between', backgroundColor: colors.background }}>
      <View style={{ flex: 1, justifyContent: 'center', paddingHorizontal: 24 }}>
        <Text style={{ color: colors.destructive, fontFamily: 'Inter_700Bold', fontSize: 19 }}>
          Event Arena is temporarily unavailable
        </Text>
        <Text testID="event-arena-calendar-error" accessibilityRole="alert" style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 20, marginTop: 10 }}>
          {message}
        </Text>
      </View>
      <BottomTabBar />
    </View>
  );
}

function EventArenaScreenContent() {
  const colors = useColors();
  const themeContext = useContext(AmericanModeContext);
  const sectionTabTheme = themeContext?.neonGucciActive
    ? 'neonGucci'
    : themeContext?.isActive
      ? 'patriot'
      : 'default';
  const isNeonGucciTheme = sectionTabTheme === 'neonGucci';
  const router = useRouter();
  const params = useLocalSearchParams<{ section?: string | string[]; eventId?: string | string[] }>();
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const initialPreload = getEventArenaPreloadState();
  const [section, setSection] = useState<Section>('competition');
  const [store, setStore] = useState<PaperChallengeStore>(() => initialPreload.ready
    ? initialPreload.store
    : { enrollment: null, lightningEnrollment: null, history: [] });
  const [storeState, setStoreState] = useState<'loading' | 'ready' | 'error'>(initialPreload.ready ? 'ready' : 'loading');
  const [accountData, setAccountData] = useState<EventArenaAccountData>(() => initialPreload.ready
    ? initialPreload.accountData
    : {
    accounts: [],
    positions: [],
    transactions: [],
    orders: [],
    snapshots: [],
  });
  const [accountDataReady, setAccountDataReady] = useState(initialPreload.ready);
  const [quotes, setQuotes] = useState<Record<string, number>>(() => eventArenaQuotePrices(initialPreload.quotes));
  const [accountLoading, setAccountLoading] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [chartHistoryError, setChartHistoryError] = useState('');
  const [eventConfigurationError, setEventConfigurationError] = useState('');
  const [savedEventConfiguration, setSavedEventConfiguration] = useState<SavedEventConfiguration | null>(null);
  const [cashNotifications, setCashNotifications] = useState<EventCashNotification[]>([]);
  const [cashSentTransfers, setCashSentTransfers] = useState<EventCashSentTransfer[]>([]);
  const [cashHistoryDirection, setCashHistoryDirection] = useState<'received' | 'sent'>('received');
  const [cashHistoryEventId, setCashHistoryEventId] = useState('');
  const [cashNotificationsUnread, setCashNotificationsUnread] = useState(0);
  const [cashNotificationsOpen, setCashNotificationsOpen] = useState(false);
  const [cashTransferLockNoticeOpen, setCashTransferLockNoticeOpen] = useState(false);
  const [cashNotificationsLoading, setCashNotificationsLoading] = useState(false);
  const [cashNotificationsError, setCashNotificationsError] = useState('');
  const [saving, setSaving] = useState(false);
  const [withdrawConfirmationOpen, setWithdrawConfirmationOpen] = useState(false);
  const [withdrawError, setWithdrawError] = useState('');
  const [joinAliasOpen, setJoinAliasOpen] = useState(false);
  const [joinAliasDraft, setJoinAliasDraft] = useState('');
  const [joinAliasError, setJoinAliasError] = useState('');
  const [rank, setRank] = useState<number | null>(null);
  const [sortMode, setSortMode] = useState<'date' | 'top'>('date');
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [selectedPastEventId, setSelectedPastEventId] = useState<string | null>(null);
  const pastListScroll = useRetainedTabScroll(
    'event-arena:past-list',
    section === 'past' && !selectedPastEventId,
  );
  const pastDetailScroll = useRetainedTabScroll(
    'event-arena:past-detail',
    section === 'past' && !!selectedPastEventId,
  );
  const eventTradesScroll = useRetainedTabScroll(
    'event-arena:trades',
    section === 'trades',
  );
  const [imageShareEvent, setImageShareEvent] = useState<PaperChallengeSummary | null>(null);
  const [sharingImage, setSharingImage] = useState(false);
  const imageRef = useRef<ViewShot | null>(null);
  const accountRefreshInFlightRef = useRef(false);
  const accountRefreshForceQueuedRef = useRef(false);
  const refreshAccountDataRef = useRef<(forceQuoteRefresh?: boolean, showRefreshIndicator?: boolean) => Promise<void>>(
    async () => {},
  );
  const storeReadInFlightRef = useRef(false);
  const storeHasLoadedRef = useRef(initialPreload.ready);
  const accountDataHasLoadedRef = useRef(initialPreload.ready);
  const transferRefreshInFlightRef = useRef(false);
  const cashNotificationRequestSequenceRef = useRef(0);
  const lastCashNotificationsRefreshAtRef = useRef(0);
  const [now, setNow] = useState(Date.now());
  const [isScreenFocused, setIsScreenFocused] = useState(false);
  const nowRef = useRef(now);
  nowRef.current = now;

  useEffect(() => subscribeEventArenaPreload((state) => {
    if (!state.ready) return;
    setQuotes((current) => ({ ...current, ...eventArenaQuotePrices(state.quotes) }));
    if (!storeHasLoadedRef.current) {
      storeHasLoadedRef.current = true;
      setStore(state.store);
      setStoreState('ready');
    }
    if (!accountDataHasLoadedRef.current) {
      accountDataHasLoadedRef.current = true;
      setAccountData(state.accountData);
      setAccountDataReady(true);
    }
  }), []);
  const currentWindow = getPaperChallengeWindow(now);
  const hasCurrentEnrollment = store.enrollment?.eventId === currentWindow.id;
  const enrollment = hasCurrentEnrollment ? store.enrollment : null;
  const requestedLeaderboardEventId = Array.isArray(params.eventId) ? params.eventId[0] : params.eventId;
  const requestedArchivedEvent = requestedLeaderboardEventId
    ? store.history.find((event) => event.eventId === requestedLeaderboardEventId) ?? null
    : null;
  const leaderboardEvent = requestedLeaderboardEventId === currentWindow.id
    ? {
        ...currentWindow,
        ...(savedEventConfiguration?.eventId === currentWindow.id
          ? savedEventConfiguration
          : {}),
        ...(store.enrollment?.eventId === currentWindow.id
          ? {
              artworkId: store.enrollment.artworkId ?? currentWindow.artworkId,
              eventType: store.enrollment.eventType ?? currentWindow.eventType,
              startingBalance: store.enrollment.startingBalance ?? currentWindow.startingBalance,
              rankingDirection: store.enrollment.rankingDirection ?? currentWindow.rankingDirection,
           purchaseLimit: store.enrollment.purchaseLimit ?? currentWindow.purchaseLimit,
            }
          : {}),
      }
    : requestedArchivedEvent
      ? {
          id: requestedArchivedEvent.eventId,
          startAtMs: requestedArchivedEvent.eventStartAtMs,
          endAtMs: requestedArchivedEvent.eventEndAtMs,
          phase: 'ended' as const,
          artworkId: requestedArchivedEvent.artworkId,
          eventType: requestedArchivedEvent.eventType,
          startingBalance: requestedArchivedEvent.startingBalance ?? requestedArchivedEvent.startEquity,
          rankingDirection: requestedArchivedEvent.rankingDirection,
          purchaseLimit: requestedArchivedEvent.purchaseLimit,
        }
      : currentWindow;
  const currentDisplayEvent = hasCurrentEnrollment
    ? {
        ...currentWindow,
        artworkId: enrollment?.artworkId ?? currentWindow.artworkId,
        eventType: enrollment?.eventType ?? currentWindow.eventType,
        startingBalance: enrollment?.startingBalance ?? currentWindow.startingBalance,
        rankingDirection: enrollment?.rankingDirection ?? currentWindow.rankingDirection,
        purchaseLimit: enrollment?.purchaseLimit ?? currentWindow.purchaseLimit,
      }
    : savedEventConfiguration?.eventId === currentWindow.id
      ? { ...currentWindow, ...savedEventConfiguration }
      : currentWindow;
  const leaderboardEnrollment = store.enrollment?.eventId === leaderboardEvent.id
    ? store.enrollment
    : null;
  const participantAlias = enrollment?.leaderboardAlias?.trim();
  const participation = getEventArenaParticipation(currentWindow, store.enrollment, now);
  const countdown = getEventArenaCountdown(currentWindow, now);
  const performance = enrollment
    ? getEventArenaPerformance(enrollment, currentWindow, accountData, quotes, now)
    : null;
  const sortedHistory = useMemo(
    () => sortPaperChallengeHistory(store.history, sortMode),
    [store.history, sortMode],
  );
  const selectedPastEvent = store.history.find((event) => event.eventId === selectedPastEventId) ?? null;

  useEffect(() => {
    const event = selectedPastEvent;
    const nowMs = Date.now();
    if (
      section !== 'past'
      || storeState !== 'ready'
      || !event
      || event.finalRank != null
      || event.leaderboardOptedIn !== true
      || event.eventEndAtMs > nowMs
      || nowMs - event.eventEndAtMs >= EVENT_ARENA_RANK_RETENTION_MS
    ) return;

    let cancelled = false;
    void (async () => {
      try {
        const installationId = await getEventArenaParticipantId(AsyncStorage, getInstallationId);
        const leaderboard = await getEventArenaLeaderboard(event.eventId, {
          headers: { 'X-Event-Arena-Installation-Id': installationId },
        });
        const finalRank = getCurrentUserEventArenaRank(leaderboard.entries);
        if (!finalRank || cancelled) return;

        const updated = await updatePaperChallengeStore(
          (current) => updatePaperChallengeArchiveRank(current, event.eventId, finalRank),
          {
            getItem: (key) => AsyncStorage.getItem(key),
            setItem: (key, value) => AsyncStorage.setItem(key, value),
          },
        );
        if (cancelled) return;
        setStore(updated);
        void syncPairedEventArenaState();
      } catch {
        // Keep the archived result readable and allow another refresh next time it is opened.
      }
    })();

    return () => { cancelled = true; };
  }, [
    section,
    selectedPastEvent?.eventEndAtMs,
    selectedPastEvent?.eventId,
    selectedPastEvent?.finalRank,
    selectedPastEvent?.leaderboardOptedIn,
    storeState,
  ]);

  const readStore = useCallback(async () => {
    if (storeReadInFlightRef.current) return;
    storeReadInFlightRef.current = true;
    if (!storeHasLoadedRef.current) setStoreState('loading');
    try {
      const loadedStore = await loadPaperChallengeStore({
        getItem: (key) => AsyncStorage.getItem(key),
      });
      setStore((current) => JSON.stringify(current) === JSON.stringify(loadedStore)
        ? current
        : loadedStore);
      storeHasLoadedRef.current = true;
      setStoreState('ready');
    } catch {
      if (!storeHasLoadedRef.current) setStoreState('error');
    } finally {
      storeReadInFlightRef.current = false;
    }
  }, []);

  const refreshAccountData = useCallback(async (
    forceQuoteRefresh = false,
    showRefreshIndicator = false,
  ) => {
    if (accountRefreshInFlightRef.current) {
      if (forceQuoteRefresh) accountRefreshForceQueuedRef.current = true;
      return;
    }
    accountRefreshInFlightRef.current = true;
    if (showRefreshIndicator || !accountDataHasLoadedRef.current) setAccountLoading(true);
    setAccountError('');
    try {
      const [rawCache, rawSnapshots, rawQuoteCache] = await Promise.all([
        AsyncStorage.getItem(PAPER_CACHE_KEY),
        AsyncStorage.getItem(PAPER_VALUE_SNAPSHOT_KEY),
        AsyncStorage.getItem(PAPER_QUOTE_CACHE_KEY),
      ]);
      const cache = rawCache ? JSON.parse(rawCache) as StoredPaperCache : {};
      const snapshots = parseAccountValueSnapshots(rawSnapshots ? JSON.parse(rawSnapshots) : null);
      const cachedQuotes = parsePaperQuoteCache(rawQuoteCache);
      mergePaperPreloadQuotes(cachedQuotes);
      setQuotes((current) => {
        const next = { ...eventArenaQuotePrices(cachedQuotes), ...current };
        const currentKeys = Object.keys(current);
        return currentKeys.length === Object.keys(next).length
          && currentKeys.every((key) => current[key] === next[key])
          ? current
          : next;
      });
      const nextData: EventArenaAccountData = {
        accounts: Array.isArray(cache.accounts) ? cache.accounts : [],
        positions: Array.isArray(cache.positions) ? cache.positions : [],
        transactions: Array.isArray(cache.transactions) ? cache.transactions : [],
        orders: Array.isArray(cache.orders) ? cache.orders : [],
        snapshots,
      };
      setAccountData((current) => JSON.stringify(current) === JSON.stringify(nextData)
        ? current
        : nextData);
      accountDataHasLoadedRef.current = true;
      setAccountDataReady(true);
      const enrolledAccountIds = new Set(
        [store.enrollment?.accountId, store.lightningEnrollment?.accountId]
          .filter((accountId): accountId is string => !!accountId),
      );
      const eventPositions = nextData.positions.filter((item) =>
        enrolledAccountIds.has(item.accountId) && item.shares > 0,
      );
      const eventOrderSymbols = nextData.orders.filter((item) =>
        enrolledAccountIds.has(item.accountId) && item.status === 'pending',
      ).map((item) => item.symbol);
      const symbols = [...new Set([
        ...eventPositions.map((item) => item.symbol),
        ...eventOrderSymbols,
      ].map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))];
      const quoteRefresh = await refreshEventArenaQuotes(
        symbols,
        getPaperPortfolioPreloadState().quotes,
        requestPaperPreloadQuote,
        forceQuoteRefresh,
      );
      const refreshedQuotes = quoteRefresh.quotes;
      mergePaperPreloadQuotes(refreshedQuotes);
      mergeEventArenaPreloadQuotes(refreshedQuotes);
      setQuotes((current) => {
        const next = eventArenaQuotePrices(refreshedQuotes);
        const currentKeys = Object.keys(current);
        return currentKeys.length === Object.keys(next).length
          && currentKeys.every((key) => current[key] === next[key])
          ? current
          : next;
      });
      void persistPaperPreloadQuotes(AsyncStorage, getPaperPortfolioPreloadState().quotes);
      const enrollment = store.enrollment?.eventId === currentWindow.id
        ? store.enrollment
        : null;
      const snapshotAtMs = Date.now();
      if (
        enrollment
        && snapshotAtMs >= currentWindow.startAtMs
        && snapshotAtMs <= currentWindow.endAtMs
      ) {
        const snapshot = createAccountValueSnapshot(
          enrollment.accountId,
          nextData.accounts,
          nextData.positions,
          refreshedQuotes,
          new Date(snapshotAtMs).toISOString(),
          snapshotAtMs,
        );
        if (snapshot) {
          try {
            const snapshots = await updatePaperAccountValueSnapshots((current) =>
              upsertAccountValueSnapshot(
                current,
                snapshot,
                EVENT_ACCOUNT_VALUE_SNAPSHOT_INTERVAL_MS,
                snapshotAtMs,
              ),
            );
            setAccountData((current) => current.snapshots === snapshots
              ? current
              : { ...current, snapshots });
            setChartHistoryError('');
          } catch {
            setChartHistoryError('The account refreshed, but its latest chart sample could not be saved.');
          }
        }
      }
    } catch {
      setAccountError('Event account data could not be refreshed. Your saved trading data is unchanged.');
    } finally {
      accountRefreshInFlightRef.current = false;
      setAccountDataReady(true);
      setAccountLoading(false);
      if (accountRefreshForceQueuedRef.current) {
        accountRefreshForceQueuedRef.current = false;
        void Promise.resolve().then(() => refreshAccountDataRef.current(true));
      }
    }
  }, [
    accountData.positions.length,
    currentWindow.endAtMs,
    currentWindow.id,
    currentWindow.startAtMs,
    store.enrollment,
    store.lightningEnrollment,
  ]);
  refreshAccountDataRef.current = refreshAccountData;

  const refreshCashNotifications = useCallback(async (
    markRead = false,
    eventId = currentWindow.id,
  ) => {
    const isCurrentEvent = eventId === currentWindow.id;
    const currentEnrollment = isCurrentEvent && store.enrollment?.eventId === eventId
      ? store.enrollment
      : null;
    if (
      (isCurrentEvent && (!currentEnrollment || currentWindow.phase !== 'active'))
      || (isCurrentEvent && isMountainChampionshipTransferLocked(
        currentWindow.eventType,
        currentWindow.id,
        currentWindow.endAtMs,
        nowRef.current,
      ))
      || (transferRefreshInFlightRef.current && !markRead)
    ) return;
    transferRefreshInFlightRef.current = true;
    lastCashNotificationsRefreshAtRef.current = Date.now();
    const requestSequence = ++cashNotificationRequestSequenceRef.current;
    setCashNotificationsLoading(true);
    setCashNotificationsError('');
    try {
      const installationId = await getEventArenaParticipantId(AsyncStorage, getInstallationId);
      const response = await fetch(
        `${BASE_URL}/api/event-arena/${encodeURIComponent(eventId)}/transfers`,
        { headers: {
          'X-Event-Arena-Installation-Id': installationId,
          'X-Event-Arena-Mark-Read': String(markRead),
        } },
      );
      if (!response.ok) throw new Error('Cash notifications could not be loaded.');
      const result = await response.json() as {
        notifications?: EventCashNotification[];
        sentTransfers?: Array<Omit<EventCashSentTransfer, 'readAt'> & { readAt?: string | null }>;
      };
      const notifications = Array.isArray(result.notifications)
        ? result.notifications.filter((item) =>
          item
          && item.eventId === eventId
          && typeof item.id === 'string'
          && typeof item.senderAlias === 'string'
          && Number.isFinite(item.amount)
          && typeof item.createdAt === 'string',
        )
        : [];
      const sentTransfers = Array.isArray(result.sentTransfers)
        ? result.sentTransfers.filter((item) =>
          item
          && item.eventId === eventId
          && typeof item.id === 'string'
          && typeof item.recipientAlias === 'string'
          && Number.isFinite(item.amount)
          && typeof item.createdAt === 'string',
        ).map((item) => ({ ...item, readAt: typeof item.readAt === 'string' ? item.readAt : null }))
        : [];
      let accountChanged = false;
      if (isCurrentEvent && currentEnrollment) {
        for (const notification of notifications) {
          const applied = await applyEventCashTransfer({
            accountId: currentEnrollment.accountId,
            transferId: notification.id,
            amount: notification.amount,
            direction: 'received',
          }, {
            getItem: (key) => AsyncStorage.getItem(key),
            setItem: (key, value) => AsyncStorage.setItem(key, value),
          });
          accountChanged ||= applied.applied;
        }
      }
      if (requestSequence === cashNotificationRequestSequenceRef.current) {
        setCashNotifications(notifications);
        setCashSentTransfers(sentTransfers);
        if (isCurrentEvent) {
          setCashNotificationsUnread(notifications.filter((item) => !item.readAt).length);
        }
      }
      if (accountChanged) {
        await refreshAccountData();
        if (!await syncPairedEventArenaState()) {
          setCashNotificationsError('The transfer was saved locally, but the shared account did not sync.');
        }
      }
    } catch (error) {
      if (requestSequence === cashNotificationRequestSequenceRef.current) {
        setCashNotificationsError(error instanceof Error ? error.message : 'Cash notifications could not be loaded.');
      }
    } finally {
      if (requestSequence === cashNotificationRequestSequenceRef.current) {
        setCashNotificationsLoading(false);
        transferRefreshInFlightRef.current = false;
      }
    }
  }, [currentWindow.endAtMs, currentWindow.eventType, currentWindow.id, currentWindow.phase, refreshAccountData, store.enrollment]);

  const openCashHistory = (eventId: string) => {
    if (eventId === currentWindow.id && isMountainChampionshipTransferLocked(
      currentWindow.eventType,
      currentWindow.id,
      currentWindow.endAtMs,
      now,
    )) {
      setCashTransferLockNoticeOpen(true);
      return;
    }
    setCashHistoryEventId(eventId);
    setCashHistoryDirection('received');
    setCashNotifications([]);
    setCashSentTransfers([]);
    setCashNotificationsError('');
    setCashNotificationsOpen(true);
    void refreshCashNotifications(true, eventId);
  };

  const sendEventCash = useCallback(async (args: {
    recipientParticipantToken: string;
    amount: number;
    availableCash: number;
    idempotencyKey: string;
    cancelledOrderIds: string[];
  }) => {
    const currentEnrollment = store.enrollment?.eventId === currentWindow.id ? store.enrollment : null;
    if (isMountainChampionshipTransferLocked(
      currentWindow.eventType,
      currentWindow.id,
      currentWindow.endAtMs,
      now,
    )) {
      setCashTransferLockNoticeOpen(true);
      throw new Error(MOUNTAIN_CHAMPIONSHIP_TRANSFER_LOCK_MESSAGE);
    }
    if (!currentEnrollment || currentWindow.phase !== 'active' || !currentEnrollment.leaderboardOptedIn) {
      throw new Error('Cash transfers are available only to active event participants.');
    }
    const installationId = await getEventArenaParticipantId(AsyncStorage, getInstallationId);
    const response = await fetch(`${BASE_URL}/api/event-arena/${encodeURIComponent(currentWindow.id)}/transfers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        installationId,
        recipientParticipantToken: args.recipientParticipantToken,
        amount: args.amount,
        availableCash: args.availableCash,
        idempotencyKey: args.idempotencyKey,
      }),
    });
    const result = await response.json().catch(() => ({})) as {
      error?: string;
      transfer?: { id?: string; amount?: number };
    };
    if (!response.ok || typeof result.transfer?.id !== 'string') {
      throw new Error(result.error || 'Cash was not confirmed. Retry this transfer.');
    }
    await applyEventCashTransfer({
      accountId: currentEnrollment.accountId,
      transferId: result.transfer.id,
      amount: Number(result.transfer.amount),
      direction: 'sent',
      cancelledOrderIds: args.cancelledOrderIds,
    }, {
      getItem: (key) => AsyncStorage.getItem(key),
      setItem: (key, value) => AsyncStorage.setItem(key, value),
    });
    await refreshAccountData();
    if (!await syncPairedEventArenaState()) {
      setCashNotificationsError('The transfer was saved locally, but the shared account did not sync.');
    }
    void refreshCashNotifications(false);
  }, [currentWindow.endAtMs, currentWindow.eventType, currentWindow.id, currentWindow.phase, now, refreshAccountData, refreshCashNotifications, store.enrollment]);

  useEffect(() => {
    void readStore();
  }, [readStore]);

  useEffect(() => {
    if (!isScreenFocused) return;
    let appIsActive = AppState.currentState === 'active';
    let knownOffline: boolean | null = null;
    const refreshInBackground = (forceQuoteRefresh = false) => {
      if (!appIsActive) return;
      setNow(Date.now());
      void readStore();
      void refreshAccountData(forceQuoteRefresh);
    };
    const updateNetworkState = (state: Network.NetworkState) => {
      const offline = isNetworkOffline(state);
      const reconnected = didNetworkReconnect(knownOffline, offline);
      knownOffline = offline;
      if (reconnected) refreshInBackground(true);
    };
    let receivedNetworkEvent = false;
    const networkSubscription = Network.addNetworkStateListener((state) => {
      receivedNetworkEvent = true;
      updateNetworkState(state);
    });
    void Network.getNetworkStateAsync().then((state) => {
      if (!receivedNetworkEvent) updateNetworkState(state);
    }).catch(() => {});
    refreshInBackground(true);
    const interval = setInterval(refreshInBackground, EVENT_ARENA_BACKGROUND_REFRESH_INTERVAL_MS);
    const appStateSubscription = AppState.addEventListener('change', (state) => {
      const resumed = !appIsActive && state === 'active';
      appIsActive = state === 'active';
      if (resumed) refreshInBackground(true);
    });
    return () => {
      clearInterval(interval);
      appStateSubscription.remove();
      networkSubscription.remove();
    };
  }, [accountData.positions.length, isScreenFocused, readStore, refreshAccountData]);

  useFocusEffect(useCallback(() => {
    setIsScreenFocused(true);
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      clearInterval(timer);
      setIsScreenFocused(false);
    };
  }, []));

  useEffect(() => {
    const requestedSection = Array.isArray(params.section) ? params.section[0] : params.section;
    if (requestedSection === 'leaderboard') setSection('leaderboard');
  }, [params.section]);

  useEffect(() => {
    if (storeState !== 'ready') return;
    let cancelled = false;
    setEventConfigurationError('');
    void (async () => {
      try {
        const saved = await fetchSavedEventConfiguration(currentWindow);
        if (!cancelled) setSavedEventConfiguration(saved);
      } catch {
        if (!cancelled) {
          setEventConfigurationError('The shared event rules could not be confirmed. Your local enrollment remains saved.');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [currentWindow.artworkId, currentWindow.endAtMs, currentWindow.id, currentWindow.startAtMs, storeState]);

  useEffect(() => {
    if (!isScreenFocused || storeState !== 'ready' || !enrollment || currentWindow.phase !== 'active') return;
    let interval: ReturnType<typeof setInterval> | undefined;
    const runRefresh = () => {
      lastCashNotificationsRefreshAtRef.current = Date.now();
      void refreshCashNotifications(false);
    };
    const remaining = Math.max(
      0,
      EVENT_ARENA_CASH_REFRESH_INTERVAL_MS
        - (Date.now() - lastCashNotificationsRefreshAtRef.current),
    );
    const timeout = setTimeout(() => {
      runRefresh();
      interval = setInterval(runRefresh, EVENT_ARENA_CASH_REFRESH_INTERVAL_MS);
    }, remaining);
    return () => {
      clearTimeout(timeout);
      if (interval) clearInterval(interval);
    };
  }, [currentWindow.phase, enrollment?.accountId, isScreenFocused, refreshCashNotifications, storeState]);

  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener('eventArenaCashReceived', (payload: { eventId?: string; accountId?: string }) => {
      if (payload.eventId === currentWindow.id && payload.accountId === store.enrollment?.accountId) {
        void refreshAccountData();
      }
    });
    return () => subscription.remove();
  }, [currentWindow.id, refreshAccountData, store.enrollment?.accountId]);

  useEffect(() => {
    if (storeState !== 'ready') return;
    let cancelled = false;
    void (async () => {
      try {
        const currentEnrollment = store.enrollment?.eventId === currentWindow.id ? store.enrollment : null;
        if (
          currentEnrollment
          && (currentWindow.phase !== 'upcoming' || currentEnrollment.startEquity !== null)
        ) {
          await ensureStoredEventAccount(currentEnrollment);
        }
        if (!cancelled) await refreshAccountData();
      } catch {
        if (!cancelled) setAccountError('The isolated event account could not be loaded. Your saved trading data is unchanged.');
      }
    })();
    return () => { cancelled = true; };
  }, [currentWindow.id, currentWindow.phase, refreshAccountData, store.enrollment, storeState]);

  const joinEvent = async (rawAlias: string) => {
    const event = getPaperChallengeWindow(Date.now());
    if (saving || storeState !== 'ready' || event.phase === 'ended' || store.enrollment) return;
    const alias = rawAlias.trim();
    if (!alias || alias.length > 24) {
      setJoinAliasError('Enter an alias with 1–24 characters.');
      return;
    }
    setJoinAliasError('');
    setSaving(true);
    try {
      const configuration = await fetchSavedEventConfiguration(event);
      setSavedEventConfiguration(configuration);
      const newEnrollment: PaperChallengeEnrollment = {
        eventId: event.id,
        eventType: configuration.eventType,
        artworkId: configuration.artworkId,
        startingBalance: configuration.startingBalance,
        rankingDirection: configuration.rankingDirection,
        eventStartAtMs: event.startAtMs,
        eventEndAtMs: event.endAtMs,
        joinedAtMs: event.phase === 'upcoming' ? event.startAtMs : Date.now(),
        accountId: `paper-event:${event.id}`,
        accountName: 'Event Portfolio',
        startEquity: event.phase === 'upcoming' ? null : configuration.startingBalance,
        leaderboardAlias: alias,
        leaderboardOptedIn: true,
      };
      const updated = await updatePaperChallengeStore((current) => {
        if (event.phase === 'ended' || current.enrollment) return current;
        return { ...current, enrollment: newEnrollment };
      }, {
        getItem: (key) => AsyncStorage.getItem(key),
        setItem: (key, value) => AsyncStorage.setItem(key, value),
      });
      setStore(updated);
      if (updated.enrollment?.eventId === event.id) {
        if (!await syncPairedEventArenaState()) {
          setAccountError('Your signup is saved on this device, but could not sync to the paired device.');
        }
        setJoinAliasOpen(false);
        setJoinAliasError('');
        setSection('competition');
      }
    } catch {
      if (Platform.OS === 'web') {
        setJoinAliasError('Your event signup was not saved. Your enrollment is unchanged. Please try again.');
      } else {
        Alert.alert('Could not join', 'Your event enrollment was not saved. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  const withdrawUpcomingSignup = async () => {
    if (saving || storeState !== 'ready') return;
    const nowMs = Date.now();
    const updated = await updatePaperChallengeStore(
      (current) => withdrawUpcomingPaperChallenge(current, currentWindow.id, nowMs),
      {
        getItem: (key) => AsyncStorage.getItem(key),
        setItem: (key, value) => AsyncStorage.setItem(key, value),
      },
    );
    setStore(updated);
      if (!await syncPairedEventArenaState()) {
        setAccountError('Your withdrawal is saved on this device, but could not sync to the paired device.');
      }
  };

  const performWithdrawal = async () => {
    setSaving(true);
    setWithdrawError('');
    try {
      await withdrawUpcomingSignup();
      setWithdrawConfirmationOpen(false);
    } catch {
      const message = 'Your event signup is unchanged. Please try again.';
      if (Platform.OS === 'web') {
        setWithdrawError(message);
      } else {
        Alert.alert('Could not withdraw', message);
      }
    } finally {
      setSaving(false);
    }
  };

  const confirmWithdraw = () => {
    if (Platform.OS === 'web') {
      setWithdrawError('');
      setWithdrawConfirmationOpen(true);
      return;
    }
    Alert.alert(
      'Withdraw from this event?',
      'Your fresh event account will not be created when the event starts.',
      [
        { text: 'Keep signup', style: 'cancel' },
        {
          text: 'Withdraw',
          style: 'destructive',
          onPress: () => { void performWithdrawal(); },
        },
      ],
    );
  };

  const updateLeaderboardEnrollment = useCallback((nextEnrollment: PaperChallengeEnrollment | null) => {
    setStore((current) => ({ ...current, enrollment: nextEnrollment }));
  }, []);

  const shareSummary = async (event: PaperChallengeSummary) => {
    const symbols = event.symbolsTraded?.length ? event.symbolsTraded.join(', ') : 'No trades';
    const milestones = getPaperChallengeMilestones(event, store.history);
    const text = [
      `Meisner Method · ${event.eventType === 'green-bull-championship'
        ? 'Green Bull Championship'
        : event.eventType === 'bear-market-mayhem'
          ? 'Bear Market Mayhem'
          : event.eventType === 'one-stock-challenge'
            ? 'The One-Stock Challenge'
          : event.eventType === 'penny-stock-mayhem' ? 'Penny Stock Mayhem'
          : event.eventType === 'lightning-round' ? 'Lightning Round Results' : 'Event Arena Results'}`,
      dateRange(event.eventStartAtMs, event.eventEndAtMs),
      `Starting balance: ${money(event.startingBalance ?? event.startEquity)}`,
      `Ending balance: ${money(event.endEquity)}`,
      `Return: ${event.returnPercent >= 0 ? '+' : ''}${event.returnPercent.toFixed(2)}% (${money(event.netProfit)})`,
      `Trades: ${event.buyCount ?? 0} buys, ${event.sellCount ?? 0} sells`,
      `Realized P&L: ${money(event.realizedPnL)}`,
      `Symbols: ${symbols}`,
      ...(milestones.length > 0
        ? [`Milestones: ${milestones.join(', ')}`]
        : []),
    ].join('\n');
    try {
      await Share.share({ title: 'Event Arena Results', message: text });
    } catch {
      Alert.alert('Could not share', 'The device share sheet is unavailable right now.');
    }
  };

  const shareSummaryImage = async () => {
    const viewShot = imageRef.current;
    if (!viewShot || sharingImage || !imageShareEvent) return;
    setSharingImage(true);
    try {
      const uri = await viewShot.capture?.();
      if (!uri) throw new Error('The result card could not be rendered.');
      const Sharing = await import('expo-sharing');
      if (!(await Sharing.isAvailableAsync())) {
        Alert.alert('Sharing unavailable', 'Your device cannot share an image right now.');
        return;
      }
      await Sharing.shareAsync(uri, { mimeType: 'image/png', UTI: 'public.png', dialogTitle: 'Meisner Method Event Results' });
    } catch {
      Alert.alert('Could not share image', 'Please try again or share the text summary instead.');
    } finally {
      setSharingImage(false);
    }
  };

  const renderPastEventDetails = (event: PaperChallengeSummary) => {
    const equityHistory = event.equityHistory ?? [];
    const positions = event.finalPositions;
    const transactions = event.transactions;
    const metric = (label: string, value: string, valueColor = colors.foreground) => (
      <View key={label} style={{ flexGrow: 1, flexBasis: '46%', minWidth: 132, padding: 11, borderRadius: 11, backgroundColor: colors.background }}>
        <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10 }}>{label}</Text>
        <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: valueColor, fontFamily: 'Inter_700Bold', fontSize: 14, marginTop: 4 }}>{value}</Text>
      </View>
    );
    return (
      <ScrollView
        testID="event-arena-past-detail-scroll"
        ref={pastDetailScroll.ref}
        onScroll={pastDetailScroll.onScroll}
        scrollEventThrottle={pastDetailScroll.scrollEventThrottle}
        contentContainerStyle={{ padding: 16, paddingBottom: 30 }}
        showsVerticalScrollIndicator={false}
      >
        <TouchableOpacity
          testID="event-arena-past-detail-back"
          accessibilityRole="button"
          accessibilityLabel="Back to past events"
          onPress={() => setSelectedPastEventId(null)}
          style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, alignSelf: 'flex-start', paddingHorizontal: 8 }}
        >
          <Feather name="arrow-left" size={16} color={colors.primary} />
          <Text style={{ color: colors.primary, fontFamily: 'Inter_600SemiBold', fontSize: 12 }}>Past events</Text>
        </TouchableOpacity>
        <ImageBackground
          testID={`event-arena-past-artwork-${event.eventId}`}
          source={EVENT_ARENA_ARTWORK_SOURCES[event.artworkId ?? LEGACY_PAPER_CHALLENGE_ARTWORK_ID]}
          resizeMode="cover"
          imageStyle={{ borderRadius: 16, opacity: 0.68 }}
          style={{ overflow: 'hidden', marginTop: 8, borderRadius: 16, borderColor: colors.border, borderWidth: 1, backgroundColor: '#101720' }}
        >
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(7,12,20,0.58)' }} />
          <View testID={`event-arena-past-detail-${event.eventId}`} style={{ padding: 15, backgroundColor: 'rgba(8,13,21,0.45)' }}>
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_600SemiBold', fontSize: 10, letterSpacing: 0.7 }}>EVENT RESULTS · {event.eventId}</Text>
          <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 11, letterSpacing: 0.8, marginTop: 5 }}>
            {event.eventType === 'green-bull-championship'
              ? 'GREEN BULL CHAMPIONSHIP'
              : event.eventType === 'bear-market-mayhem'
                ? 'BEAR MARKET MAYHEM'
              : event.eventType === 'one-stock-challenge' ? 'THE ONE-STOCK CHALLENGE'
                : event.eventType === 'penny-stock-mayhem' ? 'PENNY STOCK MAYHEM'
                : event.eventType === 'lightning-round' ? 'LIGHTNING ROUND' : 'EVENT ARENA'}
          </Text>
          <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 18, marginTop: 5 }}>{dateRange(event.eventStartAtMs, event.eventEndAtMs)}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 13 }}>
          {metric('Starting value', money(event.startingBalance ?? event.startEquity))}
            {metric('Final value', money(event.endEquity))}
            {metric('Profit / loss', `${event.netProfit >= 0 ? '+' : ''}${money(event.netProfit)}`, event.netProfit >= 0 ? colors.buyColor : colors.sellColor)}
            {metric('Return', `${event.returnPercent >= 0 ? '+' : ''}${event.returnPercent.toFixed(2)}%`, event.returnPercent >= 0 ? colors.buyColor : colors.sellColor)}
            {metric('Completed trades', String(event.tradeCount))}
            {metric('Final rank', event.finalRank ? `#${event.finalRank}` : 'Unavailable')}
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`Share ${dateRange(event.eventStartAtMs, event.eventEndAtMs)} event summary`}
            onPress={() => { void shareSummary(event); }}
            style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, alignSelf: 'flex-start', paddingHorizontal: 4 }}
          >
            <Feather name="share" size={15} color={colors.primary} />
            <Text style={{ color: colors.primary, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>Share results</Text>
          </TouchableOpacity>
          </View>
        </ImageBackground>

        <View style={{ marginTop: 14, padding: 14, borderRadius: 15, backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }}>
          <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 14 }}>Recorded equity</Text>
          {equityHistory.length >= 2 ? (
            <>
              <PortfolioLineChart
                points={equityHistory}
                width={getPaperChallengeArchiveChartWidth(screenWidth)}
                height={180}
                referenceLine={{ value: event.startingBalance ?? event.startEquity, label: 'Start' }}
              />
              <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10 }}>
                {equityHistory.length} saved observations · missing periods are not estimated
              </Text>
            </>
          ) : (
            <Text testID="event-arena-past-equity-unavailable" style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11, lineHeight: 16, marginTop: 7 }}>
              {equityHistory.length === 1
                ? 'Only one equity observation was saved, so a chart period is unavailable.'
                : 'Equity history is unavailable for this event.'}
            </Text>
          )}
        </View>

        <View style={{ marginTop: 14, padding: 14, borderRadius: 15, backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }}>
          <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 14 }}>Positions at close</Text>
          {positions === undefined ? (
            <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11, lineHeight: 16, marginTop: 7 }}>Final positions are unavailable for this older event.</Text>
          ) : positions.length === 0 ? (
            <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11, marginTop: 7 }}>No positions were held when this event ended.</Text>
          ) : positions.map((position) => (
            <View key={position.symbol} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, paddingVertical: 10, borderTopWidth: 1, borderColor: colors.border }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 12 }}>{position.symbol}{position.positionType === 'short' ? ' · SHORT' : ''} · {position.shares} shares</Text>
                <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 3 }}>{position.companyName} · close {money(position.marketPrice)}</Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>{position.positionType === 'short' ? 'Liability ' : ''}{money(position.marketValue)}</Text>
                <Text style={{ color: position.unrealizedPnL >= 0 ? colors.buyColor : colors.sellColor, fontFamily: 'Inter_500Medium', fontSize: 10, marginTop: 3 }}>{position.unrealizedPnL >= 0 ? '+' : ''}{money(position.unrealizedPnL)}</Text>
              </View>
            </View>
          ))}
        </View>

        <View style={{ marginTop: 14, padding: 14, borderRadius: 15, backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }}>
          <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 14 }}>Completed trades</Text>
          {transactions === undefined ? (
            <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11, lineHeight: 16, marginTop: 7 }}>Trade records are unavailable for this older event.</Text>
          ) : transactions.length === 0 ? (
            <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11, marginTop: 7 }}>No completed trades were recorded for this event.</Text>
          ) : [...transactions].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).map((transaction, index) => {
            const net = transaction.realizedPnL === undefined ? null : transaction.realizedPnL - (transaction.fee ?? 0);
            return (
              <View key={transaction.id ?? `${transaction.date}-${transaction.symbol}-${index}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 9, borderTopWidth: 1, borderColor: colors.border }}>
                <Text style={{ width: 44, color: transaction.action === 'BUY' || transaction.action === 'BUY_TO_COVER' ? colors.primary : transaction.action === 'SELL' || transaction.action === 'SHORT_SELL' ? colors.destructive : colors.mutedForeground, fontFamily: 'Inter_700Bold', fontSize: 9 }}>{transaction.action}</Text>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>{transaction.symbol}{transaction.shares === undefined ? '' : ` · ${transaction.shares} shares`}</Text>
                  <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 2 }}>{new Date(transaction.date).toLocaleString()}</Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 10 }}>{transaction.total === undefined ? 'Unavailable' : money(transaction.total)}</Text>
                  {(transaction.action === 'SELL' || transaction.action === 'BUY_TO_COVER') && <Text style={{ color: net == null ? colors.mutedForeground : net >= 0 ? colors.buyColor : colors.sellColor, fontFamily: 'Inter_500Medium', fontSize: 9, marginTop: 2 }}>{net == null ? 'P/L unavailable' : `${net >= 0 ? '+' : ''}${money(net)}`}</Text>}
                </View>
              </View>
            );
          })}
        </View>
      </ScrollView>
    );
  };

  const renderPastEvents = () => selectedPastEvent
    ? renderPastEventDetails(selectedPastEvent)
    : (
    <ScrollView
      testID="event-arena-past-list-scroll"
      ref={pastListScroll.ref}
      onScroll={pastListScroll.onScroll}
      scrollEventThrottle={pastListScroll.scrollEventThrottle}
      contentContainerStyle={{ padding: 16, paddingBottom: 28 }}
      showsVerticalScrollIndicator={false}
    >
      <View style={{ padding: 16, borderRadius: 18, backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }}>
        <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 20 }}>Your event history</Text>
        <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 12, lineHeight: 18, marginTop: 5 }}>
          Private results and archived trades saved on this device.
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
          {([
            { key: 'date' as const, label: 'Newest first' },
            { key: 'top' as const, label: 'Best returns' },
          ]).map((option) => (
            <TouchableOpacity
              key={option.key}
              accessibilityRole="button"
              accessibilityState={{ selected: sortMode === option.key }}
              onPress={() => setSortMode(option.key)}
              style={{ minHeight: 42, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 12, backgroundColor: sortMode === option.key ? colors.primary : colors.background, borderWidth: 1, borderColor: sortMode === option.key ? colors.primary : colors.border }}
            >
              <Text style={{ color: sortMode === option.key ? colors.primaryForeground : colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 12 }}>
                {option.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
      {sortedHistory.length === 0 ? (
        <View testID="event-arena-past-empty" style={{ alignItems: 'center', padding: 32 }}>
          <Feather name="archive" size={25} color={colors.mutedForeground} />
          <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 14, marginTop: 12 }}>No completed events yet</Text>
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 12, textAlign: 'center', lineHeight: 18, marginTop: 5 }}>
            {storeState === 'error' ? 'Saved results are unavailable. Try refreshing the page.' : 'Events you join and their results will appear here.'}
          </Text>
          {storeState === 'error' && (
            <TouchableOpacity accessibilityRole="button" onPress={() => { void readStore(); }} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 14 }}>
              <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 12 }}>RETRY</Text>
            </TouchableOpacity>
          )}
        </View>
        ) : sortedHistory.map((event, index) => (
        <ImageBackground
          key={event.eventId}
          testID={`event-arena-past-artwork-card-${event.eventId}`}
          source={EVENT_ARENA_ARTWORK_SOURCES[event.artworkId ?? LEGACY_PAPER_CHALLENGE_ARTWORK_ID]}
          resizeMode="cover"
          imageStyle={{ borderRadius: 16, opacity: 0.62 }}
          style={{ overflow: 'hidden', marginTop: 12, borderRadius: 16, borderColor: colors.border, borderWidth: 1, backgroundColor: '#101720' }}
        >
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(7,12,20,0.58)' }} />
        <View testID={`event-arena-past-${event.eventId}`} style={{ padding: 15, backgroundColor: 'rgba(8,13,21,0.48)' }}>
          <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 10, letterSpacing: 0.7 }}>
            {event.eventType === 'green-bull-championship'
              ? 'GREEN BULL CHAMPIONSHIP'
              : event.eventType === 'bear-market-mayhem'
                ? 'BEAR MARKET MAYHEM'
              : event.eventType === 'one-stock-challenge' ? 'THE ONE-STOCK CHALLENGE'
                : event.eventType === 'penny-stock-mayhem' ? 'PENNY STOCK MAYHEM'
                : event.eventType === 'lightning-round' ? 'LIGHTNING ROUND' : 'EVENT ARENA'}
          </Text>
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_600SemiBold', fontSize: 10, letterSpacing: 0.7 }}>
            {sortMode === 'top' ? `RANK #${index + 1} · ` : ''}{dateRange(event.eventStartAtMs, event.eventEndAtMs)}
          </Text>
          <Text style={{ color: event.netProfit >= 0 ? colors.buyColor : colors.sellColor, fontFamily: 'Inter_700Bold', fontSize: 22, marginTop: 7 }}>
            {event.netProfit >= 0 ? '+' : ''}{money(event.netProfit)}
          </Text>
          <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 12, marginTop: 4 }}>
            {money(event.startingBalance ?? event.startEquity)} start · {money(event.endEquity)} end · {event.returnPercent >= 0 ? '+' : ''}{event.returnPercent.toFixed(2)}%
          </Text>
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11, marginTop: 4 }}>
            {event.buyCount ?? 0} buys · {event.sellCount ?? 0} sells · {event.tradeCount} completed trades
          </Text>
          <PaperChallengeMilestoneBadges milestones={getPaperChallengeMilestones(event, store.history)} compact />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 7 }}>
            <TouchableOpacity
              testID={`share-paper-event-${event.eventId}`}
              accessibilityRole="button"
              accessibilityLabel={`Share ${dateRange(event.eventStartAtMs, event.eventEndAtMs)} event summary`}
              onPress={() => { void shareSummary(event); }}
              style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Feather name="share" size={17} color={colors.primary} />
            </TouchableOpacity>
            {Platform.OS !== 'web' && (
              <TouchableOpacity
                testID={`share-paper-event-image-${event.eventId}`}
                accessibilityRole="button"
                accessibilityLabel={`Preview ${dateRange(event.eventStartAtMs, event.eventEndAtMs)} event result image`}
                onPress={() => setImageShareEvent(event)}
                style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' }}
              >
                <Feather name="image" size={17} color={colors.primary} />
              </TouchableOpacity>
            )}
            <TouchableOpacity
              testID={`toggle-paper-event-trades-${event.eventId}`}
              accessibilityRole="button"
              accessibilityState={{ expanded: expandedEventId === event.eventId }}
              accessibilityLabel={`${expandedEventId === event.eventId ? 'Hide' : 'View'} archived trades for ${dateRange(event.eventStartAtMs, event.eventEndAtMs)}`}
              onPress={() => setExpandedEventId((current) => current === event.eventId ? null : event.eventId)}
              style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}
            >
              <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 11 }}>
                {expandedEventId === event.eventId ? 'HIDE' : 'VIEW'} TRADES ({event.transactions === undefined ? 'unavailable' : event.transactions.length})
              </Text>
            </TouchableOpacity>
            {event.eventEndAtMs <= now
              && event.eventEndAtMs > now - EVENT_ARENA_CASH_HISTORY_RETENTION_MS
              && (
                <TouchableOpacity
                  testID={`event-arena-open-cash-history-${event.eventId}`}
                  accessibilityRole="button"
                  accessibilityLabel={`View sent and received cash for ${dateRange(event.eventStartAtMs, event.eventEndAtMs)}`}
                  onPress={() => openCashHistory(event.eventId)}
                  style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}
                >
                  <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 11 }}>CASH HISTORY</Text>
                </TouchableOpacity>
              )}
            <TouchableOpacity
              testID={`event-arena-open-past-detail-${event.eventId}`}
              accessibilityRole="button"
              accessibilityLabel={`View full results for ${dateRange(event.eventStartAtMs, event.eventEndAtMs)}`}
              onPress={() => setSelectedPastEventId(event.eventId)}
              style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}
            >
              <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 11 }}>VIEW FULL RESULTS</Text>
            </TouchableOpacity>
          </View>
          {expandedEventId === event.eventId && (
            <View testID={`paper-event-trades-${event.eventId}`} style={{ marginTop: 5, paddingHorizontal: 10, borderRadius: 12, backgroundColor: colors.background }}>
              {(event.transactions ?? []).length === 0 ? (
                <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 12, paddingVertical: 12 }}>No transactions were recorded for this event.</Text>
              ) : [...(event.transactions ?? [])].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).map((transaction, transactionIndex) => {
                const net = (transaction.realizedPnL ?? 0) - (transaction.fee ?? 0);
                return (
                  <View key={transaction.id ?? `${transaction.date}-${transaction.symbol}-${transactionIndex}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                    <Text style={{ width: 48, color: transaction.action === 'BUY' || transaction.action === 'BUY_TO_COVER' ? colors.primary : transaction.action === 'SELL' || transaction.action === 'SHORT_SELL' ? colors.destructive : colors.mutedForeground, fontFamily: 'Inter_700Bold', fontSize: 9 }}>{transaction.action}</Text>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>{transaction.symbol} · {transaction.shares ?? 0} shares</Text>
                      <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 2 }}>{new Date(transaction.date).toLocaleString()}</Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 10 }}>{money(transaction.total ?? 0)}</Text>
                      {(transaction.action === 'SELL' || transaction.action === 'BUY_TO_COVER') && <Text style={{ color: net >= 0 ? colors.primary : colors.destructive, fontFamily: 'Inter_500Medium', fontSize: 9, marginTop: 2 }}>{net >= 0 ? '+' : ''}{money(net)}</Text>}
                    </View>
                  </View>
                );
              })}
            </View>
          )}
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 7 }}>
            Finalized {new Date(event.completedAtMs).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} using latest available quotes
          </Text>
        </View>
        </ImageBackground>
      ))}
    </ScrollView>
  );

  const renderTrades = () => {
    const eventAccountId = store.enrollment?.accountId;
    const eventPositions = eventAccountId
      ? accountData.positions.filter((item) => item.accountId === eventAccountId && item.shares > 0)
      : [];
    const eventTransactions = eventAccountId
      ? accountData.transactions
        .filter((item) => item.accountId === eventAccountId)
        .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
      : [];
    const eventOrders = eventAccountId
      ? accountData.orders
        .filter((item) => item.accountId === eventAccountId)
        .sort((a, b) => Date.parse(b.placedAt) - Date.parse(a.placedAt))
      : [];
    const openTrading = () => router.navigate('/paper');

    if (!store.enrollment) {
      return (
        <View testID="event-arena-trades-not-joined" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 }}>
          <Feather name="activity" size={28} color={colors.mutedForeground} />
          <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 17, marginTop: 12 }}>No event account yet</Text>
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 12, textAlign: 'center', lineHeight: 18, marginTop: 6 }}>Join the scheduled competition to see event-only positions, orders, and completed trades here.</Text>
          <TouchableOpacity
            testID="event-arena-trades-open-competition"
            accessibilityRole="button"
            onPress={() => setSection('competition')}
            style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, marginTop: 8 }}
          >
            <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 12 }}>VIEW COMPETITION</Text>
          </TouchableOpacity>
        </View>
      );
    }

    if (
      store.enrollment.eventId === currentWindow.id
      && currentWindow.phase === 'upcoming'
      && store.enrollment.startEquity === null
    ) {
      return (
        <View testID="event-arena-trades-awaiting-start" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 }}>
          <Feather name="clock" size={28} color={colors.primary} />
          <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 17, marginTop: 12 }}>Event trading opens at the start</Text>
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 12, textAlign: 'center', lineHeight: 18, marginTop: 6 }}>
            Your separate Event Portfolio will be ready when the scheduled window opens. No event orders can be placed before then.
          </Text>
          <TouchableOpacity
            testID="event-arena-trades-view-competition"
            accessibilityRole="button"
            onPress={() => setSection('competition')}
            style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, marginTop: 8 }}
          >
            <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 12 }}>VIEW COMPETITION</Text>
          </TouchableOpacity>
        </View>
      );
    }

    return (
      <ScrollView
        testID="event-arena-trades-scroll"
        ref={eventTradesScroll.ref}
        onScroll={eventTradesScroll.onScroll}
        scrollEventThrottle={eventTradesScroll.scrollEventThrottle}
        contentContainerStyle={{ padding: 16, paddingBottom: 30 }}
        showsVerticalScrollIndicator={false}
      >
        <View style={{ padding: 16, borderRadius: 18, backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }}>
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_600SemiBold', fontSize: 10, letterSpacing: 0.8 }}>ISOLATED EVENT ACCOUNT</Text>
          <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 20, marginTop: 5 }}>{store.enrollment.accountName}</Text>
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11, marginTop: 4 }}>Only trades from {store.enrollment.eventId} are shown. Regular and strategy accounts are not included.</Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Open Paper Trading for event trades" onPress={openTrading} style={{ minHeight: 46, marginTop: 14, borderRadius: 12, backgroundColor: colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            <Feather name="trending-up" size={15} color={colors.primaryForeground} />
            <Text style={{ color: colors.primaryForeground, fontFamily: 'Inter_700Bold', fontSize: 12 }}>OPEN PAPER TRADING</Text>
          </TouchableOpacity>
        </View>
        {accountError ? (
          <View style={{ marginTop: 12 }}>
            <Text accessibilityRole="alert" style={{ color: colors.destructive, fontFamily: 'Inter_500Medium', fontSize: 12 }}>
              {accountError}
            </Text>
            <TouchableOpacity
              testID="event-arena-trades-retry"
              accessibilityRole="button"
              accessibilityLabel="Retry loading event account data"
              disabled={accountLoading}
              onPress={() => { void refreshAccountData(false, true); }}
              style={{ minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: 8 }}
            >
              <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 11 }}>{accountLoading ? 'RETRYING…' : 'RETRY'}</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        {accountLoading && <ActivityIndicator style={{ marginTop: 16 }} color={colors.primary} />}
        <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 16, marginTop: 20, marginBottom: 8 }}>Open positions</Text>
        {eventPositions.length === 0 ? (
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 12, paddingVertical: 12 }}>No open event positions.</Text>
        ) : eventPositions.map((position) => (
          <View key={position.id} style={{ paddingVertical: 12, borderTopWidth: 1, borderColor: colors.border }}>
            <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 14 }}>{position.symbol}{position.positionType === 'short' ? ' · SHORT' : ''} · {position.shares} shares</Text>
            <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 11, marginTop: 3 }}>{position.positionType === 'short' ? 'Entry' : 'Average cost'} {money(position.avgCost)} · {position.positionType === 'short' ? 'liability' : 'position value'} {quotes[position.symbol] ? money(position.shares * quotes[position.symbol]!) : 'Quote unavailable'}</Text>
          </View>
        ))}
        <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 16, marginTop: 18, marginBottom: 8 }}>Pending orders</Text>
        {eventOrders.filter((order) => order.status === 'pending').length === 0 ? (
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 12, paddingVertical: 12 }}>No pending event orders.</Text>
        ) : eventOrders.filter((order) => order.status === 'pending').map((order) => (
          <View key={order.id} style={{ paddingVertical: 11, borderTopWidth: 1, borderColor: colors.border }}>
            <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 12 }}>{order.intent === 'short' ? 'SHORT SELL' : order.intent === 'cover' ? 'BUY TO COVER' : order.side.toUpperCase()} · {order.symbol} · {order.shares} shares</Text>
            <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 3 }}>{order.orderType.replace('_', ' ').toUpperCase()} · placed {new Date(order.placedAt).toLocaleString()}</Text>
          </View>
        ))}
        <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 16, marginTop: 18, marginBottom: 8 }}>Completed trades</Text>
        {eventTransactions.filter((transaction) => transaction.action === 'BUY' || transaction.action === 'SELL' || transaction.action === 'SHORT_SELL' || transaction.action === 'BUY_TO_COVER').length === 0 ? (
          <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 12, paddingVertical: 12 }}>No completed event trades yet.</Text>
        ) : eventTransactions.filter((transaction) => transaction.action === 'BUY' || transaction.action === 'SELL' || transaction.action === 'SHORT_SELL' || transaction.action === 'BUY_TO_COVER').map((transaction) => {
          const isClosingTrade = transaction.action === 'SELL' || transaction.action === 'BUY_TO_COVER';
          const net = transaction.realizedPnL === undefined
            ? null
            : transaction.realizedPnL - (transaction.fee ?? 0);
          return (
            <View key={transaction.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11, borderTopWidth: 1, borderColor: colors.border }}>
              <Text style={{ width: 42, color: transaction.action === 'BUY' || transaction.action === 'BUY_TO_COVER' ? colors.primary : colors.destructive, fontFamily: 'Inter_700Bold', fontSize: 10 }}>{transaction.action}</Text>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 12 }}>{transaction.symbol} · {transaction.shares} shares</Text>
                <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 2 }}>{new Date(transaction.date).toLocaleString()} · {money(transaction.price)} per share</Text>
              </View>
              <View style={{ minWidth: 88, alignItems: 'flex-end' }}>
                <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 14 }}>{money(transaction.total)}</Text>
                {isClosingTrade && (
                  <Text
                    accessibilityLabel={net == null ? 'Profit or loss unavailable' : `${net >= 0 ? 'Profit' : 'Loss'} ${money(Math.abs(net))}`}
                    style={{ color: net == null ? colors.mutedForeground : net >= 0 ? colors.buyColor : colors.sellColor, fontFamily: 'Inter_600SemiBold', fontSize: 11, marginTop: 3 }}
                  >
                    {net == null ? 'P/L unavailable' : `P/L ${net >= 0 ? '+' : ''}${money(net)}`}
                  </Text>
                )}
              </View>
            </View>
          );
        })}
      </ScrollView>
    );
  };

  const renderCompetition = () => (
    <View style={{ flex: 1 }}>
      <EventArenaOverview
        event={currentDisplayEvent}
        nowMs={now}
        enrollment={enrollment}
        participation={participation}
        countdown={countdown}
        performance={performance}
        chartHistoryError={chartHistoryError}
        rank={rank}
        loading={!accountDataReady || storeState === 'loading'}
        saving={saving}
        onOpenNotifications={() => openCashHistory(currentWindow.id)}
        unreadCashNotifications={cashNotificationsUnread}
        cashTransfersLocked={isMountainChampionshipTransferLocked(
          currentWindow.eventType,
          currentWindow.id,
          currentWindow.endAtMs,
          now,
        )}
        onJoin={() => {
          setJoinAliasDraft('');
          setJoinAliasError('');
          setJoinAliasOpen(true);
        }}
        onWithdraw={confirmWithdraw}
        onRefresh={() => {
          void readStore();
          void refreshAccountData();
        }}
        onOpenTrades={() => router.navigate('/paper')}
      />
      {storeState === 'error' && (
        <View style={{ paddingHorizontal: 18, paddingBottom: 10 }}>
          <Text style={{ color: colors.destructive, fontFamily: 'Inter_600SemiBold', fontSize: 12 }}>Saved event history could not load. Joining and withdrawing are paused to protect your results.</Text>
          <TouchableOpacity testID="retry-paper-challenge-history" accessibilityRole="button" onPress={() => { void readStore(); }} style={{ minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center' }}>
            <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 11 }}>RETRY</Text>
          </TouchableOpacity>
        </View>
      )}
      {accountError || eventConfigurationError ? <Text accessibilityRole="alert" style={{ color: colors.destructive, fontFamily: 'Inter_500Medium', fontSize: 11, paddingHorizontal: 20, paddingBottom: 9 }}>{accountError || eventConfigurationError}</Text> : null}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: Platform.OS === 'web' ? 12 : insets.top }}>
      <View style={{ paddingHorizontal: 16, paddingBottom: 4, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <View testID="event-arena-header-row" style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() => router.navigate({
              pathname: '/paper',
              params: {
                tab: 'positions',
                ...(enrollment ? { challengeAccountId: enrollment.accountId } : {}),
              },
            })}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <Feather name="arrow-left" size={19} color={colors.foreground} />
          </TouchableOpacity>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 18 }}>Event Arena</Text>
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 2 }}>Competition hub</Text>
          </View>
          <LightningRoundInvitation
            alias={participantAlias || ''}
            enrolledEvent={store.lightningEnrollment ?? null}
            enrollmentReady={storeState !== 'loading'}
            now={now}
            onOpen={() => router.push('/lightning-round')}
          />
        </View>
        <View testID="event-arena-section-tabs" style={{ flexDirection: 'row', gap: SECTION_TAB_GAP, paddingTop: 4 }}>
          {SECTIONS.map((item) => {
            const selected = section === item.id;
            return (
              <TouchableOpacity
                key={item.id}
                testID={`event-arena-tab-${item.id}`}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={item.label}
                onPress={() => setSection(item.id)}
                style={{ flex: 1, minWidth: 0, minHeight: SECTION_TAB_MIN_HEIGHT, flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 2, borderRadius: 12, backgroundColor: selected ? colors.primary : colors.card, borderWidth: 1, borderColor: selected ? colors.primary : colors.border }}
              >
                <Image
                  testID={`event-arena-tab-image-${item.id}`}
                  accessible={false}
                  source={EVENT_ARENA_SECTION_ICON_SOURCES[sectionTabTheme][item.id]}
                  resizeMode={isNeonGucciTheme ? 'contain' : 'cover'}
                  style={isNeonGucciTheme
                    ? { width: '100%', height: SECTION_TAB_NEON_ART_HEIGHT, borderRadius: 8 }
                    : { width: SECTION_TAB_ICON_SIZE, height: SECTION_TAB_ICON_SIZE, borderRadius: 8 }}
                />
                {!isNeonGucciTheme && (
                  <Text numberOfLines={1} adjustsFontSizeToFit style={{ minWidth: 0, textAlign: 'center', color: selected ? colors.primaryForeground : colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: SECTION_TAB_LABEL_SIZE }}>{item.label}</Text>
                )}
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      <View style={{ flex: 1, minHeight: 0 }}>
        {section === 'competition' && renderCompetition()}
        {section === 'leaderboard' && (
          <PaperChallengeLeaderboard
            event={leaderboardEvent}
            enrollment={leaderboardEnrollment}
            onEnrollmentChange={updateLeaderboardEnrollment}
            onRankChange={setRank}
            eventAccount={performance?.account ?? null}
            eventOrders={performance?.pendingOrders ?? []}
            eventPositions={performance?.positions ?? []}
            eventQuotes={quotes}
            onCashTransfer={sendEventCash}
            cashTransfersLocked={isMountainChampionshipTransferLocked(
              currentWindow.eventType,
              currentWindow.id,
              currentWindow.endAtMs,
              now,
            )}
            embedded
          />
        )}
        {section === 'trades' && renderTrades()}
        {section === 'past' && renderPastEvents()}
      </View>
      <BottomTabBar />

      <EventArenaTransferLockNotice
        visible={cashTransferLockNoticeOpen}
        onDismiss={() => setCashTransferLockNoticeOpen(false)}
      />

      <Modal
        visible={cashNotificationsOpen}
        animationType="slide"
        onRequestClose={() => setCashNotificationsOpen(false)}
      >
        <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: Platform.OS === 'web' ? 24 : insets.top + 8 }}>
          <View style={{ paddingHorizontal: 18, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 20 }}>Event cash</Text>
              <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 3 }}>Event {cashHistoryEventId}</Text>
            </View>
            <TouchableOpacity
              testID="event-arena-cash-notifications-close"
              accessibilityRole="button"
              accessibilityLabel="Close cash notifications"
              onPress={() => setCashNotificationsOpen(false)}
              style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Feather name="x" size={22} color={colors.mutedForeground} />
            </TouchableOpacity>
          </View>
          <View accessibilityRole="tablist" style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingVertical: 10 }}>
            {([
              { id: 'received' as const, label: 'Received', icon: 'corner-down-left' as const },
              { id: 'sent' as const, label: 'Sent', icon: 'corner-up-right' as const },
            ]).map((item) => {
              const selected = cashHistoryDirection === item.id;
              return (
                <TouchableOpacity
                  key={item.id}
                  testID={`event-arena-cash-history-${item.id}`}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${item.label} event cash`}
                  onPress={() => setCashHistoryDirection(item.id)}
                  style={{
                    flex: 1,
                    minHeight: 42,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 7,
                    borderRadius: 10,
                    backgroundColor: selected ? colors.primary : colors.card,
                    borderWidth: 1,
                    borderColor: selected ? colors.primary : colors.border,
                  }}
                >
                  <Feather name={item.icon} size={14} color={selected ? colors.primaryForeground : colors.mutedForeground} />
                  <Text style={{ color: selected ? colors.primaryForeground : colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 11 }}>{item.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          {cashNotificationsLoading ? <ActivityIndicator style={{ marginTop: 20 }} color={colors.primary} /> : null}
          {cashNotificationsError ? (
            <View style={{ padding: 16 }}>
              <Text accessibilityRole="alert" style={{ color: colors.destructive, fontFamily: 'Inter_500Medium', fontSize: 12 }}>{cashNotificationsError}</Text>
              <TouchableOpacity testID="event-arena-cash-notifications-retry" accessibilityRole="button" onPress={() => { void refreshCashNotifications(true, cashHistoryEventId); }} style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}>
                <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 11 }}>RETRY</Text>
              </TouchableOpacity>
            </View>
          ) : (cashHistoryDirection === 'received' ? cashNotifications.length : cashSentTransfers.length) === 0 && !cashNotificationsLoading ? (
            <View testID={`event-arena-cash-${cashHistoryDirection}-empty`} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
              <Feather name={cashHistoryDirection === 'received' ? 'corner-down-left' : 'corner-up-right'} size={24} color={colors.mutedForeground} />
              <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 12, marginTop: 10 }}>
                {cashHistoryDirection === 'received'
                  ? 'No cash transfers received for this event.'
                  : 'No cash transfers sent for this event.'}
              </Text>
            </View>
          ) : (
            <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 8, paddingBottom: insets.bottom + 20 }}>
              {cashHistoryDirection === 'received'
                ? cashNotifications.map((notification) => (
                  <View key={notification.id} testID={`event-arena-cash-notification-${notification.id}`} style={{ padding: 14, borderBottomWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' }}>
                      <Feather name="corner-down-left" size={16} color={colors.primary} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 13 }}>{notification.senderAlias} sent cash</Text>
                      <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 3 }}>
                        Event {notification.eventId} · {new Date(notification.createdAt).toLocaleString()}
                      </Text>
                    </View>
                    <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 13 }}>{money(notification.amount)}</Text>
                  </View>
                ))
                : cashSentTransfers.map((transfer) => (
                  <View key={transfer.id} testID={`event-arena-cash-sent-${transfer.id}`} style={{ padding: 14, borderBottomWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' }}>
                      <Feather name="corner-up-right" size={16} color={colors.primary} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 13 }}>You sent cash to {transfer.recipientAlias}</Text>
                      <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 10, marginTop: 3 }}>
                        Event {transfer.eventId} · {new Date(transfer.createdAt).toLocaleString()}
                      </Text>
                      <Text
                        testID={`event-arena-cash-sent-status-${transfer.id}`}
                        accessibilityLabel={transfer.readAt
                          ? `Credited; recipient opened the receipt ${new Date(transfer.readAt).toLocaleString()}`
                          : 'Credited; recipient has not opened the receipt yet'}
                        style={{
                          color: transfer.readAt ? '#63E6BE' : colors.mutedForeground,
                          fontFamily: 'Inter_600SemiBold',
                          fontSize: 10,
                          marginTop: 4,
                        }}
                      >
                        {transfer.readAt
                          ? `Credited · opened ${new Date(transfer.readAt).toLocaleString()}`
                          : 'Credited · receipt not opened yet'}
                      </Text>
                    </View>
                    <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 13 }}>{money(transfer.amount)}</Text>
                  </View>
                ))}
            </ScrollView>
          )}
        </View>
      </Modal>

      <Modal visible={imageShareEvent !== null} animationType="slide" onRequestClose={() => setImageShareEvent(null)}>
        <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: Platform.OS === 'web' ? 24 : insets.top + 8 }}>
          <View style={{ paddingHorizontal: 18, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: colors.border, flexDirection: 'row', alignItems: 'center' }}>
            <Text style={{ flex: 1, color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 20 }}>Share result image</Text>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close image preview" onPress={() => setImageShareEvent(null)} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
              <Feather name="x" size={22} color={colors.mutedForeground} />
            </TouchableOpacity>
          </View>
          {imageShareEvent && (
            <>
              <ScrollView contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 18 }}>
                <ViewShot ref={imageRef} options={{ format: 'png', quality: 1 }} style={{ width: '100%', maxWidth: 360 }}>
                  <PaperEventShareCard event={imageShareEvent} milestones={getPaperChallengeMilestones(imageShareEvent, store.history)} />
                </ViewShot>
              </ScrollView>
              <View style={{ paddingHorizontal: 18, paddingTop: 10, paddingBottom: Platform.OS === 'web' ? 24 : insets.bottom + 18 }}>
                <TouchableOpacity
                  testID="share-paper-event-image-confirm"
                  accessibilityRole="button"
                  disabled={sharingImage}
                  onPress={() => { void shareSummaryImage(); }}
                  style={{ minHeight: 50, borderRadius: 12, backgroundColor: sharingImage ? colors.muted : colors.primary, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Text style={{ color: colors.primaryForeground, fontFamily: 'Inter_700Bold', fontSize: 14 }}>{sharingImage ? 'Preparing image…' : 'Share image'}</Text>
                </TouchableOpacity>
              </View>
            </>
          )}
        </View>
      </Modal>

      <Modal visible={joinAliasOpen} animationType="fade" transparent statusBarTranslucent onRequestClose={() => setJoinAliasOpen(false)}>
        <KeyboardAvoidingView
          behavior="padding"
          keyboardVerticalOffset={0}
          style={{ flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(0,0,0,0.62)' }}
        >
          <View style={{ padding: 20, borderRadius: 18, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}>
            <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 10, letterSpacing: 0.8 }}>EVENT ARENA ENTRY</Text>
            <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 21, marginTop: 7 }}>Choose your alias</Text>
            <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 12, lineHeight: 18, marginTop: 7 }}>
              Joining turns on leaderboard sharing for your event alias, self-reported score, and limited holding details. You can turn sharing off from the info button beside Edit Name.
            </Text>
            <TextInput
              testID="event-arena-join-alias"
              accessibilityLabel="Event Arena alias"
              value={joinAliasDraft}
              onChangeText={(value) => {
                setJoinAliasDraft(value);
                if (joinAliasError) setJoinAliasError('');
              }}
              autoCapitalize="words"
              autoCorrect={false}
              maxLength={24}
              returnKeyType="done"
              onSubmitEditing={() => { void joinEvent(joinAliasDraft); }}
              placeholder="Enter an alias"
              placeholderTextColor={colors.mutedForeground}
              style={{ minHeight: 48, marginTop: 16, paddingHorizontal: 13, borderRadius: 10, borderWidth: 1, borderColor: joinAliasError ? colors.destructive : colors.border, backgroundColor: colors.background, color: colors.foreground, fontFamily: 'Inter_500Medium', fontSize: 16 }}
            />
            {joinAliasError ? (
              <Text accessibilityRole="alert" style={{ color: colors.destructive, fontFamily: 'Inter_500Medium', fontSize: 11, marginTop: 6 }}>
                {joinAliasError}
              </Text>
            ) : null}
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
              <TouchableOpacity
                testID="cancel-event-arena-join"
                accessibilityRole="button"
                disabled={saving}
                onPress={() => setJoinAliasOpen(false)}
                style={{ flex: 1, minHeight: 48, justifyContent: 'center', alignItems: 'center', borderRadius: 10, borderWidth: 1, borderColor: colors.border, opacity: saving ? 0.6 : 1 }}
              >
                <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 12 }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="confirm-event-arena-join"
                accessibilityRole="button"
                disabled={saving || joinAliasDraft.trim().length < 1}
                onPress={() => { void joinEvent(joinAliasDraft); }}
                style={{ flex: 1, minHeight: 48, justifyContent: 'center', alignItems: 'center', borderRadius: 10, backgroundColor: saving || joinAliasDraft.trim().length < 1 ? colors.muted : colors.primary }}
              >
                <Text style={{ color: colors.primaryForeground, fontFamily: 'Inter_700Bold', fontSize: 12 }}>
                  {saving ? 'Joining…' : 'Join Event'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={withdrawConfirmationOpen}
        animationType="fade"
        transparent
        statusBarTranslucent
        onRequestClose={() => {
          if (!saving) {
            setWithdrawConfirmationOpen(false);
            setWithdrawError('');
          }
        }}
      >
        <View
          accessibilityViewIsModal
          style={{ flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(0,0,0,0.62)' }}
        >
          <View testID="event-arena-withdraw-confirmation" style={{ width: '100%', maxWidth: 440, alignSelf: 'center', padding: 20, borderRadius: 18, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}>
            <Text style={{ color: colors.primary, fontFamily: 'Inter_700Bold', fontSize: 10, letterSpacing: 0.8 }}>EVENT ARENA</Text>
            <Text style={{ color: colors.foreground, fontFamily: 'Inter_700Bold', fontSize: 21, marginTop: 7 }}>Withdraw from this event?</Text>
            <Text style={{ color: colors.mutedForeground, fontFamily: 'Inter_400Regular', fontSize: 12, lineHeight: 18, marginTop: 7 }}>
              Your fresh event account will not be created when the event starts.
            </Text>
            {withdrawError ? (
              <Text testID="event-arena-withdraw-error" accessibilityRole="alert" style={{ color: colors.destructive, fontFamily: 'Inter_500Medium', fontSize: 12, lineHeight: 18, marginTop: 12 }}>
                Could not withdraw. {withdrawError}
              </Text>
            ) : null}
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
              <TouchableOpacity
                testID="event-arena-withdraw-keep"
                accessibilityRole="button"
                disabled={saving}
                onPress={() => {
                  setWithdrawConfirmationOpen(false);
                  setWithdrawError('');
                }}
                style={{ flex: 1, minHeight: 48, justifyContent: 'center', alignItems: 'center', borderRadius: 10, borderWidth: 1, borderColor: colors.border, opacity: saving ? 0.6 : 1 }}
              >
                <Text style={{ color: colors.foreground, fontFamily: 'Inter_600SemiBold', fontSize: 12 }}>Keep Signup</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="event-arena-withdraw-confirm"
                accessibilityRole="button"
                disabled={saving}
                onPress={() => { void performWithdrawal(); }}
                style={{ flex: 1, minHeight: 48, justifyContent: 'center', alignItems: 'center', borderRadius: 10, backgroundColor: colors.destructive, opacity: saving ? 0.6 : 1 }}
              >
                <Text style={{ color: colors.primaryForeground, fontFamily: 'Inter_700Bold', fontSize: 12 }}>{saving ? 'Withdrawing…' : 'Withdraw'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}
