// The order of the My classes cards (owner's ruling, 15 Nov 2026: "Follow the teacher"; the developer:
// "default could be alphabetical"). Synthetic classes only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { orderClasses, moveClass } from "../public/src/class-order.js";

const c = (id, name, code = "") => ({ id, name, code });
const ids = (list) => list.map((x) => x.id);

test("no saved order: by name, numbers read as numbers", () => {
  const list = [c(3, "10A Chemistry"), c(1, "9A Mathematics"), c(2, "8C English")];
  assert.deepEqual(ids(orderClasses(list)), [2, 1, 3]);
  const codes = [c(5, "10/AraGC"), c(6, "9/Ma1")];
  assert.deepEqual(ids(orderClasses(codes)), [6, 5]);
});
test("no saved order: not case-sensitive; ties by code, then id", () => {
  assert.deepEqual(ids(orderClasses([c(1, "b class"), c(2, "A class"), c(3, "a CLASS")])), [2, 3, 1]);
  assert.deepEqual(ids(orderClasses([c(1, "9A Maths", "9A/Ma2"), c(2, "9A Maths", "9A/Ma1")])), [2, 1]);
  assert.deepEqual(ids(orderClasses([c(9, "9A Maths", "X"), c(4, "9A Maths", "X")])), [4, 9]);
});
test("a saved order comes first, in its order; the rest follow alphabetically", () => {
  const list = [c(1, "9A Mathematics"), c(2, "8C English"), c(3, "10A Chemistry"), c(4, "7B Art")];
  assert.deepEqual(ids(orderClasses(list, [3, 1])), [3, 1, 4, 2]);
});
test("unknown ids, repeats and anything not a whole number are ignored; inputs unchanged", () => {
  const list = [c(1, "9A Mathematics"), c(2, "8C English"), c(3, "10A Chemistry")];
  const saved = [99, 3, "1", 3, 1.5, null, 2, NaN, 1];
  const listCopy = JSON.parse(JSON.stringify(list)), savedCopy = saved.slice();
  assert.deepEqual(ids(orderClasses(list, saved)), [3, 2, 1]);
  assert.deepEqual(list, listCopy);
  assert.deepEqual(saved.map(String), savedCopy.map(String));
});
test("[], null and undefined all mean alphabetical", () => {
  const list = [c(1, "9A Mathematics"), c(2, "8C English")];
  for (const saved of [[], null, undefined]) assert.deepEqual(ids(orderClasses(list, saved)), [2, 1]);
});
test("moveClass moves one id; an index past either end is clamped; an unknown id changes nothing", () => {
  assert.deepEqual(moveClass([1, 2, 3, 4], 4, 1), [1, 4, 2, 3]);
  assert.deepEqual(moveClass([1, 2, 3, 4], 1, 3), [2, 3, 4, 1]);
  assert.deepEqual(moveClass([1, 2, 3, 4], 2, -5), [2, 1, 3, 4]);
  assert.deepEqual(moveClass([1, 2, 3, 4], 2, 99), [1, 3, 4, 2]);
  const before = [1, 2, 3];
  const same = moveClass(before, 7, 0);
  assert.deepEqual(same, [1, 2, 3]);
  assert.notEqual(same, before);
  assert.deepEqual(before, [1, 2, 3]);
});
