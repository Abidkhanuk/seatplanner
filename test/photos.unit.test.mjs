// Photos in the fixtures and the fixture backend: stand-ins for 5 of every 6 students, the
// 51-character name seated in R. Haddad's first class and at a turned desk on the edge of a
// second class's room, a three-word name beside it, and photoUrl only from getClass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { seatIdsOf } from "../public/src/desks.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(REPO_ROOT, "public/fixtures/sample-data.json");
const fx = JSON.parse(readFileSync(FIXTURE, "utf8"));
const LONG = "Noor Abdelrahmanalkhatib Yousef Abu Shanab Al Azizi";

const studentsOf = (setId) => fx.classes[setId].students;
const seatedIn = (setId, id) => Object.entries(fx.classes[setId].seating).filter(([, sid]) => sid === id).map(([seat]) => seat);
const deskOf = (setId, seatId) => fx.classes[setId].layout.desks.find((d) => seatIdsOf(d).includes(seatId));
// The seating chart crops to the furniture, so the room's edge is the desks' bounding box.
function onEdge(layout, d) {
  const r0 = Math.min(...layout.desks.map((x) => x.r)), c0 = Math.min(...layout.desks.map((x) => x.c));
  const r1 = Math.max(...layout.desks.map((x) => x.r + x.h - 1)), c1 = Math.max(...layout.desks.map((x) => x.c + x.w - 1));
  return d.r === r0 || d.c === c0 || d.r + d.h - 1 === r1 || d.c + d.w - 1 === c1;
}

test("fixtures: 5 of every 6 generated students have photo: true", () => {
  const all = Object.values(fx.classes).flatMap((c) => c.students);
  const ids = [...new Set(all.map((s) => s.id))];
  const withPhoto = ids.filter((id) => all.find((s) => s.id === id).photo === true);
  const ratio = withPhoto.length / ids.length;
  assert.ok(ratio > 0.8 && ratio < 0.87, `ratio ${ratio}`);
  for (const s of all) assert.ok(s.photo === true || !("photo" in s), `student ${s.id} has photo ${s.photo}`);
});

test("fixtures: the 51-character name, seated in R. Haddad's first class", () => {
  assert.equal(LONG.length, 51);
  assert.equal(LONG.split(" ").length, 7);
  assert.equal(Math.max(...LONG.split(" ").map((w) => w.length)), 19);
  const first = fx.sets.find((s) => s.teacherIds.includes(204));
  const stu = studentsOf(first.id).find((s) => s.name === LONG);
  assert.ok(stu, `${LONG} is in ${first.name}`);
  assert.equal(stu.photo, true);
  assert.equal(seatedIn(first.id, stu.id).length, 1, "seated there");
});

test("fixtures: the 51-character name also sits at a 45° desk on the room's edge in a second class, with a three-word name", () => {
  const first = fx.sets.find((s) => s.teacherIds.includes(204));
  const hits = [];
  for (const s of fx.sets) {
    if (s.id === first.id || !fx.classes[s.id].layout) continue;
    const stu = studentsOf(s.id).find((x) => x.name === LONG);
    if (!stu) continue;
    for (const seat of seatedIn(s.id, stu.id)) {
      const d = deskOf(s.id, seat);
      if (d.rot === 45 && onEdge(fx.classes[s.id].layout, d)) hits.push(s.id);
    }
  }
  assert.equal(hits.length, 1, "one second class seats the long name at a turned edge desk");
  const three = studentsOf(hits[0]).filter((x) => x.name.split(" ").length === 3);
  assert.ok(three.some((x) => seatedIn(hits[0], x.id).length === 1), "a three-word name is seated in that class");
});

test("fixtures: every stand-in a photo:true student maps to exists", () => {
  for (const s of Object.values(fx.classes).flatMap((c) => c.students)) {
    if (s.photo) assert.ok(existsSync(path.join(REPO_ROOT, `public/fixtures/photos/standin-${s.id % 8}.jpg`)));
  }
});

// ---- the fixture backend (fetch and localStorage stubbed: Node has neither for file: URLs) ----

globalThis.fetch = async (url) => ({ json: async () => JSON.parse(readFileSync(fileURLToPath(url), "utf8")) });
const data = await import("../public/src/data/fixtures.js");

test("fixtures.js: getClass gives a stand-in photoUrl to photo:true students and no key to the rest", async () => {
  const cls = await data.getClass(881);
  const raw = studentsOf(881);
  assert.equal(cls.students.length, raw.length);
  for (const stu of cls.students) {
    const src = raw.find((s) => s.id === stu.id);
    if (src.photo === true) {
      assert.equal(stu.photo, true);
      assert.match(stu.photoUrl, new RegExp(`/fixtures/photos/standin-${stu.id % 8}\\.jpg$`));
      assert.ok(existsSync(fileURLToPath(stu.photoUrl)));
    } else {
      assert.ok(!("photoUrl" in stu), `student ${stu.id} has no photoUrl key`);
    }
  }
  assert.ok(cls.students.some((s) => "photoUrl" in s), "some stand-ins");
  assert.ok(cls.students.some((s) => !("photoUrl" in s)), "some placeholders");
});

test("fixtures.js: listClasses and filterClasses carry no photoUrl, and getClass does not change stored students", async () => {
  await data.getClass(881);
  for (const c of [...await data.listClasses(), ...await data.filterClasses({ yearId: 9 })]) {
    for (const s of c.students) assert.ok(!("photoUrl" in s), `class ${c.id}, student ${s.id}`);
  }
});
