// Random student picker: who answers next. Pure — no DOM, no storage — so the
// rule is tested on its own (test/picker.unit.test.mjs).
//
// It draws from a bag: nobody is picked twice until everyone present has been
// picked once, then the bag starts again. "Present" is decided by the caller
// (app.js passes the seated students who are not out of class). The bag holds
// only who has HAD a turn, so a student who arrives mid-round joins it, and one
// who goes out simply can't be drawn while they're away.
//
// Nothing is saved: a round lasts while the page is open, per class. That is
// deliberate — it is a classroom aid, not a record of who was asked.

// Returns { id, picked, restarted }:
//   id         the student drawn, or null when nobody is present
//   picked     the ids who have had a turn this round, the new one included
//   restarted  true when everyone present had had a turn, so a new round began
export function pickNext(present, picked = [], random = Math.random) {
  const ids = [...new Set(present)];
  if (ids.length === 0) return { id: null, picked: [...picked], restarted: false };

  const had = new Set(picked);
  let pool = ids.filter((id) => !had.has(id));
  let restarted = false;
  let carried = [...picked];
  if (pool.length === 0) {
    // Everyone has had a turn. Start again, but never with the student just
    // asked — answering twice in a row reads as the picker being broken.
    restarted = true;
    carried = [];
    const last = picked[picked.length - 1];
    pool = ids.length > 1 ? ids.filter((id) => id !== last) : ids;
  }
  const r = random();
  const i = Math.floor((Number.isFinite(r) ? r : 0) * pool.length);
  const id = pool[Math.min(pool.length - 1, Math.max(0, i))];
  return { id, picked: [...carried, id], restarted };
}

// How many present students have had a turn, of how many present. Students who
// had a turn and have since gone out or been unseated don't count either way.
export function roundProgress(present, picked) {
  const here = new Set(present);
  return { done: new Set(picked.filter((id) => here.has(id))).size, of: here.size };
}
