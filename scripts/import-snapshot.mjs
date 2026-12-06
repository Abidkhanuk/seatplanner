#!/usr/bin/env node
/**
 * Seat Planner - load a snapshot into Firestore.
 *
 *   npm run import -- <snapshot.json>                              dry run, changes nothing
 *   npm run import -- <snapshot.json> --write [--project <your-project>] [--force]
 *
 * --write refuses to delete more than 20% of any synced collection (a truncated snapshot looks
 * like that) unless --force is given. A write that stops part-way leaves the import incomplete;
 * re-running the same command finishes it.
 * Replaces access (except manual rows), sets, rosters, studentProfiles, photos and directory/*. Deletes
 * synced docs no longer in the snapshot. Never reads or writes classes or visits.
 * Real data: keep the file in private/ (git-ignored) or outside the repo, and pass --project.
 * No key files: gcloud auth application-default login.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  validateSnapshot, planFromSnapshot, diffPlan, oversizeDocs, resolveSentinels, MAX_DOC_BYTES, SYNCED_COLLECTIONS,
} from "./lib/snapshot.mjs";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REAL_PROJECT = "<your-project>";
export const DEMO_PROJECT = "demo-seat-planner";
const BATCH = 400;
export const MAX_DELETE_SHARE = 0.2;
/** Collections where a mass delete means a truncated snapshot. directory/* is five fixed docs. */
export const GUARDED_COLLECTIONS = ["access", "sets", "rosters", "studentProfiles", "photos"];

export function parseImportArgs(argv) {
  let file = null, write = false, project = null, force = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--write") write = true;
    else if (a === "--force") force = true;
    else if (a === "--project") {
      project = argv[++i];
      if (!project || project.startsWith("--")) throw new Error("--project needs a project id, for example: --project <your-project>");
    } else if (a.startsWith("--")) throw new Error(`Unknown option ${a}.`);
    else if (file === null) file = a;
    else throw new Error(`Unexpected extra argument "${a}".`);
  }
  if (!file) throw new Error("Give the snapshot file, for example: npm run import -- private/snapshot.json");
  return { file, write, project, force };
}

/** Real data must never sit in the repo: only outside it, or under private/. */
export function snapshotLocationOk(file, repoRoot = REPO_ROOT) {
  const abs = path.resolve(file);
  const rel = path.relative(repoRoot, abs);
  const outside = rel.startsWith("..") || path.isAbsolute(rel);
  return outside || rel.split(path.sep)[0] === "private";
}

/** Any snapshot not built from the fixtures may hold real data, dry run or not. null when fine. */
export function locationRefusal({ file, source, repoRoot = REPO_ROOT }) {
  if (source === "fixtures" || snapshotLocationOk(file, repoRoot)) return null;
  return "The snapshot file is inside the repo. Real student data must never sit in the repo: move it to private/ (git-ignored) or outside the repo.";
}

/** The rule for touching a non-emulator project. Returns null when fine, else the reason. */
export function realProjectRefusal({ file, projectExplicit, emulator, source, repoRoot = REPO_ROOT }) {
  if (emulator) return null;
  if (!projectExplicit) return "Writing to a real project needs --project <id> given explicitly (for example --project <your-project>).";
  if (source === "fixtures") return "This snapshot is built from the synthetic fixtures; it is never written to a real project.";
  if (!snapshotLocationOk(file, repoRoot)) {
    return "The snapshot file is inside the repo. Real student data must never sit in the repo: move it to private/ (git-ignored) or outside the repo.";
  }
  return null;
}

export const sizeProblems = (plan) =>
  oversizeDocs(plan, MAX_DOC_BYTES).map(({ path: p, bytes }) =>
    `${p} is ${(bytes / 1024).toFixed(0)} KB, over the ${MAX_DOC_BYTES / 1024} KB limit (Firestore stops at 1 MB). Split the data before importing.`);

const countBy = (docs) => {
  const c = {};
  for (const d of docs) { const k = d.path.split("/")[0]; c[k] = (c[k] ?? 0) + 1; }
  return c;
};
export const formatCounts = (c) => SYNCED_COLLECTIONS.filter((k) => c[k]).map((k) => `${c[k]} ${k}`).join(", ") || "nothing";

/** Read what is there now, from the synced collections only. classes and visits are never listed. */
export async function loadExisting(db) {
  const paths = [];
  const sources = new Map();
  for (const col of SYNCED_COLLECTIONS) {
    if (col === "access") {
      for (const d of (await db.collection("access").get()).docs) { paths.push(d.ref.path); sources.set(d.id, d.get("source")); }
    } else {
      for (const ref of await db.collection(col).listDocuments()) paths.push(ref.path);
    }
  }
  return { paths, sources };
}

/**
 * Collections where --write would delete more than MAX_DELETE_SHARE of the docs there now.
 * An empty collection never trips it.
 */
export function massDeletes(existingPaths, toDelete, share = MAX_DELETE_SHARE) {
  const count = (paths) => {
    const c = {};
    for (const p of paths) { const k = String(p).split("/")[0]; c[k] = (c[k] ?? 0) + 1; }
    return c;
  };
  const have = count(existingPaths), gone = count(toDelete);
  return GUARDED_COLLECTIONS
    .filter((k) => have[k] && (gone[k] ?? 0) > have[k] * share)
    .map((k) => ({ collection: k, existing: have[k], deleting: gone[k] }));
}
export const describeMassDeletes = (list) =>
  list.map(({ collection, existing, deleting }) =>
    `${collection}: would delete ${deleting} of ${existing} (${Math.round((deleting / existing) * 100)}%)`);

/**
 * Writes and deletes in batches of at most 400 operations. Batches are not one transaction: if
 * one fails, the error carries `.done` (operations already committed) and `.total`.
 */
export async function applyPlan(db, Timestamp, { toWrite, toDelete }) {
  let batch = db.batch();
  let n = 0, total = 0, done = 0;
  const all = toWrite.length + toDelete.length;
  const flush = async () => { if (n) { await batch.commit(); done += n; batch = db.batch(); n = 0; } };
  try {
    for (const d of toWrite) { batch.set(db.doc(d.path), resolveSentinels(d.data, Timestamp)); total++; if (++n >= BATCH) await flush(); }
    for (const p of toDelete) { batch.delete(db.doc(p)); total++; if (++n >= BATCH) await flush(); }
    await flush();
  } catch (e) {
    e.done = done; e.total = all;
    throw e;
  }
  return total;
}

export const incompleteMessage = (e) =>
  `THE IMPORT IS INCOMPLETE: ${e.done ?? "?"} of ${e.total ?? "?"} operations were written before Firestore stopped ` +
  `(${String(e.message ?? e)}). The rest — possibly including directory/* and the deletes, which go last — were not. ` +
  "Re-running the same command finishes it.";

export function describeDiff(diff) {
  const lines = [`  would write ${diff.toWrite.length} docs (${formatCounts(countBy(diff.toWrite))})`];
  lines.push(`  would delete ${diff.toDelete.length} docs no longer in the snapshot${diff.toDelete.length ? ` (${formatCounts(countBy(diff.toDelete.map((p) => ({ path: p }))))})` : ""}`);
  if (diff.keptManual.length) lines.push(`  keeping ${diff.keptManual.length} manual access rows untouched`);
  return lines;
}

async function main() {
  const fail = (m) => { console.error("\n✖ " + m + "\n"); process.exit(1); };
  let opts;
  try { opts = parseImportArgs(process.argv.slice(2)); } catch (e) { fail(e.message); }
  const emulator = !!process.env.FIRESTORE_EMULATOR_HOST;
  const project = emulator ? DEMO_PROJECT : (opts.project ?? REAL_PROJECT);
  process.env.GOOGLE_CLOUD_PROJECT = project; // process-scoped, never global
  process.env.GOOGLE_CLOUD_QUOTA_PROJECT = project;

  let snapshot;
  try { snapshot = JSON.parse(await readFile(opts.file, "utf8")); } catch (e) { fail(`Cannot read ${opts.file}: ${e.message}`); }
  // Before anything else, dry run included: anything not built from the fixtures may be real data.
  const misplaced = locationRefusal({ file: opts.file, source: snapshot?.source });
  if (misplaced) fail(misplaced);
  const { errors, warnings } = validateSnapshot(snapshot);
  for (const w of warnings) console.log(`  warning: ${w}`);
  if (errors.length) { console.error(`\n✖ The snapshot has ${errors.length} error${errors.length > 1 ? "s" : ""}; nothing imported:`); for (const e of errors) console.error(`  - ${e}`); process.exit(1); }

  const plan = planFromSnapshot(snapshot);
  const big = sizeProblems(plan);
  if (big.length) { console.error("\n✖ Document too large:"); for (const b of big) console.error("  - " + b); process.exit(1); }
  console.log(`\nSnapshot (${snapshot.source}, ${snapshot.generatedAt}) makes ${plan.length} docs: ${formatCounts(countBy(plan))}.`);

  const connect = emulator || opts.project;
  if (!connect) {
    if (opts.write) fail("--write needs either the emulator (FIRESTORE_EMULATOR_HOST) or an explicit --project <id>.");
    console.log("\nDry run, not connected: pass --project <id> to compare with what is stored. Nothing written.\n");
    return;
  }
  const refusal = realProjectRefusal({ file: opts.file, projectExplicit: !!opts.project, emulator, source: snapshot.source });
  if (refusal) fail(refusal);

  let admin;
  try { admin = (await import("firebase-admin")).default; } catch { fail("firebase-admin is not installed. Run:  npm install --include=dev"); }
  admin.initializeApp({ credential: admin.credential.applicationDefault(), projectId: project });
  const db = admin.firestore();
  try {
    const existing = await loadExisting(db);
    const diff = diffPlan(plan, existing.paths, existing.sources);
    console.log(`\nInto ${project}:`);
    for (const l of describeDiff(diff)) console.log(l);
    const mass = massDeletes(existing.paths, diff.toDelete);
    if (mass.length) {
      console.log(`\n  warning: this deletes more than ${MAX_DELETE_SHARE * 100}% of a collection — is the snapshot complete?`);
      for (const l of describeMassDeletes(mass)) console.log("    " + l);
    }
    if (!opts.write) { console.log("\nDry run: nothing written. Add --write to apply.\n"); return; }
    if (mass.length && !opts.force) {
      fail(`Not written: that many deletes usually means a truncated snapshot. Check it; if the deletes are right, run the same command with --force.\n  ${describeMassDeletes(mass).join("\n  ")}`);
    }
    let n;
    try { n = await applyPlan(db, admin.firestore.Timestamp, diff); }
    catch (e) { fail(incompleteMessage(e)); }
    console.log(`\n✔ ${n} operations done (${diff.toWrite.length} written, ${diff.toDelete.length} deleted).\n`);
  } catch (e) {
    const m = String(e.message ?? e);
    if (/reauth/i.test(m)) fail("Your Google sign-in has lapsed. Run  gcloud auth application-default login  in a terminal, then try again.");
    fail("Firestore refused the request - " + m);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
