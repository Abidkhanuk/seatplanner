// Firestore rules tests for Seat Planner. Run with: npm run test:rules
// Starts the Firestore emulator on a demo- project; nothing leaves this machine. Synthetic names only.
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, serverTimestamp, Timestamp, Bytes, setLogLevel, runTransaction } from "firebase/firestore";

setLogLevel("silent");
const rules = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
let env;

const TEACHER = "owen.teacher@example.org";     // staffId 204, teaches set 881
const OTHER = "olga.other@example.org";          // staffId 300, teaches set 882
const VIEWER = "vera.viewer@example.org";        // staffId null
const STUDENT = "sam.student@example.org";       // on the domain, not on the list
const OUTSIDER = "pat.outsider@example.com";    // not the school's domain (even if listed, must fail)

before(async () => { env = await initializeTestEnvironment({ projectId: "demo-seat-planner", firestore: { rules } }); });
after(async () => { await env.cleanup(); });

const asAdmin = fn => env.withSecurityRulesDisabled(ctx => fn(ctx.firestore()));
const put = (db, p, d) => setDoc(doc(db, ...p.split("/")), d);
const ref = (db, p) => doc(db, ...p.split("/"));

const as = (email, extra = {}) =>
  env.authenticatedContext("uid-" + email.split("@")[0].replace(/[^a-z0-9]/gi, ""), { email, email_verified: true, ...extra }).firestore();
const signedOut = () => env.unauthenticatedContext().firestore();
const unverified = () => as(TEACHER, { email_verified: false });
const mixedCase = () => as("Owen.Teacher@EXAMPLE.ORG");

const layout = (over = {}) => ({ gridRows: 10, gridCols: 12, boardEdge: "top", desks: [{ id: "d1", r: 0, c: 0, rot: 0, w: 1, h: 1 }], ...over });
const klass = (over = {}) => ({ setId: 881, seating: { "d1#0": 40163 }, layout: layout(), lastEditedBy: 204, lastEditedAt: serverTimestamp(), ...over });
const visit = (over = {}) => ({ studentId: 40163, classId: 881, reason: "toilet", out: serverTimestamp(), in: null, byStaffId: 204, byEmail: TEACHER, ...over });
const closing = (email, staffId, over = {}) => ({ in: serverTimestamp(), closedByEmail: email, closedByStaffId: staffId, ...over });

beforeEach(async () => {
  await env.clearFirestore();
  await asAdmin(async db => {
    const added = { role: "staff", source: "manual", addedBy: "test" };
    await put(db, "access/" + TEACHER, { staffId: 204, fullName: "Owen Teacher", ...added });
    await put(db, "access/" + OTHER, { staffId: 300, fullName: "Olga Other", ...added });
    await put(db, "access/" + VIEWER, { staffId: null, fullName: "Vera Viewer", ...added });
    await put(db, "access/" + OUTSIDER, { staffId: 1, fullName: "Pat Outsider", ...added });
    await put(db, "sets/881", { id: 881, code: "9A/Ma1", name: "9A Mathematics", teacherIds: [204], primaryTeacherId: 204, roomId: 142 });
    await put(db, "sets/882", { id: 882, code: "9B/Ma1", name: "9B Mathematics", teacherIds: [300], primaryTeacherId: 300, roomId: 142 });
    await put(db, "rosters/881", { setId: 881, students: [{ id: 40163, name: "Sami Example" }] });
    await put(db, "studentProfiles/40163", { strategies: [], examArrangements: null, source: "test" });
    await put(db, "directory/sets", { members: [], syncedAt: Timestamp.now() });
    await put(db, "classes/881", { setId: 881, seating: {}, layout: null, lastEditedBy: 204, lastEditedAt: Timestamp.now() });
    await put(db, "classes/882", { setId: 882, seating: {}, layout: null, lastEditedBy: 300, lastEditedAt: Timestamp.now() });
    await put(db, "visits/open1", { studentId: 40163, classId: 881, reason: "toilet", out: Timestamp.now(), in: null, byStaffId: 204, byEmail: TEACHER });
    await put(db, "visits/closed1", { studentId: 40163, classId: 881, reason: "nurse", out: Timestamp.now(), in: Timestamp.now(), byStaffId: 204, byEmail: TEACHER, closedByEmail: TEACHER, closedByStaffId: 204 });
    await put(db, "photos/40163", { jpeg: Bytes.fromUint8Array(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), syncedAt: Timestamp.now() });
    await put(db, "teacherPrefs/204", { classOrder: [881], updatedAt: Timestamp.now(), updatedByEmail: TEACHER });
    await put(db, "stray/x", { a: 1 });
  });
});

const READ_PATHS = ["sets/881", "rosters/881", "studentProfiles/40163", "directory/sets", "classes/881", "visits/open1"];
const LIST_COLLECTIONS = ["sets", "rosters", "studentProfiles", "directory", "classes", "visits"];
// A teacher's own preferences are not readable by every listed person (only by that teacher), so
// they join the "reads nothing" cases here rather than READ_PATHS, which the listed readers use too.
const REFUSED_READ_PATHS = [...READ_PATHS, "teacherPrefs/204"];

// ---- who gets in at all ----------------------------------------------------

const refused = [
  ["a signed-out user", signedOut],
  ["a school user not on the list (student-shaped address)", () => as(STUDENT)],
  ["an unverified email", unverified],
  ["a non-school email, even with an access doc", () => as(OUTSIDER)],
];
for (const [label, who] of refused) {
  test(`${label}: reads nothing and writes nothing`, async () => {
    const db = who();
    for (const p of REFUSED_READ_PATHS) await assertFails(getDoc(ref(db, p)));
    for (const c of LIST_COLLECTIONS) await assertFails(getDocs(collection(db, c)));
    await assertFails(getDocs(collection(db, "access")));
    await assertFails(setDoc(ref(db, "classes/881"), klass()));
    await assertFails(addVisit(db));
    await assertFails(updateDoc(ref(db, "visits/open1"), closing(TEACHER, 204)));
  });
}
const addVisit = db => setDoc(doc(collection(db, "visits")), visit());

test("a school user not on the list: own access doc simply does not exist; anyone else's is refused", async () => {
  const snap = await assertSucceeds(getDoc(ref(as(STUDENT), "access/" + STUDENT)));
  if (snap.exists()) throw new Error("expected no access doc");
  await assertFails(getDoc(ref(as(STUDENT), "access/" + TEACHER)));
});

// ---- access ------------------------------------------------------------------

test("access: a listed person gets only their own doc", async () => {
  await assertSucceeds(getDoc(ref(as(TEACHER), "access/" + TEACHER)));
  await assertSucceeds(getDoc(ref(mixedCase(), "access/" + TEACHER)));
  await assertFails(getDoc(ref(as(TEACHER), "access/" + OTHER)));
  await assertFails(getDoc(ref(as(VIEWER), "access/" + TEACHER)));
});
test("access: no listing, no writes, no deletes", async () => {
  const db = as(TEACHER);
  await assertFails(getDocs(collection(db, "access")));
  await assertFails(setDoc(ref(db, "access/" + TEACHER), { staffId: 204, role: "admin" }));
  await assertFails(updateDoc(ref(db, "access/" + TEACHER), { role: "admin" }));
  await assertFails(setDoc(ref(db, "access/" + STUDENT), { staffId: null }));
  await assertFails(deleteDoc(ref(db, "access/" + TEACHER)));
});

// ---- synced collections ------------------------------------------------------

for (const [label, who] of [["viewer", () => as(VIEWER)], ["owning teacher", () => as(TEACHER)], ["non-owner teacher", () => as(OTHER)]]) {
  test(`${label}: reads every synced and human-made collection`, async () => {
    const db = who();
    for (const p of READ_PATHS) await assertSucceeds(getDoc(ref(db, p)));
    for (const c of LIST_COLLECTIONS) await assertSucceeds(getDocs(collection(db, c)));
  });
  test(`${label}: cannot write any synced collection`, async () => {
    const db = who();
    for (const p of ["sets/881", "sets/999", "rosters/881", "studentProfiles/40163", "directory/sets", "directory/new"]) {
      await assertFails(setDoc(ref(db, p), { x: 1 }));
      await assertFails(deleteDoc(ref(db, p)));
    }
    await assertFails(updateDoc(ref(db, "sets/881"), { teacherIds: [300] }));
    await assertFails(updateDoc(ref(db, "rosters/881"), { students: [] }));
  });
}
test("a teacher cannot add themselves to a set's teacherIds to gain ownership", async () => {
  const db = as(OTHER);
  await assertFails(updateDoc(ref(db, "sets/881"), { teacherIds: [204, 300] }));
  await assertFails(setDoc(ref(db, "classes/881"), klass()));
});

// ---- classes: who may write ---------------------------------------------------

test("classes: the owning teacher can create-over and update their class", async () => {
  const db = as(TEACHER);
  await assertSucceeds(setDoc(ref(db, "classes/881"), klass()));
  await assertSucceeds(updateDoc(ref(db, "classes/881"), { seating: { "d1#0": 1 }, lastEditedAt: serverTimestamp() }));
  await assertSucceeds(setDoc(ref(db, "classes/881"), klass({ layout: null, seating: {} })));
  await assertSucceeds(setDoc(ref(mixedCase(), "classes/881"), klass()));
});
test("classes: the owner can create a class doc that does not exist yet", async () => {
  await asAdmin(db => deleteDoc(ref(db, "classes/881")));
  await assertSucceeds(setDoc(ref(as(TEACHER), "classes/881"), klass()));
});
test("classes: a viewer (staffId null) cannot write", async () => {
  await assertFails(setDoc(ref(as(VIEWER), "classes/881"), klass({ lastEditedBy: null })));
});
test("classes: a teacher who does not own the set cannot write it", async () => {
  const db = as(OTHER);
  await assertFails(setDoc(ref(db, "classes/881"), klass({ lastEditedBy: 300 })));
  await assertFails(updateDoc(ref(db, "classes/881"), { seating: {}, lastEditedBy: 300, lastEditedAt: serverTimestamp() }));
  await assertSucceeds(setDoc(ref(db, "classes/882"), klass({ setId: 882, lastEditedBy: 300 })));
});
test("classes: no sets doc means no class doc", async () => {
  await assertFails(setDoc(ref(as(TEACHER), "classes/999"), klass({ setId: 999 })));
});

// ---- classes: what may be written ----------------------------------------------

const badClass = [
  ["an extra top-level key", { extra: 1 }],
  ["a missing key", { seating: undefined }],
  ["a setId that is not the doc id", { setId: 882 }],
  ["a setId that is a string", { setId: "881" }],
  ["seating that is a list", { seating: [] }],
  ["gridRows 26", { layout: layout({ gridRows: 26 }) }],
  ["gridRows 0", { layout: layout({ gridRows: 0 }) }],
  ["gridCols 26", { layout: layout({ gridCols: 26 }) }],
  ["fractional gridRows", { layout: layout({ gridRows: 10.5 }) }],
  ["boardEdge middle", { layout: layout({ boardEdge: "middle" }) }],
  ["an extra layout key", { layout: layout({ evil: "x" }) }],
  ["a missing layout key", { layout: { gridRows: 5, gridCols: 5, boardEdge: "top" } }],
  ["desks that is not a list", { layout: layout({ desks: {} }) }],
  ["layout that is a string", { layout: "grid" }],
  ["a forged lastEditedBy", { lastEditedBy: 300 }],
  ["a null lastEditedBy", { lastEditedBy: null }],
  ["a client-chosen lastEditedAt", { lastEditedAt: Timestamp.fromMillis(Date.now() - 86400000) }],
  ["a string layout lastEditedAt", { layout: layout({ lastEditedAt: "2026-11-10T10:00:00Z" }) }],
  ["a numeric layout lastEditedAt", { layout: layout({ lastEditedAt: 1 }) }],
  ["a string layout lastEditedBy", { layout: layout({ lastEditedBy: "204" }) }],
];
for (const [label, over] of badClass) {
  test(`classes: refuses ${label}`, async () => {
    const data = klass(over);
    for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
    await assertFails(setDoc(ref(as(TEACHER), "classes/881"), data));
  });
}
test("classes: refuses desks over 625 and seating over 700", async () => {
  const db = as(TEACHER);
  const desks = n => Array.from({ length: n }, (_, i) => ({ id: "d" + i, r: 0, c: 0, rot: 0, w: 1, h: 1 }));
  await assertSucceeds(setDoc(ref(db, "classes/881"), klass({ layout: layout({ desks: desks(625) }) })));
  await assertFails(setDoc(ref(db, "classes/881"), klass({ layout: layout({ desks: desks(626) }) })));
  const seats = n => Object.fromEntries(Array.from({ length: n }, (_, i) => ["d" + i + "#0", i]));
  await assertSucceeds(setDoc(ref(db, "classes/881"), klass({ seating: seats(700) })));
  await assertFails(setDoc(ref(db, "classes/881"), klass({ seating: seats(701) })));
});
test("classes: accepts a layout with copiedFrom and the writer's own attribution", async () => {
  await assertSucceeds(setDoc(ref(as(TEACHER), "classes/881"), klass({ layout: layout({ copiedFrom: "882", lastEditedBy: 204, lastEditedAt: serverTimestamp() }) })));
  await assertSucceeds(setDoc(ref(as(TEACHER), "classes/881"), klass({ layout: layout({ copiedFrom: "882" }) })));   // an adopted copy: none
});
test("classes: a seating-only update carries a colleague-authored layout back unchanged", async () => {
  const drawn = layout({ lastEditedBy: 300, lastEditedAt: Timestamp.fromMillis(Date.now() - 86400000) });
  await asAdmin(db => put(db, "classes/881", { setId: 881, seating: {}, layout: drawn, lastEditedBy: 300, lastEditedAt: Timestamp.now() }));
  const db = as(TEACHER);
  await assertSucceeds(updateDoc(ref(db, "classes/881"), { seating: { "d1#0": 40163 }, lastEditedBy: 204, lastEditedAt: serverTimestamp() }));
  // ...and the whole doc written back with that layout as stored, as a transaction's set would
  const stored = (await getDoc(ref(db, "classes/881"))).data();
  await assertSucceeds(setDoc(ref(db, "classes/881"), klass({ seating: {}, layout: stored.layout })));
});
test("classes: refuses a forged layout.lastEditedBy", async () => {
  const db = as(TEACHER);
  await assertFails(setDoc(ref(db, "classes/881"), klass({ layout: layout({ lastEditedBy: 300 }) })));        // stored layout is null
  await asAdmin(db2 => put(db2, "classes/881", { setId: 881, seating: {}, layout: layout({ lastEditedBy: 300 }), lastEditedBy: 300, lastEditedAt: Timestamp.now() }));
  await assertFails(setDoc(ref(db, "classes/881"), klass({ layout: layout({ lastEditedBy: 999 }) })));        // neither me nor stored
  await asAdmin(db2 => deleteDoc(ref(db2, "classes/881")));
  await assertFails(setDoc(ref(db, "classes/881"), klass({ layout: layout({ lastEditedBy: 300 }) })));        // create: nothing stored
});
test("classes: a transaction-style create with serverTimestamp nested in the layout", async () => {
  await asAdmin(db => deleteDoc(ref(db, "classes/881")));
  const db = as(TEACHER);
  await assertSucceeds(runTransaction(db, async (tx) => {
    const snap = await tx.get(ref(db, "classes/881"));
    if (snap.exists()) throw new Error("expected no class doc");
    tx.set(ref(db, "classes/881"), klass({ layout: layout({ lastEditedBy: 204, lastEditedAt: serverTimestamp() }) }));
  }));
  const d = (await getDoc(ref(db, "classes/881"))).data();
  if (!(d.layout.lastEditedAt instanceof Timestamp)) throw new Error("layout.lastEditedAt was not stored as a timestamp");
});
test("classes: nobody deletes a class", async () => {
  await assertFails(deleteDoc(ref(as(TEACHER), "classes/881")));
  await assertFails(deleteDoc(ref(as(OTHER), "classes/881")));
  await assertFails(deleteDoc(ref(as(VIEWER), "classes/881")));
});

// ---- visits -----------------------------------------------------------------

test("visits: any listed person can create a correct visit", async () => {
  await assertSucceeds(addVisit(as(TEACHER)));
  await assertSucceeds(setDoc(doc(collection(as(OTHER), "visits")), visit({ byStaffId: 300, byEmail: OTHER })));
  await assertSucceeds(setDoc(doc(collection(as(VIEWER), "visits")), visit({ byStaffId: null, byEmail: VIEWER, reason: "nurse" })));
});
const badVisit = [
  ["a forged byEmail", { byEmail: OTHER }],
  ["a forged byStaffId", { byStaffId: 300 }],
  ["a null byStaffId for a teacher with a staffId", { byStaffId: null }],
  ["a client-chosen out", { out: Timestamp.fromMillis(Date.now() - 3600000) }],
  ["a numeric out", { out: Date.now() }],
  ["in already set", { in: Timestamp.now() }],
  ["a reason outside the list", { reason: "lunch" }],
  ["a string studentId", { studentId: "40163" }],
  ["a string classId", { classId: "881" }],
  ["an extra key", { note: "hi" }],
  ["closedByEmail on create", { closedByEmail: TEACHER }],
];
for (const [label, over] of badVisit) {
  test(`visits: refuses create with ${label}`, async () => {
    await assertFails(setDoc(doc(collection(as(TEACHER), "visits")), visit(over)));
  });
}
test("visits: refuses create missing a field", async () => {
  const v = visit(); delete v.reason;
  await assertFails(setDoc(doc(collection(as(TEACHER), "visits")), v));
});
test("visits: a viewer cannot forge a staffId", async () => {
  await assertFails(setDoc(doc(collection(as(VIEWER), "visits")), visit({ byEmail: VIEWER })));
});

test("visits: anyone listed can close an open visit correctly", async () => {
  await assertSucceeds(updateDoc(ref(as(TEACHER), "visits/open1"), closing(TEACHER, 204)));
  await asAdmin(db => put(db, "visits/open2", { studentId: 1, classId: 881, reason: "toilet", out: Timestamp.now(), in: null, byStaffId: 204, byEmail: TEACHER }));
  await assertSucceeds(updateDoc(ref(as(OTHER), "visits/open2"), closing(OTHER, 300)));
  await asAdmin(db => put(db, "visits/open3", { studentId: 1, classId: 881, reason: "toilet", out: Timestamp.now(), in: null, byStaffId: 204, byEmail: TEACHER }));
  await assertSucceeds(updateDoc(ref(as(VIEWER), "visits/open3"), closing(VIEWER, null)));
});
test("visits: refuses closing an already-closed visit", async () => {
  await assertFails(updateDoc(ref(as(TEACHER), "visits/closed1"), closing(TEACHER, 204)));
});
test("visits: refuses a close with forged closedBy or client-chosen in", async () => {
  const db = as(TEACHER);
  await assertFails(updateDoc(ref(db, "visits/open1"), closing(OTHER, 204)));
  await assertFails(updateDoc(ref(db, "visits/open1"), closing(TEACHER, 300)));
  await assertFails(updateDoc(ref(db, "visits/open1"), closing(TEACHER, 204, { in: Timestamp.fromMillis(Date.now() - 60000) })));
});
test("visits: refuses a close that also changes another field", async () => {
  const db = as(TEACHER);
  for (const extra of [{ out: serverTimestamp() }, { studentId: 99 }, { classId: 1 }, { reason: "nurse" }, { byEmail: OTHER }, { byStaffId: 300 }, { note: "x" }]) {
    await assertFails(updateDoc(ref(db, "visits/open1"), closing(TEACHER, 204, extra)));
  }
});
test("visits: refuses updates that are not a close", async () => {
  const db = as(TEACHER);
  await assertFails(updateDoc(ref(db, "visits/open1"), { out: serverTimestamp() }));
  await assertFails(updateDoc(ref(db, "visits/open1"), { studentId: 99 }));
  await assertFails(updateDoc(ref(db, "visits/open1"), { reason: "nurse" }));
  await assertFails(updateDoc(ref(db, "visits/closed1"), { reason: "toilet" }));
  await assertFails(updateDoc(ref(db, "visits/open1"), { in: serverTimestamp() })); // closedBy fields missing
});
test("visits: nobody deletes a visit", async () => {
  await assertFails(deleteDoc(ref(as(TEACHER), "visits/open1")));
  await assertFails(deleteDoc(ref(as(TEACHER), "visits/closed1")));
  await assertFails(deleteDoc(ref(as(VIEWER), "visits/open1")));
});

// ---- anything the contract does not name ----------------------------------------

test("an unnamed collection is denied for read and write, even to the owner", async () => {
  const db = as(TEACHER);
  await assertFails(getDoc(ref(db, "stray/x")));
  await assertFails(getDocs(collection(db, "stray")));
  await assertFails(setDoc(ref(db, "stray/y"), { a: 1 }));
  await assertFails(setDoc(ref(db, "roomLayouts/142"), { a: 1 }));
  await assertFails(deleteDoc(ref(db, "stray/x")));
  await assertFails(setDoc(ref(db, "classes/881/sub/x"), { a: 1 }));
});

// ---- photos: get one, never list, never write ------------------------------

const photoBytes = () => Bytes.fromUint8Array(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
const photoDoc = () => ({ jpeg: photoBytes(), syncedAt: Timestamp.now() });
const photoReaders = [
  ["viewer", () => as(VIEWER)],
  ["owning teacher", () => as(TEACHER)],
  ["non-owner teacher", () => as(OTHER)],
];
const photoRefused = [
  ["a signed-out user", signedOut],
  ["a school account not on the list (sam.student)", () => as(STUDENT)],
  ["an unverified email", unverified],
  ["a non-school account with an access doc", () => as(OUTSIDER)],
];

test("photos: viewer, owning teacher and non-owner teacher can get one photo", async () => {
  for (const [, who] of photoReaders) await assertSucceeds(getDoc(ref(who(), "photos/40163")));
});

test("photos: refused to a signed-out user, a school account not on the list (sam.student), an unverified email, and a non-school account with an access doc", async () => {
  for (const [, who] of photoRefused) await assertFails(getDoc(ref(who(), "photos/40163")));
});

test("photos: nobody lists the collection", async () => {
  for (const [, who] of [...photoReaders, ...photoRefused]) await assertFails(getDocs(collection(who(), "photos")));
});

test("photos: nobody creates, overwrites, updates or deletes", async () => {
  for (const [, who] of [...photoReaders, ...photoRefused]) {
    const db = who();
    await assertFails(setDoc(ref(db, "photos/99999"), photoDoc()));
    await assertFails(setDoc(ref(db, "photos/40163"), photoDoc()));
    await assertFails(updateDoc(ref(db, "photos/40163"), { syncedAt: Timestamp.now() }));
    await assertFails(deleteDoc(ref(db, "photos/40163")));
  }
});

// ---- teacherPrefs: a teacher's own class order, theirs alone ------------------

const prefs = (over = {}) => ({ classOrder: [881, 745], updatedAt: serverTimestamp(), updatedByEmail: TEACHER, ...over });
const SECOND = "owen.second@example.org";       // a second sign-in address of staffId 204

test("teacherPrefs: the owner creates, overwrites and gets their own", async () => {
  await asAdmin(db => deleteDoc(ref(db, "teacherPrefs/204")));
  const db = as(TEACHER);
  await assertSucceeds(setDoc(ref(db, "teacherPrefs/204"), prefs()));
  await assertSucceeds(setDoc(ref(db, "teacherPrefs/204"), prefs({ classOrder: [745, 881] })));
  await assertSucceeds(setDoc(ref(db, "teacherPrefs/204"), prefs({ classOrder: [] })));
  await assertSucceeds(getDoc(ref(db, "teacherPrefs/204")));
  await assertSucceeds(getDoc(ref(mixedCase(), "teacherPrefs/204")));
});
test("teacherPrefs: a second address with the same staffId reads and writes the same document", async () => {
  await asAdmin(db => put(db, "access/" + SECOND, { staffId: 204, fullName: "Owen Teacher", role: "staff", source: "manual", addedBy: "test" }));
  const db = as(SECOND);
  await assertSucceeds(getDoc(ref(db, "teacherPrefs/204")));
  await assertSucceeds(setDoc(ref(db, "teacherPrefs/204"), prefs({ updatedByEmail: SECOND })));
});
test("teacherPrefs: another teacher and a view-only person can neither get nor write someone else's", async () => {
  for (const [db, me] of [[as(OTHER), OTHER], [as(VIEWER), VIEWER]]) {
    await assertFails(getDoc(ref(db, "teacherPrefs/204")));
    await assertFails(setDoc(ref(db, "teacherPrefs/204"), prefs({ updatedByEmail: me })));
    await assertFails(updateDoc(ref(db, "teacherPrefs/204"), { classOrder: [], updatedAt: serverTimestamp(), updatedByEmail: me }));
  }
});
test("teacherPrefs: a view-only person (staffId null) writes no document at all", async () => {
  const db = as(VIEWER);
  for (const id of ["null", "0", "", "undefined", "300"].filter(Boolean)) {
    await assertFails(setDoc(ref(db, "teacherPrefs/" + id), prefs({ updatedByEmail: VIEWER })));
  }
});
test("teacherPrefs: refused shapes", async () => {
  const db = as(TEACHER), p = ref(db, "teacherPrefs/204");
  await assertFails(setDoc(p, prefs({ extra: 1 })));
  const { updatedByEmail, ...missing } = prefs();
  await assertFails(setDoc(p, missing));
  await assertFails(setDoc(p, prefs({ classOrder: "881,745" })));
  await assertFails(setDoc(p, prefs({ classOrder: { 0: 881 } })));
  await assertFails(setDoc(p, prefs({ classOrder: Array.from({ length: 201 }, (_, i) => i + 1) })));
  await assertSucceeds(setDoc(p, prefs({ classOrder: Array.from({ length: 200 }, (_, i) => i + 1) })));
  await assertFails(setDoc(p, prefs({ updatedAt: Timestamp.fromMillis(Date.now() - 86400000) })));
  await assertFails(setDoc(p, prefs({ updatedByEmail: OTHER })));
});
test("teacherPrefs: nobody lists the collection; nobody deletes a document", async () => {
  for (const db of [as(TEACHER), as(OTHER), as(VIEWER)]) {
    await assertFails(getDocs(collection(db, "teacherPrefs")));
    await assertFails(deleteDoc(ref(db, "teacherPrefs/204")));
  }
});

// ---- classes: "Copy to my other classes" (owner's ruling, 16 Nov 2026) --------------------------
// A copy is an ordinary classes/{setId} write by a teacher of that set: the source's desks, with
// copiedFrom and the copier's own attribution, the target's seating either kept (minus seats on
// desks that are gone) or replaced by the source's. One transaction per target. No rule changed.

const copied = (over = {}) => layout({
  desks: [{ id: "d1", r: 0, c: 0, rot: 0, w: 2, h: 1 }, { id: "d2", r: 2, c: 0, rot: 45, w: 1, h: 1 }],
  copiedFrom: "9A Mathematics", lastEditedBy: 204, lastEditedAt: serverTimestamp(), ...over });
async function copyTargets() {
  await asAdmin(async (db) => {
    await put(db, "sets/883", { id: 883, code: "9C/Ma1", name: "9C Mathematics", teacherIds: [204], primaryTeacherId: 204, roomId: 142 });
    await put(db, "sets/884", { id: 884, code: "9D/Ma1", name: "9D Mathematics", teacherIds: [300, 204], primaryTeacherId: 300, roomId: 142 });
    // 883 was drawn by its teacher before; 884's layout was last drawn by the colleague.
    await put(db, "classes/883", { setId: 883, seating: { "d1#0": 40163, "old#0": 40164 },
      layout: layout({ desks: [{ id: "old", r: 1, c: 1, rot: 0, w: 1, h: 1 }], lastEditedBy: 204, lastEditedAt: Timestamp.now() }),
      lastEditedBy: 204, lastEditedAt: Timestamp.now() });
    await put(db, "classes/884", { setId: 884, seating: { "x#0": 40163 },
      layout: layout({ desks: [{ id: "x", r: 3, c: 3, rot: 0, w: 1, h: 1 }], lastEditedBy: 300, lastEditedAt: Timestamp.now() }),
      lastEditedBy: 300, lastEditedAt: Timestamp.now() });
  });
}
const copyTx = (db, setId, data) => runTransaction(db, async (tx) => {
  await tx.get(ref(db, `classes/${setId}`));
  tx.set(ref(db, `classes/${setId}`), data);
});

test("copy: a teacher writes another set they teach, seating kept (minus lost desks)", async () => {
  await copyTargets();
  const db = as(TEACHER);
  await assertSucceeds(copyTx(db, 883, klass({ setId: 883, layout: copied(), seating: { "d1#0": 40163 } })));
  const d = (await getDoc(ref(db, "classes/883"))).data();
  if (d.layout.copiedFrom !== "9A Mathematics" || d.layout.lastEditedBy !== 204) throw new Error("copy not stored as written");
  if (!(d.layout.lastEditedAt instanceof Timestamp)) throw new Error("layout.lastEditedAt not a timestamp");
});
test("copy: a teacher writes another set they teach, seating replaced by the source's", async () => {
  await copyTargets();
  await assertSucceeds(copyTx(as(TEACHER), 883, klass({ setId: 883, layout: copied(), seating: { "d1#0": 40164, "d1#1": 40163, "d2#0": 40165 } })));
});
test("copy: a teacher writes a set they never had a doc for", async () => {
  await copyTargets();
  await asAdmin((db) => deleteDoc(ref(db, "classes/883")));
  await assertSucceeds(copyTx(as(TEACHER), 883, klass({ setId: 883, layout: copied(), seating: {} })));
});
test("copy: onto a shared set (two teacherIds), over the colleague's layout, by either teacher", async () => {
  await copyTargets();
  await assertSucceeds(copyTx(as(TEACHER), 884, klass({ setId: 884, layout: copied(), seating: {} })));
  await assertSucceeds(copyTx(as(TEACHER), 884, klass({ setId: 884, layout: copied(), seating: { "d1#0": 40163 } })));
  await assertSucceeds(copyTx(as(OTHER), 884, klass({ setId: 884, lastEditedBy: 300,
    layout: copied({ copiedFrom: "9B Mathematics", lastEditedBy: 300 }), seating: {} })));
});
test("copy: onto a set the teacher does not teach is refused; a view-only person is refused", async () => {
  await copyTargets();
  await assertFails(copyTx(as(TEACHER), 882, klass({ setId: 882, layout: copied(), seating: {} })));
  await assertFails(copyTx(as(OTHER), 883, klass({ setId: 883, lastEditedBy: 300,
    layout: copied({ lastEditedBy: 300 }), seating: {} })));
  await assertFails(copyTx(as(VIEWER), 883, klass({ setId: 883, lastEditedBy: null,
    layout: copied({ lastEditedBy: null }), seating: {} })));
  await assertFails(copyTx(as(VIEWER), 884, klass({ setId: 884, lastEditedBy: null, layout: copied(), seating: {} })));
});
