export interface SignalMarkerPosition {
  x: number;
  y: number;
}

const MARKER_WIDTH = 18;
const MARKER_HEIGHT = 14;
const MARKER_GAP = 4;
const LANE_SPACING = MARKER_HEIGHT + MARKER_GAP;
const MIN_PLOT_HEIGHT = 186;

export function getSignalMarkerPlotHeight(markerXs: readonly number[]): number {
  const sorted = [...markerXs].sort((a, b) => a - b);
  let left = 0;
  let densestColumn = 0;
  for (let right = 0; right < sorted.length; right += 1) {
    while (sorted[right]! - sorted[left]! >= MARKER_WIDTH + MARKER_GAP) left += 1;
    densestColumn = Math.max(densestColumn, right - left + 1);
  }
  // Leave several spare lanes so arbitrary close-price y values cannot consume
  // adjacent grid slots before a dense cluster has been laid out.
  return Math.max(MIN_PLOT_HEIGHT, densestColumn * LANE_SPACING + MARKER_HEIGHT + 54);
}

export function spreadSignalMarkers<T extends SignalMarkerPosition>(
  markers: readonly T[],
  minY: number,
  maxY: number,
): Array<T & { displayY: number }> {
  const halfHeight = MARKER_HEIGHT / 2;
  const top = minY + halfHeight;
  const bottom = maxY - halfHeight;
  const laneYs = [top];
  for (let y = top + LANE_SPACING; y <= bottom; y += LANE_SPACING) {
    laneYs.push(y);
  }
  if (bottom - laneYs.at(-1)! > MARKER_GAP) laneYs.push(bottom);

  const placed: Array<T & { displayY: number }> = [];
  for (const marker of [...markers].sort((a, b) => a.x - b.x)) {
    const candidates = [...new Set([marker.y, ...laneYs])].sort(
      (a, b) => Math.abs(a - marker.y) - Math.abs(b - marker.y),
    );
    let bestY = marker.y;
    let fewestCollisions = Number.POSITIVE_INFINITY;

    for (const displayY of candidates) {
      const collisions = placed.filter((prior) => (
        Math.abs(prior.x - marker.x) < MARKER_WIDTH + MARKER_GAP
        && Math.abs(prior.displayY - displayY) < MARKER_HEIGHT + MARKER_GAP
      )).length;
      if (collisions < fewestCollisions) {
        bestY = displayY;
        fewestCollisions = collisions;
      }
      if (collisions === 0) break;
    }
    placed.push({ ...marker, displayY: bestY });
  }
  return placed;
}
