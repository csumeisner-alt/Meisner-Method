import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AfterburnerSignalHistory } from '../../components/AfterburnerSignalHistory';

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
const formatSessionDate = (value: string | null) => value ?? 'Unavailable';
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
      <AfterburnerSignalHistory
        signals={signals}
        colors={colors}
        formatSessionDate={formatSessionDate}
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
  document.querySelectorAll<HTMLElement>('[data-testid^="afterburner1-signal-"]'),
)
  .map((element) => element.dataset.testid)
  .filter((value): value is string => /^afterburner1-signal-\d+$/.test(value ?? ''))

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
