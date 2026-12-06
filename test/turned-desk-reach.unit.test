// The room keeps a margin for a turned desk at its edge, and only then
// (turnedDeskReach in desks.js; the seating view pads .seatgrid by it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { turnedDeskReach } from "../public/src/desks.js";

const fx = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..",
  "public/fixtures/sample-data.json"), "utf8"));

// The seating view's crop and track sizes, for a fixture class.
function cropOf(desks) {
  const r0 = Math.min(...desks.map((d) => d.r)), c0 = Math.min(...desks.map((d) => d.c));
  const r1 = Math.max(...desks.map((d) => d.r + d.h - 1)), c1 = Math.max(...desks.map((d) => d.c + d.w - 1));
  const box = { r0, c0, rows: r1 - r0 + 1, cols: c1 - c0 + 1 };
  const usedR = new Set(), usedC = new Set();
  for (const d of desks) {
    for (let i = 0; i < d.h; i++) usedR.add(d.r - r0 + i);
    for (let j = 0; j < d.w; j++) usedC.add(d.c - c0 + j);
  }
  const units = (n, used) => Array.from({ length: n }, (_, i) => (used.has(i) ? 1 : 0.4));
  return [box, units(box.rows, usedR), units(box.cols, usedC)];
}
const reachOf = (desks) => turnedDeskReach(desks, ...cropOf(desks));
const NONE = { top: 0, right: 0, bottom: 0, left: 0 };

test("no turned desk: no margin (9A Mathematics)", () => {
  assert.deepEqual(reachOf(fx.classes[881].layout.desks), NONE);
});

test("a double turned 45° in the back-right corner: about half a cell below, a sliver right (8C English)", () => {
  const reach = reachOf(fx.classes[745].layout.desks);
  assert.equal(reach.top, 0);
  assert.equal(reach.left, 0);
  // half the growth of a 2 x 1 footprint's bounding box at 45°: (3 * 0.7071 - 1) / 2 and (3 * 0.7071 - 2) / 2
  assert.ok(Math.abs(reach.bottom - 0.561) < 0.002, `bottom ${reach.bottom}`);
  assert.ok(Math.abs(reach.right - 0.061) < 0.002, `right ${reach.right}`);
});

test("the same desk straightened: no margin", () => {
  const desks = fx.classes[745].layout.desks.map((d) => ({ ...d, rot: 0 }));
  assert.deepEqual(reachOf(desks), NONE);
});

test("a single desk at 90° or 180° turns into its own cell: no margin", () => {
  for (const rot of [90, 180, 270]) {
    assert.deepEqual(reachOf([{ id: "a", r: 0, c: 0, w: 1, h: 1, rot }, { id: "b", r: 1, c: 1, w: 1, h: 1, rot: 0 }]), NONE);
  }
});

test("a turned desk away from the edge: no margin", () => {
  // a double at 45° in the middle of the room reaches 0.56 of a cell up and down and 0.06 sideways,
  // less than the full row or column beyond it on every side
  const desks = [
    { id: "a", r: 0, c: 0, w: 1, h: 1, rot: 0 },
    { id: "t", r: 1, c: 1, w: 2, h: 1, rot: 45 },
    { id: "b", r: 2, c: 3, w: 1, h: 1, rot: 0 },
  ];
  assert.deepEqual(reachOf(desks), NONE);
});

test("a double turned 90° at the front: half a cell above and below it", () => {
  const reach = reachOf([{ id: "a", r: 0, c: 0, w: 2, h: 1, rot: 90 }]);
  assert.deepEqual(reach, { top: 0.5, right: 0, bottom: 0.5, left: 0 });
});
