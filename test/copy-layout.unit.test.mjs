// "Copy this layout to your other classes" (owner's ruling, 16 Nov 2026: V2, R1 to R5, D1 to D9).
// The pure rules: which classes are offered, what a copy does to each, the default ticks, every
// sentence, and exactly what is written. Synthetic classes only.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  groupTargets, copyEffect, defaultTicks, canTickSeating, rowText, rowTone, subText, summaryText,
  goText, offerText, leadText, whyText, moreText, noteText, headingText, planWrites, resultText, liveSeating,
  seatingBlockedText, othersControl,
} from "../public/src/copy-layout.js";
import { layoutSig } from "../public/src/desks.js";

const ME = 204;
const desk = (id, r, c, w = 1, h = 1, rot = 0) => ({ id, r, c, rot, w, h });
// The source: three doubles and a single = 7 seats.
const SRC_LAYOUT = { gridRows: 8, gridCols: 10, boardEdge: "top",
  desks: [desk("a", 0, 0, 2), desk("b", 0, 3, 2), desk("c", 2, 0, 2), desk("s", 2, 4)] };
const set = (id, name, roomId = 142, teacherIds = [ME]) => ({ id, code: name.split(" ")[0], name, roomId, teacherIds });
const ROSTER = [1, 2, 3, 4, 5, 6];
const source = (over = {}) => ({
  set: set(881, "9A Mathematics"), roomName: "Room 204", layout: SRC_LAYOUT,
  seating: { "a#0": 1, "a#1": 2, "b#0": 3, "c#1": 4, "s#0": 5 },   // student 6 unseated in the source
  rosterIds: ROSTER, ...over,
});
const cand = (id, name, doc, over = {}) => ({
  set: set(id, name, over.roomId === undefined ? 142 : over.roomId, over.teacherIds ?? [ME]),
  roomName: over.roomName ?? (over.roomId === null ? null : "Room 204"),
  doc, rosterIds: over.rosterIds ?? [7, 8, 9], stamp: over.stamp ?? `stamp-${id}`,
  staffNames: { 204: "R. Haddad", 300: "S. Khoury", 301: "L. Nasser" },
});
const doc = (layout, seating = {}) => ({ layout, seating });
const moved = { ...SRC_LAYOUT, desks: SRC_LAYOUT.desks.map((d) => ({ ...d, r: d.r + 1 })) };
const effectOf = (c, s = source()) => copyEffect(s, c, ME);

// ---- kinds -------------------------------------------------------------------

test("kind none: no doc, or a doc with layout null", () => {
  assert.equal(effectOf(cand(1, "7B Mathematics", null)).kind, "none");
  const e = effectOf(cand(2, "7C Mathematics", doc(null, { "a#0": 7 })));
  assert.equal(e.kind, "none");
  assert.equal(e.seated, 0);
  assert.equal(e.lose, 0);
});
test("kind same: identical desks, grid and board", () => {
  const e = effectOf(cand(3, "9C Mathematics", doc(structuredClone(SRC_LAYOUT), { "a#0": 7 })));
  assert.equal(e.kind, "same");
  assert.equal(e.lose, 0);
  // the board side alone makes it different
  assert.notEqual(effectOf(cand(4, "9D Mathematics", doc({ ...SRC_LAYOUT, boardEdge: "left" }))).kind, "same");
  assert.notEqual(effectOf(cand(5, "9E Mathematics", doc({ ...SRC_LAYOUT, gridRows: 9 }))).kind, "same");
});
test("kind keeps: a desk kept but moved keeps its students", () => {
  const e = effectOf(cand(6, "8A Mathematics", doc(moved, { "a#0": 7, "a#1": 8, "s#0": 9 })));
  assert.equal(e.kind, "keeps");
  assert.equal(e.seated, 3);
  assert.equal(e.lose, 0);
  assert.equal(e.sameDeskIds, true);
});
test("kind some: a desk removed in the source loses only its students", () => {
  const target = { ...SRC_LAYOUT, desks: [...SRC_LAYOUT.desks, desk("x", 5, 5, 2)] };
  const e = effectOf(cand(7, "10B Mathematics", doc(target, { "a#0": 7, "x#0": 8, "x#1": 9 })));
  assert.equal(e.kind, "some");
  assert.deepEqual([e.seated, e.lose], [3, 2]);
});
test("kind own: a separately drawn layout in the same places loses every seat", () => {
  const drawn = { ...SRC_LAYOUT, desks: SRC_LAYOUT.desks.map((d, i) => ({ ...d, id: `n${i}` })) };
  const e = effectOf(cand(8, "11A Mathematics", doc(drawn, { "n0#0": 7, "n1#1": 8, "n3#0": 9 })));
  assert.equal(e.kind, "own");
  assert.deepEqual([e.seated, e.lose], [3, 3]);
});
test("seated counts only seats on desks that exist, as the cards do", () => {
  const e = effectOf(cand(9, "8B Mathematics", doc(moved, { "a#0": 7, "gone#0": 8 })));
  assert.equal(e.seated, 1);
  assert.equal(e.lose, 0);
  assert.equal(e.kind, "keeps");
});
test("liveSeating keeps only seats that exist in a layout, and never a null student", () => {
  assert.deepEqual(liveSeating({ "a#0": 1, "a#2": 2, "zz#0": 3, "s#0": null }, SRC_LAYOUT), { "a#0": 1 });
  assert.deepEqual(liveSeating({ "a#0": 1 }, null), {});
});

// ---- groups (D3, R2, R3) -------------------------------------------------------

test("groups: same room first, sorted with numbers read as numbers; the rest behind show", () => {
  const list = [
    cand(10, "10B Mathematics", null), cand(11, "7B Mathematics", null),
    cand(12, "12B Mathematics", null, { roomId: 150, roomName: "Room 108" }),
    cand(13, "9A Tutor Group", null, { roomId: null }),
    cand(14, "9C Mathematics", null),
  ];
  const g = groupTargets(source(), list);
  assert.deepEqual(g.group.map((c) => c.set.name), ["7B Mathematics", "9C Mathematics", "10B Mathematics"]);
  assert.deepEqual(g.others.map((c) => c.set.name), ["9A Tutor Group", "12B Mathematics"]);
  assert.deepEqual(g.groupLabel, { heading: "In Room 204", phrase: "in Room 204", room: "Room 204" });
});
test("groups: a source with no room groups the teacher's other no-room classes; one with a room goes to others", () => {
  const s = source({ set: set(881, "2B English", null), roomName: null });
  const list = [
    cand(20, "2B Mathematics", null, { roomId: null }), cand(21, "2B Science", null, { roomId: null }),
    cand(22, "Year 2 Booster Group", null, { roomId: 142 }),
  ];
  const g = groupTargets(s, list);
  assert.deepEqual(g.group.map((c) => c.set.id), [20, 21]);
  assert.deepEqual(g.others.map((c) => c.set.id), [22]);
  assert.deepEqual(g.groupLabel, { heading: "No room recorded", phrase: "with no room recorded", room: null });
});
test("groups: the source itself is never a target", () => {
  const g = groupTargets(source(), [cand(881, "9A Mathematics", null), cand(30, "7A Mathematics", null)]);
  assert.deepEqual([...g.group, ...g.others].map((c) => c.set.id), [30]);
});

// ---- shared classes (R4) and default ticks (R1, Review Focus 6) ------------------------------

test("shared: names the colleague, and who last changed its layout", () => {
  const c = cand(40, "9D Mathematics", doc({ ...moved, lastEditedBy: 300 }, { "a#0": 7 }), { teacherIds: [300, ME] });
  const e = effectOf(c);
  assert.equal(e.shared, true);
  assert.deepEqual(e.sharedWith, ["S. Khoury"]);
  assert.equal(e.lastChangedBy, "S. Khoury");
  assert.equal(rowText(e, { sourceName: "9A Mathematics" }),
    "Shared with S. Khoury, who last changed its layout. Its 1 seated student keeps their desk.");
  assert.equal(rowTone(e, {}), "ask");
  const mine = effectOf(cand(41, "9F Mathematics", doc({ ...moved, lastEditedBy: ME }), { teacherIds: [ME, 300, 301] }));
  assert.equal(rowText(mine, { sourceName: "x" }), "Shared with S. Khoury and L. Nasser. Same desks, in new places. Nobody is seated there yet.");
});
test("default ticks: only where nobody loses a desk, not shared, not already the same", () => {
  const effects = [
    effectOf(cand(1, "a", null)),                                                     // none
    effectOf(cand(2, "b", doc(moved, { "a#0": 7 }))),                                  // keeps
    effectOf(cand(3, "c", doc(structuredClone(SRC_LAYOUT)))),                         // same
    effectOf(cand(4, "d", doc({ ...SRC_LAYOUT, desks: [desk("q", 0, 0)] }, { "q#0": 7 }))),  // own
    effectOf(cand(5, "e", doc(moved), { teacherIds: [ME, 300] })),                     // shared
    effectOf(cand(6, "f", doc({ ...SRC_LAYOUT, desks: [desk("q", 0, 0)] }))),           // keeps: own layout, nobody seated
  ];
  assert.deepEqual(defaultTicks(effects), [true, true, false, false, false, false]);
});
// the owner, 16 Nov 2026 (b): "someone drew that layout" — a class with its own layout starts unticked
// even when nobody is seated there; no layout yet, or the same desks with everyone keeping theirs, ticked.
test("(b) own layout, nobody seated: unticked, and its row says so", () => {
  const own = effectOf(cand(6, "f", doc({ ...SRC_LAYOUT, desks: [desk("q", 0, 0)] })));
  assert.deepEqual(defaultTicks([own]), [false]);
  assert.equal(rowText(own, { sourceName: "x" }), "Has its own layout. Nobody is seated there.");
  // its own desks plus all of the source's: everyone keeps a desk, but someone drew it — unticked
  const extra = effectOf(cand(7, "g", doc({ ...SRC_LAYOUT, desks: [...SRC_LAYOUT.desks, desk("x", 6, 6)] }, { "a#0": 7 })));
  assert.equal(extra.kind, "keeps");
  assert.deepEqual(defaultTicks([extra]), [false]);
  // the same desks moved, nobody seated: ticked
  assert.deepEqual(defaultTicks([effectOf(cand(8, "h", doc(moved)))]), [true]);
});
test("(b) a saved blank grid (no desks: a no-room class adopts one on first open) counts as no layout yet", () => {
  const blank = effectOf(cand(9, "i", doc({ gridRows: 15, gridCols: 15, boardEdge: "top", desks: [] })));
  assert.equal(blank.kind, "none");
  assert.deepEqual(defaultTicks([blank]), [true]);
  assert.equal(rowText(blank, { sourceName: "x" }), "No layout yet. Gets these desks.");
});

// ---- (a) unsaved seating on the open class ---------------------------------------------------

test("(a) unsaved seating: no second tick anywhere, and none written", () => {
  const same = effectOf(cand(2, "b", doc(structuredClone(SRC_LAYOUT)), { rosterIds: ROSTER }));
  const none = effectOf(cand(1, "a", null, { rosterIds: ROSTER }));
  assert.equal(canTickSeating(same, false, { seatingUnsaved: true }), false);
  assert.equal(canTickSeating(none, true, { seatingUnsaved: true }), false);
  assert.equal(canTickSeating(none, true, { seatingUnsaved: false }), true);
  const c = cand(1, "a", null, { rosterIds: ROSTER });
  const [w] = planWrites(source(), [{ candidate: c, desks: true, seating: true }], { seatingUnsaved: true });
  assert.equal(w.withSeating, false);
  assert.deepEqual(w.seating, {});
  assert.deepEqual(planWrites(source(), [{ candidate: cand(2, "b", doc(structuredClone(SRC_LAYOUT)), { rosterIds: ROSTER }), desks: false, seating: true }],
    { seatingUnsaved: true }), []);
  assert.equal(seatingBlockedText("2B English"),
    "Save your seating first: 2B English has seat changes that are not saved, and only saved seating can be copied.");
});

// ---- (d) the classes behind Show stay open while one of them is ticked -----------------------

test("(d) the show control: Show, Hide, and no hiding while a class there is ticked", () => {
  const r = (inGroup, desks, seating = false) => ({ inGroup, desks, seating });
  assert.deepEqual(othersControl(false, [r(true, true), r(false, false)]), { open: false, label: "Show", locked: false });
  assert.deepEqual(othersControl(true, [r(true, true), r(false, false)]), { open: true, label: "Hide", locked: false });
  assert.deepEqual(othersControl(true, [r(false, true)]), { open: true, label: "Untick to hide", locked: true });
  assert.deepEqual(othersControl(true, [r(false, false, true)]), { open: true, label: "Untick to hide", locked: true });
  // a ticked class there is never hidden, whatever was asked
  assert.deepEqual(othersControl(false, [r(false, true)]), { open: true, label: "Untick to hide", locked: true });
});

// ---- the second tick (R5, D5) ---------------------------------------------------------------

test("same students: the same non-empty set of ids, in any order; never two empty rosters", () => {
  assert.equal(effectOf(cand(1, "a", null, { rosterIds: [6, 5, 4, 3, 2, 1] })).sameStudents, true);
  assert.equal(effectOf(cand(2, "b", null, { rosterIds: [1, 2, 3, 4, 5] })).sameStudents, false);
  assert.equal(effectOf(cand(3, "c", null, { rosterIds: [1, 2, 3, 4, 5, 6, 7] })).sameStudents, false);
  assert.equal(copyEffect(source({ rosterIds: [] }), cand(4, "d", null, { rosterIds: [] }), ME).sameStudents, false);
});
test("second tick: usable once ticked, or on its own where the class already has this layout", () => {
  const none = effectOf(cand(1, "a", null, { rosterIds: ROSTER }));
  const same = effectOf(cand(2, "b", doc(structuredClone(SRC_LAYOUT)), { rosterIds: ROSTER }));
  const other = effectOf(cand(3, "c", null));
  assert.equal(canTickSeating(none, false), false);
  assert.equal(canTickSeating(none, true), true);
  assert.equal(canTickSeating(same, false), true);
  assert.equal(canTickSeating(other, true), false);
});
test("second tick alone on a 'same' class: seating only, its layout kept as stored", () => {
  const c = cand(2, "2B Reading", doc(structuredClone(SRC_LAYOUT), { "b#1": 6 }), { rosterIds: ROSTER });
  const [w] = planWrites(source(), [{ candidate: c, desks: false, seating: true }]);
  assert.equal(w.keepLayout, true);
  assert.equal(w.layout, null);
  assert.deepEqual(w.seating, { "a#0": 1, "a#1": 2, "b#0": 3, "c#1": 4, "s#0": 5 });
  assert.equal(w.unseated, 1);                       // student 6 was seated here, and is not in the source
  assert.equal(w.stamp, "stamp-2");
});
test("both ticks on an 'own' class: nobody unseated; the row and the write agree", () => {
  const own = { ...SRC_LAYOUT, desks: [desk("q", 0, 0, 2), desk("r", 3, 3, 2)] };
  const c = cand(5, "2B PSHE", doc(own, { "q#0": 1, "q#1": 2, "r#0": 3 }), { rosterIds: ROSTER });
  const e = effectOf(c);
  assert.equal(e.kind, "own");
  assert.equal(e.loseWithSeating, 0);
  assert.equal(rowText(e, { withSeating: true, sourceName: "2B English" }),
    "Its desks and who sits where are both replaced by 2B English's. Nobody becomes unseated.");
  assert.equal(rowTone(e, { withSeating: true }), "ask");
  const [w] = planWrites(source(), [{ candidate: c, desks: true, seating: true }]);
  assert.equal(w.unseated, 0);
  assert.deepEqual(w.seating, liveSeating(source().seating, SRC_LAYOUT));
});
test("second tick alone on a 'same' class where a student would become unseated: the row says so", () => {
  const e = effectOf(cand(2, "2B Reading", doc(structuredClone(SRC_LAYOUT), { "b#1": 6 }), { rosterIds: ROSTER }));
  assert.equal(rowText(e, { withSeating: true, sourceName: "2B English" }),
    "Already has this layout. Who sits where is replaced by 2B English's: 1 student seated here now is not seated in 2B English, and becomes unseated.");
  assert.equal(rowTone(e, { withSeating: true }), "loss");
  assert.equal(rowText(e, { withSeating: false, sourceName: "2B English" }), "Already has this layout.");
  assert.equal(summaryText([{ effect: e, desks: false, seating: true }]),
    "1 student in 2B Reading loses a desk and becomes unseated. Who sits where goes to 1 class; in 2B Reading it replaces the seating there.");
});
test("a student unseated in the source stays unseated in the target", () => {
  const c = cand(6, "2B Science", null, { rosterIds: ROSTER });
  const [w] = planWrites(source(), [{ candidate: c, desks: true, seating: true }]);
  assert.equal(Object.values(w.seating).includes(6), false);
  assert.equal(Object.keys(w.seating).length, 5);
});
test("both ticks where a student seated here is unseated in the source: the row says how many", () => {
  const c = cand(7, "2B Art", doc(moved, { "a#0": 1, "b#1": 6 }), { rosterIds: ROSTER });
  const e = effectOf(c);
  assert.equal(e.loseWithSeating, 1);
  assert.equal(rowText(e, { withSeating: true, sourceName: "2B English" }),
    "Its desks and who sits where are both replaced by 2B English's. 1 student seated here now is not seated in 2B English, and becomes unseated.");
  assert.equal(rowTone(e, { withSeating: true }), "loss");
  const [w] = planWrites(source(), [{ candidate: c, desks: true, seating: true }]);
  assert.equal(w.unseated, e.loseWithSeating);
});
test("the second tick is ignored where the rosters differ or the class is not ticked", () => {
  const c = cand(8, "x", doc(moved, { "a#0": 7 }));
  const [w] = planWrites(source(), [{ candidate: c, desks: true, seating: true }]);
  assert.deepEqual(w.seating, { "a#0": 7 });
  const none = planWrites(source(), [{ candidate: cand(9, "y", null, { rosterIds: ROSTER }), desks: false, seating: true }]);
  assert.deepEqual(none, []);
});

// ---- what is written (D1, D2, Review Focus 4) --------------------------------------------------

test("planWrites: the source's desks, grid and board, copiedFrom; the seating minus seats that are gone", () => {
  const target = { ...SRC_LAYOUT, desks: [...SRC_LAYOUT.desks, desk("x", 5, 5, 2)], lastEditedBy: 300 };
  const c = cand(7, "10B Mathematics", doc(target, { "a#0": 7, "x#0": 8, "x#1": 9, "gone#0": 10 }));
  const [w] = planWrites(source({ layout: { ...SRC_LAYOUT, lastEditedBy: ME, lastEditedAt: "2026-11-16T09:00:00.000Z", copiedFrom: "old" } }),
    [{ candidate: c, desks: true, seating: false }]);
  assert.deepEqual(w.layout, { gridRows: 8, gridCols: 10, boardEdge: "top", desks: SRC_LAYOUT.desks, copiedFrom: "9A Mathematics" });
  assert.deepEqual(w.seating, { "a#0": 7 });
  assert.equal(w.unseated, effectOf(c).lose);
  assert.equal(w.keepLayout, false);
  assert.equal(w.setId, 7);
  w.layout.desks[0].r = 99;                            // a copy, never the source's own objects
  assert.equal(SRC_LAYOUT.desks[0].r, 0);
});
test("planWrites: an orphan seat in the target is not brought back by a desk of the same id", () => {
  const target = { ...SRC_LAYOUT, desks: SRC_LAYOUT.desks.filter((d) => d.id !== "s") };
  const c = cand(8, "x", doc(target, { "a#0": 7, "s#0": 8 }));     // s#0 points at a desk the target does not have
  const [w] = planWrites(source(), [{ candidate: c, desks: true, seating: false }]);
  assert.deepEqual(w.seating, { "a#0": 7 });
  assert.equal(w.unseated, 0);
});
test("planWrites: unticked classes write nothing", () => {
  assert.deepEqual(planWrites(source(), [{ candidate: cand(1, "a", null), desks: false, seating: false }]), []);
});

// ---- the words ----------------------------------------------------------------------------

test("row sentences, as on the approved screens", () => {
  const s = { sourceName: "9A Mathematics" };
  assert.equal(rowText(effectOf(cand(1, "a", null)), s), "No layout yet. Gets these desks.");
  assert.equal(rowText(effectOf(cand(2, "b", doc(structuredClone(SRC_LAYOUT)))), s), "Already has this layout.");
  const seated26 = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`${"abcs"[i]}#0`, i + 7]));
  assert.equal(rowText(effectOf(cand(3, "c", doc(moved, seated26))), s), "Same desks, in new places. All 4 seated students keep their desks.");
  const target = { ...SRC_LAYOUT, desks: [...SRC_LAYOUT.desks, desk("x", 5, 5, 2)] };
  assert.equal(rowText(effectOf(cand(4, "d", doc(target, { "a#0": 7, "a#1": 8, "x#0": 9, "x#1": 10 }))), s),
    "2 of 4 seated students keep their desks. 2 lose a desk and become unseated.");
  assert.equal(rowText(effectOf(cand(5, "e", doc(target, { "a#0": 7, "a#1": 8, "x#0": 9 }))), s),
    "2 of 3 seated students keep their desks. 1 loses a desk and becomes unseated.");
  assert.equal(rowText(effectOf(cand(6, "f", doc(target, { "a#0": 7, "x#0": 9 }))), s),
    "1 of 2 seated students keeps their desk. 1 loses a desk and becomes unseated.");
  const drawn = { ...SRC_LAYOUT, desks: [desk("q", 0, 0, 2)] };
  assert.equal(rowText(effectOf(cand(7, "g", doc(drawn, { "q#0": 7, "q#1": 8 }))), s),
    "Has its own layout. All 2 seated students lose their desks and become unseated.");
  assert.equal(rowText(effectOf(cand(8, "h", doc(drawn, { "q#0": 7 }))), s),
    "Has its own layout. Its 1 seated student loses their desk and becomes unseated.");
  assert.equal(rowText(effectOf(cand(9, "i", doc(drawn))), s), "Has its own layout. Nobody is seated there.");
  assert.equal(rowTone(effectOf(cand(7, "g", doc(drawn, { "q#0": 7 }))), {}), "loss");
});
test("the second tick's label says whose seating it replaces", () => {
  assert.equal(subText(effectOf(cand(1, "a", null, { rosterIds: ROSTER }))), "Also copy who sits where");
  assert.equal(subText(effectOf(cand(2, "b", doc(moved, { "a#0": 1 }), { rosterIds: ROSTER }))),
    "Also copy who sits where · replaces where its 1 student sits now");
  assert.equal(subText(effectOf(cand(3, "c", doc(moved, { "a#0": 1, "a#1": 2 }), { rosterIds: ROSTER }))),
    "Also copy who sits where · replaces where its 2 students sit now");
});
test("summary and button: nothing ticked, nobody loses, losses, who sits where", () => {
  const none = effectOf(cand(1, "7B Mathematics", null));
  const drawn = { ...SRC_LAYOUT, desks: [desk("q", 0, 0, 2)] };
  const own = effectOf(cand(2, "11A Mathematics", doc(drawn, { "q#0": 7, "q#1": 8 })));
  const own1 = effectOf(cand(3, "11B Mathematics", doc(drawn, { "q#0": 7 })));
  assert.equal(summaryText([{ effect: none, desks: false, seating: false }]), "Tick the classes to copy to.");
  assert.equal(goText([{ effect: none, desks: false, seating: false }]), "Copy");
  assert.equal(summaryText([{ effect: none, desks: true, seating: false }]), "Nobody loses a desk.");
  assert.equal(goText([{ effect: none, desks: true, seating: false }]), "Copy to 1 class");
  assert.equal(summaryText([{ effect: own, desks: true, seating: false }]), "2 students in 11A Mathematics lose a desk and become unseated.");
  assert.equal(summaryText([{ effect: own1, desks: true, seating: false }]), "1 student in 11B Mathematics loses a desk and becomes unseated.");
  assert.equal(summaryText([{ effect: own, desks: true, seating: false }, { effect: own1, desks: true, seating: false }, { effect: none, desks: true, seating: false }]),
    "3 students in 2 classes lose a desk and become unseated.");
  assert.equal(goText([{ effect: own, desks: true, seating: false }, { effect: none, desks: true, seating: false }]), "Copy to 2 classes");
});
test("summary with who sits where, as on the approved screen", () => {
  const e = (id, name, d, seated = {}) => effectOf(cand(id, name, d === null ? null : doc(d, seated), { rosterIds: ROSTER }));
  const own = { ...SRC_LAYOUT, desks: [desk("q", 0, 0, 2)] };
  const rows = [
    { effect: e(1, "2B Mathematics", null), desks: true, seating: true },
    { effect: e(2, "2B Science", null), desks: true, seating: true },
    { effect: e(3, "2B Connected Learning", moved, { "a#0": 1 }), desks: true, seating: true },
    { effect: e(4, "2B Reading", structuredClone(SRC_LAYOUT)), desks: false, seating: true },
    { effect: e(5, "2B Handwriting", null), desks: true, seating: false },
    { effect: e(6, "2B PSHE", own, { "q#0": 1 }), desks: true, seating: true },
    { effect: e(7, "Year 2 Booster Group", null), desks: true, seating: false },
  ];
  assert.equal(summaryText(rows),
    "Nobody loses a desk. Who sits where goes to 5 classes; in 2B Connected Learning and 2B PSHE it replaces the seating there.");
  assert.equal(goText(rows), "Copy to 7 classes");
});
test("offer, lead, heading, why, show and note sentences", () => {
  assert.equal(offerText("in Room 204", 5, 4), "You teach 5 other classes in Room 204. 4 of them don't have this layout.");
  assert.equal(offerText("with no room recorded", 7, 6), "You teach 7 other classes with no room recorded. 6 of them don't have this layout.");
  assert.equal(offerText("in Room 204", 1, 1), "You teach 1 other class in Room 204. It doesn't have this layout.");
  assert.equal(offerText("in Room 204", 3, 3), "You teach 3 other classes in Room 204. None of them has this layout.");
  assert.equal(offerText("in Room 204", 3, 1), "You teach 3 other classes in Room 204. 1 of them doesn't have this layout.");
  assert.equal(offerText("in Room 204", 3, 0), null);
  assert.equal(offerText("in Room 204", 0, 0), null);
  const room = { heading: "In Room 204", phrase: "in Room 204", room: "Room 204" };
  const noRoom = { heading: "No room recorded", phrase: "with no room recorded", room: null };
  assert.equal(leadText("9A Mathematics", room, 5),
    "These are your other classes timetabled in Room 204. Ticked classes get the desks of 9A Mathematics as saved.");
  assert.equal(leadText("2B English", noRoom, 7),
    "2B English has no room recorded, so these are your other classes with no room recorded. Ticked classes get the desks of 2B English as saved.");
  assert.equal(leadText("9A Mathematics", room, 0),
    "You teach no other class in Room 204. Your other classes are listed below, none of them ticked.");
  assert.equal(headingText(room, 5), "In Room 204 · 5 classes");
  assert.equal(headingText(noRoom, 1), "No room recorded · 1 class");
  assert.equal(whyText("2B English", 6), "marks the 6 classes whose class list is exactly the same as 2B English's. Only those can also copy who sits where.");
  assert.equal(whyText("2B English", 1), "marks the 1 class whose class list is exactly the same as 2B English's. Only that one can also copy who sits where.");
  const other = (roomId) => cand(1, "x", null, { roomId, roomName: roomId ? "Room 108" : null });
  assert.equal(moreText(true, [other(150), other(null)]), "Your 2 classes in other rooms or with no room recorded");
  assert.equal(moreText(true, [other(150), other(151)]), "Your 2 classes in other rooms");
  assert.equal(moreText(true, [other(null)]), "Your 1 class with no room recorded");
  assert.equal(moreText(false, [other(150)]), "Your 1 class that has a room");
  assert.equal(moreText(false, [other(150), other(150)]), "Your 2 classes that have a room");
  assert.equal(noteText(false), "Desks, the grid size and the board side are copied. Who sits where is not.");
  assert.equal(noteText(true), "Desks, the grid size and the board side are copied. Who sits where is copied only where you tick it.");
});
test("result strip: names up to three, then a count; losses; who sits where; skipped and why", () => {
  const o = (name, over = {}) => ({ name, desks: true, seating: false, unseated: 0, ...over });
  assert.deepEqual(resultText([o("7B Mathematics"), o("8A Mathematics")]),
    { text: "Copied to 7B Mathematics and 8A Mathematics. Nobody lost a desk.", tone: "ok" });
  assert.deepEqual(resultText(["a", "b", "c", "d", "e", "f"].map((n, i) => o(n, { seating: i < 5 }))),
    { text: "Copied the desks to 6 classes, and who sits where to 5. Nobody lost a desk.", tone: "ok" });
  assert.equal(resultText([o("A", { unseated: 2 }), o("B", { unseated: 1 }), o("C"), o("D")]).text,
    "Copied to 4 classes. 3 students lost a desk and are now unseated.");
  assert.equal(resultText([o("A", { unseated: 1 })]).text, "Copied to A. 1 student lost a desk and is now unseated.");
  assert.equal(resultText([o("A", { desks: false, seating: true })]).text, "Copied who sits where to A. Nobody lost a desk.");
  assert.equal(resultText([o("A", { seating: true }), o("B")]).text, "Copied the desks to A and B, and who sits where to A. Nobody lost a desk.");
  assert.deepEqual(resultText([o("A"), o("9C Mathematics", { skipped: "changed" })]),
    { text: "Copied to A. Nobody lost a desk. 9C Mathematics was not copied: it was changed after this list was opened. Open it to check, then copy again.", tone: "warn" });
  assert.equal(resultText([o("A", { skipped: "changed" }), o("B", { skipped: "refused" }), o("C", { skipped: "changed" })]).text,
    "Nothing was copied. A and C were not copied: they were changed after this list was opened. Open them to check, then copy again. B was not copied: the change was refused.");
});
test("(c) result strip: green only when everything was copied and nobody lost a desk", () => {
  const o = (name, over = {}) => ({ name, desks: true, seating: false, unseated: 0, ...over });
  assert.equal(resultText([o("A"), o("B")]).tone, "ok");
  assert.equal(resultText([o("A", { unseated: 1 })]).tone, "warn");
  assert.equal(resultText([o("A"), o("B", { skipped: "changed" })]).tone, "warn");
});
test("result strip: a write that failed for another reason (offline) says to try again", () => {
  assert.deepEqual(resultText([{ name: "A", desks: true, seating: false, unseated: 0 }, { name: "B", desks: true, seating: false, skipped: "failed" }]),
    { text: "Copied to A. Nobody lost a desk. B was not copied: it could not be saved. Try again.", tone: "warn" });
});
test("layoutSig is the one signature: desks in any order, attribution ignored", () => {
  const a = { ...SRC_LAYOUT, lastEditedBy: 1, copiedFrom: "x" };
  const b = { ...SRC_LAYOUT, desks: [...SRC_LAYOUT.desks].reverse() };
  assert.equal(layoutSig(a), layoutSig(b));
});
