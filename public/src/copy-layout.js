// "Copy this layout to your other classes" — the pure rules. No DOM, no network.
// Owner's ruling, 16 Nov 2026: V2, R1 to R5; the plan's decisions D1 to D9
// (docs/superpowers/plans/2026-11-16-copy-layout-to-other-classes.md).
//
// Everything that can be decided without the database is decided here: which
// classes are offered and in which group, what a copy would do to each, which
// start ticked, every sentence the teacher reads, and exactly what is written.
// The data layer (listCopyTargets / copyLayoutTo) reads and writes; app.js draws.
//
// Inputs are plain objects (layouts already normalised by the data layer):
//   source     { set, roomName, layout, seating, rosterIds }
//   candidate  { set, roomName, doc: { layout, seating } | null, rosterIds, staffNames, stamp }
// `set` is { id, code, name, roomId, teacherIds }. `staffNames` maps a staffId to a name.
//
// Every sentence is plain text: the caller escapes it (or sets textContent).
//
// Seats are kept by DESK ID, never by position (D2): a seat `${deskId}#${n}`
// survives only if the copied layout has that seat. One function, liveSeating,
// decides that for both what a row says and what is written, so the number
// shown is the number unseated (Review Focus 1).

import { seatIdsOf, layoutSig } from "./desks.js";
import { orderClasses } from "./class-order.js";

// ---- seats --------------------------------------------------------------------

// The seats in `seating` that exist in `layout`, with a student in them. The
// same test the class cards use for "seated".
export function liveSeating(seating, layout) {
  if (!layout) return {};
  const live = new Set((layout.desks ?? []).flatMap(seatIdsOf));
  const out = {};
  for (const [seatId, studentId] of Object.entries(seating ?? {})) {
    if (live.has(seatId) && studentId != null) out[seatId] = studentId;
  }
  return out;
}

const sameSet = (a, b) => {
  if (!a?.length || !b?.length) return false;
  const sa = new Set(a.map(Number)), sb = new Set(b.map(Number));
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
};

// ---- words --------------------------------------------------------------------

const plural = (n, one, many) => (n === 1 ? one : many);
const classes = (n) => `${n} ${plural(n, "class", "classes")}`;
export function andList(names) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// ---- groups (D3, R2, R3) ------------------------------------------------------

const byName = (list) => {
  const order = orderClasses(list.map((c) => c.set), []);
  return order.map((s) => list.find((c) => c.set === s));
};

// The open class's room, or — with none recorded — the teacher's other classes
// with no room, treated as one room (R3). Every other class they teach is
// behind the show control (R2). The source itself is never a target.
export function groupTargets(source, candidates) {
  const roomId = source.set.roomId ?? null;
  const list = candidates.filter((c) => c.set.id !== source.set.id);
  const inGroup = (c) => (c.set.roomId ?? null) === roomId;
  const room = roomId == null ? null : (source.roomName ?? "this room");
  return {
    group: byName(list.filter(inGroup)),
    others: byName(list.filter((c) => !inGroup(c))),
    groupLabel: room == null
      ? { heading: "No room recorded", phrase: "with no room recorded", room: null }
      : { heading: `In ${room}`, phrase: `in ${room}`, room },
  };
}

// ---- what a copy does to one class --------------------------------------------
//
// kind  none   no class doc, or no layout yet
//       same   identical desks, grid and board already
//       keeps  nobody loses a desk
//       some   some of its seated students lose a desk
//       own    every seated student loses a desk (a layout drawn separately)
// seated           students on a seat that exists in its own layout
// lose             how many of those lose a desk (desks only)
// loseWithSeating  with "Also copy who sits where" too: students seated here
//                  now who are not seated in the source (they become unseated)
export function copyEffect(source, candidate, staffId) {
  const { set, doc } = candidate;
  const names = candidate.staffNames ?? {};
  const nameOf = (id) => names[id] ?? "another teacher";
  const layout = doc?.layout ?? null;
  const here = liveSeating(doc?.seating, layout);
  const seated = Object.keys(here).length;
  const srcIds = new Set((source.layout?.desks ?? []).flatMap(seatIdsOf));
  const lose = Object.keys(here).filter((seatId) => !srcIds.has(seatId)).length;
  const seatedInSource = new Set(Object.values(liveSeating(source.seating, source.layout)).map(Number));
  const loseWithSeating = Object.values(here).filter((id) => !seatedInSource.has(Number(id))).length;

  // A saved grid with no desks (a class with no room adopts a blank one when its
  // teacher first opens it) is "no layout yet" to the teacher.
  let kind;
  if (!layout || !(layout.desks ?? []).length) kind = "none";
  else if (layoutSig(layout) === layoutSig(source.layout)) kind = "same";
  else if (lose === 0) kind = "keeps";
  else if (lose < seated) kind = "some";
  else kind = "own";

  const colleagues = (set.teacherIds ?? []).filter((id) => id !== staffId);
  const by = layout?.lastEditedBy;
  const deskIds = (l) => (l?.desks ?? []).map((d) => d.id).sort().join("|");
  return {
    setId: set.id,
    name: set.name,
    roomName: candidate.roomName ?? null,
    kind,
    seated,
    lose,
    loseWithSeating,
    sameDeskIds: !!layout && deskIds(layout) === deskIds(source.layout),
    shared: colleagues.length > 0,
    sharedWith: colleagues.map(nameOf),
    lastChangedBy: by != null && by !== staffId && colleagues.includes(by) ? nameOf(by) : null,
    sameStudents: sameSet(source.rosterIds, candidate.rosterIds),
    stamp: candidate.stamp,
  };
}

// R1, R4, Review Focus 6: ticked only where nobody loses a desk, the class is
// not shared, and it does not already have this layout. And (the owner, 16 Nov
// 2026: "someone drew that layout") never a class with a layout of its own,
// even with nobody seated: only no layout yet, or the same desks moved. The
// second tick never starts on. (Classes behind the show control all start
// unticked: R2.)
export const defaultTicks = (effects) => effects.map((e) => !e.shared &&
  (e.kind === "none" || (e.kind === "keeps" && e.sameDeskIds)));

// D5: "Also copy who sits where" needs the same students and the same desks —
// usable once the class is ticked, or on its own where it already has them.
// Not at all while the open class has unsaved seat changes (the owner, 16 Nov
// 2026): only its stored seating can be copied.
export const canTickSeating = (effect, ticked, { seatingUnsaved = false } = {}) =>
  !seatingUnsaved && effect.sameStudents && (ticked || effect.kind === "same");

export const seatingBlockedText = (sourceName) =>
  `Save your seating first: ${sourceName} has seat changes that are not saved, and only saved seating can be copied.`;

// The classes behind the show control (R2). While one of them is ticked they
// stay open, so the button's count is always the ticked rows on screen.
export function othersControl(wantOpen, rows) {
  const locked = rows.some((r) => !r.inGroup && (r.desks || r.seating));
  if (locked) return { open: true, label: "Untick to hide", locked: true };
  return { open: !!wantOpen, label: wantOpen ? "Hide" : "Show", locked: false };
}

// ---- the row ------------------------------------------------------------------

function keepClause(seated, ownLayout = false) {
  if (seated === 0) return ownLayout ? "Nobody is seated there." : "Nobody is seated there yet.";
  if (seated === 1) return "Its 1 seated student keeps their desk.";
  return `All ${seated} seated students keep their desks.`;
}

function baseText(e) {
  switch (e.kind) {
    case "none": return "No layout yet. Gets these desks.";
    case "same": return "Already has this layout.";
    // A shared row leads with who shares it, as on the approved screen, so its
    // seat clause stands alone (where someone is seated).
    case "keeps": return e.shared && e.seated > 0 ? keepClause(e.seated)
      : `${e.sameDeskIds ? "Same desks, in new places." : "Has its own layout."} ${keepClause(e.seated, !e.sameDeskIds)}`;
    case "some": {
      const keep = e.seated - e.lose;
      return `${keep} of ${e.seated} seated students ${plural(keep, "keeps their desk", "keep their desks")}. ` +
        `${e.lose} ${plural(e.lose, "loses a desk and becomes", "lose a desk and become")} unseated.`;
    }
    default:
      return e.seated === 1
        ? "Has its own layout. Its 1 seated student loses their desk and becomes unseated."
        : `Has its own layout. All ${e.seated} seated students lose their desks and become unseated.`;
  }
}

// With both ticks a class that would lose desks loses nobody instead (D5): its
// desks and its seating are both the source's.
const replacesBoth = (e, withSeating) =>
  !!withSeating && e.kind !== "same" && (e.lose > 0 || e.loseWithSeating > 0);

function notSeatedThere(n, sourceName) {
  return `${n} ${plural(n, "student seated here now is", "students seated here now are")} not seated in ${sourceName}, ` +
    `and ${plural(n, "becomes", "become")} unseated.`;
}

export function rowText(e, { withSeating = false, sourceName = "" } = {}) {
  let text;
  if (replacesBoth(e, withSeating)) {
    const n = e.loseWithSeating;
    text = `Its desks and who sits where are both replaced by ${sourceName}'s. ` +
      (n === 0 ? "Nobody becomes unseated." : notSeatedThere(n, sourceName));
  } else if (withSeating && e.kind === "same" && e.loseWithSeating > 0) {
    text = `Already has this layout. Who sits where is replaced by ${sourceName}'s: ` +
      notSeatedThere(e.loseWithSeating, sourceName);
  } else {
    text = baseText(e);
  }
  if (!e.shared) return text;
  const who = e.sharedWith;
  const last = e.lastChangedBy;
  const head = who.length === 1
    ? `Shared with ${who[0]}${last === who[0] ? ", who last changed its layout" : ""}.`
    : `Shared with ${andList(who)}.${last ? ` ${last} last changed its layout.` : ""}`;
  return `${head} ${text}`;
}

// "loss" (red): someone becomes unseated. "ask" (bold): read this before ticking.
export function rowTone(e, { withSeating = false } = {}) {
  const lost = withSeating && (replacesBoth(e, withSeating) || e.kind === "same") ? e.loseWithSeating : e.lose;
  if (lost > 0) return "loss";
  if (e.shared || replacesBoth(e, withSeating)) return "ask";
  return "";
}

export const subText = (e) => "Also copy who sits where" + (e.seated
  ? ` · replaces where its ${e.seated} ${plural(e.seated, "student sits", "students sit")} now` : "");

// ---- the dialog's other words ------------------------------------------------

export const headingText = (groupLabel, n) => `${groupLabel.heading} · ${classes(n)}`;

export function leadText(sourceName, groupLabel, groupSize) {
  if (groupSize === 0) {
    return `You teach no other class ${groupLabel.phrase}. Your other classes are listed below, none of them ticked.`;
  }
  return groupLabel.room == null
    ? `${sourceName} has no room recorded, so these are your other classes with no room recorded. ` +
      `Ticked classes get the desks of ${sourceName} as saved.`
    : `These are your other classes timetabled in ${groupLabel.room}. Ticked classes get the desks of ${sourceName} as saved.`;
}

// Follows a "Same students" tag drawn by the caller.
export const whyText = (sourceName, n) => n === 1
  ? `marks the 1 class whose class list is exactly the same as ${sourceName}'s. Only that one can also copy who sits where.`
  : `marks the ${n} classes whose class list is exactly the same as ${sourceName}'s. Only those can also copy who sits where.`;

// The full-width show control's words, for the classes outside the group.
export function moreText(sourceHasRoom, others) {
  const n = others.length;
  if (!sourceHasRoom) return `Your ${classes(n)} ${plural(n, "that has a room", "that have a room")}`;
  const roomed = others.filter((c) => c.set.roomId != null).length;
  if (roomed === n) return `Your ${classes(n)} in other rooms`;
  if (roomed === 0) return `Your ${classes(n)} with no room recorded`;
  return `Your ${classes(n)} in other rooms or with no room recorded`;
}

export const noteText = (anySameStudents) =>
  "Desks, the grid size and the board side are copied. " +
  (anySameStudents ? "Who sits where is copied only where you tick it." : "Who sits where is not.");

// rows: [{ effect, desks, seating }] — `seating` only where canTickSeating allows it.
const active = (rows) => rows.filter((r) => r.desks || r.seating);
const lostIn = (r) => (r.seating ? r.effect.loseWithSeating : r.desks ? r.effect.lose : 0);

export function summaryText(rows) {
  const on = active(rows);
  if (on.length === 0) return "Tick the classes to copy to.";
  const losing = on.filter((r) => lostIn(r) > 0);
  const total = losing.reduce((n, r) => n + lostIn(r), 0);
  let text;
  if (losing.length === 0) text = "Nobody loses a desk.";
  else if (losing.length === 1) {
    text = `${total} ${plural(total, "student", "students")} in ${losing[0].effect.name} ` +
      `${plural(total, "loses a desk and becomes", "lose a desk and become")} unseated.`;
  } else text = `${total} students in ${classes(losing.length)} lose a desk and become unseated.`;
  const seating = on.filter((r) => r.seating);
  if (seating.length) {
    const replaced = seating.filter((r) => r.effect.seated > 0).map((r) => r.effect.name);
    text += ` Who sits where goes to ${classes(seating.length)}` + (replaced.length === 0 ? "."
      : replaced.length <= 3 ? `; in ${andList(replaced)} it replaces the seating there.`
      : `; in ${replaced.length} of them it replaces the seating there.`);
  }
  return text;
}

export function goText(rows) {
  const n = active(rows).length;
  return n ? `Copy to ${classes(n)}` : "Copy";
}

// The strip after Save layout (D8). null: nothing to offer.
export function offerText(phrase, n, differing) {
  if (!n || !differing) return null;
  const head = `You teach ${n} other ${plural(n, "class", "classes")} ${phrase}.`;
  if (n === 1) return `${head} It doesn't have this layout.`;
  if (differing === n) return `${head} None of them has this layout.`;
  return `${head} ${differing} of them ${plural(differing, "doesn't", "don't")} have this layout.`;
}

// ---- what is written (D1, D2, D5, Review Focus 4) ------------------------------
//
// picks: [{ candidate, desks, seating }]. Returns, for each class that gets a
// write, { setId, stamp, keepLayout, layout, seating, unseated }:
//   layout      the source's desks, grid and board, with copiedFrom (D1). The data
//               layer adds lastEditedBy / lastEditedAt (server time).
//   keepLayout  true for "who sits where" alone on a class that already has this
//               layout: its layout goes back exactly as stored.
//   seating     the whole map, to be written as one value.
//   unseated    how many students seated there now are not, after the write.
export function planWrites(source, picks, { seatingUnsaved = false } = {}) {
  const srcSeating = liveSeating(source.seating, source.layout);
  const out = [];
  for (const { candidate, desks, seating } of picks) {
    const e = copyEffect(source, candidate, null);
    const withSeating = !!seating && canTickSeating(e, !!desks, { seatingUnsaved });
    if (!desks && !withSeating) continue;
    const keepLayout = !desks;       // seating alone: only on a class that already has this layout
    const here = liveSeating(candidate.doc?.seating, candidate.doc?.layout);
    out.push({
      setId: candidate.set.id,
      stamp: candidate.stamp,
      keepLayout,
      layout: keepLayout ? null : {
        gridRows: source.layout.gridRows,
        gridCols: source.layout.gridCols,
        boardEdge: source.layout.boardEdge,
        desks: structuredClone(source.layout.desks),
        copiedFrom: source.set.name,
      },
      seating: withSeating ? { ...srcSeating } : liveSeating(here, source.layout),
      withSeating,
      unseated: withSeating ? e.loseWithSeating : e.lose,
    });
  }
  return out;
}

// ---- the result strip -----------------------------------------------------------
//
// outcomes: [{ name, desks, seating, unseated, skipped? }], skipped "changed" or "refused".
export function resultText(outcomes) {
  const done = outcomes.filter((o) => !o.skipped);
  const parts = [];
  const desks = done.filter((o) => o.desks).map((o) => o.name);
  const seats = done.filter((o) => o.seating).map((o) => o.name);
  const named = (list) => (list.length <= 3 ? andList(list) : classes(list.length));
  if (desks.length && seats.length) {
    const s = seats.length <= 3 ? andList(seats) : desks.length > 3 ? String(seats.length) : classes(seats.length);
    parts.push(`Copied the desks to ${named(desks)}, and who sits where to ${s}.`);
  } else if (desks.length) parts.push(`Copied to ${named(desks)}.`);
  else if (seats.length) parts.push(`Copied who sits where to ${named(seats)}.`);
  if (done.length) {
    const lost = done.reduce((n, o) => n + (o.unseated || 0), 0);
    parts.push(lost === 0 ? "Nobody lost a desk."
      : `${lost} ${plural(lost, "student lost a desk and is", "students lost a desk and are")} now unseated.`);
  } else parts.push("Nothing was copied.");
  const changed = outcomes.filter((o) => o.skipped === "changed").map((o) => o.name);
  const refused = outcomes.filter((o) => o.skipped === "refused").map((o) => o.name);
  const failed = outcomes.filter((o) => o.skipped && o.skipped !== "changed" && o.skipped !== "refused").map((o) => o.name);
  if (changed.length) {
    const many = changed.length > 1;
    parts.push(`${andList(changed)} ${many ? "were" : "was"} not copied: ${many ? "they were" : "it was"} changed ` +
      `after this list was opened. Open ${many ? "them" : "it"} to check, then copy again.`);
  }
  if (refused.length) {
    parts.push(`${andList(refused)} ${refused.length > 1 ? "were" : "was"} not copied: the change was refused.`);
  }
  if (failed.length) {
    parts.push(`${andList(failed)} ${failed.length > 1 ? "were" : "was"} not copied: it could not be saved. Try again.`);
  }
  // Green only when everything ticked was copied and nobody lost a desk (the owner, 16 Nov 2026).
  const lostAny = done.some((o) => (o.unseated || 0) > 0);
  return { text: parts.join(" "), tone: changed.length || refused.length || failed.length || lostAny ? "warn" : "ok" };
}
