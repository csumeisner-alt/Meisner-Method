import {
  advanceAfterburnerState,
  AFTERBURNER_SMA_PERIOD,
  initializeAfterburnerFromHistory,
  type AfterburnerPosition,
  type AfterburnerSignal,
  type AfterburnerStrategyState,
  type ValidatedAfterburnerHistory,
} from "./afterburnerV5.ts";

export interface AfterburnerReplayBaseline {
  position: AfterburnerPosition;
  firstQualifyingSession: string;
  confirmationSession: string;
}

export interface AfterburnerReplayResult {
  baseline: AfterburnerReplayBaseline | null;
  finalState: AfterburnerStrategyState | null;
  signals: AfterburnerSignal[];
}

/**
 * Replay the production V5 initialization and transition functions over the
 * full ordered history. The first confirmed regime is a silent baseline;
 * every later position transition is returned as a normal signal.
 */
export function replayAfterburnerV5History(
  history: ValidatedAfterburnerHistory,
): AfterburnerReplayResult {
  let baseline: AfterburnerReplayBaseline | null = null;
  let state: AfterburnerStrategyState | null = null;

  for (let index = AFTERBURNER_SMA_PERIOD; index < history.candles.length; index += 1) {
    const candles = history.candles.slice(0, index + 1);
    const prefix: ValidatedAfterburnerHistory = {
      ...history,
      latestCompletedSession: candles.at(-1)!.sessionDate,
      expectedSessions: history.expectedSessions.slice(0, index + 1),
      candles,
    };
    const initialized = initializeAfterburnerFromHistory(prefix);
    if (!initialized.initializedFromHistory || !initialized.state.currentPosition) continue;

    state = initialized.state;
    baseline = {
      position: initialized.state.currentPosition,
      firstQualifyingSession: candles.at(-2)!.sessionDate,
      confirmationSession: candles.at(-1)!.sessionDate,
    };
    break;
  }

  if (!state) {
    const finalInitialization = initializeAfterburnerFromHistory(history);
    return {
      baseline: null,
      finalState: finalInitialization.state,
      signals: [],
    };
  }

  const replayed = advanceAfterburnerState(history, state);
  return {
    baseline,
    finalState: replayed.state,
    signals: replayed.signals,
  };
}
