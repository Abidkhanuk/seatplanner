// Fixture backend — synthetic data, no network beyond one local JSON fetch.
// Implements the same signatures as firestore.js so the two are interchangeable.
//
// Writes persist to localStorage so a page refresh doesn't discard test work.
// This is a DEV CONVENIENCE, not a storage design: the data layer's interface is
// unchanged, and nothing above it knows. The real backend is Firestore — see
// CLAUDE.md on why dev must not be built against a different database.

import { NO_RETURN_AFTER_MIN } from "./policy.js";
import { seatIdsOf, normaliseLayout } from "../desks.js";
import { liveSeating } from "../copy-layout.js";

// Resolved against this module's URL, not the page's, so it works from any route.
const DATA_URL = new URL("../../fixtures/sample-data.json", import.meta.url);
const STORE_KEY = "seatPlannerFixtures";

let cache = null;

async function load() {
  if (cache) return cache;
  const fresh = await (await fetch(DATA_URL)).json();
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    // Only reuse saved data generated from the SAME fixture file. Regenerating
    // invalidates it, rather than half-migrating an older desk shape.
    cache = saved && saved.generatedAt === fresh.generatedAt ? saved : fresh;
  } catch {
    cache = fresh;                        // private mode, or corrupt entry
  }
  return cache;
}

function persist() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(cache)); } catch { /* ignore */ }
}

// ---- who is signed in ----
//
// Real auth is Firebase Google Sign-In (see CLAUDE.md). In fixtures the user is
// fixed as R. Haddad — a teacher with classes, so both their own classes
// (owner) and everyone else's (read only, via the filters) are reachable.

const currentUserId = 204;

// The "Viewing as" test switcher was removed; forget any user it remembered.
try { localStorage.removeItem("seatPlannerViewAs"); } catch { /* ignore */ }

export async function listStaff() {
  return (await load()).staff;
}

// ---- upstream, read-only ----

export async function listRooms() {
  return (await load()).rooms;
}

export async function getRoom(roomId) {
  return (await load()).rooms.find((r) => r.id === Number(roomId)) ?? null;
}

// ---- REFERENCE: student profiles (read-only) ----
//
// Bands, behavioural strategies and exam access arrangements come from sheets
// the school already maintains. Shape: `{ band?, strategies[], examArrangements:
// { codes[], notes } | null, source, syncedAt }`, codes per exam-arrangements.js.
// Seat Planner NEVER writes them — there is deliberately no
// saveStudentProfile here, and the Firestore rules should say
// `allow write: if false` when this is wired.
//
// Read one at a time, on demand, when a card is opened. Not an aggregate doc:
// the house pattern is to read `roomsDirectory/all` rather than scan, and that
// is right for rooms — but an aggregate of every pupil's SEN strategies is the
// school's whole register in one document, which is both a concentration risk
// and likely over Firestore's 1MB limit. A handful of point reads a day is
// cheaper in practice and far better contained.
export async function getStudentProfile(studentId) {
  const { studentProfiles } = await load();
  return studentProfiles?.[studentId] ?? null;   // null = no profile recorded
}

// ---- owned: out-of-class visits ----
//
// A student steps out for the toilet or the nurse; marked from their profile
// card, not the chart. Returns TODAY's visits for one student, each
// { id, classId, reason, out, in, notReturned, byUserId } with ISO timestamps.
// `in: null` means never marked back in: still out, or — once past
// NO_RETURN_AFTER_MIN — `notReturned: true`, which is worked out here on read
// rather than stored.
//
// Writable by any signed-in staff member, unlike seating: whoever is in the
// room is often not the class owner, and a log nobody present can write is a
// log that doesn't get written.
export async function getOutOfClassVisits(studentId) {
  const { outOfClassVisits } = await load();
  const entries = outOfClassVisits?.[studentId] ?? [];
  return entries
    .filter(isToday)
    .map((e) => ({ id: e.id, classId: e.classId, reason: e.reason, byUserId: e.byUserId,
                   out: minsToIso(e.outMin), in: minsToIso(e.inMin),
                   notReturned: notReturned(e) }))
    .sort((a, b) => a.out.localeCompare(b.out));
}

const isOpen = (e) => isToday(e) && e.inMin == null && !notReturned(e);
function notReturned(e) {
  if (e.inMin != null) return false;
  // A visit left open on an earlier day is long past the limit, whatever the
  // clock says now — minutes past midnight alone made yesterday's 14:00 look
  // like a visit still under an hour old until 15:00 today.
  return !isToday(e) || nowMins() - e.outMin >= NO_RETURN_AFTER_MIN;
}

// Minutes past midnight carry no date, so every visit marked in the app also
// records its local `day` (YYYY-MM-DD). Generated fixture visits have none and
// always read as today, which is what the demo wants. Without the day, a visit
// written yesterday read as today's: it reappeared in "Out of class today" and
// could hold a student "out" all morning.
const dayKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const isToday = (e) => !e.day || e.day === dayKey();

// Fixtures store minutes past midnight so the demo always reads as "today"; the
// real store holds absolute timestamps, which is what the interface returns.
// Fractional, not whole: the timer counts seconds, and a visit logged at
// 10:23:45 truncated to 10:23 would open already 45 seconds in.
function minsToIso(mins) {
  if (mins == null) return null;
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return new Date(d.getTime() + mins * 60000).toISOString();
}
const nowMins = () => {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
};

// Open visits for a whole class in one read — this drives the "who is out of
// the room right now" state on the chart, which is the point of the feature.
// Keyed on the student, not the class, so a child logged out in period 3 is
// still shown as out in period 4 rather than silently reappearing. A visit past
// NO_RETURN_AFTER_MIN is no longer "open" — they did not return.
export async function getOpenVisits(classId) {
  const data = await load();
  const cls = data.classes[classId];
  if (!cls) return [];
  const open = [];
  for (const stu of cls.students) {
    for (const e of data.outOfClassVisits?.[stu.id] ?? []) {
      if (isOpen(e))
        open.push({ id: e.id, studentId: stu.id, reason: e.reason, out: minsToIso(e.outMin) });
    }
  }
  return open;
}

// ---- out-of-class log: writes ----
//
// NO OWNER CHECK, unlike every other write in this file. That is deliberate:
// whoever is in the room is routinely not the class teacher, and a log only the
// owner can write is a log that goes unwritten on exactly the days it matters.
// Every entry carries byUserId instead, which is attribution rather than an
// admin tier — the same trade the desk layouts already make.
export async function startOutOfClassVisit(studentId, classId, reason, userId = currentUserId) {
  const data = await load();
  const log = (data.outOfClassVisits ??= {});
  const entries = (log[studentId] ??= []);
  // Only a genuinely open visit blocks a new one. One that went past the limit
  // is closed in effect, and must not lock a student out of being marked again.
  if (entries.some(isOpen)) {
    throw new Error("That student is already out");
  }
  const entry = {
    id: `t${Date.now().toString(36)}`,
    classId: Number(classId),
    reason,
    day: dayKey(),
    outMin: nowMins(),
    inMin: null,
    byUserId: userId,
  };
  entries.push(entry);
  persist();
  return { id: entry.id, studentId, reason, out: minsToIso(entry.outMin) };
}

// Closes an open visit. History is never rewritten: a visit can be closed once
// and nothing here edits `out` or deletes an entry.
export async function endOutOfClassVisit(visitId, userId = currentUserId) {
  const data = await load();
  for (const entries of Object.values(data.outOfClassVisits ?? {})) {
    const entry = entries.find((e) => e.id === visitId);
    if (!entry) continue;
    if (entry.inMin != null) throw new Error("That visit is already closed");
    entry.inMin = nowMins();
    entry.closedByUserId = userId;
    persist();
    return;
  }
  throw new Error("No such visit");
}

// ---- owned by Seat Planner: one desk layout per class ----
//
// There is no shared room layout. Every class owns its desks outright, so two
// teachers in the same room never touch each other's arrangement.
//
// A class that has never been laid out (layout === null) is not started from a
// blank grid if a colleague has already drawn the room: it is offered a COPY of
// the most recently edited layout among the other classes in that room. Only a
// room nobody has drawn yet starts blank.
//
// The copy is written to the class the moment its OWNER first opens it
// (adoptClassLayout). Until then — and always, for anyone else — it is derived
// on read. It must be fixed before the owner arranges anything: seats are
// addressed by desk id, so seating built on one copy and saved against another
// (a colleague edited the source in between) points at desks that do not
// exist, and those students silently lose their seats.

const BLANK = { gridRows: 15, gridCols: 15, boardEdge: "top", desks: [] };

function layoutToStart(data, classId) {
  const own = data.classes[classId];
  // A class with no room shares it with nobody: blank grid, no copy.
  const sibling = own.roomId == null ? null : Object.values(data.classes)
    .filter((c) => c.setId !== own.setId && c.roomId === own.roomId && c.layout)
    .sort((a, b) => (b.layout.lastEditedAt ?? "").localeCompare(a.layout.lastEditedAt ?? ""))[0];
  if (!sibling) return { layout: structuredClone(BLANK), copiedFrom: null };
  const { lastEditedBy, lastEditedAt, ...layout } = structuredClone(sibling.layout);
  const set = data.sets.find((s) => s.id === sibling.setId);
  return { layout, copiedFrom: set?.name ?? null };
}

// { layout, own, copiedFrom }: `own` is false while the class has no layout of
// its own yet. `copiedFrom` names the class the layout was (or would be) copied
// from, until the teacher first saves it; null = a blank grid, or their own.
//
// `fromSameRoom`: the class named in copiedFrom meets in this class's room (as
// firestore.js) — so the hint never claims a room for a copy from elsewhere.
export async function getClassLayout(classId) {
  const data = await load();
  const own = data.classes[classId];
  if (!own) return null;
  // Normalised on the way out: nothing above the data layer ever sees a stored
  // layout as written — see normaliseLayout in desks.js.
  if (own.layout) {
    const layout = normaliseLayout(own.layout);
    const copiedFrom = layout.copiedFrom ?? null;
    const fromSameRoom = copiedFrom != null && own.roomId != null && data.sets.some((s) =>
      s.id !== Number(classId) && s.name === copiedFrom && data.classes[s.id]?.roomId === own.roomId);
    return { layout, own: true, copiedFrom, fromSameRoom };
  }
  const start = layoutToStart(data, classId);
  return { layout: normaliseLayout(start.layout), copiedFrom: start.copiedFrom, own: false,
           fromSameRoom: start.copiedFrom != null };
}

// Called when the class's teacher opens it: a class with no layout takes its
// starting copy NOW, so nothing a colleague does afterwards can change the
// desks under them. No-op for a class that already has one, and for anyone
// who doesn't teach it — viewers never write.
export async function adoptClassLayout(classId, userId = currentUserId) {
  const cls = await getClass(classId, userId);
  if (cls?.access !== "owner") return;
  const data = await load();
  const own = data.classes[classId];
  if (!own || own.layout) return;
  const start = layoutToStart(data, classId);
  // No lastEditedAt: the teacher hasn't edited it, and leaving it unset keeps
  // the source, not this copy, as the newest layout offered to the next class.
  own.layout = normaliseLayout({ ...start.layout, copiedFrom: start.copiedFrom });
  persist();
}

export async function saveClassLayout(classId, layout, userId = currentUserId) {
  const cls = await getClass(classId, userId);
  if (cls?.access !== "owner") {
    throw new Error("Not permitted: only the class teacher can change its layout");
  }
  const own = (await load()).classes[classId];
  // Normalised on the way in too, so a malformed layout is never stored by
  // this route. copiedFrom is dropped: once saved, the layout is the class's.
  const { copiedFrom, ...clean } = normaliseLayout(layout);
  own.layout = { ...clean, lastEditedBy: userId, lastEditedAt: new Date().toISOString() };
  // A desk that was deleted, shrunk off the grid or made the teacher desk takes
  // its students' seats with it. Drop them from the STORED seating in the same
  // write: left behind, they counted as seated with no desk, and came back to
  // their old seat if that desk id ever offered seats again. They are simply
  // unseated now. Returns how many, so the teacher is told.
  const live = new Set(own.layout.desks.flatMap(seatIdsOf));
  const orphaned = Object.keys(own.seating ?? {}).filter((seatId) => !live.has(seatId));
  for (const seatId of orphaned) delete own.seating[seatId];
  persist();
  return { unseated: orphaned.length };
}

// ---- "Copy this layout to your other classes" (owner's ruling, 16 Nov 2026) ----
// As firestore.js, on the fixture data: the same shapes, the same results. One
// user and no other tab, so there is no stale check here (the emulator proves it).

export async function listCopyTargets(classId, userId = currentUserId) {
  const data = await load();
  const set = data.sets.find((s) => s.id === Number(classId));
  if (!set || !set.teacherIds.includes(userId)) {
    throw new Error("Not permitted: only the class teacher can change its layout");
  }
  const roomName = (id) => (id == null ? null : data.rooms.find((r) => r.id === id)?.name ?? null);
  const names = Object.fromEntries(data.staff.map((p) => [p.id, p.fullName]));
  const shape = (s) => ({ id: s.id, code: s.code, name: s.name, roomId: data.classes[s.id]?.roomId ?? null,
                          teacherIds: s.teacherIds });
  const own = (s) => data.classes[s.id] ?? null;
  const stampOf = (c) => (c ? String(c.lastEditedAt ?? c.layout?.lastEditedAt ?? "none") : "absent");
  const src = own(set);
  return {
    staffId: userId,
    source: {
      set: shape(set), roomName: roomName(src?.roomId ?? null),
      layout: src?.layout ? normaliseLayout(src.layout) : null,
      seating: structuredClone(src?.seating ?? {}),
      rosterIds: (src?.students ?? []).map((st) => st.id),
      stamp: stampOf(src),
    },
    candidates: data.sets
      .filter((s) => s.id !== set.id && s.teacherIds.includes(userId))
      .map((s) => {
        const c = own(s);
        return {
          set: shape(s), roomName: roomName(c?.roomId ?? null),
          doc: c ? { layout: c.layout ? normaliseLayout(c.layout) : null, seating: structuredClone(c.seating ?? {}) } : null,
          rosterIds: (c?.students ?? []).map((st) => st.id),
          staffNames: names,
          stamp: stampOf(c),
        };
      }),
  };
}

export async function otherClassCount(classId, userId = currentUserId) {
  const { sets } = await load();
  const set = sets.find((s) => s.id === Number(classId));
  if (!set || !set.teacherIds.includes(userId)) return 0;
  return sets.filter((s) => s.id !== set.id && s.teacherIds.includes(userId)).length;
}

export async function copyLayoutTo(classId, writes, _sourceStamp, userId = currentUserId) {
  const data = await load();
  const set = data.sets.find((s) => s.id === Number(classId));
  if (!set || !set.teacherIds.includes(userId)) {
    throw new Error("Not permitted: only the class teacher can change its layout");
  }
  const now = new Date().toISOString();
  const results = [];
  for (const w of writes) {
    const target = data.sets.find((s) => s.id === Number(w.setId));
    const own = data.classes[w.setId];
    if (!target || !own || !target.teacherIds.includes(userId)) { results.push({ setId: w.setId, skipped: "refused" }); continue; }
    if (w.keepLayout && !own.layout) { results.push({ setId: w.setId, skipped: "changed" }); continue; }
    const before = liveSeating(own.seating, own.layout ? normaliseLayout(own.layout) : null);
    const seating = {};
    for (const [seatId, studentId] of Object.entries(w.seating ?? {})) {
      if (studentId != null) seating[seatId] = Number(studentId);
    }
    if (!w.keepLayout) {
      const { lastEditedBy: _b, lastEditedAt: _a, copiedFrom: _c, ...clean } = normaliseLayout(w.layout);
      own.layout = { ...clean, copiedFrom: String(w.layout.copiedFrom ?? set.name), lastEditedBy: userId, lastEditedAt: now };
    }
    own.seating = seating;
    own.lastEditedBy = userId;
    own.lastEditedAt = now;
    const after = new Set(Object.values(liveSeating(seating, normaliseLayout(own.layout))).map(Number));
    results.push({ setId: target.id, unseated: Object.values(before).filter((id) => !after.has(Number(id))).length });
  }
  persist();
  return results;
}

// ---- the mapper: upstream "set" + our record -> the app's "class" ----
//
// MIS calls a teaching group a "set". Staff call it a class. The translation
// happens HERE and nowhere else, so the UI never sees MIS vocabulary.

function toClass(set, own, userId) {
  // access: "owner"  teaches this class — may edit everything.
  //         "viewer" any other signed-in staff — read only, found via the filters.
  //
  // There is no coverage grant: anyone may be asked to cover any class, so a
  // covering teacher is simply a viewer who filters for the class. Every staff
  // member can view every class — a deliberate change from the original
  // "never blanket access" rule. See CLAUDE.md.
  const access = set.teacherIds.includes(userId) ? "owner" : "viewer";

  return {
    id: set.id,                       // = MIS setId
    code: set.code,                   // SetCode, e.g. "9A/Ma1"
    name: set.name,
    subjectId: set.subjectId,
    yearId: set.yearId,               // MIS year group, e.g. 9
    teacherIds: set.teacherIds,
    primaryTeacherId: set.primaryTeacherId,
    roomId: own?.roomId ?? null,      // ours: upstream has roomId only on /lessons
    students: own?.students ?? [],    // ours: upstream has no student list at all
    seating: own?.seating ?? {},      // ours
    access,
    canEditSeating: access === "owner",
  };
}

// The default list: only the classes this teacher actually teaches. Everything
// else is reachable by the filters, so the common case stays uncluttered — and
// a teacher covering someone else's class just filters for it.
export async function listClasses(userId = currentUserId) {
  const { sets, classes } = await load();
  return sets
    .map((s) => toClass(s, classes[s.id], userId))
    .filter((c) => c.access === "owner");
}

// Filter across ALL classes — including other teachers'. `teacherId`,
// `subjectId` and `yearId` each narrow to one value; any one alone is enough,
// and they combine. Sorted by year, then code, so the list reads like a
// timetable.
export async function filterClasses(
    { teacherId = null, subjectId = null, yearId = null, userId = currentUserId } = {}) {
  const { sets, classes } = await load();
  const num = (v) => (v == null || v === "" ? null : Number(v));
  const tid = num(teacherId), sid = num(subjectId), yid = num(yearId);
  if (tid === null && sid === null && yid === null) return [];   // nothing asked

  return sets
    .filter((s) => tid === null || s.teacherIds.includes(tid))
    .filter((s) => sid === null || s.subjectId === sid)
    .filter((s) => yid === null || s.yearId === yid)
    .map((s) => toClass(s, classes[s.id], userId))
    .sort((a, b) => a.yearId - b.yearId || a.code.localeCompare(b.code));
}

// Options for the Subject and Year filters: only values some class actually
// has, so no choice ever leads to an empty list. Subject names come from the
// upstream /subjects lookup; a set whose subject is missing from it is still
// findable by year and name, just not offered under a subject.
export async function listClassFilters() {
  const { sets, subjects = [] } = await load();
  const usedSubjects = new Set(sets.map((s) => s.subjectId));
  return {
    subjects: subjects
      .filter((s) => usedSubjects.has(s.id))
      .sort((a, b) => a.name.localeCompare(b.name)),
    years: [...new Set(sets.map((s) => s.yearId))].sort((a, b) => a - b),
  };
}

// Photos: a student with `photo: true` is shown a synthetic stand-in, chosen by
// id. Only for an open class, as on Firestore — the class cards (listClasses,
// filterClasses) never carry photoUrl. Copies, not the stored objects: those
// are persisted to localStorage. A student without a photo has no photoUrl key
// at all, so the view draws the placeholder.
const standinUrl = (id) =>
  new URL(`../../fixtures/photos/standin-${id % 8}.jpg`, import.meta.url).href;
const withPhotos = (students) =>
  students.map((s) => (s.photo === true ? { ...s, photoUrl: standinUrl(s.id) } : s));

export async function getClass(classId, userId = currentUserId) {
  const { sets, classes } = await load();
  const set = sets.find((s) => s.id === Number(classId));
  if (!set) return null;
  const cls = toClass(set, classes[set.id], userId);
  return { ...cls, students: withPhotos(cls.students) };
}

// ---- teacher preferences: the order of the My classes cards ----
// As firestore.js (teacherPrefs/{staffId}), kept in the fixture cache and
// persisted like the other fixture writes, so a refresh keeps it.

export async function getClassOrder(userId = currentUserId) {
  if (userId == null) return [];
  const ids = (await load()).classOrder?.[userId];
  return Array.isArray(ids) ? ids.filter(Number.isInteger) : [];
}

// `[]` means back to alphabetical.
export async function saveClassOrder(ids, userId = currentUserId) {
  if (userId == null) throw new Error("Not permitted: only a teacher can put their classes in their own order");
  const data = await load();
  data.classOrder ??= {};
  data.classOrder[userId] = (Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger);
  persist();
}

export async function saveSeating(classId, seating, userId = currentUserId) {
  const cls = await getClass(classId, userId);
  if (cls?.access !== "owner") {
    throw new Error("Not permitted: only the class teacher can change seating");
  }
  const own = (await load()).classes[classId];
  // Opening the class adopts its layout, so this cannot happen from the UI.
  // Refuse rather than guess: pinning whatever the layout would be NOW could be
  // a different copy from the one this seating was arranged on.
  if (!own.layout) {
    throw new Error("This class has no desk layout yet — reopen it and try again");
  }
  own.seating = seating;
  own.lastEditedBy = userId;
  own.lastEditedAt = new Date().toISOString();
  persist();
}
