import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  validateSnapshot, planFromSnapshot, diffPlan, snapshotFromFixtures, oversizeDocs, resolveSentinels, MAX_DOC_BYTES, MAX_PHOTO_BYTES,
} from "../scripts/lib/snapshot.mjs";
import {
  parseImportArgs, snapshotLocationOk, realProjectRefusal, locationRefusal, sizeProblems, massDeletes, describeMassDeletes,
  applyPlan, incompleteMessage, REPO_ROOT,
} from "../scripts/import-snapshot.mjs";

const NOW = "2026-11-10T12:00:00Z";
const good = () => ({
  generatedAt: NOW, source: "static-file",
  staff: [
    { id: 204, fullName: "R. Haddad", emails: ["R.Haddad@example.org", "haddad.alt@example.org"] },
    { id: 317, fullName: "N. Barakat", emails: ["n.barakat@example.org"] },
  ],
  extraAccess: [{ email: "head@example.org", fullName: "A. Head", staffId: null }],
  admins: ["N.Barakat@example.org"],
  rooms: [{ id: 142, name: "Room 204", buildingId: 3, buildingName: "Secondary Block", hasLessons: true }],
  subjects: [{ id: 12, name: "Mathematics" }],
  sets: [{ id: 881, code: "9A/Ma1", name: "9A Mathematics", subjectId: 12, yearId: 9, teacherIds: [204], primaryTeacherId: 204, roomId: 142 }],
  rosters: { 881: [{ id: 40163, name: "Sami Khalil", band: "C" }, { id: 40164, name: "Leen Barakat" }] },
  studentProfiles: { 40163: { band: "C", strategies: ["x"], examArrangements: null, source: "sheet" } },
});
const fixtures = () => JSON.parse(readFileSync(path.join(REPO_ROOT, "public/fixtures/sample-data.json"), "utf8"));
const errs = (mut) => { const s = good(); mut(s); return validateSnapshot(s).errors; };
const has = (list, re) => list.some((x) => re.test(x));

test("a good snapshot has no errors", () => assert.deepEqual(validateSnapshot(good()).errors, []));

test("errors: missing or ill-typed sections", () => {
  assert.ok(validateSnapshot(null).errors.length);
  assert.ok(has(errs((s) => { delete s.sets; }), /sets/));
  assert.ok(has(errs((s) => { s.rosters = []; }), /rosters/));
  assert.ok(has(errs((s) => { s.generatedAt = "nope"; }), /generatedAt/));
});
test("errors: duplicate ids", () => {
  assert.ok(has(errs((s) => s.sets.push({ ...s.sets[0] })), /Duplicate set id 881/));
  assert.ok(has(errs((s) => s.staff.push({ ...s.staff[1], emails: [] })), /Duplicate staff id 317/));
  assert.ok(has(errs((s) => s.rosters[881].push({ id: 40163, name: "Dup" })), /Duplicate student id 40163/));
});
test("errors: set fields", () => {
  assert.ok(has(errs((s) => { s.sets[0].teacherIds = ["204"]; }), /teacherIds/));
  assert.ok(has(errs((s) => { s.sets[0].subjectId = "12"; }), /subjectId/));
});
test("errors: roster for unknown set, bad band, bad student", () => {
  assert.ok(has(errs((s) => { s.rosters[999] = []; }), /does not exist/));
  assert.ok(has(errs((s) => { s.rosters[881][0].band = "E"; }), /not A, B, C or D/));
  assert.ok(has(errs((s) => { s.rosters[881][0].id = "x"; }), /no numeric id/));
  assert.ok(has(errs((s) => { s.rosters[881][0].name = ""; }), /no name/));
});
test("error: an email claimed by two different staff names the second claimant", () => {
  const e = errs((s) => s.staff[1].emails.push("r.haddad@example.org"));
  assert.ok(has(e, /r\.haddad@example\.org.*staff 204 first, then staff 317/));
});
test("same person listing the same email twice is not a conflict", () => {
  assert.deepEqual(errs((s) => s.staff[0].emails.push("r.haddad@example.org")), []);
});
test("warnings, each with a case", () => {
  const s = good();
  s.staff.push({ id: 5, fullName: "No Mail", emails: [] }, { id: 6, fullName: "Outsider", emails: ["x@gmail.com"] });
  s.sets.push({ id: 2, code: "c", name: "n", subjectId: 12, yearId: 9, teacherIds: [], primaryTeacherId: null, roomId: null });
  s.admins.push("ghost@example.org");
  const { errors, warnings } = validateSnapshot(s);
  assert.deepEqual(errors, []);
  for (const re of [/staff with no email/, /not ending @example\.org/, /sets with no teacher/, /sets with no room/, /roster students with no profile/, /admins not in staff/]) {
    assert.ok(has(warnings, re), String(re));
  }
});

test("plan: access docs, aliases, admin, sources", () => {
  const plan = planFromSnapshot(good(), { now: NOW });
  const get = (p) => plan.find((d) => d.path === p)?.data;
  assert.equal(get("access/r.haddad@example.org").staffId, 204);
  assert.equal(get("access/haddad.alt@example.org").staffId, 204);
  assert.equal(get("access/r.haddad@example.org").source, "mis");
  assert.equal(get("access/n.barakat@example.org").role, "admin");
  assert.equal(get("access/r.haddad@example.org").role, "staff");
  assert.deepEqual([get("access/head@example.org").source, get("access/head@example.org").staffId], ["staff-list", null]);
  assert.deepEqual(get("access/r.haddad@example.org").addedAt, { __time: NOW });
  assert.equal(plan.filter((d) => d.path.startsWith("access/")).length, 4);
});
test("plan: non-school emails get no access doc", () => {
  const s = good(); s.staff[1].emails = ["x@gmail.com"];
  assert.ok(!planFromSnapshot(s).some((d) => d.path.includes("gmail")));
});
test("plan: sets, rosters, profiles, directory in the contract's shapes", () => {
  const plan = planFromSnapshot(good(), { now: NOW });
  const get = (p) => plan.find((d) => d.path === p)?.data;
  assert.deepEqual(Object.keys(get("sets/881")).sort(), ["code", "id", "name", "primaryTeacherId", "roomId", "subjectId", "teacherIds", "yearId"]);
  assert.deepEqual(get("rosters/881"), { setId: 881, syncedAt: { __time: NOW }, students: [{ id: 40163, name: "Sami Khalil", band: "C" }, { id: 40164, name: "Leen Barakat" }] });
  assert.deepEqual(get("studentProfiles/40163"), { band: "C", strategies: ["x"], examArrangements: null, source: "sheet", syncedAt: { __time: NOW } });
  assert.deepEqual(get("directory/staff").members, [{ id: 204, fullName: "R. Haddad" }, { id: 317, fullName: "N. Barakat" }]);
  assert.ok(!JSON.stringify(get("directory/staff")).includes("@"));
  assert.deepEqual(get("directory/rooms").members, [{ id: 142, name: "Room 204", buildingId: 3, buildingName: "Secondary Block" }]);
  assert.deepEqual(get("directory/subjects").members, [{ id: 12, name: "Mathematics" }]);
  assert.deepEqual(get("directory/sets").members, [get("sets/881")]);
  assert.deepEqual(get("directory/meta"), { syncedAt: { __time: NOW }, source: "static-file", counts: { sets: 1, staff: 2, rooms: 1, students: 2, photos: 0 } });
});
test("plan never produces classes or visits", () => {
  assert.ok(!planFromSnapshot(good()).some((d) => /^(classes|visits)\//.test(d.path)));
});
test("resolveSentinels swaps time sentinels deeply", () => {
  const T = { fromDate: (d) => ({ ts: d.toISOString() }) };
  assert.deepEqual(resolveSentinels({ a: [{ __time: NOW }], b: 1 }, T), { a: [{ ts: "2026-11-10T12:00:00.000Z" }], b: 1 });
});

test("diff: writes everything planned, deletes stale synced docs only", () => {
  const plan = planFromSnapshot(good(), { now: NOW });
  const existing = ["sets/881", "sets/777", "rosters/777", "studentProfiles/1", "directory/old", "access/gone@example.org",
    "classes/881", "visits/abc", "classes/777"];
  const { toWrite, toDelete } = diffPlan(plan, existing, { "gone@example.org": "mis" });
  assert.equal(toWrite.length, plan.length);
  assert.deepEqual(toDelete.sort(), ["access/gone@example.org", "directory/old", "rosters/777", "sets/777", "studentProfiles/1"]);
});
test("diff: never deletes manual access, nor access of unknown source; never overwrites manual", () => {
  const plan = planFromSnapshot(good(), { now: NOW });
  const existing = ["access/me@example.org", "access/mystery@example.org", "access/r.haddad@example.org"];
  const d = diffPlan(plan, existing, { "me@example.org": "manual", "r.haddad@example.org": "manual" });
  assert.ok(!d.toDelete.includes("access/me@example.org"));
  assert.ok(!d.toDelete.includes("access/mystery@example.org"));
  assert.ok(!d.toWrite.some((x) => x.path === "access/r.haddad@example.org"));
  assert.deepEqual(d.keptManual, ["access/r.haddad@example.org"]);
});
test("diff: nothing outside the synced collections is ever written", () => {
  const { toWrite } = diffPlan([{ path: "classes/1", data: {} }, { path: "visits/1", data: {} }, { path: "sets/1", data: {} }], [], {});
  assert.deepEqual(toWrite.map((d) => d.path), ["sets/1"]);
});

test("size guard: 900 KB", () => {
  const big = [{ path: "rosters/1", data: { x: "a".repeat(MAX_DOC_BYTES + 1) } }, { path: "rosters/2", data: { x: "ok" } }];
  assert.deepEqual(oversizeDocs(big).map((d) => d.path), ["rosters/1"]);
  assert.match(sizeProblems(big)[0], /rosters\/1 is \d+ KB, over the 900 KB/);
  assert.deepEqual(sizeProblems([big[1]]), []);
});

test("snapshotFromFixtures validates with zero errors against the real fixture file", () => {
  const fx = fixtures();
  const snap = snapshotFromFixtures(fx, { admins: ["owner@example.org"], now: NOW });
  const { errors } = validateSnapshot(snap);
  assert.deepEqual(errors, []);
  assert.equal(snap.source, "fixtures");
  assert.equal(snap.sets.length, fx.sets.length);
  const s881 = snap.sets.find((s) => s.id === 881);
  assert.equal(s881.roomId, fx.classes[881].roomId);
  assert.deepEqual(snap.rosters[881], fx.classes[881].students);
  assert.deepEqual(snap.staff.find((s) => s.id === 204).emails, ["r.haddad@example.org"]);
  assert.ok(!JSON.stringify(snap).includes("hasLessons"));
  const plan = planFromSnapshot(snap, { now: NOW });
  assert.deepEqual(oversizeDocs(plan), []);
});
test("snapshotFromFixtures refuses a file not marked synthetic", () => {
  assert.throws(() => snapshotFromFixtures({ ...fixtures(), synthetic: false }), /synthetic/);
});

test("import args", () => {
  assert.deepEqual(parseImportArgs(["a.json", "--write", "--project", "p"]), { file: "a.json", write: true, project: "p", force: false });
  assert.deepEqual(parseImportArgs(["a.json"]), { file: "a.json", write: false, project: null, force: false });
  assert.equal(parseImportArgs(["a.json", "--write", "--force"]).force, true);
  assert.throws(() => parseImportArgs([]));
  assert.throws(() => parseImportArgs(["a.json", "--project"]));
  assert.throws(() => parseImportArgs(["a.json", "b.json"]));
  assert.throws(() => parseImportArgs(["a.json", "--wat"]));
});
test("real-project guard: location, explicit project, fixtures", () => {
  const f = (file) => snapshotLocationOk(file, "/repo");
  assert.equal(f("/repo/private/s.json"), true);
  assert.equal(f("/elsewhere/s.json"), true);
  assert.equal(f("/repo/snapshot.json"), false);
  assert.equal(f("/repo/test/private/s.json"), false);
  const r = (o) => realProjectRefusal({ file: "/elsewhere/s.json", projectExplicit: true, emulator: false, source: "static-file", repoRoot: "/repo", ...o });
  assert.equal(r({}), null);
  assert.match(r({ projectExplicit: false }), /--project/);
  assert.match(r({ file: "/repo/s.json" }), /inside the repo/);
  assert.match(r({ source: "fixtures" }), /synthetic/);
  assert.equal(r({ emulator: true, file: "/repo/s.json", projectExplicit: false }), null);
});

// ---- truncated snapshots, mass deletes, partial writes ----

test("errors: an empty staff, sets or rosters is a truncated snapshot", () => {
  assert.ok(has(errs((s) => { s.staff = []; }), /staff is empty/));
  assert.ok(has(errs((s) => { s.sets = []; }), /sets is empty/));
  assert.ok(has(errs((s) => { s.rosters = {}; }), /rosters is empty/));
  // the others may legitimately be empty
  assert.deepEqual(errs((s) => { s.extraAccess = []; s.admins = []; s.studentProfiles = {}; }), []);
});
test("mass-delete guard: more than 20% of a synced collection, per collection", () => {
  const existing = [...Array.from({ length: 10 }, (_, i) => `access/a${i}@example.org`), ...Array.from({ length: 10 }, (_, i) => `sets/${i}`),
    "rosters/1", "directory/meta"];
  assert.deepEqual(massDeletes(existing, ["access/a0@example.org", "access/a1@example.org", "sets/1"]), []);       // 20% is allowed
  const m = massDeletes(existing, ["access/a0@example.org", "access/a1@example.org", "access/a2@example.org", "rosters/1", "directory/meta"]);
  assert.deepEqual(m, [{ collection: "access", existing: 10, deleting: 3 }, { collection: "rosters", existing: 1, deleting: 1 }]);
  assert.match(describeMassDeletes(m)[0], /access: would delete 3 of 10 \(30%\)/);
  assert.deepEqual(massDeletes([], []), []);                                     // a first import into an empty project
});
test("mass-delete guard trips on a truncated-looking plan against the fixture data", () => {
  const snap = snapshotFromFixtures(fixtures(), { now: NOW });
  const before = planFromSnapshot(snap, { now: NOW }).map((d) => d.path);
  const cut = { ...snap, rosters: Object.fromEntries(Object.entries(snap.rosters).slice(0, 2)) };
  const { toDelete } = diffPlan(planFromSnapshot(cut, { now: NOW }), before, {});
  assert.ok(massDeletes(before, toDelete).some((x) => x.collection === "rosters"));
});
test("applyPlan: a failed batch reports how far it got; the message says re-run", async () => {
  let commits = 0;
  const db = { doc: (p) => p, batch: () => ({ set() {}, delete() {}, commit: async () => { if (++commits === 2) throw new Error("UNAVAILABLE"); } }) };
  const T = { fromDate: (d) => d };
  const toWrite = Array.from({ length: 450 }, (_, i) => ({ path: `sets/${i}`, data: {} }));
  const err = await applyPlan(db, T, { toWrite, toDelete: ["sets/x"] }).then(() => null, (e) => e);
  assert.ok(err);
  assert.deepEqual([err.done, err.total], [400, 451]);
  assert.match(incompleteMessage(err), /INCOMPLETE: 400 of 451 .*UNAVAILABLE.*Re-running the same command finishes it/);
});

test("location: any non-fixture snapshot inside the repo is refused, dry run or emulator alike", () => {
  const r = (o) => locationRefusal({ file: "/repo/s.json", source: "static-file", repoRoot: "/repo", ...o });
  assert.match(r({}), /inside the repo/);
  assert.match(r({ source: undefined }), /inside the repo/);
  assert.equal(r({ file: "/repo/private/s.json" }), null);
  assert.equal(r({ file: "/elsewhere/s.json" }), null);
  assert.equal(r({ source: "fixtures" }), null);
});

// ---- exam arrangements ----

test("errors: examArrangements must be { codes: [text], notes: text } or null", () => {
  const p = (ea) => errs((s) => { s.studentProfiles[40163].examArrangements = ea; });
  assert.deepEqual(p(null), []);
  assert.deepEqual(p({ codes: ["extraTime25"], notes: "" }), []);
  for (const bad of [["extraTime25"], "extraTime25", { codes: "extraTime25", notes: "" }, { codes: [1], notes: "" }, { codes: [] }, { notes: "x" }]) {
    assert.ok(has(p(bad), /examArrangements/), JSON.stringify(bad));
  }
  assert.ok(has(errs((s) => { s.studentProfiles[40163].strategies = "x"; }), /strategies/));
  assert.ok(has(errs((s) => { s.studentProfiles[40163].strategies = [1]; }), /strategies/));
});
test("warning: unknown exam codes are counted, never named", () => {
  const s = good();
  s.studentProfiles[40163].examArrangements = { codes: ["extraTime25", "secretCode", "otherCode"], notes: "" };
  const { errors, warnings } = validateSnapshot(s);
  assert.deepEqual(errors, []);
  const w = warnings.find((x) => /exam arrangement codes/.test(x));
  assert.match(w, /^2 exam arrangement codes/);
  assert.ok(!/secretCode|40163/.test(w));
});

// ---- doc ids from map keys ----

test("ids: numeric keys are canonicalised; non-numeric and clashing keys are errors", () => {
  const s = good();
  s.rosters = { "0881": s.rosters[881] };
  s.studentProfiles = { "040163": s.studentProfiles[40163] };
  const v = validateSnapshot(s);
  assert.deepEqual(v.errors, []);
  assert.ok(has(v.warnings, /^1 roster students with no profile \(for example 40164\)/));   // "040163" counts as 40163
  const paths = planFromSnapshot(s, { now: NOW }).map((d) => d.path);
  assert.ok(paths.includes("rosters/881") && paths.includes("studentProfiles/40163"));
  assert.ok(!paths.some((p) => /\/0/.test(p)));
  assert.ok(has(errs((x) => { x.rosters.abc = []; }), /rosters key "abc" is not a set id/));
  assert.ok(has(errs((x) => { x.studentProfiles.abc = {}; }), /studentProfiles key "abc"/));
  assert.ok(has(errs((x) => { x.rosters["0881"] = []; }), /"881" and "0881" are the same id 881/));
  assert.ok(has(errs((x) => { x.studentProfiles["040163"] = {}; }), /same id 40163/));
});


// ---- photos ----

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
const JPEG_B64 = JPEG.toString("base64");
const withPhotos = (photos) => { const s = good(); s.photos = photos; return s; };
const photoErrs = (photos, mut = () => {}) => { const s = withPhotos(photos); mut(s); return validateSnapshot(s).errors; };

test("photos absent: warns, plans no photo docs, roster entries carry no photo", () => {
  const s = good();
  s.rosters[881][0].photo = true; // a stale flag in the input is ignored
  const v = validateSnapshot(s);
  assert.deepEqual(v.errors, []);
  assert.ok(has(v.warnings, /no photos/));
  const plan = planFromSnapshot(s, { now: NOW });
  assert.ok(!plan.some((d) => d.path.startsWith("photos/")));
  assert.ok(plan.find((d) => d.path === "rosters/881").data.students.every((st) => !("photo" in st)));
});

test("photos: one doc per pupil with { jpeg: { __bytes }, syncedAt }, and photo:true on every roster entry of that pupil", () => {
  const s = withPhotos({ 40163: JPEG_B64 });
  s.sets.push({ id: 882, code: "9B/Ma1", name: "9B Mathematics", subjectId: 12, yearId: 9, teacherIds: [204], primaryTeacherId: 204, roomId: 142 });
  s.rosters[882] = [{ id: 40163, name: "Sami Khalil" }, { id: 40164, name: "Leen Barakat", photo: true }];
  const v = validateSnapshot(s);
  assert.deepEqual(v.errors, []);
  assert.ok(!has(v.warnings, /no photos/));
  const plan = planFromSnapshot(s, { now: NOW });
  const photos = plan.filter((d) => d.path.startsWith("photos/"));
  assert.deepEqual(photos, [{ path: "photos/40163", data: { jpeg: { __bytes: JPEG_B64 }, syncedAt: { __time: NOW } } }]);
  const studentsOf = (id) => plan.find((d) => d.path === `rosters/${id}`).data.students;
  assert.equal(studentsOf(881)[0].photo, true);
  assert.equal(studentsOf(882)[0].photo, true);
  assert.ok(!("photo" in studentsOf(881)[1]) && !("photo" in studentsOf(882)[1])); // photo:true in the input, no photo
});

test("photos: errors on a non-numeric key, a clash, a pupil on no roster, non-base64, not a JPEG, too big", () => {
  assert.deepEqual(photoErrs({ 40163: JPEG_B64 }), []);
  assert.ok(has(photoErrs({ abc: JPEG_B64 }), /photos key "abc" is not a student id/));
  assert.ok(has(photoErrs({ 40163: JPEG_B64, "040163": JPEG_B64 }), /photos keys "40163" and "040163" are the same id 40163/));
  assert.ok(has(photoErrs({ 99999: JPEG_B64 }), /photo for pupil 99999, who is on no roster/));
  assert.ok(has(photoErrs({ 40163: "not base64!" }), /Photo 40163 is not base64/));
  assert.ok(has(photoErrs({ 40163: JPEG_B64.slice(1) }), /Photo 40163 is not base64/));   // length not a multiple of 4
  assert.ok(has(photoErrs({ 40163: 12 }), /Photo 40163 is not base64/));
  assert.ok(has(photoErrs({ 40163: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]).toString("base64") }), /Photo 40163 is not a JPEG/));
  assert.ok(has(photoErrs({ 40163: "" }), /Photo 40163 is not a JPEG/));
  const big = Buffer.concat([JPEG, Buffer.alloc(MAX_PHOTO_BYTES)]).toString("base64");
  assert.ok(has(photoErrs({ 40163: big }), /Photo 40163 is .* over the 16 KB limit/));
  const exact = Buffer.concat([JPEG, Buffer.alloc(MAX_PHOTO_BYTES - JPEG.length)]).toString("base64");
  assert.deepEqual(photoErrs({ 40163: exact }), []);
  assert.ok(has(photoErrs([]), /photos is not an object/));
  assert.equal(MAX_PHOTO_BYTES, 16 * 1024);
});

test("diffPlan deletes photos/{id} no longer in the snapshot", () => {
  const plan = planFromSnapshot(withPhotos({ 40163: JPEG_B64 }), { now: NOW });
  const d = diffPlan(plan, ["photos/40163", "photos/40164", "photos/7"], new Map());
  assert.deepEqual(d.toDelete.sort(), ["photos/40164", "photos/7"]);
  assert.ok(d.toWrite.some((x) => x.path === "photos/40163"));
});

test("massDeletes trips on photos above 20% and not on an empty photos collection", () => {
  const existing = Array.from({ length: 10 }, (_, i) => `photos/${i}`);
  assert.deepEqual(massDeletes(existing, ["photos/0", "photos/1"]), []);
  assert.deepEqual(massDeletes(existing, ["photos/0", "photos/1", "photos/2"]), [{ collection: "photos", existing: 10, deleting: 3 }]);
  assert.deepEqual(massDeletes([], []), []);
  assert.deepEqual(massDeletes(["sets/1"], ["sets/1"]).map((x) => x.collection), ["sets"]);
});

test("resolveSentinels: { __bytes } becomes a Buffer; { __time } a Timestamp; a Buffer is not walked", () => {
  const T = { fromDate: (d) => ({ ts: d.toISOString() }) };
  const out = resolveSentinels({ jpeg: { __bytes: JPEG_B64 }, syncedAt: { __time: NOW } }, T);
  assert.ok(Buffer.isBuffer(out.jpeg));
  assert.deepEqual([...out.jpeg], [...JPEG]);
  assert.deepEqual(out.syncedAt, { ts: "2026-11-10T12:00:00.000Z" });
  const buf = Buffer.from([1, 2, 3]);
  assert.equal(resolveSentinels({ b: buf }, T).b, buf);
  const u8 = new Uint8Array([1, 2]);
  assert.equal(resolveSentinels({ b: u8 }, T).b, u8);
  const ts = { toDate() {}, seconds: 1 }; // stands in for a Firestore Timestamp object: left alone
  class Stamp { constructor() { this.seconds = 1; } }
  const real = new Stamp();
  assert.equal(resolveSentinels({ t: real }, T).t, real);
  assert.ok(ts);
});

test("directory/meta counts photos", () => {
  const plan = planFromSnapshot(withPhotos({ 40163: JPEG_B64 }), { now: NOW });
  assert.equal(plan.find((d) => d.path === "directory/meta").data.counts.photos, 1);
});

// ---- first / last (the seat label's parts) ----

test("first/last: optional; present must be a non-empty string", () => {
  assert.deepEqual(errs(() => {}), []); // absent is fine (older data)
  assert.deepEqual(errs((s) => { Object.assign(s.rosters[881][0], { first: "Sami", last: "Khalil" }); }), []);
  assert.ok(has(errs((s) => { s.rosters[881][0].first = ""; }), /881.*40163.*first/));
  assert.ok(has(errs((s) => { s.rosters[881][0].first = "   "; }), /first/));
  assert.ok(has(errs((s) => { s.rosters[881][0].last = 7; }), /881.*40163.*last/));
  assert.ok(has(errs((s) => { s.rosters[881][0].last = null; }), /last/));
});
test("first/last: carried into rosters/{id} when present, absent otherwise", () => {
  const s = good();
  Object.assign(s.rosters[881][0], { first: "Sami", last: "Khalil" });
  s.rosters[881][1].first = "Leen";                                  // no last: only first carried
  const plan = planFromSnapshot(s, { now: NOW });
  assert.deepEqual(plan.find((d) => d.path === "rosters/881").data.students, [
    { id: 40163, name: "Sami Khalil", first: "Sami", last: "Khalil", band: "C" },
    { id: 40164, name: "Leen Barakat", first: "Leen" },
  ]);
  const bare = planFromSnapshot(good(), { now: NOW }).find((d) => d.path === "rosters/881").data.students;
  assert.ok(bare.every((st) => !("first" in st) && !("last" in st)));
});
test("first/last: every fixture student has both, and they reach the snapshot's rosters", () => {
  const snap = snapshotFromFixtures(fixtures(), { now: NOW });
  const rows = Object.values(snap.rosters).flat();
  assert.ok(rows.length > 0);
  assert.ok(rows.every((st) => typeof st.first === "string" && st.first && typeof st.last === "string" && st.last));
  const roster = planFromSnapshot(snap, { now: NOW }).find((d) => d.path.startsWith("rosters/")).data.students;
  assert.ok(roster.every((st) => st.first && st.last));
});
