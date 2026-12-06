// Generates synthetic development data. No real student names, ever.
import { seatIdsOf } from "../public/src/desks.js";
import { seatLabels } from "../public/src/ui/seat-labels.js";
// Run: node scripts/generate-fixtures.mjs
//
// The shape deliberately mirrors the real split we verified in
// another app/sync/transformers.py:
//
//   rooms[]        upstream, read-only  — MIS shape (int ids, buildingName)
//   sets[]         upstream, read-only  — MIS shape (no students, no roomId)
//   classes{}      OWNED by Seat Planner — students, seating and desk layout,
//                  keyed by setId. There is no shared room layout.
//
// Upstream has no students (privacy) and carries roomId only on /lessons, so both
// live on our side. See CLAUDE.md.

import { writeFileSync, mkdirSync } from "node:fs";

const FIRST = ["Amir","Lina","Omar","Sara","Yousef","Dana","Karim","Noor","Tariq",
  "Rania","Hadi","Zaid","Maya","Sami","Leen","Faris","Jana","Bilal","Aya","Nadim",
  "Salma","Rami","Hala","Ziad","Farah","Adam","Reem","Tamer","Lara","Basel"];
const LAST = ["Haddad","Khalil","Nasser","Aziz","Mansour","Sabbagh","Darwish",
  "Fakhoury","Barakat","Zahran","Odeh","Shami","Qasem","Murad","Jaber"];

// Support bands, sparse on purpose: MOST students have none, so the chart has
// to read well with only a few chips on it. Absent field = no band.
const BAND_CYCLE = [null, null, "A", null, null, "B", null, "C", null, null, "D", null];

let seq = 0;
const student = () => {
  seq++;
  // first/last as the import writes them (preferred name else forename; surname).
  // The seat shows a label built from them (src/ui/seat-labels.js).
  const first = FIRST[seq % FIRST.length], last = LAST[(seq * 7) % LAST.length];
  const s = {
    id: 40000 + seq,                                   // MIS pupil ids are ints
    name: `${first} ${last}`, first, last,
  };
  const band = BAND_CYCLE[seq % BAND_CYCLE.length];
  if (band) s.band = band;                             // synthetic, never real
  // Five of every six have a photo (a stand-in from public/fixtures/photos/,
  // chosen by id % 8); the rest keep the placeholder. Absent field = no photo.
  if (seq % 6 !== 0) s.photo = true;
  return s;
};

// Two made-up students for the hard cases of the seat label, with fixed ids
// outside the generated range so adding them renames nobody. Real pupils are in
// several classes, so each is in two: R. Haddad's 9A Mathematics and 8C English.
//   LONG_NAME   51 characters, seven words, one of 19 letters — the longest
//               real name has that shape. In 8C English it sits at a desk turned
//               45° on the room's edge (see TURNED_DESK).
//   THREE_WORDS a three-word name, seated near it in both classes.
// Ids are odd, so neither has an out-of-class visit (id % 4) to collide across
// its two classes.
const LONG_NAME = { id: 40501, name: "Noor Abdelrahmanalkhatib Yousef Abu Shanab Al Azizi",
                    first: "Noor", last: "Abdelrahmanalkhatib Yousef Abu Shanab Al Azizi", photo: true };
const THREE_WORDS = { id: 40503, name: "Rania Al Masri", first: "Rania", last: "Al Masri", photo: true };

// The seat label's tie-break, in 9A Mathematics: two Omars whose surnames both
// start with K (they show as "Omar Kh." / "Omar Ka."), and a two-word first
// name that clashes with nobody ("Abdel Rahman O."). The generated students
// add one more clash by chance: a "Rania Aziz" beside THREE_WORDS in 9A and
// 8C ("Rania Az." / "Rania Al.").
const OMAR_KH = { id: 40505, name: "Omar Khatib", first: "Omar", last: "Khatib", photo: true };
const OMAR_KA = { id: 40507, name: "Omar Karam", first: "Omar", last: "Karam", band: "B", photo: true };
const TWO_WORD_FIRST = { id: 40509, name: "Abdel Rahman Odeh", first: "Abdel Rahman", last: "Odeh", photo: true };
// A banded pupil on the other seat of 8C English's turned desk, so the band
// chip on a turned seat is always on screen (and in the sweep).
const TURNED_BANDED = { id: 40511, name: "Lina Haddad", first: "Lina", last: "Haddad", band: "A", photo: true };

// ---- upstream: /rooms (read-only, MIS shape) ----
const rooms = [
  { id: 142, name: "Room 204",      buildingId: 3, buildingName: "Secondary Block", hasLessons: true },
  { id: 143, name: "Room 108",      buildingId: 3, buildingName: "Secondary Block", hasLessons: true },
  { id: 207, name: "Science Lab 2", buildingId: 5, buildingName: "Science Wing",    hasLessons: true },
];

// ---- upstream: /staff (read-only, MIS shape) ----
const staff = [
  { id: 204, fullName: "R. Haddad",  email: "r.haddad@example.org" },
  { id: 317, fullName: "N. Barakat", email: "n.barakat@example.org" },
  { id: 455, fullName: "S. Odeh",    email: "s.odeh@example.org" },   // teaches nothing
  { id: 512, fullName: "L. Mansour", email: "l.mansour@example.org" },
];

// ---- upstream: /subjects (read-only lookup; real app reads subjectsDirectory/all) ----
// French has no class, so the Subject filter is seen to list only subjects that
// actually have one.
const subjects = [
  { id: 4,  name: "English" },
  { id: 8,  name: "History" },
  { id: 12, name: "Mathematics" },
  { id: 18, name: "Physics" },
  { id: 20, name: "Chemistry" },
  { id: 22, name: "Biology" },
  { id: 30, name: "Arabic" },
  { id: 40, name: "French" },
];

// ---- upstream: /sets (read-only, MIS shape — note: no students, no roomId) ----
//
// `teacherIds` stays an ARRAY because that is the real MIS shape — a set can
// be co-taught. The fixtures give every class exactly ONE teacher for now, so
// the app is exercised with a single owner per class; the code still handles
// several, and real data will contain them.
const sets = [
  { id: 881, code: "9A/Ma1",  name: "9A Mathematics", subjectId: 12, yearId: 9,  teacherIds: [204], primaryTeacherId: 204 },
  { id: 902, code: "10B/Ph1", name: "10B Physics",    subjectId: 18, yearId: 10, teacherIds: [317],      primaryTeacherId: 317 },
  { id: 745, code: "8C/En2",  name: "8C English",     subjectId: 4,  yearId: 8,  teacherIds: [204],      primaryTeacherId: 204 },
  // Enough more that Subject and Year filters have something to narrow: two
  // Maths sets in Year 9, three subjects in Year 10, and so on.
  { id: 911, code: "9B/Ma2",  name: "9B Mathematics",  subjectId: 12, yearId: 9,  teacherIds: [317], primaryTeacherId: 317 },
  { id: 870, code: "9C/Hi1",  name: "9C History",      subjectId: 8,  yearId: 9,  teacherIds: [204], primaryTeacherId: 204 },
  { id: 930, code: "10A/Ch1", name: "10A Chemistry",   subjectId: 20, yearId: 10, teacherIds: [317], primaryTeacherId: 317 },
  { id: 931, code: "10B/Bi1", name: "10B Biology",     subjectId: 22, yearId: 10, teacherIds: [512], primaryTeacherId: 512 },
  { id: 760, code: "8A/En1",  name: "8A English",      subjectId: 4,  yearId: 8,  teacherIds: [512], primaryTeacherId: 512 },
  { id: 961, code: "11A/Ph1", name: "11A Physics",     subjectId: 18, yearId: 11, teacherIds: [317], primaryTeacherId: 317 },
  { id: 640, code: "7C/Ar1",  name: "7C Arabic",       subjectId: 30, yearId: 7,  teacherIds: [512], primaryTeacherId: 512 },
  { id: 990, code: "12A/Ma1", name: "12A Mathematics", subjectId: 12, yearId: 12, teacherIds: [512], primaryTeacherId: 512 },
];

// ---- desk designs per room: each class gets its own COPY (see classes below) ----
//
// A desk is { id, r, c, rot, w, h, kind? } — a footprint in CELLS, seating w * h:
//   1x1  single, seats 1
//   2x1  double lengthways, seats 2      1x2  double end-on, seats 2
//   2x2  table, seats 4
// {r,c} is always the TOP-LEFT cell. Seats are `${deskId}#${i}` in reading
// order across then down.
//
// The grid is deliberately much larger than the furniture so there is room to
// arrange. boardEdge says which wall the board is on — that, plus independent
// rows/cols, is how a rectangular room is described.

let deskSeq = 0;
const desk = (r, c, w, h) => ({ id: `d${++deskSeq}`, r, c, rot: 0, w, h });

// The room's teacher desk: ordinary furniture that seats nobody. One per
// layout, and it never appears in seatIds below.
const teacherDesk = (r, c, w, h) => ({ ...desk(r, c, w, h), kind: "teacher" });

// Rows of lengthways doubles — the common secondary arrangement.
const doubleRows = (rows, pairsPerRow, startRow = 1, startCol = 1, gap = 1) => {
  const out = [];
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < pairsPerRow; j++)
      out.push(desk(startRow + i * 2, startCol + j * (2 + gap), 2, 1));
  return out;
};

const roomDesigns = {
  // 12 doubles = 24 seats
  142: { gridRows: 15, gridCols: 15, boardEdge: "top",
         desks: [teacherDesk(0, 0, 2, 1), ...doubleRows(4, 3)] },
  // 10 doubles = 20 seats
  143: { gridRows: 15, gridCols: 15, boardEdge: "top",
         desks: [teacherDesk(0, 0, 2, 1), ...doubleRows(5, 2)] },
  // a lab: four 4-seat tables plus singles down one side, board on the long wall
  207: { gridRows: 15, gridCols: 15, boardEdge: "left",
         desks: [
           teacherDesk(0, 1, 1, 2),          // board is on the left wall here
           desk(1, 3, 2, 2), desk(1, 7, 2, 2),
           desk(5, 3, 2, 2), desk(5, 7, 2, 2),
           ...Array.from({ length: 4 }, (_, i) => desk(1 + i * 2, 11, 1, 2)),
         ] },
};

// One desk turned 45° on the room's edge: Room 108's back-right double, in
// the last row and last column of its furniture. The seating chart crops to
// the desks, so that is where a turned desk overhangs the room. Every class in
// Room 108 gets it; 8C English seats LONG_NAME there.
const TURNED_DESK = roomDesigns[143].desks.find((d) => d.r === 9 && d.c === 4);
TURNED_DESK.rot = 45;

// Every seat a layout offers, in reading order.
const seatIds = (layout) =>
  layout.desks
    .slice()
    .sort((a, b) => a.r - b.r || a.c - b.c)
    .flatMap(seatIdsOf);

// ---- REFERENCE: student profiles (read-only, external source) ----
//
// Bands and behavioural strategies come from Google Sheets the school already
// maintains, synced in — Seat Planner never writes them. The adapter isn't
// built yet, so these fixtures stand in for it and are shaped exactly like what
// it will return: `{ band?, strategies[], examArrangements, source, syncedAt }`,
// or null when a student has no profile at all, which is the common case.
// `examArrangements` is `{ codes[], notes }` or null — most students have none.
//
// Every strategy below is invented. No real pupil, and no real SEN record, has
// ever been near this file.
const STRATEGIES = [
  "Seat within the front two rows; sightline to the board must stay clear.",
  "Give instructions one step at a time and check back before moving on.",
  "Allow a short settling period at the start of the lesson.",
  "Provide a printed task list rather than verbal-only instructions.",
  "Avoid seating directly beside the door or a window.",
  "Offer a movement break if focus drops part way through.",
  "Pre-warn before any change of activity.",
  "Check understanding in writing rather than by asking aloud in front of peers.",
];

const SYNCED_AT = new Date().toISOString();

// Codes from src/exam-arrangements.js. Realistic bundles, not random picks: a
// scribe comes with extra time, a reader with a separate room, and so on.
const EXAM_BUNDLES = [
  ["extraTime25"],
  ["extraTime25", "restBreaks"],
  ["extraTime25", "wpNoSc"],
  ["extraTime50", "reader", "separateRoom"],
  ["colouredOverlay", "largeFont"],
  ["bilingualDict"],
  ["extraTime25", "scribe", "smallerHall"],
];
const EXAM_NOTES = [
  "",
  "Prefers a seat near the front of the hall. Rest breaks taken outside the room.",
  "",
  "Reader for all papers except English Language reading sections.",
];

function buildProfiles(allStudents) {
  const profiles = {};
  for (const stu of allStudents) {
    // Most students have no exam arrangements either; roughly one in six do,
    // and some of those have them WITHOUT a band or strategies — so the card is
    // exercised with arrangements alone.
    const exam = stu.id % 6 === 0
      ? { codes: EXAM_BUNDLES[(stu.id / 6) % EXAM_BUNDLES.length],
          notes: EXAM_NOTES[(stu.id / 6) % EXAM_NOTES.length] }
      : null;

    // Most students have no profile. Those that do are mostly the banded ones,
    // plus one unbanded student so the card is exercised without a band too.
    const hasProfile = stu.band != null || stu.id % 11 === 0 || exam;
    if (!hasProfile) continue;
    const hasStrategies = stu.band != null || stu.id % 11 === 0;
    const n = (stu.id % 2) + 2;                      // two or three strategies
    profiles[stu.id] = {
      band: stu.band ?? null,
      strategies: hasStrategies
        ? Array.from({ length: n }, (_, i) => STRATEGIES[(stu.id + i * 3) % STRATEGIES.length])
        : [],
      examArrangements: exam,
      source: "SEN strategies sheet (synthetic)",
      syncedAt: SYNCED_AT,
    };
  }
  // One deliberate disagreement between the sheet and the pasted class list, so
  // the card's "these differ" path is exercised rather than assumed.
  const firstBanded = allStudents.find((s) => s.band === "A");
  if (firstBanded) profiles[firstBanded.id].band = "C";
  return profiles;
}

// ---- owned: out-of-class visits (append-only) ----
//
// Stored as MINUTES PAST MIDNIGHT, not timestamps, purely so the demo still
// shows "today" whenever you happen to open it — the fixture backend
// materialises them onto the current date. A fixture convenience only: the
// interface hands back real ISO timestamps, which is what the real store holds.
//
// `inMin: null` means still out. byUserId is on every entry because anyone
// signed in may log one — the person in the room is routinely not the owner.
// `reason` is "toilet" or "nurse", picked from the profile card.
function buildOutOfClassVisits(allStudents, roomForSet) {
  const visits = {};
  let seq = 0;
  for (const stu of allStudents) {
    if (stu.id % 4 !== 0) continue;                 // most students, most days, none
    const out = 540 + (stu.id % 7) * 23;            // spread across the morning
    const entries = [{ id: `t${++seq}`, classId: stu.classId, reason: "toilet", outMin: out,
                       inMin: out + 4 + (stu.id % 5), byUserId: 204 }];
    if (stu.id % 12 === 0) {                        // a second trip for a few
      const later = out + 120;
      entries.push({ id: `t${++seq}`, classId: stu.classId, reason: "nurse", outMin: later,
                     inMin: later + 6, byUserId: 317 });
    }
    visits[stu.id] = entries;
  }
  // One student still out, so the "out now" state is exercised rather than
  // assumed. Timed off the clock at generation so it reads as a live trip.
  const [outNow, gone] = allStudents.filter((s) => visits[s.id]);
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  if (outNow) {
    visits[outNow.id].push({ id: `t${++seq}`, classId: outNow.classId, reason: "toilet",
      outMin: nowMin - 6, inMin: null, byUserId: 204 });
  }
  // And one never marked back in, well past the hour, so "did not return" is
  // on screen from the start rather than an hour after generating.
  if (gone) {
    visits[gone.id].push({ id: `t${++seq}`, classId: gone.classId, reason: "nurse",
      outMin: nowMin - 75, inMin: null, byUserId: 317 });
  }
  return visits;
}

// ---- owned: class plans (students + seating, keyed by upstream setId) ----
// 881 and 902 both sit in room 142 — exercises Room != Class from day one.
const roomForSet = { 881: 142, 902: 142, 745: 143,
  911: 143, 870: 143, 930: 207, 931: 207, 760: 143, 961: 207, 640: 142, 990: 142 };

// 9C History (R. Haddad, Room 108) has never been laid out — it exercises the
// "start from a colleague's copy" path. Its seating still uses the room's desk
// ids, which the copy it is offered shares.
const NOT_LAID_OUT = new Set([870]);

const classes = {};
for (const s of sets) {
  const roomId = roomForSet[s.id];
  const slots = seatIds(roomDesigns[roomId]);
  const students = Array.from({ length: 18 }, student);
  const seating = {};
  students.slice(0, 14).forEach((stu, i) => { if (slots[i]) seating[slots[i]] = stu.id; });
  classes[s.id] = {
    setId: s.id, roomId, students, seating,
    // Every class owns its layout. NOT_LAID_OUT classes have none yet, so the
    // app offers them a copy of another class's layout in the same room.
    layout: NOT_LAID_OUT.has(s.id) ? null : {
      ...structuredClone(roomDesigns[roomId]),
      lastEditedBy: s.primaryTeacherId,
      lastEditedAt: new Date().toISOString(),
    },
    lastEditedBy: s.primaryTeacherId,
    lastEditedAt: new Date().toISOString(),
  };
}

// The two hard-case names (see LONG_NAME): in 9A Mathematics on the first two
// free seats, in 8C English at the turned desk, with the three-word name on the
// seat in front of it.
{
  const add = (setId, seats) => {
    const c = classes[setId];
    for (const [stu, seatId] of seats) {
      if (c.seating[seatId] != null) throw new Error(`seat ${seatId} in ${setId} is taken`);
      c.students.push({ ...stu });
      c.seating[seatId] = stu.id;
    }
  };
  const free881 = seatIds(roomDesigns[142]).filter((id) => classes[881].seating[id] == null);
  add(881, [[LONG_NAME, free881[0]], [THREE_WORDS, free881[1]],
            [OMAR_KH, free881[2]], [OMAR_KA, free881[3]], [TWO_WORD_FIRST, free881[4]]]);
  const front = roomDesigns[143].desks.find((d) => d.r === 7 && d.c === 4);
  add(745, [[LONG_NAME, `${TURNED_DESK.id}#1`], [THREE_WORDS, `${front.id}#1`],
            [TURNED_BANDED, `${TURNED_DESK.id}#0`]]);
}

mkdirSync("fixtures", { recursive: true });
const allStudents = Object.values(classes).flatMap(
  (c) => c.students.map((s) => ({ ...s, classId: c.setId })));
const studentProfiles = buildProfiles(allStudents);
const outOfClassVisits = buildOutOfClassVisits(allStudents, roomForSet);

writeFileSync(
  "public/fixtures/sample-data.json",
  JSON.stringify({ generatedAt: new Date().toISOString(), synthetic: true,
                   rooms, staff, subjects, sets, classes,
                   studentProfiles, outOfClassVisits }, null, 2)
);

console.log(`rooms:       ${rooms.length}`);
console.log(`staff:       ${staff.length}`);
console.log(`sets:        ${sets.length}`);
console.log(`layouts:     ${Object.values(classes).filter((c) => c.layout).length} of ${sets.length} classes`);
console.log(`students:    ${Object.values(classes).reduce((t, p) => t + p.students.length, 0)} (all synthetic)`);
console.log(`profiles:    ${Object.keys(studentProfiles).length} (synthetic strategies)`);
console.log(`out-of-class: ${Object.values(outOfClassVisits).flat().length} visits across ${Object.keys(outOfClassVisits).length} students`);
// Where the seat label needed more than the initial (synthetic names, safe to print).
for (const c of Object.values(classes)) {
  const labels = seatLabels(c.students);
  const tied = c.students.filter((st) => labels.get(st.id) !== `${st.first} ${st.last[0].toUpperCase()}.`);
  if (tied.length) console.log(`seat labels, class ${c.setId}: ${tied.map((st) => labels.get(st.id)).join(", ")}`);
}
console.log("wrote public/fixtures/sample-data.json");
