// Firestore backend — the ONLY data module that talks to the database.
//
// Same functions, signatures, return shapes and errors as fixtures.js, which is
// the reference: anything this file returns differently is a bug here. What is
// stored where, and who may write it, is docs/DATA-CONTRACT.md — change that
// page first. firestore.rules enforces it; this file must write exactly the
// keys it lists, or the write is refused.
//
//   synced, read only     directory/{sets,staff,rooms,subjects}, rosters/{setId},
//                         studentProfiles/{studentId}
//   human-made            classes/{setId}  { setId, seating, layout, lastEditedBy, lastEditedAt }
//                         visits/{autoId}  the out-of-class log, append then close once
//                         teacherPrefs/{staffId}  { classOrder, updatedAt, updatedByEmail },
//                                          the teacher's own My classes order; theirs alone
//
// The signed-in person comes from firebase.js. Their staffId is the default
// `userId` everywhere (the UI never passes one); null = view only.

import { NO_RETURN_AFTER_MIN } from "./policy.js";
import { seatIdsOf, normaliseLayout } from "../desks.js";
import { session, firestore } from "./firebase.js";
import { liveSeating } from "../copy-layout.js";

const me = () => session()?.staffId ?? null;
const myEmail = () => session()?.email ?? "";

// ---- small helpers ----

// Firestore Timestamps leave this file as ISO strings, as fixtures.js returns.
function iso(v) {
  if (v == null) return null;
  if (typeof v.toDate === "function") return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string") return v;
  return null;
}

// The rules' refusals, said the way fixtures.js says them — teachers see these.
async function refusedAs(sentence, write) {
  try {
    return await write();
  } catch (err) {
    if (err?.code === "permission-denied") throw new Error(sentence);
    throw err;
  }
}

const NOT_SEATING = "Not permitted: only the class teacher can change seating";
const NOT_LAYOUT = "Not permitted: only the class teacher can change its layout";
const NO_LAYOUT_YET = "This class has no desk layout yet — reopen it and try again";

// A save built on an older read of the class. `stale` tells the app not to add
// "try again": the same save would be refused again.
const STALE = "Someone else changed this class since you opened it. " +
  "Your changes are still here — copy what you need, then reload.";
function staleError() {
  const err = new Error(STALE);
  err.stale = true;
  return err;
}

// ---- the directory: four documents, read once per page load ----

let directory = null;

function loadDirectory() {
  if (!directory) {
    const { db, fs } = firestore();
    const read = (id) => fs.getDoc(fs.doc(db, "directory", id))
      .then((s) => (s.exists() ? s.data().members ?? [] : []));
    directory = Promise.all(["sets", "staff", "rooms", "subjects"].map(read))
      .then(([sets, staff, rooms, subjects]) => ({ sets, staff, rooms, subjects }));
    directory.catch(() => { directory = null; });      // a failure is retried next time
  }
  return directory;
}

async function setById(classId) {
  const { sets } = await loadDirectory();
  return sets.find((s) => s.id === Number(classId)) ?? null;
}

// ---- per-class documents ----
//
// A page of class cards reads each class's roster and class doc, and then each
// card asks for its layout — the same class doc again. Rosters change only when
// an import runs, so they are kept for the page load. Class docs are kept for a
// few seconds, enough to answer one screen's burst of reads, and dropped on this
// browser's own writes. Transactions always read the server.

const ROSTER_CACHE = new Map();     // setId -> Promise<students[]>
const CLASS_CACHE = new Map();      // setId -> { at, promise: Promise<data|null> }
const CLASS_TTL_MS = 5000;

// ---- photos ----
//
// `photo: true` on a roster entry means photos/{id} exists (the importer sets
// one exactly when it writes the other) — see docs/DATA-CONTRACT.md. A photo is
// read only when a class is opened, never for the class cards, and shown from
// memory: its bytes become a blob: URL that lives as long as the page, never a
// stored or shareable link. Kept for the page load, not revoked: every pupil in
// school is about 2 MB. A missing doc, a refusal or any failure gives null and
// is not kept, so the next opening tries again; the view shows the placeholder.
//
// A class never waits more than PHOTO_WAIT_MS for its photos. A read still out
// then shows the placeholder for this opening only: the null is the wait's, not
// the read's, so nothing is cached for it. The read itself carries on, and the
// cache holds the read, so a late photo is there for the next opening (a late
// failure is dropped as above and retried then). It is not drawn into the chart
// already on screen: nothing rebuilds the chart under the user.

const PHOTO_CACHE = new Map();      // studentId -> Promise<string|null>
const PHOTO_WAIT_MS = 1500;

function photoUrl(id) {
  if (!PHOTO_CACHE.has(id)) {
    const p = (async () => {
      const { db, fs } = firestore();
      const snap = await fs.getDoc(fs.doc(db, "photos", String(id)));
      const jpeg = snap.exists() ? snap.data()?.jpeg : null;
      if (typeof jpeg?.toUint8Array !== "function") return null;
      return URL.createObjectURL(new Blob([jpeg.toUint8Array()], { type: "image/jpeg" }));
    })().catch(() => null);
    p.then((url) => { if (url == null && PHOTO_CACHE.get(id) === p) PHOTO_CACHE.delete(id); });
    PHOTO_CACHE.set(id, p);
  }
  return PHOTO_CACHE.get(id);
}

// New student objects with `photoUrl` where a photo was read; the rest are
// passed through without the key. Never mutates: the roster cache is shared
// with the class cards, which must not carry photos. Never rejects.
// Called in one place (getClass), so showing the class first and letting the
// photos fill in later is a change there only.
async function withPhotos(students) {
  let timer;
  const waited = new Promise((resolve) => { timer = setTimeout(resolve, PHOTO_WAIT_MS, null); });
  try {
    return await Promise.all(students.map(async (s) => {
      if (s.photo !== true) return s;
      const url = await Promise.race([photoUrl(s.id), waited]);
      return url ? { ...s, photoUrl: url } : s;
    }));
  } finally {
    clearTimeout(timer);
  }
}

// Every roster field the app uses must be named here: anything else is dropped.
// first/last are the seat label's parts (src/ui/seat-labels.js); optional.
export function toStudent(s) {
  const out = { id: s.id, name: s.name };
  if (typeof s.first === "string") out.first = s.first;
  if (typeof s.last === "string") out.last = s.last;
  if (s.band != null) out.band = s.band;
  if (s.photo === true) out.photo = true;
  return out;
}

function getRoster(setId) {
  const id = Number(setId);
  if (!ROSTER_CACHE.has(id)) {
    const { db, fs } = firestore();
    const p = fs.getDoc(fs.doc(db, "rosters", String(id)))
      .then((s) => (s.exists() ? (s.data().students ?? []).map(toStudent) : []));
    p.catch(() => ROSTER_CACHE.delete(id));
    ROSTER_CACHE.set(id, p);
  }
  return ROSTER_CACHE.get(id);
}

function getClassDoc(setId) {
  const id = Number(setId);
  const hit = CLASS_CACHE.get(id);
  if (hit && Date.now() - hit.at < CLASS_TTL_MS) return hit.promise;
  const { db, fs } = firestore();
  const promise = fs.getDoc(fs.doc(db, "classes", String(id)))
    .then((s) => (s.exists() ? s.data() : null));
  promise.catch(() => CLASS_CACHE.delete(id));
  CLASS_CACHE.set(id, { at: Date.now(), promise });
  return promise;
}

const forgetClass = (setId) => CLASS_CACHE.delete(Number(setId));

// ---- what this page last saw of each class ----
//
// Saves write whole values (the seating map, the layout) built from a view
// loaded earlier, so a co-teacher's save — or this teacher's other tab — in
// between would be silently overwritten. So the page remembers, per class, the
// stored lastEditedAt it built the view on (`at`), and the layout's own state
// (`layout`). A save re-reads the doc in its transaction and refuses when the
// stored value has moved on.
//
// Recorded only where the view is built (getClass, below) and after this
// page's own writes — never by the reads a save makes for itself, which would
// otherwise move the baseline up to whatever is stored and refuse nothing.

const SEEN = new Map();     // setId -> { at, layout }

// Full precision: a Timestamp to "seconds.nanos". "absent" = no doc at all,
// "none" = a doc with no lastEditedAt — distinct from each other and from any time.
function stampKey(v) {
  if (v == null) return "none";
  if (typeof v.seconds === "number" && typeof v.nanoseconds === "number") return `${v.seconds}.${v.nanoseconds}`;
  return String(v);
}
const seenOf = (data) => ({
  at: data ? stampKey(data.lastEditedAt) : "absent",
  layout: data?.layout ? `layout@${stampKey(data.layout.lastEditedAt)}` : "none",
});
const remember = (setId, data) => SEEN.set(Number(setId), seenOf(data));

// After this page's own write: the server chose lastEditedAt, so read it back.
// If someone else has already written again (lastEditedBy is not us), keep a
// baseline that can never match, so the next save is refused, not let through.
async function rememberOwnWrite(setId, userId, { keepAt = false } = {}) {
  const id = Number(setId);
  const { db, fs } = firestore();
  const prior = SEEN.get(id);
  try {
    const read = fs.getDocFromServer ?? fs.getDoc;
    const snap = await read(fs.doc(db, "classes", String(id)));
    const data = snap.exists() ? snap.data() : null;
    if (!data || data.lastEditedBy !== userId) { SEEN.set(id, { at: "unknown", layout: "unknown" }); return; }
    const now = seenOf(data);
    // keepAt: the write did not start from the stored seating this page saw,
    // so the seating baseline must not move past someone else's change.
    SEEN.set(id, keepAt && prior ? { ...now, at: "unknown" } : now);
  } catch {
    SEEN.set(id, { at: "unknown", layout: "unknown" });   // could not tell: refuse rather than overwrite
  }
}

// Owner check from the directory alone: a save must not read (and so refresh)
// the class doc before its transaction does.
const owns = (set, userId) => userId != null && (set?.teacherIds ?? []).includes(userId);

// A stored layout as the app sees it: timestamps as ISO strings BEFORE
// normaliseLayout, which String()s lastEditedAt and would otherwise turn a
// Timestamp into text no Date can read.
function readLayout(stored) {
  if (!stored) return null;
  return normaliseLayout({ ...stored, lastEditedAt: iso(stored.lastEditedAt) });
}

// ---- staff, rooms ----

export async function listStaff() {
  return (await loadDirectory()).staff;
}

export async function listRooms() {
  return (await loadDirectory()).rooms;
}

export async function getRoom(roomId) {
  return (await loadDirectory()).rooms.find((r) => r.id === Number(roomId)) ?? null;
}

// ---- student profiles (read only, one at a time) ----

export async function getStudentProfile(studentId) {
  const { db, fs } = firestore();
  const snap = await fs.getDoc(fs.doc(db, "studentProfiles", String(Number(studentId))));
  if (!snap.exists()) return null;                // null = no profile recorded
  const p = snap.data();
  return {
    ...(p.band != null ? { band: p.band } : {}),
    strategies: Array.isArray(p.strategies) ? p.strategies : [],
    examArrangements: p.examArrangements ?? null,
    source: p.source ?? "",
    syncedAt: iso(p.syncedAt),
  };
}

// ---- out-of-class visits ----
//
// Two queries, as the contract describes:
//   one student's visits today   studentId == x  AND  out >= start of today   (composite index)
//   a class's open visits        out >= 60 minutes ago, filtered here to the
//                                class's students with in == null              (no index)
// "Did not return" is worked out on read with NO_RETURN_AFTER_MIN, never stored.

const LIMIT_MS = NO_RETURN_AFTER_MIN * 60000;

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function visitsSince(fs, db, since, studentId = null) {
  const parts = [fs.collection(db, "visits")];
  if (studentId != null) parts.push(fs.where("studentId", "==", Number(studentId)));
  parts.push(fs.where("out", ">=", fs.Timestamp.fromDate(since)));
  return fs.getDocs(fs.query(...parts));
}

const notReturned = (v) =>
  v.in == null && v.out != null && Date.now() - new Date(v.out).getTime() >= LIMIT_MS;

export async function getOutOfClassVisits(studentId) {
  const { db, fs } = firestore();
  const snap = await visitsSince(fs, db, startOfToday(), studentId);
  return snap.docs
    .map((d) => {
      const v = d.data();
      const row = { id: d.id, classId: v.classId, reason: v.reason, byUserId: v.byStaffId ?? null,
                    out: iso(v.out), in: iso(v.in) };
      row.notReturned = notReturned(row);
      return row;
    })
    .filter((v) => v.out != null)
    .sort((a, b) => a.out.localeCompare(b.out));
}

// Open = no `in`, and out less than NO_RETURN_AFTER_MIN ago.
async function openVisitDocs(fs, db, studentId = null) {
  const snap = await visitsSince(fs, db, new Date(Date.now() - LIMIT_MS), studentId);
  return snap.docs
    .map((d) => ({ id: d.id, data: d.data() }))
    .filter(({ data }) => data.in == null && data.out != null &&
                          Date.now() - data.out.toMillis() < LIMIT_MS);
}

export async function getOpenVisits(classId) {
  const set = await setById(classId);
  if (!set) return [];
  const { db, fs } = firestore();
  const [students, open] = await Promise.all([getRoster(set.id), openVisitDocs(fs, db)]);
  const inClass = new Set(students.map((s) => s.id));
  return open
    .filter(({ data }) => inClass.has(data.studentId))
    .map(({ id, data }) => ({ id, studentId: data.studentId, reason: data.reason, out: iso(data.out) }));
}

// NO OWNER CHECK, as in fixtures.js: anyone on the access list may log a visit,
// because whoever is in the room is often not the class teacher. Attribution
// (byStaffId, byEmail) instead.
export async function startOutOfClassVisit(studentId, classId, reason, userId = me()) {
  const { db, fs } = firestore();
  const sid = Number(studentId);
  // Only a genuinely open visit blocks a new one; one past the limit is closed in effect.
  if ((await openVisitDocs(fs, db, sid)).length > 0) {
    throw new Error("That student is already out");
  }
  const ref = await fs.addDoc(fs.collection(db, "visits"), {
    studentId: sid,
    classId: Number(classId),
    reason: reason === "nurse" ? "nurse" : "toilet",
    out: fs.serverTimestamp(),
    in: null,
    byStaffId: userId ?? null,
    byEmail: myEmail(),
  });
  // Read back for the server's time, so the timer starts from the stored `out`.
  let out = new Date().toISOString();
  try {
    const snap = await fs.getDoc(ref);
    out = iso(snap.data()?.out) ?? out;
  } catch { /* the visit is written; the local time is close enough */ }
  return { id: ref.id, studentId: sid, reason, out };
}

// Closes an open visit, once. Nothing here edits `out` or deletes anything.
export async function endOutOfClassVisit(visitId, userId = me()) {
  const { db, fs } = firestore();
  const ref = fs.doc(db, "visits", String(visitId));
  const snap = await fs.getDoc(ref);
  if (!snap.exists()) throw new Error("No such visit");
  if (snap.data().in != null) throw new Error("That visit is already closed");
  await fs.updateDoc(ref, {
    in: fs.serverTimestamp(),
    closedByStaffId: userId ?? null,
    closedByEmail: myEmail(),
  });
}

// ---- one desk layout per class ----
//
// As fixtures.js: a class with no layout is offered a COPY of the most recently
// edited layout among the other classes in the same room (sets sharing its
// roomId in directory/sets), written when its teacher first opens it.

const BLANK = { gridRows: 15, gridCols: 15, boardEdge: "top", desks: [] };

async function layoutToStart(set) {
  const { sets } = await loadDirectory();
  const others = set.roomId == null ? []
    : sets.filter((s) => s.id !== set.id && s.roomId === set.roomId);
  const docs = await Promise.all(others.map((s) => getClassDoc(s.id).then((d) => ({ s, d }))));
  const sibling = docs
    .filter(({ d }) => d?.layout)
    .map(({ s, d }) => ({ s, layout: readLayout(d.layout) }))
    // layout.lastEditedAt, not the doc's: an adopted copy has none, so the
    // layout it was copied from stays the newest on offer.
    .sort((a, b) => (b.layout.lastEditedAt ?? "").localeCompare(a.layout.lastEditedAt ?? ""))[0];
  if (!sibling) return { layout: structuredClone(BLANK), copiedFrom: null };
  const { lastEditedBy, lastEditedAt, copiedFrom, ...layout } = sibling.layout;
  return { layout, copiedFrom: sibling.s.name ?? null };
}

// { layout, own, copiedFrom } — null only for a class that does not exist. A
// real class with no classes/{setId} doc yet is the normal "never laid out" case.
//
// `fromSameRoom`: the class named in copiedFrom meets in this class's room. True
// for a first-open adoption; false for a teacher's own copy from a class with no
// room or in another room, so the hint never claims a room (Review Focus 7).
// Worked out on read from the directory: nothing extra is stored.
async function copiedFromSameRoom(set, copiedFrom) {
  if (copiedFrom == null || set.roomId == null) return false;
  const { sets } = await loadDirectory();
  return sets.some((s) => s.id !== set.id && s.name === copiedFrom && s.roomId === set.roomId);
}

export async function getClassLayout(classId) {
  const set = await setById(classId);
  if (!set) return null;
  const own = await getClassDoc(set.id);
  if (own?.layout) {
    const layout = readLayout(own.layout);
    const copiedFrom = layout.copiedFrom ?? null;
    return { layout, own: true, copiedFrom, fromSameRoom: await copiedFromSameRoom(set, copiedFrom) };
  }
  const start = await layoutToStart(set);
  return { layout: normaliseLayout(start.layout), copiedFrom: start.copiedFrom, own: false,
           fromSameRoom: start.copiedFrom != null };
}

// The class's teacher opening it fixes its starting layout now, so nothing a
// colleague does afterwards can move the desks under them. A transaction that
// re-checks layout == null, so two tabs cannot both adopt. Viewers return before
// any write — they open classes all the time.
export async function adoptClassLayout(classId, userId = me()) {
  const set = await setById(classId);
  if (!owns(set, userId)) return;
  const cached = await getClassDoc(set.id);
  if (cached?.layout) return;
  const start = await layoutToStart(set);
  // No lastEditedAt on the layout: the teacher hasn't edited it, and leaving it
  // unset keeps the source as the newest layout offered to the next class.
  const layout = normaliseLayout({ ...start.layout, copiedFrom: start.copiedFrom });
  if (layout.copiedFrom == null) delete layout.copiedFrom;
  const { db, fs } = firestore();
  const ref = fs.doc(db, "classes", String(set.id));
  const found = await refusedAs(NOT_LAYOUT, () => fs.runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists() ? snap.data() : null;
    if (data?.layout) return data;                // someone (another tab) got there first
    tx.set(ref, {
      setId: set.id,
      seating: data?.seating ?? {},
      layout,
      lastEditedBy: userId,
      lastEditedAt: fs.serverTimestamp(),
    });
    return null;
  }));
  forgetClass(set.id);
  // The page builds its view on what is stored after this, so that is its baseline.
  if (found) remember(set.id, found);
  else await rememberOwnWrite(set.id, userId);
}

export async function saveClassLayout(classId, layout, userId = me()) {
  const cls = await setById(classId);
  if (!owns(cls, userId)) throw new Error(NOT_LAYOUT);
  const { db, fs } = firestore();
  const seen = SEEN.get(cls.id);
  // Normalised on the way in, so a malformed layout is never stored by this
  // route. copiedFrom and the old attribution are dropped: once saved, the
  // layout is the class's own.
  const { copiedFrom, lastEditedBy: _b, lastEditedAt: _a, ...clean } = normaliseLayout(layout);
  const stored = { ...clean, lastEditedBy: userId, lastEditedAt: fs.serverTimestamp() };
  const live = new Set(clean.desks.flatMap(seatIdsOf));
  const ref = fs.doc(db, "classes", String(cls.id));
  // Seats on a desk that is gone are dropped from the STORED seating in the
  // same write, so those students are simply unseated. Returns how many.
  // Refused if the stored layout is not the one this page loaded (a colleague
  // saved, or adopted, since). Stored seating is kept as it is now, so a
  // colleague's seating change alone does not block a layout save.
  const { unseated, seatingMoved } = await refusedAs(NOT_LAYOUT, () => fs.runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists() ? snap.data() : null;
    if (!seen || seenOf(data).layout !== seen.layout) throw staleError();
    const seating = { ...(data?.seating ?? {}) };
    const orphaned = Object.keys(seating).filter((seatId) => !live.has(seatId));
    for (const seatId of orphaned) delete seating[seatId];
    tx.set(ref, {
      setId: cls.id,
      seating,
      layout: stored,
      lastEditedBy: userId,
      lastEditedAt: fs.serverTimestamp(),
    });
    return { unseated: orphaned.length, seatingMoved: seenOf(data).at !== seen.at };
  }));
  forgetClass(cls.id);
  await rememberOwnWrite(cls.id, userId, { keepAt: seatingMoved });
  return { unseated };
}

// ---- "Copy this layout to your other classes" (owner's ruling, 16 Nov 2026) ----
//
// The rules are public/src/copy-layout.js; this reads what they need and writes
// what planWrites says. Targets are classes this page never opened, so they have
// no seen-state (SEEN is never read or written for them): each is checked
// against the doc-level lastEditedAt read when the list was built, its `stamp`
// ("absent" for no doc). Reads here go to the server, never the 5-second cache,
// and never through getClass, which would move the source's baseline.

const COPY_STALE = (name) => `Nothing was copied: ${name} has been changed since you opened it ` +
  "(by someone else, or in another tab). Reload, then copy again.";

async function freshClassDoc(setId) {
  const { db, fs } = firestore();
  const read = fs.getDocFromServer ?? fs.getDoc;
  const snap = await read(fs.doc(db, "classes", String(setId)));
  return snap.exists() ? snap.data() : null;
}
const stampOf = (data) => (data ? stampKey(data.lastEditedAt) : "absent");

// { source, candidates } in the shapes copy-layout.js takes, for the open class
// and every other set this teacher teaches (D4). Refused for anyone else.
export async function listCopyTargets(classId, userId = me()) {
  const set = await setById(classId);
  if (!owns(set, userId)) throw new Error(NOT_LAYOUT);
  const { sets, rooms, staff } = await loadDirectory();
  const roomName = (id) => (id == null ? null : rooms.find((r) => r.id === id)?.name ?? null);
  const names = Object.fromEntries(staff.map((p) => [p.id, p.fullName]));
  const docAndRoster = (s) => Promise.all([freshClassDoc(s.id), getRoster(s.id)]);
  const mine = sets.filter((s) => s.id !== set.id && owns(s, userId));
  const [[srcDoc, srcRoster], ...rest] = await Promise.all([set, ...mine].map(docAndRoster));
  const shape = (s) => ({ id: s.id, code: s.code, name: s.name, roomId: s.roomId ?? null, teacherIds: s.teacherIds ?? [] });
  return {
    staffId: userId,
    source: {
      set: shape(set), roomName: roomName(set.roomId),
      layout: srcDoc?.layout ? readLayout(srcDoc.layout) : null,
      seating: srcDoc?.seating ?? {},
      rosterIds: srcRoster.map((st) => st.id),
      stamp: stampOf(srcDoc),
    },
    candidates: mine.map((s, i) => {
      const [data, roster] = rest[i];
      return {
        set: shape(s), roomName: roomName(s.roomId),
        doc: data ? { layout: data.layout ? readLayout(data.layout) : null, seating: data.seating ?? {} } : null,
        rosterIds: roster.map((st) => st.id),
        staffNames: names,
        stamp: stampOf(data),
      };
    }),
  };
}

// How many other sets this teacher teaches, from the directory alone (no class
// doc reads), so the Desk layout tab can hide the copy button cheaply.
export async function otherClassCount(classId, userId = me()) {
  const set = await setById(classId);
  if (!owns(set, userId)) return 0;
  const { sets } = await loadDirectory();
  return sets.filter((s) => s.id !== set.id && owns(s, userId)).length;
}

// Students seated before a write who are not seated after it.
function countUnseated(before, after) {
  const now = new Set(Object.values(after).map(Number));
  return Object.values(before).filter((id) => !now.has(Number(id))).length;
}

// writes: planWrites(...) output. `sourceStamp`: the source's stamp in the list
// the writes were planned from. Refuses the whole copy when the source is not
// what this page loaded (its stored layout, the existing seen-state check) or
// has moved since the list was read. Then one transaction per target (D6):
// returns, in order, { setId, unseated } or { setId, skipped: "changed" |
// "refused" | "failed" }. A skipped class does not stop the others.
export async function copyLayoutTo(classId, writes, sourceStamp, userId = me()) {
  const set = await setById(classId);
  if (!owns(set, userId)) throw new Error(NOT_LAYOUT);
  const seen = SEEN.get(set.id);
  const src = await freshClassDoc(set.id);
  if (!seen || !src?.layout || seenOf(src).layout !== seen.layout || stampOf(src) !== sourceStamp) {
    const err = new Error(COPY_STALE(set.name));
    err.stale = true;
    throw err;
  }
  const { db, fs } = firestore();
  const results = [];
  for (const w of writes) {
    const target = await setById(w.setId);
    if (!owns(target, userId)) { results.push({ setId: w.setId, skipped: "refused" }); continue; }
    const ref = fs.doc(db, "classes", String(target.id));
    const seating = {};               // the whole map as one value: seat ids contain "#"
    for (const [seatId, studentId] of Object.entries(w.seating ?? {})) {
      if (studentId != null) seating[seatId] = Number(studentId);
    }
    try {
      const out = await fs.runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.exists() ? snap.data() : null;
        if (stampOf(data) !== w.stamp) return { setId: target.id, skipped: "changed" };
        const before = liveSeating(data?.seating, data?.layout ? readLayout(data.layout) : null);
        if (w.keepLayout) {
          if (!data?.layout) return { setId: target.id, skipped: "changed" };
          // update, not set: the layout goes back byte-for-byte as stored.
          tx.update(ref, { seating, lastEditedBy: userId, lastEditedAt: fs.serverTimestamp() });
          return { setId: target.id, unseated: countUnseated(before, liveSeating(seating, readLayout(data.layout))) };
        }
        const { lastEditedBy: _b, lastEditedAt: _a, copiedFrom: _c, ...clean } = normaliseLayout(w.layout);
        tx.set(ref, {
          setId: target.id,
          seating,
          layout: { ...clean, copiedFrom: String(w.layout.copiedFrom ?? set.name),
                    lastEditedBy: userId, lastEditedAt: fs.serverTimestamp() },
          lastEditedBy: userId,
          lastEditedAt: fs.serverTimestamp(),
        });
        return { setId: target.id, unseated: countUnseated(before, liveSeating(seating, clean)) };
      });
      results.push(out);
    } catch (err) {
      console.error(err);
      results.push({ setId: target.id, skipped: err?.code === "permission-denied" ? "refused" : "failed" });
    }
    // Opening that class next reads the copy, not a cached doc (Review Focus 3).
    forgetClass(target.id);
  }
  return results;
}

// ---- the mapper: set (directory) + roster + class doc -> the app's "class" ----
//
// MIS calls a teaching group a "set"; staff call it a class. The translation
// happens here and in fixtures.js, nowhere else.

function toClass(set, students, own, userId) {
  const access = userId != null && (set.teacherIds ?? []).includes(userId) ? "owner" : "viewer";
  return {
    id: set.id,
    code: set.code,
    name: set.name,
    subjectId: set.subjectId,
    yearId: set.yearId,
    teacherIds: set.teacherIds ?? [],
    primaryTeacherId: set.primaryTeacherId ?? null,
    roomId: set.roomId ?? null,
    students: students ?? [],
    seating: own?.seating ?? {},
    access,
    canEditSeating: access === "owner",
  };
}

async function classesFor(sets, userId) {
  return Promise.all(sets.map(async (s) => {
    const [students, own] = await Promise.all([getRoster(s.id), getClassDoc(s.id)]);
    return toClass(s, students, own, userId);
  }));
}

// ---- teacher preferences: the order of the My classes cards ----
//
// One document per teacher, keyed by staffId, so it follows them to every
// device and every sign-in address (owner's ruling, 15 Nov 2026: "Follow the
// teacher"). Read once per page load; a failed read is not kept, so the next
// call tries again. No transaction: last write wins, which is right for one
// person's own preference.

const NOT_PREFS = "Not permitted: only a teacher can put their classes in their own order";
let classOrder = null;     // { userId, promise: Promise<number[]> }

export function getClassOrder(userId = me()) {
  if (userId == null) return Promise.resolve([]);
  if (classOrder?.userId === userId) return classOrder.promise;
  const { db, fs } = firestore();
  const promise = fs.getDoc(fs.doc(db, "teacherPrefs", String(userId))).then((snap) => {
    const ids = snap.exists() ? snap.data().classOrder : null;
    return Array.isArray(ids) ? ids.filter(Number.isInteger) : [];
  });
  classOrder = { userId, promise };
  promise.catch(() => { if (classOrder?.promise === promise) classOrder = null; });
  return promise;
}

// `[]` means back to alphabetical.
export async function saveClassOrder(ids, userId = me()) {
  if (userId == null) throw new Error(NOT_PREFS);
  const { db, fs } = firestore();
  const clean = (Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger);
  await refusedAs(NOT_PREFS, () => fs.setDoc(fs.doc(db, "teacherPrefs", String(userId)), {
    classOrder: clean,
    updatedAt: fs.serverTimestamp(),
    updatedByEmail: myEmail(),
  }));
  classOrder = { userId, promise: Promise.resolve(clean.slice()) };
}

// The classes this person teaches. A view-only person (staffId null) teaches
// none, and gets an empty list rather than an error.
export async function listClasses(userId = me()) {
  if (userId == null) return [];
  const { sets } = await loadDirectory();
  return classesFor(sets.filter((s) => (s.teacherIds ?? []).includes(userId)), userId);
}

export async function filterClasses(
    { teacherId = null, subjectId = null, yearId = null, userId = me() } = {}) {
  const { sets } = await loadDirectory();
  const num = (v) => (v == null || v === "" ? null : Number(v));
  const tid = num(teacherId), sid = num(subjectId), yid = num(yearId);
  if (tid === null && sid === null && yid === null) return [];   // nothing asked

  const matches = sets
    .filter((s) => tid === null || (s.teacherIds ?? []).includes(tid))
    .filter((s) => sid === null || s.subjectId === sid)
    .filter((s) => yid === null || s.yearId === yid);
  return (await classesFor(matches, userId))
    .sort((a, b) => a.yearId - b.yearId || String(a.code).localeCompare(String(b.code)));
}

export async function listClassFilters() {
  const { sets, subjects } = await loadDirectory();
  const usedSubjects = new Set(sets.map((s) => s.subjectId));
  return {
    subjects: subjects
      .filter((s) => usedSubjects.has(s.id))
      .sort((a, b) => a.name.localeCompare(b.name)),
    years: [...new Set(sets.map((s) => s.yearId))].sort((a, b) => a - b),
  };
}

// Opening (or reopening) a class: what this returns is what the view is built
// on, so it is also the baseline the next save is checked against.
export async function getClass(classId, userId = me()) {
  const set = await setById(classId);
  if (!set) return null;
  const [students, own] = await Promise.all([getRoster(set.id).then(withPhotos), getClassDoc(set.id)]);
  remember(set.id, own);
  return toClass(set, students, own, userId);
}

export async function saveSeating(classId, seating, userId = me()) {
  const cls = await setById(classId);
  if (!owns(cls, userId)) throw new Error(NOT_SEATING);
  const { db, fs } = firestore();
  const ref = fs.doc(db, "classes", String(cls.id));
  const seen = SEEN.get(cls.id);
  // The whole map as one value: seat ids contain "#", never a field path.
  const clean = {};
  for (const [seatId, studentId] of Object.entries(seating ?? {})) {
    if (studentId != null) clean[seatId] = Number(studentId);
  }
  await refusedAs(NOT_SEATING, () => fs.runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists() ? snap.data() : null;
    // Opening the class adopts its layout, so this cannot happen from the UI.
    // Refuse rather than guess which layout the seating was arranged on.
    if (!data?.layout) throw new Error(NO_LAYOUT_YET);
    if (!seen || seenOf(data).at !== seen.at) throw staleError();
    // update, not set: the layout goes back byte-for-byte as stored.
    tx.update(ref, { seating: clean, lastEditedBy: userId, lastEditedAt: fs.serverTimestamp() });
  }));
  forgetClass(cls.id);
  await rememberOwnWrite(cls.id, userId);
}
