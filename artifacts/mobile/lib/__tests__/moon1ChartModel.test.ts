import assert from "node:assert/strict";
import test from "node:test";
import {
  moon1NearestPointIndex,
  moon1PanWindow,
  moon1RangePreservingAnchor,
  moon1RangeWindow,
  moon1ZoomWindow,
} from "../moon1ChartModel.ts";

const points = Array.from({ length: 6 }, (_, index) => ({
  sessionDate: `2020-01-0${index + 1}`,
}));

test("MOON 1 display ranges preserve a valid selected timestamp", () => {
  const previous = { start: Date.parse("2020-01-01T00:00:00Z"), end: Date.parse("2020-01-06T00:00:00Z") };
  const selected = Date.parse("2020-01-04T00:00:00Z");
  const next = moon1RangePreservingAnchor(points, "3Y", selected, previous);
  assert.deepEqual(next, moon1RangeWindow(points, "3Y"));
  assert.equal(moon1NearestPointIndex(points, selected), 3);
});

test("MOON 1 pan and zoom are display-only bounded by its own saved chart domain", () => {
  const day = 86_400_000;
  const domain = { start: 0, end: 100 * day };
  const window = { start: 20 * day, end: 80 * day };
  assert.deepEqual(moon1PanWindow(window, -100, 100, domain), { start: 40 * day, end: 100 * day });
  const zoomed = moon1ZoomWindow(window, 0.5, 50 * day, domain);
  assert.equal(zoomed.end - zoomed.start, 30 * day);
  assert.equal(zoomed.start + zoomed.end, 100 * day);
  assert.deepEqual(moon1ZoomWindow(window, 2, 50 * day, domain), { start: 0, end: 100 * day });
});
