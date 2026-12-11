/**
 * Unit tests for paperEngine.ts
 * Run with: node --experimental-strip-types artifacts/mobile/lib/paperEngine.test.ts
 */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import {
  applySlippage,
  applyOrderSlippage,
  evaluateOrder,
  fifoSell,
  settleCash,
  creditDividends,
  checkRisk,
  fillOrder,
  getAvailableSettledBuyingPower,
  getTPlusOneSettlementDate,
  DIVIDEND_INTERVAL_MS,
  MAX_EVENT_POSITION_FRACTION,
} from '../paperEngine.ts';

import type { PaperAccount, PaperOrder, PaperLot, PaperPosition } from '../paperMath.ts';
import { computePaperEquity, isShortPosition } from '../paperMath.ts';

// ── Helpers ────────────────────────────────────────────────────────────────
let _seq = 0;
const uid = () => `id-${++_seq}`;

const mkAccount = (overrides: Partial<PaperAccount> = {}): PaperAccount => ({
  id: uid(), name: 'Test', cash: 100_000,
  createdAt: '2025-01-01T00:00:00Z',
  unsettledCash: 0, unsettledItems: [],
  ...overrides,
});

const mkOrder = (overrides: Partial<PaperOrder>): PaperOrder => ({
  id: uid(), accountId: 'a1', symbol: 'AAPL', companyName: 'Apple',
  orderType: 'market', side: 'buy', shares: 10, status: 'pending',
  placedAt: new Date().toISOString(),
  ...overrides,
});

const mkLot = (overrides: Partial<PaperLot>): PaperLot => ({
  id: uid(), accountId: 'a1', symbol: 'AAPL',
  shares: 10, cost: 100,
  purchasedAt: '2025-01-01T00:00:00Z',
  ...overrides,
});

const mkPosition = (overrides: Partial<PaperPosition>): PaperPosition => ({
  id: uid(), accountId: 'a1', symbol: 'AAPL', companyName: 'Apple',
  shares: 10, avgCost: 100, openedAt: '2025-01-01T00:00:00Z',
  dividendYield: 0, dividendRate: 0, expenseRatio: 0, sector: 'Tech',
  ...overrides,
});

// ── applySlippage ──────────────────────────────────────────────────────────
test('applySlippage — buy pays more than base price', () => {
  // With a fixed seed we can only check direction
  const results = Array.from({ length: 20 }, () => applySlippage(100, 10, 'buy'));
  assert.ok(results.every(p => p > 100), 'Buy should always pay more');
  assert.ok(results.every(p => p <= 100 * 1.0031), 'Slippage should be under 0.31%');
});

test('applySlippage — sell receives less than base price', () => {
  const results = Array.from({ length: 20 }, () => applySlippage(100, 10, 'sell'));
  assert.ok(results.every(p => p < 100), 'Sell should always receive less');
  assert.ok(results.every(p => p >= 100 * 0.9969), 'Slippage should be under 0.31%');
});

test('applyOrderSlippage — limit buy never fills above its limit', () => {
  const originalRandom = Math.random;
  Math.random = () => 0.999;
  try {
    const order = mkOrder({ orderType: 'limit', side: 'buy', limitPrice: 100 });
    assert.equal(applyOrderSlippage(order, 99.9), 100);
  } finally {
    Math.random = originalRandom;
  }
});

test('applyOrderSlippage — limit sell never fills below its limit', () => {
  const originalRandom = Math.random;
  Math.random = () => 0.999;
  try {
    const order = mkOrder({ orderType: 'limit', side: 'sell', limitPrice: 100 });
    assert.equal(applyOrderSlippage(order, 100.1), 100);
  } finally {
    Math.random = originalRandom;
  }
});

// ── evaluateOrder ──────────────────────────────────────────────────────────
test('evaluateOrder — market always fills', () => {
  const o = mkOrder({ orderType: 'market' });
  assert.deepEqual(evaluateOrder(o, 150), { shouldFill: true });
});

test('evaluateOrder — limit buy fills when price ≤ limit', () => {
  const o = mkOrder({ orderType: 'limit', side: 'buy', limitPrice: 100 });
  assert.deepEqual(evaluateOrder(o, 100), { shouldFill: true });
  assert.deepEqual(evaluateOrder(o, 99), { shouldFill: true });
  assert.deepEqual(evaluateOrder(o, 101), { shouldFill: false });
});

test('evaluateOrder — limit sell fills when price ≥ limit', () => {
  const o = mkOrder({ orderType: 'limit', side: 'sell', limitPrice: 150 });
  assert.deepEqual(evaluateOrder(o, 150), { shouldFill: true });
  assert.deepEqual(evaluateOrder(o, 160), { shouldFill: true });
  assert.deepEqual(evaluateOrder(o, 140), { shouldFill: false });
});

test('evaluateOrder — stop sell fills when price ≤ stop', () => {
  const o = mkOrder({ orderType: 'stop', side: 'sell', stopPrice: 90 });
  assert.deepEqual(evaluateOrder(o, 90), { shouldFill: true });
  assert.deepEqual(evaluateOrder(o, 80), { shouldFill: true });
  assert.deepEqual(evaluateOrder(o, 95), { shouldFill: false });
});

test('evaluateOrder — stop_limit sell — stop reached + limit executable', () => {
  const o = mkOrder({ orderType: 'stop_limit', side: 'sell', stopPrice: 90, limitPrice: 88 });
  // price 89 ≤ stop 90 AND price 89 ≥ limit 88 → fill
  assert.deepEqual(evaluateOrder(o, 89), { shouldFill: true });
  // price 87 ≤ stop 90 BUT price 87 < limit 88 → no fill (price gapped through limit)
  assert.deepEqual(evaluateOrder(o, 87), { shouldFill: false });
});

test('evaluateOrder — trailing stop sell — trail ref updates on new high', () => {
  const o = mkOrder({ orderType: 'trailing_stop', side: 'sell', trailPct: 10, trailRef: 100 });
  // price rose to 110 — ref should update, no fill
  const r = evaluateOrder(o, 110);
  assert.equal(r.shouldFill, false);
  assert.equal((r as any).updatedTrailRef, 110);
  // now price falls to 99 — 10% below ref 110 = 99 → fill
  const o2 = { ...o, trailRef: 110 };
  assert.deepEqual(evaluateOrder(o2, 99), { shouldFill: true });
  assert.deepEqual(evaluateOrder(o2, 100), { shouldFill: false }); // 100 > 110*0.9
});

test('evaluateOrder — filled order does not re-trigger', () => {
  const o = mkOrder({ orderType: 'limit', side: 'buy', limitPrice: 100, status: 'filled' });
  assert.deepEqual(evaluateOrder(o, 90), { shouldFill: false });
});

// ── fifoSell ──────────────────────────────────────────────────────────────
test('fifoSell — single lot full close', () => {
  const lot = mkLot({ shares: 10, cost: 100 });
  const { realizedPnL, updatedLots } = fifoSell([lot], 'a1', 'AAPL', 10, 150);
  assert.equal(realizedPnL, 500); // 10 * (150 - 100)
  assert.equal(updatedLots.length, 0);
});

test('fifoSell — partial close — oldest lot consumed first', () => {
  const lot1 = mkLot({ shares: 5, cost: 100, purchasedAt: '2025-01-01T00:00:00Z' });
  const lot2 = mkLot({ shares: 10, cost: 120, purchasedAt: '2025-06-01T00:00:00Z' });
  const { realizedPnL, updatedLots } = fifoSell([lot1, lot2], 'a1', 'AAPL', 5, 150);
  // lot1 consumed entirely: 5 * (150 - 100) = 250
  assert.equal(realizedPnL, 250);
  assert.equal(updatedLots.length, 1);
  assert.equal(updatedLots[0].cost, 120);
  assert.equal(updatedLots[0].shares, 10);
});

test('fifoSell — partial lot split', () => {
  const lot = mkLot({ shares: 20, cost: 100 });
  const { realizedPnL, updatedLots } = fifoSell([lot], 'a1', 'AAPL', 5, 110);
  assert.equal(realizedPnL, 50); // 5 * 10
  assert.equal(updatedLots.length, 1);
  assert.equal(updatedLots[0].shares, 15);
});

test('fifoSell — no lots for symbol returns 0 P&L', () => {
  const lot = mkLot({ symbol: 'MSFT' }); // different symbol
  const { realizedPnL, updatedLots } = fifoSell([lot], 'a1', 'AAPL', 10, 150);
  assert.equal(realizedPnL, 0);
  assert.equal(updatedLots.length, 1); // MSFT lot untouched
});

// ── settleCash ────────────────────────────────────────────────────────────
test('settleCash — settles items whose date has passed', () => {
  const pastISO = new Date(Date.now() - 1000).toISOString();
  const futureISO = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const account = mkAccount({
    cash: 1000,
    unsettledCash: 600,
    unsettledItems: [
      { amount: 400, settlesAt: pastISO },
      { amount: 200, settlesAt: futureISO },
    ],
  });
  const { updated, settled } = settleCash(account, new Date().toISOString());
  assert.equal(settled, 400);
  assert.equal(updated.cash, 1400); // 1000 + 400
  assert.equal(updated.unsettledCash, 200);
  assert.equal((updated.unsettledItems ?? []).length, 1);
});

test('settleCash — nothing settles when all dates are in future', () => {
  const futureISO = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const account = mkAccount({ cash: 1000, unsettledCash: 500, unsettledItems: [{ amount: 500, settlesAt: futureISO }] });
  const { updated, settled } = settleCash(account, new Date().toISOString());
  assert.equal(settled, 0);
  assert.equal(updated.cash, 1000);
});

test('T+1 settlement skips weekends and U.S. market holidays', () => {
  assert.equal(
    getTPlusOneSettlementDate('2026-11-20T15:30:00.000Z'),
    '2026-11-23T15:30:00.000Z',
  );
  assert.equal(
    getTPlusOneSettlementDate('2026-11-25T15:30:00.000Z'),
    '2026-11-27T15:30:00.000Z',
  );
});

// ── creditDividends ────────────────────────────────────────────────────────
test('creditDividends — credits monthly dividend and records transaction', () => {
  // last credit was 31 days ago → should credit
  const lastCredit = new Date(Date.now() - DIVIDEND_INTERVAL_MS - 1000).toISOString();
  const account = mkAccount({ id: 'a1', cash: 10_000, lastDividendCredit: lastCredit });
  const pos = mkPosition({ accountId: 'a1', shares: 100, dividendRate: 1.2 }); // $1.20 annual per share
  const nowISO = new Date().toISOString();
  const { updatedAccount, newTransactions } = creditDividends(
    [pos], account, { AAPL: { price: 150 } }, nowISO, uid,
  );
  // monthly = (100 * 1.2) / 12 = 10
  assert.equal(newTransactions.length, 1);
  assert.equal(newTransactions[0].action, 'DIVIDEND');
  assert.ok(Math.abs(updatedAccount.cash - 10_010) < 0.01, 'Cash should be ~10010');
  assert.equal(updatedAccount.lastDividendCredit, nowISO);
});

test('creditDividends — skips credit when too recent', () => {
  const lastCredit = new Date(Date.now() - 1000).toISOString();
  const account = mkAccount({ id: 'a1', cash: 10_000, lastDividendCredit: lastCredit });
  const pos = mkPosition({ accountId: 'a1', shares: 100, dividendRate: 1.2 });
  const nowISO = new Date().toISOString();
  const { updatedAccount, newTransactions } = creditDividends([pos], account, {}, nowISO, uid);
  assert.equal(newTransactions.length, 0);
  assert.equal(updatedAccount.cash, 10_000);
});

// ── checkRisk ─────────────────────────────────────────────────────────────
test('checkRisk — passes when sufficient buying power', () => {
  const account = mkAccount({ cash: 10_000 });
  const result = checkRisk({
    side: 'buy', shares: 10, orderType: 'market', symbol: 'AAPL',
    currentPrice: 150, account, accountPositions: [], quotes: {},
  });
  assert.equal(result, null);
});

test('checkRisk — fails when insufficient cash', () => {
  const account = mkAccount({ cash: 100 });
  const result = checkRisk({
    side: 'buy', shares: 10, orderType: 'market', symbol: 'AAPL',
    currentPrice: 150, account, accountPositions: [], quotes: {},
  });
  assert.ok(result?.includes('Insufficient buying power'));
});

test('market risk checks use a shared last-available reference across all trade intents and accounts', () => {
  const account = mkAccount({ id: 'a1', cash: 10_000, shortCollateral: 300, shortCollateralRatio: 1.5 });
  const otherAccountLong = mkPosition({
    id: 'p-a2-long', accountId: 'a2', symbol: 'AAPL', shares: 100, avgCost: 100,
  });
  const otherAccountShort = mkPosition({
    id: 'p-a2-short', accountId: 'a2', symbol: 'AAPL', shares: 100, avgCost: 100,
    positionType: 'short',
  });
  const ownLong = mkPosition({ id: 'p-a1-long', accountId: 'a1', symbol: 'AAPL', shares: 2 });
  const ownShort = mkPosition({
    id: 'p-a1-short', accountId: 'a1', symbol: 'AAPL', shares: 2,
    positionType: 'short', collateralPerShare: 150,
  });
  const sharedReference = { AAPL: { price: 100 } };
  const common = {
    shares: 1,
    orderType: 'market' as const,
    symbol: 'AAPL',
    currentPrice: 100,
    account,
    quotes: sharedReference,
  };

  assert.equal(checkRisk({
    ...common, side: 'buy', accountPositions: [otherAccountShort],
  }), null, 'another account’s short must not block a buy');
  assert.equal(checkRisk({
    ...common, side: 'sell', accountPositions: [ownLong, otherAccountLong],
  }), null, 'sell availability must be scoped to the selected account');
  assert.equal(checkRisk({
    ...common, side: 'sell', intent: 'short', accountPositions: [otherAccountLong],
  }), null, 'another account’s long must not block a short');
  assert.equal(checkRisk({
    ...common, side: 'buy', intent: 'cover', accountPositions: [ownShort, otherAccountLong],
  }), null, 'cover collateral and shares must use the selected account');
});

test('checkRisk rejects invalid positive-price inputs instead of validating against the quote', () => {
  const account = mkAccount({ id: 'a1', cash: 10_000 });
  const common = {
    side: 'buy' as const,
    shares: 1,
    symbol: 'AAPL',
    currentPrice: 100,
    account,
    accountPositions: [],
    quotes: {},
  };
  assert.match(checkRisk({ ...common, orderType: 'limit', limitPrice: -1 }) ?? '', /valid positive price/);
  assert.match(checkRisk({ ...common, orderType: 'stop_limit', stopPrice: 105, limitPrice: -1 }) ?? '', /valid positive price/);
  assert.match(checkRisk({ ...common, orderType: 'trailing_stop' }) ?? '', /valid positive price/);
});

test('available settled buying power reserves pending buys only for their own account', () => {
  const account = mkAccount({ id: 'a1', cash: 1_000 });
  const reservedOrder = mkOrder({
    id: 'pending-a1',
    accountId: 'a1',
    side: 'buy',
    orderType: 'limit',
    shares: 2,
    limitPrice: 100,
  });
  const otherAccountOrder = { ...reservedOrder, id: 'pending-a2', accountId: 'a2' };
  assert.equal(getAvailableSettledBuyingPower(account, [reservedOrder, otherAccountOrder], {}), 800);
});

test('available buying power reserves pending short margin and cover shortfalls', () => {
  const account = mkAccount({ id: 'a1', cash: 1_000, shortCollateralRatio: 1.5 });
  const pendingShort = mkOrder({
    id: 'pending-short', accountId: 'a1', symbol: 'XYZ', side: 'sell',
    intent: 'short', shortCollateralRatio: 1.5, shares: 2,
    orderType: 'limit', limitPrice: 100,
  });
  assert.equal(getAvailableSettledBuyingPower(account, [pendingShort], {}), 900);

  const coverAccount = mkAccount({ id: 'a1', cash: 100 });
  const shortPosition = mkPosition({
    accountId: 'a1', symbol: 'XYZ', positionType: 'short',
    shares: 2, avgCost: 100, collateralPerShare: 150,
  });
  const pendingCover = mkOrder({
    id: 'pending-cover', accountId: 'a1', symbol: 'XYZ', side: 'buy',
    intent: 'cover', shares: 2, orderType: 'limit', limitPrice: 200,
  });
  assert.equal(getAvailableSettledBuyingPower(
    coverAccount, [pendingCover], { XYZ: { price: 200 } }, undefined, [shortPosition],
  ), 0);
});

test('cover risk reserves costs for pending covers before accepting another order', () => {
  const account = mkAccount({ id: 'a1', cash: 100 });
  const shortPosition = mkPosition({
    accountId: 'a1', symbol: 'AAPL', positionType: 'short',
    shares: 4, avgCost: 100, collateralPerShare: 150,
  });
  const pendingCover = mkOrder({
    id: 'pending-cover', accountId: 'a1', symbol: 'AAPL', side: 'buy',
    intent: 'cover', shares: 2, orderType: 'limit', limitPrice: 200,
  });
  const error = checkRisk({
    side: 'buy', intent: 'cover', shares: 2, orderType: 'market',
    symbol: 'AAPL', currentPrice: 200, account,
    accountPositions: [shortPosition], quotes: { AAPL: { price: 200 } },
    pendingOrders: [pendingCover],
  });
  assert.match(error ?? '', /Insufficient account funds/);
});

test('risk checks reserve a pending trailing buy using its own symbol quote', () => {
  const account = mkAccount({ id: 'a1', cash: 700 });
  const pendingBuy = mkOrder({
    id: 'trailing-aapl',
    accountId: 'a1',
    symbol: 'AAPL',
    side: 'buy',
    orderType: 'trailing_stop',
    shares: 1,
    trailPct: 10,
  });
  const error = checkRisk({
    side: 'buy',
    shares: 1,
    orderType: 'market',
    symbol: 'MSFT',
    currentPrice: 200,
    account,
    accountPositions: [],
    quotes: { AAPL: { price: 500 }, MSFT: { price: 200 } },
    pendingOrders: [pendingBuy],
  });
  assert.match(error ?? '', /already committed/);
});

test('market and pending fills leave another account with the same ticker untouched', () => {
  const account = mkAccount({ id: 'a1', cash: 10_000 });
  const otherPosition = mkPosition({ id: 'p-a2', accountId: 'a2', symbol: 'AAPL', shares: 3, avgCost: 80 });
  const order = mkOrder({ id: 'buy-a1', accountId: 'a1', symbol: 'AAPL', side: 'buy', shares: 2 });
  const result = fillOrder({
    order,
    fillPrice: 100,
    filledAt: new Date().toISOString(),
    account,
    positions: [otherPosition],
    lots: [],
    uid,
  });
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unexpected');
  assert.equal(result.updatedAccount.id, 'a1');
  assert.equal(result.updatedAccount.cash, 9_800);
  assert.deepEqual(result.updatedPositions.find((position) => position.accountId === 'a2'), otherPosition);
  assert.equal(result.updatedPositions.find((position) => position.accountId === 'a1')?.shares, 2);
});

test('checkRisk — Tiger, Borg, and Fireball may put 100% into one position', () => {
  for (const id of ['tiger', 'borg', 'fireball']) {
    const account = mkAccount({ id, cash: 100_000 });
    const result = checkRisk({
      side: 'buy', shares: 1000, orderType: 'market', symbol: 'AAPL',
      currentPrice: 100, account, accountPositions: [], quotes: {},
    });
    assert.equal(result, null, `${id} should not be rejected by a position concentration cap.`);
  }
});

test('regular account can place and fill a pending addition above 40% while preserving buying-power checks', () => {
  const account = mkAccount({ id: 'tiger', cash: 10_000 });
  const existingPosition = mkPosition({
    id: 'existing-aapl',
    accountId: account.id,
    symbol: 'AAPL',
    shares: 80,
    avgCost: 100,
  });
  const pendingOrder = mkOrder({
    id: 'pending-aapl-addition',
    accountId: account.id,
    symbol: 'AAPL',
    side: 'buy',
    orderType: 'limit',
    shares: 10,
    limitPrice: 100,
  });
  const riskArgs = {
    side: 'buy' as const,
    shares: pendingOrder.shares,
    orderType: pendingOrder.orderType,
    limitPrice: pendingOrder.limitPrice,
    symbol: pendingOrder.symbol,
    currentPrice: 100,
    account,
    accountPositions: [existingPosition],
    quotes: { AAPL: { price: 100 } },
  };

  assert.equal(checkRisk(riskArgs), null, 'a regular-account addition above 40% should be placeable');
  const filled = fillOrder({
    order: pendingOrder,
    fillPrice: 100,
    filledAt: '2026-12-05T15:00:00.000Z',
    account,
    positions: [existingPosition],
    lots: [],
    uid,
  });
  assert.equal(filled.ok, true, 'the pending addition should fill');
  if (!filled.ok) throw new Error('The pending addition did not fill.');
  assert.equal(filled.updatedPositions[0]?.shares, 90);
  assert.equal(filled.updatedAccount.cash, 9_000);
  assert.ok(9_000 / (9_000 + 9_000) > MAX_EVENT_POSITION_FRACTION);

  const insufficientCashAccount = { ...account, cash: 999 };
  assert.match(checkRisk({ ...riskArgs, account: insufficientCashAccount }) ?? '', /Insufficient buying power/);
  const insufficientFill = fillOrder({
    order: pendingOrder,
    fillPrice: 100,
    filledAt: '2026-12-05T15:00:00.000Z',
    account: insufficientCashAccount,
    positions: [existingPosition],
    lots: [],
    uid,
  });
  if (!insufficientFill.ok) {
    assert.match(insufficientFill.reason, /Insufficient buying power/);
  } else {
    assert.fail('A fill must fail when settled cash is insufficient.');
  }
});

test('checkRisk — event accounts retain their 40% position cap', () => {
  const account = mkAccount({ id: 'paper-event:test', cash: 100_000 });
  const result = checkRisk({
    side: 'buy', shares: 500, orderType: 'market', symbol: 'AAPL',
    currentPrice: 100,
    account,
    accountPositions: [mkPosition({ accountId: account.id, symbol: 'AAPL', shares: 200, avgCost: 100 })],
    quotes: { AAPL: { price: 100 } },
  });
  assert.ok(result?.includes('40%'));
  assert.equal(MAX_EVENT_POSITION_FRACTION, 0.4);
});

test('checkRisk — Lightning Round allows a single position to use the full account', () => {
  const account = mkAccount({ id: 'paper-event:lightning-test', cash: 100_000 });
  const result = checkRisk({
    side: 'buy', shares: 1_000, orderType: 'market', symbol: 'AAPL',
    currentPrice: 100, account, accountPositions: [], quotes: {},
    maxEventPositionFraction: 1,
  });
  assert.equal(result, null);
});

test('checkRisk — event short positions retain their concentration cap', () => {
  const account = mkAccount({ id: 'paper-lightning:test', cash: 100_000 });
  const result = checkRisk({
    side: 'sell', intent: 'short', shares: 500, orderType: 'market', symbol: 'AAPL',
    currentPrice: 100, account, accountPositions: [], quotes: {},
  });
  assert.ok(result?.includes('40%'));
});

test('checkRisk — sell fails when insufficient shares', () => {
  const account = mkAccount({ cash: 100_000 });
  const pos = mkPosition({ shares: 5 });
  const result = checkRisk({
    side: 'sell', shares: 10, orderType: 'market', symbol: 'AAPL',
    currentPrice: 150, account, accountPositions: [pos], quotes: {},
  });
  assert.ok(result?.includes('only hold'));
});

test('checkRisk — pending buys reserve buying power', () => {
  const account = mkAccount({ id: 'a1', cash: 1_500 });
  const pendingBuy = mkOrder({
    id: 'pending-buy',
    accountId: 'a1',
    side: 'buy',
    shares: 5,
    orderType: 'limit',
    limitPrice: 200,
  });
  const result = checkRisk({
    side: 'buy',
    shares: 5,
    orderType: 'limit',
    limitPrice: 200,
    symbol: 'MSFT',
    currentPrice: 200,
    account,
    accountPositions: [],
    quotes: {},
    pendingOrders: [pendingBuy],
  });
  assert.ok(result?.includes('already committed'));
});

test('checkRisk — editing an order excludes its old reservation', () => {
  const account = mkAccount({ id: 'a1', cash: 10_000 });
  const existing = mkOrder({
    id: 'editable-buy',
    accountId: 'a1',
    side: 'buy',
    shares: 5,
    orderType: 'limit',
    limitPrice: 200,
  });
  const result = checkRisk({
    side: 'buy',
    shares: 5,
    orderType: 'limit',
    limitPrice: 200,
    symbol: 'AAPL',
    currentPrice: 200,
    account,
    accountPositions: [],
    quotes: {},
    pendingOrders: [existing],
    excludeOrderId: existing.id,
  });
  assert.equal(result, null);
});

test('checkRisk — pending sells reserve shares', () => {
  const account = mkAccount({ id: 'a1' });
  const pos = mkPosition({ accountId: 'a1', shares: 10 });
  const pendingSell = mkOrder({
    id: 'pending-sell',
    accountId: 'a1',
    side: 'sell',
    shares: 8,
    orderType: 'stop',
    stopPrice: 90,
  });
  const result = checkRisk({
    side: 'sell',
    shares: 3,
    orderType: 'limit',
    limitPrice: 110,
    symbol: 'AAPL',
    currentPrice: 100,
    account,
    accountPositions: [pos],
    quotes: { AAPL: { price: 100 } },
    pendingOrders: [pendingSell],
  });
  assert.ok(result?.includes('only hold'));
});

// ── fillOrder ─────────────────────────────────────────────────────────────
test('fillOrder — market buy deducts cash and creates lot', () => {
  const account = mkAccount({ cash: 10_000 });
  const order = mkOrder({ orderType: 'market', side: 'buy', shares: 5 });
  const result = fillOrder({
    order, fillPrice: 200, filledAt: new Date().toISOString(),
    account, positions: [], lots: [], uid,
  });
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unexpected');
  assert.equal(result.updatedAccount.cash, 9_000); // 10000 - 5*200
  assert.equal(result.updatedPositions.length, 1);
  assert.equal(result.updatedLots.length, 1);
  assert.equal(result.newTransaction.action, 'BUY');
  assert.equal(result.newTransaction.total, 1_000);
});

test('One-Stock Challenge allows same-ticker additions, partial closes, and a new ticker only after full close', () => {
  const account = mkAccount({ id: 'paper-event:one-stock', cash: 10_000 });
  const firstEtf = fillOrder({
    order: mkOrder({ accountId: account.id, symbol: 'VOO', side: 'buy', shares: 2, assetType: 'etf' }),
    fillPrice: 100,
    filledAt: '2027-02-08T15:00:00.000Z',
    account,
    positions: [],
    lots: [],
    uid,
    oneStockChallenge: true,
  });
  if (!firstEtf.ok) throw new Error('The first verified ETF should be eligible.');
  assert.equal(firstEtf.ok, true);

  const added = fillOrder({
    order: mkOrder({ accountId: account.id, symbol: 'VOO', side: 'buy', shares: 1, assetType: 'etf' }),
    fillPrice: 105,
    filledAt: '2027-02-08T15:05:00.000Z',
    account: firstEtf.updatedAccount,
    positions: firstEtf.updatedPositions,
    lots: firstEtf.updatedLots,
    uid,
    oneStockChallenge: true,
  });
  if (!added.ok) throw new Error('Buying more of the same holding should be allowed.');
  assert.equal(added.ok, true);
  assert.equal(added.updatedPositions.length, 1);
  assert.equal(added.updatedPositions[0]?.shares, 3);

  const secondTicker = fillOrder({
    order: mkOrder({ accountId: account.id, symbol: 'AAPL', side: 'buy', shares: 1, assetType: 'stock' }),
    fillPrice: 100,
    filledAt: '2027-02-08T15:10:00.000Z',
    account: added.updatedAccount,
    positions: added.updatedPositions,
    lots: added.updatedLots,
    uid,
    oneStockChallenge: true,
  });
  assert.equal(secondTicker.ok, false);
  if (!secondTicker.ok) assert.match(secondTicker.reason, /One-Stock Challenge allows only one open stock or ETF position/);

  const partial = fillOrder({
    order: mkOrder({ accountId: account.id, symbol: 'VOO', side: 'sell', shares: 1 }),
    fillPrice: 110,
    filledAt: '2027-02-08T15:15:00.000Z',
    account: added.updatedAccount,
    positions: added.updatedPositions,
    lots: added.updatedLots,
    uid,
    oneStockChallenge: true,
  });
  if (!partial.ok) throw new Error('Partial sells should remain allowed.');
  assert.equal(partial.ok, true);
  assert.equal(partial.updatedPositions[0]?.shares, 2);

  const closed = fillOrder({
    order: mkOrder({ accountId: account.id, symbol: 'VOO', side: 'sell', shares: 2 }),
    fillPrice: 110,
    filledAt: '2027-02-08T15:20:00.000Z',
    account: partial.updatedAccount,
    positions: partial.updatedPositions,
    lots: partial.updatedLots,
    uid,
    oneStockChallenge: true,
  });
  if (!closed.ok) throw new Error('The current holding should be fully sellable.');
  assert.equal(closed.ok, true);
  assert.equal(closed.updatedPositions.length, 0);

  const switched = fillOrder({
    order: mkOrder({ accountId: account.id, symbol: 'AAPL', side: 'buy', shares: 1, assetType: 'stock' }),
    fillPrice: 90,
    filledAt: '2027-02-08T15:25:00.000Z',
    account: closed.updatedAccount,
    positions: closed.updatedPositions,
    lots: closed.updatedLots,
    uid,
    oneStockChallenge: true,
  });
  assert.equal(switched.ok, true, 'a different verified stock is allowed after the previous position closes');
});

test('fillOrder — refuses to apply an already-filled order again', () => {
  const account = mkAccount({ id: 'account-repeat', cash: 10_000 });
  const alreadyFilled = mkOrder({
    id: 'order-already-filled',
    accountId: account.id,
    status: 'filled',
  });
  const result = fillOrder({
    order: alreadyFilled,
    fillPrice: 200,
    filledAt: new Date().toISOString(),
    account,
    positions: [],
    lots: [],
    uid,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /Only a pending order/);
  assert.equal(account.cash, 10_000);
});

test('Penny Stock Mayhem accepts verified $19.99 stock and ETF buys, including additions', () => {
  for (const assetType of ['stock', 'etf'] as const) {
    const account = mkAccount({ id: 'a1', cash: 10_000 });
    const existing = mkPosition({ symbol: 'PENNY', shares: 2, avgCost: 10, assetType });
    const result = fillOrder({
      order: mkOrder({ symbol: 'PENNY', side: 'buy', shares: 1, assetType }),
      fillPrice: 19.99,
      executionQuotePrice: 19.99,
      maxPurchasePrice: 20,
      filledAt: new Date().toISOString(),
      account,
      positions: [existing],
      lots: [mkLot({ symbol: 'PENNY', shares: 2, cost: 10 })],
      uid,
    });
    assert.equal(result.ok, true, `${assetType} purchase below the strict threshold should fill`);
    assert.equal(result.updatedPositions[0]?.shares, 3);
    assert.equal(result.updatedPositions[0]?.assetType, assetType);
    assert.equal(result.newTransaction.action, 'BUY');
  }
});

test('Penny Stock Mayhem rejects threshold-crossing quotes, fills, and unverified assets', () => {
  for (const [quote, fill] of [
    [20, 19.99],
    [20.01, 19.99],
    [19.99, 20],
    [19.99, 20.01],
  ]) {
    const result = fillOrder({
      order: mkOrder({ side: 'buy', shares: 1, assetType: 'stock' }),
      fillPrice: fill,
      executionQuotePrice: quote,
      maxPurchasePrice: 20,
      filledAt: new Date().toISOString(),
      account: mkAccount({ id: 'a1' }),
      positions: [],
      lots: [],
      uid,
    });
    assert.equal(result.ok, false);
    if (result.ok) throw new Error('Expected an over-limit purchase to be rejected.');
    assert.match(result.reason, /both the latest quote and final fill.*below \$20\.00/i);
  }

  const unknown = fillOrder({
    order: mkOrder({ side: 'buy', shares: 1, assetType: 'unknown' }),
    fillPrice: 10,
    executionQuotePrice: 10,
    maxPurchasePrice: 20,
    filledAt: new Date().toISOString(),
    account: mkAccount({ id: 'a1' }),
    positions: [],
    lots: [],
    uid,
  });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.match(unknown.reason, /verified stock or ETF/);
});

test('Penny Stock Mayhem leaves above-limit sales and existing short-selling rules unchanged', () => {
  const account = mkAccount({ id: 'a1', cash: 10_000 });
  const position = mkPosition({ symbol: 'PENNY', shares: 5, avgCost: 10, assetType: 'stock' });
  const sale = fillOrder({
    order: mkOrder({ symbol: 'PENNY', side: 'sell', shares: 1 }),
    fillPrice: 25,
    executionQuotePrice: 25,
    maxPurchasePrice: 20,
    filledAt: new Date().toISOString(),
    account,
    positions: [position],
    lots: [mkLot({ symbol: 'PENNY', shares: 5, cost: 10 })],
    uid,
  });
  assert.equal(sale.ok, true);
  if (sale.ok) assert.equal(sale.newTransaction.action, 'SELL');

  const shortSale = fillOrder({
    order: mkOrder({ symbol: 'PENNY', side: 'sell', intent: 'short', shares: 1 }),
    fillPrice: 25,
    executionQuotePrice: 25,
    maxPurchasePrice: 20,
    filledAt: new Date().toISOString(),
    account,
    positions: [],
    lots: [],
    uid,
  });
  assert.equal(shortSale.ok, true);
  if (shortSale.ok) assert.equal(shortSale.newTransaction.action, 'SHORT_SELL');
});

test('fillOrder — buy rejects when cash is insufficient at fill time', () => {
  const account = mkAccount({ cash: 500 }); // only $500, order costs $1000
  const order = mkOrder({ side: 'buy', shares: 5 });
  const result = fillOrder({
    order, fillPrice: 200, filledAt: new Date().toISOString(),
    account, positions: [], lots: [], uid,
  });
  assert.equal(result.ok, false);
  assert.ok((result as any).reason.includes('Insufficient buying power'));
});

test('fillOrder — rejects invalid numeric input without changing state', () => {
  const account = mkAccount({ cash: 10_000 });
  const order = mkOrder({ side: 'buy', shares: 0 });
  const result = fillOrder({
    order,
    fillPrice: 200,
    filledAt: new Date().toISOString(),
    account,
    positions: [],
    lots: [],
    uid,
  });
  assert.equal(result.ok, false);
  assert.equal(account.cash, 10_000);
});

test('fillOrder — delayed buy preserves position metadata', () => {
  const account = mkAccount({ cash: 10_000 });
  const order = mkOrder({
    side: 'buy',
    shares: 5,
    dividendYield: 0.02,
    dividendRate: 1.2,
    expenseRatio: 0.0003,
    sector: 'Technology',
  });
  const result = fillOrder({
    order,
    fillPrice: 200,
    filledAt: new Date().toISOString(),
    account,
    positions: [],
    lots: [],
    uid,
  });
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unexpected');
  assert.equal(result.updatedPositions[0].dividendRate, 1.2);
  assert.equal(result.updatedPositions[0].expenseRatio, 0.0003);
  assert.equal(result.updatedPositions[0].sector, 'Technology');
});

test('fillOrder — regular portfolio sale is unavailable until T+1', () => {
  const account = mkAccount({ cash: 0 });
  const pos = mkPosition({ shares: 10, avgCost: 100 });
  const lot = mkLot({ shares: 10, cost: 100 });
  const order = mkOrder({ side: 'sell', shares: 5, symbol: 'AAPL', accountId: 'a1' });
  const filledAt = '2026-11-17T12:00:00.000Z';
  const result = fillOrder({
    order, fillPrice: 150, filledAt,
    account, positions: [pos], lots: [lot], uid,
  });
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unexpected');
  // Cash should NOT increase until T+1.
  assert.equal(result.updatedAccount.cash, 0);
  const items = result.updatedAccount.unsettledItems ?? [];
  assert.equal(items.length, 1);
  assert.ok((items[0].amount ?? 0) > 0);
  assert.equal(items[0].settlesAt, getTPlusOneSettlementDate(filledAt));
  assert.equal(result.newTransaction.action, 'SELL');
});

test('fillOrder — all event portfolio sales are available immediately', () => {
  for (const accountId of ['paper-event:future-event', 'paper-lightning:lightning-event']) {
    const account = mkAccount({
      id: accountId,
      cash: 0,
      unsettledCash: 80,
      unsettledItems: [{ amount: 80, settlesAt: '2099-01-01T00:00:00.000Z' }],
    });
    const position = mkPosition({ accountId, shares: 10, avgCost: 100 });
    const lot = mkLot({ accountId, shares: 10, cost: 100 });
    const order = mkOrder({ accountId, side: 'sell', shares: 5, symbol: 'AAPL' });
    const result = fillOrder({
      order, fillPrice: 150, filledAt: '2026-11-17T12:00:00.000Z',
      account, positions: [position], lots: [lot], uid,
    });
    assert.equal(result.ok, true);
    if (!result.ok) throw new Error('unexpected');
    assert.ok(result.updatedAccount.cash > 0);
    assert.equal(result.updatedAccount.unsettledCash, 0);
    assert.deepEqual(result.updatedAccount.unsettledItems, []);
  }
});

test('settleCash — legacy event proceeds become immediately available', () => {
  const eventAccount = mkAccount({
    id: 'paper-event:legacy',
    cash: 100,
    unsettledCash: 250,
    unsettledItems: [{ amount: 250, settlesAt: '2099-01-01T00:00:00.000Z' }],
  });
  const { updated, settled } = settleCash(eventAccount, '2026-11-17T12:00:00.000Z');
  assert.equal(settled, 250);
  assert.equal(updated.cash, 350);
  assert.equal(updated.unsettledCash, 0);
  assert.deepEqual(updated.unsettledItems, []);
});

test('fillOrder — sell rejects when no position exists (over-sell guard)', () => {
  const account = mkAccount({ cash: 0 });
  const order = mkOrder({ side: 'sell', shares: 10, symbol: 'AAPL', accountId: 'a1' });
  const result = fillOrder({
    order, fillPrice: 150, filledAt: new Date().toISOString(),
    account, positions: [], lots: [], uid, // no position at all
  });
  assert.equal(result.ok, false);
  assert.ok((result as any).reason.includes('Insufficient shares'));
});

test('fillOrder — sell rejects when existing position has fewer shares than the order', () => {
  const account = mkAccount({ cash: 0 });
  const pos = mkPosition({ shares: 3 }); // only 3 shares
  const lot = mkLot({ shares: 3, cost: 100 });
  const order = mkOrder({ side: 'sell', shares: 10, symbol: 'AAPL', accountId: 'a1' }); // wants 10
  const result = fillOrder({
    order, fillPrice: 150, filledAt: new Date().toISOString(),
    account, positions: [pos], lots: [lot], uid,
  });
  assert.equal(result.ok, false);
  assert.ok((result as any).reason.includes('Insufficient shares'));
});

test('fillOrder — sell with lots computes FIFO realizedPnL', () => {
  const account = mkAccount({ cash: 0 });
  const pos = mkPosition({ shares: 10, avgCost: 100 });
  const lot = mkLot({ shares: 10, cost: 80 }); // cost basis $80, sell at $150 → PnL $700
  const order = mkOrder({ side: 'sell', shares: 10, symbol: 'AAPL', accountId: 'a1' });
  const result = fillOrder({
    order, fillPrice: 150, filledAt: new Date().toISOString(),
    account, positions: [pos], lots: [lot], uid,
  });
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unexpected');
  assert.ok(Math.abs((result.newTransaction.realizedPnL ?? 0) - 700) < 1, 'FIFO P&L should be ~700');
});

// ── Multi-order integrity scenarios ────────────────────────────────────────
test('multi-order: two pending buys each checked independently — second rejected when first drains cash', () => {
  const account = mkAccount({ cash: 1_500 }); // can only afford one $1000 buy
  const order1 = mkOrder({ id: 'o1', side: 'buy', shares: 5, symbol: 'AAPL', accountId: account.id });
  const order2 = mkOrder({ id: 'o2', side: 'buy', shares: 5, symbol: 'AAPL', accountId: account.id });

  // Fill order 1 first (succeeds)
  const r1 = fillOrder({
    order: order1, fillPrice: 200, filledAt: new Date().toISOString(),
    account, positions: [], lots: [], uid,
  });
  assert.equal(r1.ok, true);
  if (!r1.ok) throw new Error('unexpected');
  assert.equal(r1.updatedAccount.cash, 500); // 1500 - 5*200

  // Now try to fill order 2 using the updated account — cash is only $500
  const r2 = fillOrder({
    order: order2, fillPrice: 200, filledAt: new Date().toISOString(),
    account: r1.updatedAccount, // pass in already-updated account
    positions: r1.updatedPositions,
    lots: r1.updatedLots,
    uid,
  });
  assert.equal(r2.ok, false, 'Second buy should be rejected — insufficient cash after first fill');
  assert.ok((r2 as any).reason.includes('Insufficient buying power'));
});

test('multi-order: two pending sells — second rejected when first closes the position', () => {
  const account = mkAccount({ cash: 0 });
  const pos = mkPosition({ shares: 5 }); // only 5 shares total
  const lot = mkLot({ shares: 5, cost: 100 });
  const order1 = mkOrder({ id: 'o1', side: 'sell', shares: 5, symbol: 'AAPL', accountId: 'a1' });
  const order2 = mkOrder({ id: 'o2', side: 'sell', shares: 5, symbol: 'AAPL', accountId: 'a1' });

  // Fill order 1 first (sells all 5 shares)
  const r1 = fillOrder({
    order: order1, fillPrice: 150, filledAt: new Date().toISOString(),
    account, positions: [pos], lots: [lot], uid,
  });
  assert.equal(r1.ok, true);
  if (!r1.ok) throw new Error('unexpected');
  assert.equal(r1.updatedPositions.length, 0); // position fully closed

  // Now try order 2 — no position remains
  const r2 = fillOrder({
    order: order2, fillPrice: 150, filledAt: new Date().toISOString(),
    account: r1.updatedAccount,
    positions: r1.updatedPositions,
    lots: r1.updatedLots,
    uid,
  });
  assert.equal(r2.ok, false, 'Second sell should be rejected — no shares remain');
  assert.ok((r2 as any).reason.includes('Insufficient shares'));
});

// ── Cache round-trip helpers ────────────────────────────────────────────────
/**
 * Simulate AsyncStorage serialization + deserialization by round-tripping
 * the PaperCache through JSON.  This catches any data that would be silently
 * dropped or corrupted (e.g. `undefined` fields, non-serialisable values).
 */
interface PaperCache {
  accounts: PaperAccount[];
  positions: PaperPosition[];
  transactions: ReturnType<typeof mkOrder>[];  // PaperTransaction[]
  orders: PaperOrder[];
  lots: PaperLot[];
  activeId: string;
}

function serializeCache(cache: PaperCache): PaperCache {
  // Mirrors what AsyncStorage does: stringify → parse
  return JSON.parse(JSON.stringify(cache)) as PaperCache;
}

// ── Order survive-restart round-trip tests ─────────────────────────────────

test('round-trip: limit buy — order survives cache serialization and fills when price crosses', () => {
  const account = mkAccount({ id: 'acc1', cash: 20_000 });
  const order = mkOrder({
    id: 'ord1',
    accountId: 'acc1',
    orderType: 'limit',
    side: 'buy',
    shares: 10,
    limitPrice: 100,
    status: 'pending',
  });

  // Simulate: place order, write cache
  const cache: PaperCache = {
    accounts: [account],
    positions: [],
    transactions: [],
    orders: [order],
    lots: [],
    activeId: 'acc1',
  };

  // Deserialize (simulates app restart loading from AsyncStorage)
  const restored = serializeCache(cache);

  // Pull the order out of the restored cache
  const restoredOrder = restored.orders[0] as PaperOrder;
  assert.equal(restoredOrder.id, 'ord1', 'Order id survives serialization');
  assert.equal(restoredOrder.orderType, 'limit', 'orderType survives');
  assert.equal(restoredOrder.side, 'buy', 'side survives');
  assert.equal(restoredOrder.limitPrice, 100, 'limitPrice survives');
  assert.equal(restoredOrder.status, 'pending', 'status survives');

  // Price tick: $99 ≤ $100 limit → should fill
  const evalResult = evaluateOrder(restoredOrder, 99);
  assert.equal(evalResult.shouldFill, true, 'Limit buy triggers when price falls to limit');

  // Execute fill
  const restoredAccount = restored.accounts[0] as PaperAccount;
  const fillResult = fillOrder({
    order: restoredOrder,
    fillPrice: 99,
    filledAt: new Date().toISOString(),
    account: restoredAccount,
    positions: [],
    lots: [],
    uid,
  });

  assert.equal(fillResult.ok, true, 'Fill succeeds');
  if (!fillResult.ok) throw new Error('unexpected');
  assert.equal(fillResult.newTransaction.action, 'BUY', 'Transaction action is BUY');
  assert.equal(fillResult.newTransaction.shares, 10, 'Transaction shares correct');
  assert.equal(fillResult.updatedPositions.length, 1, 'Position created after fill');
  assert.equal(fillResult.updatedLots.length, 1, 'Lot created after fill');
  assert.ok(fillResult.updatedAccount.cash < 20_000, 'Cash debited after fill');
});

test('round-trip: limit sell — order survives cache serialization and fills when price crosses', () => {
  const account = mkAccount({ id: 'acc2', cash: 0 });
  const pos = mkPosition({ accountId: 'acc2', shares: 10, avgCost: 100 });
  const lot = mkLot({ accountId: 'acc2', shares: 10, cost: 100 });
  const order = mkOrder({
    id: 'ord2',
    accountId: 'acc2',
    orderType: 'limit',
    side: 'sell',
    shares: 10,
    limitPrice: 150,
    status: 'pending',
  });

  const cache: PaperCache = {
    accounts: [account],
    positions: [pos],
    transactions: [],
    orders: [order],
    lots: [lot],
    activeId: 'acc2',
  };

  // Deserialize — simulates restart
  const restored = serializeCache(cache);

  const restoredOrder = restored.orders[0] as PaperOrder;
  assert.equal(restoredOrder.limitPrice, 150, 'limitPrice survives serialization');
  assert.equal(restoredOrder.side, 'sell', 'sell side survives');

  // Price at $149: below $150 limit → should NOT fill
  assert.equal(evaluateOrder(restoredOrder, 149).shouldFill, false, 'Limit sell does not trigger below limit');

  // Price at $151: above $150 limit → should fill
  const evalResult = evaluateOrder(restoredOrder, 151);
  assert.equal(evalResult.shouldFill, true, 'Limit sell triggers when price reaches limit');

  const restoredAccount = restored.accounts[0] as PaperAccount;
  const restoredPos = restored.positions[0] as PaperPosition;
  const restoredLot = restored.lots[0] as PaperLot;

  const fillResult = fillOrder({
    order: restoredOrder,
    fillPrice: 151,
    filledAt: new Date().toISOString(),
    account: restoredAccount,
    positions: [restoredPos],
    lots: [restoredLot],
    uid,
  });

  assert.equal(fillResult.ok, true, 'Sell fill succeeds');
  if (!fillResult.ok) throw new Error('unexpected');
  assert.equal(fillResult.newTransaction.action, 'SELL', 'Transaction action is SELL');
  assert.equal(fillResult.updatedPositions.length, 0, 'Position closed after full sell');
  assert.equal(fillResult.updatedLots.length, 0, 'Lot consumed after full sell');
  // T+1: cash doesn't settle immediately for regular paper portfolios.
  assert.equal(fillResult.updatedAccount.cash, 0, 'Cash not immediately credited (T+1)');
  assert.ok((fillResult.updatedAccount.unsettledCash ?? 0) > 0, 'Proceeds in unsettled cash (T+1)');
});

test('round-trip: trailing-stop sell — trail ref updates persist through serialization, order fills on reversal', () => {
  const account = mkAccount({ id: 'acc3', cash: 0 });
  const pos = mkPosition({ accountId: 'acc3', shares: 20, avgCost: 100 });
  const lot = mkLot({ accountId: 'acc3', shares: 20, cost: 100 });

  // Trailing stop: 10% trail from ref=$100 → triggers when price drops to $90
  const order = mkOrder({
    id: 'ord3',
    accountId: 'acc3',
    orderType: 'trailing_stop',
    side: 'sell',
    shares: 20,
    trailPct: 10,
    trailRef: 100,
    status: 'pending',
  });

  // -- Tick 1: price rises to $120 → ref should move up to $120, no fill --
  const tick1 = evaluateOrder(order, 120);
  assert.equal(tick1.shouldFill, false, 'No fill when price rises');
  assert.equal((tick1 as any).updatedTrailRef, 120, 'trailRef updated to 120');

  // Persist updated order with new trailRef (simulates app saving state)
  const updatedOrder = { ...order, trailRef: (tick1 as any).updatedTrailRef as number };

  const cache: PaperCache = {
    accounts: [account],
    positions: [pos],
    transactions: [],
    orders: [updatedOrder],
    lots: [lot],
    activeId: 'acc3',
  };

  // -- Serialize + deserialize (simulates app restart) --
  const restored = serializeCache(cache);
  const restoredOrder = restored.orders[0] as PaperOrder;

  assert.equal(restoredOrder.trailRef, 120, 'trailRef=120 survives serialization');
  assert.equal(restoredOrder.trailPct, 10, 'trailPct survives serialization');
  assert.equal(restoredOrder.status, 'pending', 'status=pending survives serialization');

  // -- Tick 2 (after restart): price at $109 — above 10% trail (120 * 0.9 = 108) → no fill --
  const tick2 = evaluateOrder(restoredOrder, 109);
  assert.equal(tick2.shouldFill, false, 'No fill at $109 when 10% trail of $120 = $108');

  // -- Tick 3: price drops to $107 — below $108 → should fill --
  const tick3 = evaluateOrder(restoredOrder, 107);
  assert.equal(tick3.shouldFill, true, 'Trailing stop fills when price drops 10%+ below high-water mark');

  const restoredAccount = restored.accounts[0] as PaperAccount;
  const restoredPos = restored.positions[0] as PaperPosition;
  const restoredLot = restored.lots[0] as PaperLot;

  const fillResult = fillOrder({
    order: restoredOrder,
    fillPrice: 107,
    filledAt: new Date().toISOString(),
    account: restoredAccount,
    positions: [restoredPos],
    lots: [restoredLot],
    uid,
  });

  assert.equal(fillResult.ok, true, 'Trailing-stop fill succeeds after restart');
  if (!fillResult.ok) throw new Error('unexpected');
  assert.equal(fillResult.newTransaction.action, 'SELL', 'Transaction is a SELL');
  assert.equal(fillResult.newTransaction.shares, 20, 'All shares sold');
  assert.equal(fillResult.updatedPositions.length, 0, 'Position closed');
});

test('round-trip: pending order does NOT fill before price crosses (no false trigger after restart)', () => {
  const account = mkAccount({ id: 'acc4', cash: 10_000 });
  const order = mkOrder({
    id: 'ord4',
    accountId: 'acc4',
    orderType: 'limit',
    side: 'buy',
    shares: 5,
    limitPrice: 100,
    status: 'pending',
  });

  const cache: PaperCache = {
    accounts: [account],
    positions: [],
    transactions: [],
    orders: [order],
    lots: [],
    activeId: 'acc4',
  };

  const restored = serializeCache(cache);
  const restoredOrder = restored.orders[0] as PaperOrder;

  // Price is $105 — above limit of $100 → must NOT fill
  const evalResult = evaluateOrder(restoredOrder, 105);
  assert.equal(evalResult.shouldFill, false, 'Limit buy does not trigger when price is above limit after restart');
});

test('short open reserves proceeds, records explicit intent, and marks equity with signed liability', () => {
  const account = mkAccount({ id: 'event:week:alpha', cash: 1_000 });
  const order = mkOrder({
    accountId: account.id,
    side: 'sell',
    intent: 'short',
    shortCollateralRatio: 1.5,
    shares: 4,
  });
  const result = fillOrder({
    order, fillPrice: 100, filledAt: '2025-01-02T00:00:00Z',
    account, positions: [], lots: [], uid,
  });

  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unexpected');
  assert.equal(result.updatedAccount.cash, 800);
  assert.equal(result.updatedAccount.shortCollateral, 600);
  assert.equal(result.updatedPositions.length, 1);
  assert.equal(isShortPosition(result.updatedPositions[0]), true);
  assert.equal(result.updatedPositions[0].collateralPerShare, 150);
  assert.equal(result.newTransaction.action, 'SHORT_SELL');
  assert.equal(result.newTransaction.accountId, account.id);
  assert.equal(computePaperEquity(result.updatedAccount, result.updatedPositions, { AAPL: { price: 80 } }), 1_080);
  assert.equal(computePaperEquity(result.updatedAccount, result.updatedPositions, { AAPL: { price: 120 } }), 920);
});

test('short covers support partial then full close and realize P&L at actual fill prices', () => {
  const account = mkAccount({ id: 'event:week:alpha', cash: 1_000 });
  const opened = fillOrder({
    order: mkOrder({
      accountId: account.id, side: 'sell', intent: 'short',
      shortCollateralRatio: 1.5, shares: 4,
    }),
    fillPrice: 100, filledAt: '2025-01-02T00:00:00Z',
    account, positions: [], lots: [], uid,
  });
  if (!opened.ok) throw new Error(opened.reason);

  const partial = fillOrder({
    order: mkOrder({
      accountId: account.id, side: 'buy', intent: 'cover', shares: 2,
    }),
    fillPrice: 80, filledAt: '2025-01-03T00:00:00Z',
    account: opened.updatedAccount, positions: opened.updatedPositions,
    lots: [], uid,
  });
  if (!partial.ok) throw new Error('unexpected partial cover rejection');
  assert.equal(partial.updatedPositions[0].shares, 2);
  assert.equal(partial.updatedAccount.cash, 940);
  assert.equal(partial.updatedAccount.shortCollateral, 300);
  assert.equal(partial.newTransaction.action, 'BUY_TO_COVER');
  assert.equal(partial.newTransaction.realizedPnL, 40);

  const closed = fillOrder({
    order: mkOrder({
      accountId: account.id, side: 'buy', intent: 'cover', shares: 2,
    }),
    fillPrice: 120, filledAt: '2025-01-04T00:00:00Z',
    account: partial.updatedAccount, positions: partial.updatedPositions,
    lots: [], uid,
  });
  if (!closed.ok) throw new Error('unexpected full cover rejection');
  assert.equal(closed.updatedPositions.length, 0);
  assert.equal(closed.updatedAccount.shortCollateral, 0);
  assert.equal(closed.updatedAccount.cash, 1_000);
  assert.equal(closed.newTransaction.realizedPnL, -40);
});

test('cover rejects over-covering and an ordinary SELL cannot close a short', () => {
  const account = mkAccount({ id: 'short-only', cash: 1_000 });
  const short = mkPosition({
    accountId: account.id, positionType: 'short', shares: 2,
    avgCost: 100, collateralPerShare: 150,
  });
  const overCover = fillOrder({
    order: mkOrder({ accountId: account.id, side: 'buy', intent: 'cover', shares: 3 }),
    fillPrice: 80, filledAt: '2025-01-03T00:00:00Z',
    account: { ...account, shortCollateral: 300 }, positions: [short], lots: [], uid,
  });
  assert.equal(overCover.ok, false);
  if (overCover.ok) throw new Error('over-cover unexpectedly succeeded');
  assert.match(overCover.reason, /Insufficient short shares/);

  const ordinarySell = fillOrder({
    order: mkOrder({ accountId: account.id, side: 'sell', shares: 1 }),
    fillPrice: 80, filledAt: '2025-01-03T00:00:00Z',
    account, positions: [short], lots: [], uid,
  });
  assert.equal(ordinarySell.ok, false);
});

test('short margin includes pending reservations and is isolated by Event Arena account ID', () => {
  const account = mkAccount({ id: 'event:week:two', cash: 10_000 });
  const pendingBuy = mkOrder({
    accountId: account.id, side: 'buy', shares: 99,
    symbol: 'MSFT', orderType: 'limit', limitPrice: 100,
  });
  const marginError = checkRisk({
    side: 'sell', intent: 'short', shares: 10, orderType: 'market',
    symbol: 'AAPL', currentPrice: 100, account, accountPositions: [],
    quotes: { AAPL: { price: 100 }, MSFT: { price: 100 } },
    pendingOrders: [pendingBuy],
  });
  assert.match(marginError ?? '', /already committed/);

  const ownShort = mkPosition({
    id: 'event-two-short', accountId: account.id, symbol: 'AAPL',
    positionType: 'short', shares: 2, avgCost: 100, collateralPerShare: 150,
  });
  const otherEventCover = mkOrder({
    accountId: 'event:week:one', symbol: 'AAPL',
    side: 'buy', intent: 'cover', shares: 2,
  });
  const isolatedResult = checkRisk({
    side: 'buy', intent: 'cover', shares: 2, orderType: 'market',
    symbol: 'AAPL', currentPrice: 80, account: { ...account, shortCollateral: 300 },
    accountPositions: [ownShort], quotes: { AAPL: { price: 80 } },
    pendingOrders: [otherEventCover],
  });
  assert.equal(isolatedResult, null, 'another event account must not reserve this account’s cover shares');
});

console.log('All tests passed ✓');
