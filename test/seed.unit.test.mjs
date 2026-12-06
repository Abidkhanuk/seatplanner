import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { classDocsFromFixtures, visitDocsFromFixtures, seedSnapshot, signInHint, isLocalHost, SEED_ADMINS } from "../scripts/seed-emulator.mjs";
import { validateSnapshot, planFromSnapshot } from "../scripts/lib/snapshot.mjs";
import { REPO_ROOT } from "../scripts/import-snapshot.mjs";
import { externalLoads } from "../scripts/check.mjs";

const fx = JSON.parse(readFileSync(path.join(REPO_ROOT, "public/fixtures/sample-data.json"), "utf8"));
const NOW = "2026-11-10T12:00:00.000Z";

test("class docs: one per fixture class, contract shape, no students", () => {
  const docs = classDocsFromFixtures(fx, { now: NOW });
  assert.equal(docs.length, Object.keys(fx.classes).length);
  const d = docs.find((x) => x.path === "classes/881").data;
  assert.deepEqual(Object.keys(d).sort(), ["lastEditedAt", "lastEditedBy", "layout", "seating", "setId"]);
  assert.equal(d.setId, 881);
  assert.equal(d.lastEditedBy, 204);
  assert.deepEqual(d.seating, fx.classes[881].seating);
  assert.ok(typeof d.lastEditedAt.__time === "string");
  assert.ok(typeof d.layout.lastEditedAt.__time === "string");
  assert.ok(d.layout.desks.length > 0);
});
test("class docs: an unlaid-out class stays layout null", () => {
  const docs = classDocsFromFixtures(fx, { now: NOW });
  const nulls = docs.filter((x) => x.data.layout === null);
  assert.equal(nulls.length, Object.values(fx.classes).filter((c) => !c.layout).length);
});
test("visits: small, dated today, one open", () => {
  const midnight = new Date(2026, 10, 10, 0, 0, 0, 0);
  const now = new Date(2026, 10, 10, 11, 0, 0, 0);
  const docs = visitDocsFromFixtures(fx, { midnight, now });
  assert.ok(docs.length >= 2 && docs.length <= 6);
  const closed = docs.filter((d) => d.data.in);
  for (const d of closed) {
    const out = new Date(d.data.out.__time);
    assert.equal(out.getDate(), 10);
    assert.ok(new Date(d.data.in.__time) > out);
    assert.ok(d.data.byEmail.endsWith("@example.org"));
  }
  const open = docs.filter((d) => d.data.in === null);
  assert.equal(open.length, 1);
  assert.equal(new Date(open[0].data.out.__time).getTime(), now.getTime() - 600000);
  assert.ok(docs.every((d) => d.path.startsWith("visits/seed-")));
});
test("seed snapshot validates and carries the two admins with no staff id", () => {
  const snap = seedSnapshot(fx, NOW);
  assert.deepEqual(validateSnapshot(snap).errors, []);
  const plan = planFromSnapshot(snap, { now: NOW });
  for (const a of SEED_ADMINS) {
    const doc = plan.find((d) => d.path === `access/${a.email}`).data;
    assert.deepEqual([doc.role, doc.staffId], ["admin", null]);
  }
});
test("sign-in hint names R. Haddad and his classes", () => {
  const h = signInHint(fx);
  assert.equal(h.email, "r.haddad@example.org");
  assert.ok(h.owned.includes("9A Mathematics"));
});
test("seed refuses non-local hosts", () => {
  assert.ok(isLocalHost("127.0.0.1:8080"));
  assert.ok(isLocalHost("localhost:8080"));
  assert.ok(!isLocalHost("firestore.googleapis.com:443"));
  assert.ok(!isLocalHost("10.0.0.5:8080"));
  assert.ok(!isLocalHost(undefined));
});
test("check: external script loads", () => {
  assert.deepEqual(externalLoads("public/index.html", '<script type="module" src="src/app.js"></script>'), []);
  assert.deepEqual(externalLoads("public/index.html", '<script src="https://cdn.evil.com/x.js"></script>'), ["https://cdn.evil.com/x.js"]);
  assert.deepEqual(externalLoads("public/index.html", '<script src="//cdn.evil.com/x.js"></script>'), ["//cdn.evil.com/x.js"]);
  assert.deepEqual(externalLoads("public/a.js", 'import { x } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js";'), []);
  assert.deepEqual(externalLoads("public/a.js", 'const m = await import("https://esm.sh/x");'), ["https://esm.sh/x"]);
  assert.deepEqual(externalLoads("public/a.js", 'import x from "https://unpkg.com/x";'), ["https://unpkg.com/x"]);
});
test("visits: a fixture visit with no inMin is seeded open (in: null), and only once it is past the limit", () => {
  const midnight = new Date(2026, 10, 10, 0, 0, 0, 0);
  const fx2 = { ...fx, outOfClassVisits: { 40164: [{ id: "x1", classId: 640, reason: "toilet", outMin: 558, inMin: null, byUserId: 204 }] } };
  const late = visitDocsFromFixtures(fx2, { midnight, now: new Date(2026, 10, 10, 11, 0, 0, 0) });
  const x1 = late.find((d) => d.path === "visits/seed-x1");
  assert.equal(x1.data.in, null);
  assert.ok(!("closedByEmail" in x1.data));
  assert.equal(new Date(x1.data.out.__time).getHours(), 9);
  // At 09:30 it would be a second student out now: left out, so seed-open is the only one.
  const early = visitDocsFromFixtures(fx2, { midnight, now: new Date(2026, 10, 10, 9, 30, 0, 0) });
  assert.ok(!early.some((d) => d.path === "visits/seed-x1"));
  assert.deepEqual(early.filter((d) => d.data.in === null).map((d) => d.path), ["visits/seed-open"]);
});
test("seed: a photos/{id} doc from the stand-ins for every fixture student with photo:true, none for the others", () => {
  const snap = seedSnapshot(fx, NOW);
  assert.deepEqual(validateSnapshot(snap).errors, []);
  const plan = planFromSnapshot(snap, { now: NOW });
  const students = Object.values(fx.classes).flatMap((c) => c.students);
  const want = [...new Set(students.filter((s) => s.photo === true).map((s) => s.id))].sort((a, b) => a - b);
  const without = students.filter((s) => s.photo !== true);
  assert.ok(want.length > 0, "some fixture students have photo: true");
  assert.ok(without.length > 0, "some fixture students have no photo");
  const photoDocs = plan.filter((d) => d.path.startsWith("photos/"));
  assert.deepEqual(photoDocs.map((d) => Number(d.path.slice("photos/".length))).sort((a, b) => a - b), want);
  for (const d of photoDocs) {
    const id = Number(d.path.slice("photos/".length));
    const standin = readFileSync(path.join(REPO_ROOT, `public/fixtures/photos/standin-${id % 8}.jpg`)).toString("base64");
    assert.deepEqual(d.data.jpeg, { __bytes: standin });
  }
  for (const s of without) assert.ok(!plan.some((d) => d.path === `photos/${s.id}`));
  // The importer derives the roster flag from the photos it wrote.
  const wanted = new Set(want);
  for (const r of plan.filter((d) => d.path.startsWith("rosters/"))) {
    for (const st of r.data.students) assert.equal(st.photo === true, wanted.has(st.id), `roster ${r.path}, student ${st.id}`);
  }
});
