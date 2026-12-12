import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AfterburnerBacktest } from '@workspace/api-client-react';
import { AfterburnerSignalHistory } from '../../components/AfterburnerSignalHistory';

declare const __FULL_SAVED_SIGNALS__: typeof initialSignals;

const signalDates = [
  '2025-12-18',
  '2025-10-07',
  '2025-11-12',
  '2025-09-03',
  '2025-08-21',
  '2025-07-09',
  '2024-04-11',
  '2024-12-19',
];
const makeSignal = (confirmationSession: string, signalId: number) => ({
  signalId,
  type: signalId % 2 === 1 ? 'BUY' as const : 'SELL' as const,
  previousPosition: signalId % 2 === 1 ? 'VOO' as const : 'SPXL' as const,
  newPosition: signalId % 2 === 1 ? 'SPXL' as const : 'VOO' as const,
  firstQualifyingSession: confirmationSession,
  firstQualifyingClose: 500,
  firstQualifyingSma100: 490,
  confirmationSession,
  executionSession: confirmationSession,
  executionAt: `${confirmationSession}T14:30:00.000Z`,
  closePrice: 500,
  sma100: 490,
  source: 'reconstructed_audit' as const,
  createdAt: `${confirmationSession}T14:30:00.000Z`,
});
const initialSignals = signalDates.map((confirmationSession, index) => makeSignal(confirmationSession, index + 1));
const fullSavedSignals = [...__FULL_SAVED_SIGNALS__].sort(
  (left, right) => ((left.signalId * 37) % 89) - ((right.signalId * 37) % 89),
);
const colors = {
  background: '#111419',
  border: '#555e68',
  buyBg: '#001a12',
  buyColor: '#00e5a0',
  card: '#1b2026',
  foreground: '#ffffff',
  mutedForeground: '#a9adb2',
  primary: '#d6ad54',
  sellBg: '#2a0000',
  sellColor: '#ff3b3b',
};
const backtest: AfterburnerBacktest = {
  status: 'unavailable',
  startingCapital: 100_000,
  sourceLabel: 'Test historical opens',
  costLabel: 'Costs excluded',
  latestPriceSession: null,
  summary: null,
  trades: [],
  signalMarkers: [],
};
const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Signal history test root was not found.');

function Fixture() {
  const [signals, setSignals] = useState(initialSignals);

  return (
    <div style={{ width: '100%', color: '#fff', background: '#101419' }}>
      <button
        data-testid="refresh-add-2025-signal"
        onClick={() => setSignals((current) => [...current, makeSignal('2025-12-29', 9)])}
      >
        Add newest 2025 signal
      </button>
      <button
        data-testid="refresh-remove-2024-signals"
        onClick={() => setSignals((current) => current.filter((signal) => !signal.confirmationSession.startsWith('2024')))}
      >
        Remove 2024 signals
      </button>
      <button
        data-testid="add-older-history"
        onClick={() => setSignals((current) => [
          ...current,
          ...Array.from({ length: 36 }, (_, index) => makeSignal(
            `${2023 - Math.floor(index / 6)}-06-${String(index % 6 + 1).padStart(2, '0')}`,
            100 + index,
          )),
        ])}
      >
        Add older history
      </button>
      <button
        data-testid="load-full-saved-history"
        onClick={() => setSignals(fullSavedSignals)}
      >
        Load full saved history
      </button>
      <AfterburnerSignalHistory
        signals={signals}
        backtest={backtest}
        colors={colors}
        onSelectTrade={() => {}}
      />
    </div>
  );
}

createRoot(rootElement).render(<Fixture />);

const pause = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));
const click = (testID: string) => {
  const element = document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
  if (!element) throw new Error(`Could not find ${testID}.`);
  element.click();
};
const visibleSignalIds = () => Array.from(
  document.querySelectorAll<HTMLElement>('[data-testid^="afterburner1-trade-"]'),
)
  .map((element) => element.dataset.testid)
  .filter((value): value is string => /^afterburner1-trade-\d+$/.test(value ?? ''))

void (async () => {
  await pause();
  click('afterburner1-signal-history-toggle');
  await pause();

  click('afterburner1-history-year-2025');
  await pause();
  const year2025Preview = visibleSignalIds();
  const year2025ShowAllLabel = document.querySelector<HTMLElement>(
    '[data-testid="afterburner1-history-toggle"]',
  )?.textContent ?? null;

  click('afterburner1-history-toggle');
  await pause();
  const year2025All = visibleSignalIds();

  click('afterburner1-history-year-2024');
  await pause();
  const year2024 = visibleSignalIds();
  const year2024ShowAllExists = Boolean(
    document.querySelector('[data-testid="afterburner1-history-toggle"]'),
  );

  click('afterburner1-history-year-all');
  await pause();
  const allYearsPreview = visibleSignalIds();
  const allYearsShowAllLabel = document.querySelector<HTMLElement>(
    '[data-testid="afterburner1-history-toggle"]',
  )?.textContent ?? null;

  click('afterburner1-history-toggle');
  await pause();
  const allYearsExpanded = visibleSignalIds();

  click('afterburner1-history-toggle');
  await pause();
  const allYearsRecentFive = visibleSignalIds();

  click('afterburner1-history-year-2025');
  await pause();
  click('refresh-add-2025-signal');
  await pause();
  const refreshed2025ShowAllLabel = document.querySelector<HTMLElement>(
    '[data-testid="afterburner1-history-toggle"]',
  )?.textContent ?? null;
  click('afterburner1-history-toggle');
  await pause();
  const refreshed2025Signals = visibleSignalIds();
  click('afterburner1-history-year-2024');
  await pause();
  click('refresh-remove-2024-signals');
  await pause();
  const removedYearFallback = {
    visibleSignals: visibleSignalIds(),
    caption: document.querySelector<HTMLElement>(
      '[data-testid="afterburner1-signal-history-toggle"]',
    )?.textContent ?? null,
    removedYearChipExists: Boolean(document.querySelector('[data-testid="afterburner1-history-year-2024"]')),
    showAllLabel: document.querySelector<HTMLElement>(
      '[data-testid="afterburner1-history-toggle"]',
    )?.textContent ?? null,
  };
  click('afterburner1-history-year-all');
  await pause();
  click('afterburner1-history-toggle');
  await pause();
  const recoveredAllYears = visibleSignalIds();

  click('add-older-history');
  await pause();
  const yearFilterScroller = document.querySelector<HTMLElement>(
    '[data-testid="afterburner1-history-year-filters"]',
  );
  const allYearsChip = document.querySelector<HTMLElement>(
    '[data-testid="afterburner1-history-year-all"]',
  );
  const lastYearChip = document.querySelector<HTMLElement>(
    '[data-testid="afterburner1-history-year-2018"]',
  );
  if (!yearFilterScroller || !allYearsChip || !lastYearChip) {
    throw new Error('Expected the narrow-screen fixture to render its first and last year chips.');
  }
  const isChipSelected = (chip: HTMLElement) =>
    window.getComputedStyle(chip).backgroundColor === 'rgb(214, 173, 84)';
  const isChipFullyVisible = (chip: HTMLElement) => {
    const chipBounds = chip.getBoundingClientRect();
    const scrollerBounds = yearFilterScroller.getBoundingClientRect();
    return chipBounds.left >= scrollerBounds.left && chipBounds.right <= scrollerBounds.right;
  };
  const initialYearFilterMetrics = {
    viewportWidth: window.innerWidth,
    scrollClientWidth: yearFilterScroller.clientWidth,
    scrollWidth: yearFilterScroller.scrollWidth,
    allYearsVisible: isChipFullyVisible(allYearsChip),
    allYearsSelected: isChipSelected(allYearsChip),
  };
  click('afterburner1-history-year-all');
  await pause();
  const allYearsSelectedAfterPress = isChipSelected(allYearsChip);

  yearFilterScroller.scrollLeft = yearFilterScroller.scrollWidth;
  await pause();
  const lastYearVisibleBeforePress = isChipFullyVisible(lastYearChip);
  click('afterburner1-history-year-2018');
  await pause();
  const narrowYearPreview = visibleSignalIds();
  const narrowYearShowAllLabel = document.querySelector<HTMLElement>(
    '[data-testid="afterburner1-history-toggle"]',
  )?.textContent ?? null;
  const lastYearSelectedAfterPress = isChipSelected(lastYearChip);
  const signalCardsFitViewport = Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid^="afterburner1-trade-"]'),
  ).every((card) => card.scrollWidth <= card.clientWidth && card.getBoundingClientRect().right <= window.innerWidth);
  click('afterburner1-history-toggle');
  await pause();
  const narrowYearExpanded = visibleSignalIds();
  click('afterburner1-history-toggle');
  await pause();
  const narrowYearRecentFive = visibleSignalIds();
  const narrowHistory = {
    ...initialYearFilterMetrics,
    scrollsHorizontally: yearFilterScroller.scrollWidth > yearFilterScroller.clientWidth,
    allYearsSelectedAfterPress,
    lastYearVisibleBeforePress,
    lastYearSelectedAfterPress,
    narrowYearPreview,
    narrowYearShowAllLabel,
    narrowYearExpanded,
    narrowYearRecentFive,
    signalCardsFitViewport,
    pageFitsViewport: document.documentElement.scrollWidth <= window.innerWidth,
  };
  click('load-full-saved-history');
  await pause();
  click('afterburner1-history-year-all');
  await pause();
  const fullSavedHistoryPreview = visibleSignalIds();
  const fullSavedHistoryShowAllLabel = document.querySelector<HTMLElement>(
    '[data-testid="afterburner1-history-toggle"]',
  )?.textContent ?? null;
  click('afterburner1-history-toggle');
  await pause();
  const fullSavedHistoryExpanded = visibleSignalIds();
  const result = {
    year2025Preview,
    year2025ShowAllLabel,
    year2025All,
    year2024,
    year2024ShowAllExists,
    allYearsPreview,
    allYearsShowAllLabel,
    allYearsExpanded,
    allYearsRecentFive,
    refreshed2025ShowAllLabel,
    refreshed2025Signals,
    removedYearFallback,
    recoveredAllYears,
    narrowHistory,
    fullSavedHistoryPreview,
    fullSavedHistoryShowAllLabel,
    fullSavedHistoryExpanded,
  };
  const output = document.createElement('pre');
  output.id = 'signal-history-test-results';
  output.textContent = JSON.stringify(result);
  document.body.append(output);
})().catch((error) => {
  const output = document.createElement('pre');
  output.id = 'signal-history-test-error';
  output.textContent = String(error?.stack ?? error);
  document.body.append(output);
});
