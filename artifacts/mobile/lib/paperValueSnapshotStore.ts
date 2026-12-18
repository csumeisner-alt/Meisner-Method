import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  parseAccountValueSnapshots,
  type PaperAccountValueSnapshot,
} from './paperMath.ts';

export const PAPER_VALUE_SNAPSHOT_KEY = '@stocksense/paper_equity_snapshots_v1';
export const EVENT_ACCOUNT_VALUE_SNAPSHOT_INTERVAL_MS = 15 * 60_000;
export const PAPER_ACCOUNT_VALUE_SNAPSHOT_INTERVAL_MS = 60 * 60_000;

let snapshotWriteQueue: Promise<void> = Promise.resolve();

/**
 * Serialize snapshot read-modify-write updates across Paper Trading and
 * Event Arena so one screen cannot overwrite samples saved by the other.
 */
export function updatePaperAccountValueSnapshots(
  update: (current: PaperAccountValueSnapshot[]) => PaperAccountValueSnapshot[],
): Promise<PaperAccountValueSnapshot[]> {
  let result: PaperAccountValueSnapshot[] = [];
  const write = snapshotWriteQueue.catch(() => {}).then(async () => {
    const raw = await AsyncStorage.getItem(PAPER_VALUE_SNAPSHOT_KEY);
    let current: PaperAccountValueSnapshot[] = [];
    if (raw) {
      try {
        current = parseAccountValueSnapshots(JSON.parse(raw));
      } catch {
        current = [];
      }
    }
    const next = update(current);
    if (next !== current) {
      await AsyncStorage.setItem(PAPER_VALUE_SNAPSHOT_KEY, JSON.stringify(next));
    }
    result = next;
  });
  snapshotWriteQueue = write.then(() => {}, () => {});
  return write.then(() => result);
}
