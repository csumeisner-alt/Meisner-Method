export type AfterburnerSignalHistoryEntry = {
  signalId: number;
  type: 'BUY' | 'SELL';
  previousPosition: 'VOO' | 'SPXL';
  newPosition: 'VOO' | 'SPXL';
  firstQualifyingSession: string;
  firstQualifyingClose: number;
  firstQualifyingSma100: number;
  confirmationSession: string;
  executionSession: string;
  executionAt: string;
  closePrice: number;
  sma100: number;
  source: 'reconstructed_audit' | 'live_worker';
  createdAt: string;
};
