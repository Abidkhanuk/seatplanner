#!/usr/bin/env node
/**
 * Seat Planner - fill the LOCAL emulator with the synthetic fixtures:  npm run seed
 *   terminal 1:  npm run serve        terminal 2:  npm run seed        then open http://127.0.0.1:5003
 * Only ever the emulator, project demo-seat-planner. Every person here is invented.
 */
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  validateSnapshot, planFromSnapshot, diffPlan, snapshotFromFixtures, resolveSentinels, oversizeDocs,
} from "./lib/snapshot.mjs";
import { REPO_ROOT, DEMO_PROJECT, loadExisting, applyPlan } from "./import-snapshot.mjs";
import { NO_RETURN_AFTER_MIN } from "../public/src/data/policy.js";

export const SEED_ADMINS = [
  { email: "owner@example.org", fullName: "M. the owner", staffId: null },
  { email: "developer@example.org", fullName: "A. Developer", staffId: null },
];
export const DEFAULT_EMULATOR_HOST = "127.0.0.1:8080";
export const FIXTURE_USER_ID = 204;

const stamp = (iso) => ({ __time: iso });

export const isLocalHost = (h) => /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(String(h ?? ""));

/** The synthetic stand-in a fixture student's photo is drawn from (the same one fixtures.js shows). */
export const standinPath = (id) => path.join(REPO_ROOT, `public/fixtures/photos/standin-${id % 8}.jpg`);

/**
 * The fixture snapshot, plus the two seed admins (no MIS record, so view only), plus a photo
 * for every fixture student with `photo: true`, from the stand-ins — so the emulator serves
 * photos/{id} as bytes, the way the live project does. The importer sets the roster flags from
 * these photos, not from the fixtures' own flags.
 */
export function seedSnapshot(fx, now) {
  const snap = snapshotFromFixtures(fx, { admins: SEED_ADMINS.map((a) => a.email), now });
  snap.extraAccess = SEED_ADMINS.map((a) => ({ ...a }));
  const photos = {};
  for (const c of Object.values(fx.classes ?? {})) {
    for (const st of c.students ?? []) {
      if (st.photo === true) photos[String(st.id)] ??= readFileSync(standinPath(st.id)).toString("base64");
    }
  }
  snap.photos = photos;
  return snap;
}

/** classes/{setId} docs in the contract's shape. The roster lives in rosters/, not here. */
export function classDocsFromFixtures(fx, { now = new Date().toISOString() } = {}) {
  const docs = [];
  for (const [setId, c] of Object.entries(fx.classes)) {
    const layout = c.layout
      ? {
          ...c.layout,
          ...(c.layout.lastEditedAt ? { lastEditedAt: stamp(c.layout.lastEditedAt) } : {}),
        }
      : null;
    docs.push({
      path: `classes/${setId}`,
      data: {
        setId: Number(setId),
        seating: { ...(c.seating ?? {}) },
        layout,
        lastEditedBy: c.lastEditedBy ?? fx.sets.find((s) => String(s.id) === setId)?.primaryTeacherId ?? null,
        lastEditedAt: stamp(c.lastEditedAt ?? now),
      },
    });
  }
  return docs;
}

/**
 * A few visits dated today. Fixture times are minutes past local midnight; `midnight` is a Date.
 * The last one is left open (out ten minutes ago) so the app shows a student who is out.
 * A fixture visit with no `inMin` never came back: it is seeded with `in: null`, and only once it
 * is older than NO_RETURN_AFTER_MIN, so it reads "did not return" and seed-open stays the one
 * student out now.
 */
export function visitDocsFromFixtures(fx, { midnight, now = new Date(), limit = 6 } = {}) {
  const emailOf = new Map(fx.staff.map((s) => [s.id, s.email]));
  const at = (min) => stamp(new Date(midnight.getTime() + min * 60000).toISOString());
  const docs = [];
  for (const [studentId, list] of Object.entries(fx.outOfClassVisits ?? {})) {
    for (const v of list) {
      if (docs.length >= limit - 1) break;
      const email = emailOf.get(v.byUserId) ?? "";
      const base = {
        studentId: Number(studentId), classId: v.classId, reason: v.reason,
        out: at(v.outMin), byStaffId: v.byUserId ?? null, byEmail: email,
      };
      if (v.inMin == null) {
        const outMs = midnight.getTime() + v.outMin * 60000;
        if (now.getTime() - outMs < NO_RETURN_AFTER_MIN * 60000) continue;  // would be "out now"
        docs.push({ path: `visits/seed-${v.id}`, data: { ...base, in: null } });
        continue;
      }
      docs.push({
        path: `visits/seed-${v.id}`,
        data: { ...base, in: at(v.inMin), closedByStaffId: v.byUserId ?? null, closedByEmail: email },
      });
    }
  }
  const open = Object.entries(fx.classes).find(([, c]) => c.students?.length);
  if (open) {
    const [setId, c] = open;
    const teacher = fx.sets.find((s) => String(s.id) === setId)?.primaryTeacherId ?? null;
    docs.push({
      path: "visits/seed-open",
      data: {
        studentId: c.students[0].id, classId: Number(setId), reason: "toilet",
        out: stamp(new Date(now.getTime() - 10 * 60000).toISOString()), in: null,
        byStaffId: teacher, byEmail: emailOf.get(teacher) ?? "",
      },
    });
  }
  return docs;
}

export function signInHint(fx) {
  const u = fx.staff.find((s) => s.id === FIXTURE_USER_ID);
  const owned = fx.sets.filter((s) => s.teacherIds.includes(FIXTURE_USER_ID)).map((s) => s.name);
  return { email: u?.email, name: u?.fullName, owned };
}

async function main() {
  const fail = (m) => { console.error("\n✖ " + m + "\n"); process.exit(1); };
  process.env.FIRESTORE_EMULATOR_HOST ||= DEFAULT_EMULATOR_HOST;
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (!isLocalHost(host)) fail(`seed only writes to a local emulator, and FIRESTORE_EMULATOR_HOST is "${host}".`);
  process.env.GOOGLE_CLOUD_PROJECT = DEMO_PROJECT;
  process.env.GOOGLE_CLOUD_QUOTA_PROJECT = DEMO_PROJECT;
  try { await fetch(`http://${host}/`, { signal: AbortSignal.timeout(2000) }); }
  catch { fail(`No Firestore emulator answering at ${host}. Start it first:  npm run serve`); }

  const fx = JSON.parse(await readFile(path.join(REPO_ROOT, "public/fixtures/sample-data.json"), "utf8"));
  const nowDate = new Date();
  const snap = seedSnapshot(fx, nowDate.toISOString());
  const { errors } = validateSnapshot(snap);
  if (errors.length) fail("The fixture snapshot is invalid: " + errors.join("; "));
  const plan = planFromSnapshot(snap, { now: nowDate.toISOString() });
  if (oversizeDocs(plan).length) fail("A seeded document is over the size limit.");

  const admin = (await import("firebase-admin")).default;
  admin.initializeApp({ projectId: DEMO_PROJECT });
  const db = admin.firestore();
  const { Timestamp } = admin.firestore;

  const existing = await loadExisting(db);
  const diff = diffPlan(plan, existing.paths, existing.sources);
  await applyPlan(db, Timestamp, diff);

  const midnight = new Date(nowDate); midnight.setHours(0, 0, 0, 0);
  const human = [
    ...classDocsFromFixtures(fx, { now: nowDate.toISOString() }),
    ...visitDocsFromFixtures(fx, { midnight, now: nowDate }),
  ];
  await applyPlan(db, Timestamp, { toWrite: human, toDelete: [] });

  const hint = signInHint(fx);
  console.log(`\nSeeded ${DEMO_PROJECT} at ${host}: ${diff.toWrite.length} synced docs, ${human.length} class and visit docs.`);
  console.log(`Admins (view only, no MIS record): ${SEED_ADMINS.map((a) => a.email).join(", ")}`);
  console.log(`\nIn the Auth emulator's sign-in window, use ${hint.email} (${hint.name}, staff ${FIXTURE_USER_ID}) to see owned classes:`);
  console.log(`  ${hint.owned.join(", ")}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
