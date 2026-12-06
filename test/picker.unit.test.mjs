// The random student picker's rule: a bag, so nobody is picked twice until
// everyone present has been picked once (public/src/picker.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickNext, roundProgress } from "../public/src/picker.js";

// A "random" that walks a fixed list, so each draw is known.
const seq = (...xs) => { let i = 0; return () => xs[i++ % xs.length]; };

test("nobody present: no pick, nothing changes", () => {
  assert.deepEqual(pickNext([], [7]), { id: null, picked: [7], restarted: false });
});

test("draws only from students who haven't had a turn", () => {
  const r = pickNext([1, 2, 3], [1, 2], seq(0.99));
  assert.equal(r.id, 3);
  assert.deepEqual(r.picked, [1, 2, 3]);
  assert.equal(r.restarted, false);
});

test("a full round picks every present student exactly once", () => {
  const present = [11, 12, 13, 14, 15];
  let picked = [];
  const seen = [];
  for (let i = 0; i < present.length; i++) {
    const r = pickNext(present, picked, seq(0.5));
    seen.push(r.id);
    picked = r.picked;
    assert.equal(r.restarted, false);
  }
  assert.deepEqual([...seen].sort(), present);
});

test("after everyone, a new round starts and never repeats the last pick", () => {
  for (const x of [0, 0.3, 0.6, 0.999]) {
    const r = pickNext([1, 2, 3], [2, 3, 1], seq(x));
    assert.equal(r.restarted, true);
    assert.notEqual(r.id, 1);
    assert.deepEqual(r.picked, [r.id]);
  }
});

test("a class of one can be picked again and again", () => {
  const r = pickNext([5], [5], seq(0.4));
  assert.equal(r.id, 5);
  assert.equal(r.restarted, true);
});

test("someone out of the room can't be drawn; they rejoin when back", () => {
  const away = pickNext([1, 3], [], seq(0, 0.99));
  assert.ok([1, 3].includes(away.id));
  const back = pickNext([1, 2, 3], [1, 3], seq(0));
  assert.equal(back.id, 2);
});

test("a bad random value can't produce a missing student", () => {
  for (const bad of [NaN, 1, 5, -1]) {
    const r = pickNext([1, 2], [], () => bad);
    assert.ok([1, 2].includes(r.id), `random ${bad} gave ${r.id}`);
  }
});

test("duplicate ids in the present list don't weight the draw", () => {
  const r = pickNext([4, 4, 4, 9], [4], seq(0));
  assert.equal(r.id, 9);
});

test("progress counts only students present now", () => {
  assert.deepEqual(roundProgress([1, 2, 3, 4], [1, 9, 2, 2]), { done: 2, of: 4 });
  assert.deepEqual(roundProgress([], [1]), { done: 0, of: 0 });
});
