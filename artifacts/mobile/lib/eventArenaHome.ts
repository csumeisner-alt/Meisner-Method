import type {
  PaperAccount,
  PaperAccountValueSnapshot,
  PaperOrder,
  PaperPosition,
  PaperTransaction,
} from './paperMath.ts';
import { isShortPosition } from './paperMath.ts';
import {
  PAPER_CHALLENGE_STARTING_BALANCE,
  type PaperChallengeEnrollment,
  type PaperChallengeWindow,
} from './paperChallenge.ts';

export type EventArenaCountdown = {
  mode: 'starts' | 'ends' | 'ended';
  remainingMs: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
};

export type EventArenaParticipation =
  | 'joined'
  | 'eligible'
  | 'finish-previous'
  | 'results-pending'
  | 'event-ended';

export type EventArenaAccountData = {
  accounts: PaperAccount[];
  positions: PaperPosition[];
  transactions: PaperTransaction[];
  orders: PaperOrder[];
  snapshots: PaperAccountValueSnapshot[];
};

export type EventArenaPerformance = {
  account: PaperAccount | null;
  positions: PaperPosition[];
  pendingOrders: PaperOrder[];
  startingBalance: number;
  equity: number | null;
  profitLoss: number | null;
  returnPercent: number | null;
  buyingPower: number | null;
  completedTradeCount: number;
  chartPoints: EventArenaChartPoint[];
};

export type EventArenaChartPoint = { date: string; value: number; isCurrent?: boolean };

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export function getEventArenaCountdown(
  event: PaperChallengeWindow,
  nowMs: number,
): EventArenaCountdown {
  const mode = nowMs < event.startAtMs
    ? 'starts'
    : nowMs <= event.endAtMs
      ? 'ends'
      : 'ended';
  const target = mode === 'starts' ? event.startAtMs : event.endAtMs;
  const remainingMs = mode === 'ended' ? 0 : Math.max(0, target - nowMs);
  const totalSeconds = Math.floor(remainingMs / SECOND_MS);
  const days = Math.floor(totalSeconds / (DAY_MS / SECOND_MS));
  const hours = Math.floor((totalSeconds % (DAY_MS / SECOND_MS)) / (HOUR_MS / SECOND_MS));
  const minutes = Math.floor((totalSeconds % (HOUR_MS / SECOND_MS)) / (MINUTE_MS / SECOND_MS));
  const seconds = totalSeconds % (MINUTE_MS / SECOND_MS);
  return { mode, remainingMs, days, hours, minutes, seconds };
}

export function getEventArenaParticipation(
  event: PaperChallengeWindow,
  enrollment: PaperChallengeEnrollment | null,
  nowMs: number,
): EventArenaParticipation {
  if (enrollment?.eventId === event.id) return 'joined';
  if (enrollment) {
    return nowMs >= enrollment.eventEndAtMs ? 'results-pending' : 'finish-previous';
  }
  return nowMs > event.endAtMs ? 'event-ended' : 'eligible';
}

export function selectEventArenaWindow<T extends PaperChallengeWindow>(
  currentEvent: T,
  availableEvents: readonly T[],
  selectedId: string | null,
): T {
  if (!selectedId || selectedId === currentEvent.id) return currentEvent;
  return availableEvents.find((event) => event.id === selectedId) ?? currentEvent;
}

export function getEventArenaChartHistory(
  snapshots: PaperAccountValueSnapshot[],
  accountId: string,
  event: Pick<PaperChallengeWindow, 'startAtMs' | 'endAtMs'>,
  nowMs: number,
  startingBalance?: number,
  currentEquity?: number | null,
): EventArenaChartPoint[] {
  if (!accountId || nowMs < event.startAtMs || event.endAtMs < event.startAtMs) return [];
  const endAtMs = Math.min(nowMs, event.endAtMs);
  const pointsByTimestamp = new Map<number, EventArenaChartPoint>();

  if (startingBalance != null && Number.isFinite(startingBalance)) {
    pointsByTimestamp.set(event.startAtMs, {
      date: new Date(event.startAtMs).toISOString(),
      value: startingBalance,
    });
  }

  for (const snapshot of snapshots) {
    if (snapshot.accountId !== accountId || !Number.isFinite(snapshot.value)) continue;
    const timestamp = Date.parse(snapshot.date);
    if (!Number.isFinite(timestamp) || timestamp < event.startAtMs || timestamp > endAtMs) continue;
    pointsByTimestamp.set(timestamp, { date: new Date(timestamp).toISOString(), value: snapshot.value });
  }

  if (nowMs <= event.endAtMs && currentEquity != null && Number.isFinite(currentEquity)) {
    const timestamp = Math.max(event.startAtMs, nowMs);
    pointsByTimestamp.set(timestamp, {
      date: new Date(timestamp).toISOString(),
      value: currentEquity,
      isCurrent: true,
    });
  }

  return [...pointsByTimestamp.values()].sort(
    (a, b) => Date.parse(a.date) - Date.parse(b.date),
  );
}

export function getEventArenaAccountEquity(
  account: Pick<PaperAccount, 'id' | 'cash' | 'unsettledCash' | 'shortCollateral'>,
  positions: Array<Pick<PaperPosition, 'accountId' | 'symbol' | 'shares' | 'positionType'>>,
  quotes: Record<string, number>,
): number | null {
  const accountPositions = positions.filter((position) =>
    position.accountId === account.id && position.shares > 0,
  );
  if (accountPositions.some((position) =>
    !Number.isFinite(quotes[position.symbol]) || quotes[position.symbol] <= 0,
  )) return null;
  return account.cash
    + (account.unsettledCash ?? 0)
    + (account.shortCollateral ?? 0)
    + accountPositions.reduce((sum, position) =>
      sum + position.shares * quotes[position.symbol]! * (isShortPosition(position) ? -1 : 1), 0);
}

export function getEventArenaPerformance(
  enrollment: PaperChallengeEnrollment,
  event: PaperChallengeWindow,
  data: EventArenaAccountData,
  quotes: Record<string, number>,
  nowMs: number,
): EventArenaPerformance {
  const account = data.accounts.find((item) => item.id === enrollment.accountId) ?? null;
  const positions = data.positions.filter((item) =>
    item.accountId === enrollment.accountId && item.shares > 0,
  );
  const transactions = data.transactions.filter((item) => {
    const timestamp = Date.parse(item.date);
    return item.accountId === enrollment.accountId
      && timestamp >= Math.max(enrollment.joinedAtMs, event.startAtMs)
      && timestamp <= event.endAtMs
      && (item.action === 'BUY' || item.action === 'SELL'
        || item.action === 'SHORT_SELL' || item.action === 'BUY_TO_COVER');
  });
  const pendingOrders = data.orders.filter((item) =>
    item.accountId === enrollment.accountId && item.status === 'pending',
  );
  const equity = account ? getEventArenaAccountEquity(account, positions, quotes) : null;
  const startingBalance = enrollment.eventType === 'lightning-round'
    ? enrollment.startEquity ?? equity ?? enrollment.startingBalance ?? PAPER_CHALLENGE_STARTING_BALANCE
    : enrollment.startingBalance ?? PAPER_CHALLENGE_STARTING_BALANCE;
  const profitLoss = equity == null ? null : equity - startingBalance;

  return {
    account,
    positions,
    pendingOrders,
    startingBalance,
    equity,
    profitLoss,
    returnPercent: profitLoss == null || startingBalance <= 0
      ? null
      : profitLoss / startingBalance * 100,
    buyingPower: account?.cash ?? null,
    completedTradeCount: transactions.length,
    chartPoints: getEventArenaChartHistory(
      data.snapshots,
      enrollment.accountId,
      event,
      nowMs,
      startingBalance,
      equity,
    ),
  };
}
