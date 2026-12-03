import assert from "node:assert/strict";
import test from "node:test";
import { getSignalMarkerPlotHeight, spreadSignalMarkers } from "../afterburnerChartLayout.ts";

test("nearby historical signal labels are separated without shifting their date positions", () => {
  const markers = Array.from({ length: 8 }, (_, index) => ({
    index,
    x: 120 + index * 2,
    y: 90 + (index % 2),
    type: index % 2 === 0 ? "BUY" : "SELL",
  }));
  const spread = spreadSignalMarkers(markers, 20, 180);

  assert.deepEqual(spread.map((marker) => marker.index), markers.map((marker) => marker.index));
  assert.deepEqual(spread.map((marker) => marker.x), markers.map((marker) => marker.x));
  assert.ok(spread.every((marker) => marker.displayY >= 27 && marker.displayY <= 173));
  for (let left = 0; left < spread.length; left += 1) {
    for (let right = left + 1; right < spread.length; right += 1) {
      const xOverlap = Math.abs(spread[left]!.x - spread[right]!.x) < 22;
      const yOverlap = Math.abs(spread[left]!.displayY - spread[right]!.displayY) < 18;
      assert.equal(xOverlap && yOverlap, false, "adjacent signal badges should not overlap");
    }
  }
});

test("widely spaced historical signals stay anchored to their actual chart coordinates", () => {
  const markers = [
    { x: 10, y: 35, confirmationSession: "2025-01-01" },
    { x: 100, y: 75, confirmationSession: "2025-02-01" },
  ];
  const spread = spreadSignalMarkers(markers, 20, 180);
  assert.deepEqual(spread.map((marker) => marker.displayY), [35, 75]);
  assert.deepEqual(spread.map((marker) => marker.confirmationSession), [
    "2025-01-01",
    "2025-02-01",
  ]);
});

test("dense signal periods expand the chart lanes enough to keep each marker readable", () => {
  const x = Array.from({ length: 18 }, (_, index) => 200 + index);
  const plotHeight = getSignalMarkerPlotHeight(x);
  const markers = x.map((value, index) => ({ x: value, y: 100, index }));
  const spread = spreadSignalMarkers(markers, 20, plotHeight + 16);

  assert.ok(plotHeight > 186);
  assert.equal(spread.length, x.length);
  for (let left = 0; left < spread.length; left += 1) {
    for (let right = left + 1; right < spread.length; right += 1) {
      const xOverlap = Math.abs(spread[left]!.x - spread[right]!.x) < 22;
      const yOverlap = Math.abs(spread[left]!.displayY - spread[right]!.displayY) < 18;
      assert.equal(xOverlap && yOverlap, false, "dense nearby signals should use separate vertical lanes");
    }
  }
});
