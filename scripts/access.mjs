#!/usr/bin/env node
/**
 * Seat Planner - manage the staff access list by hand.
 *
 *   npm run access -- list
 *   npm run access -- add <email> [--name "Full Name"] [--staff-id N] [--admin]
 *   npm run access -- remove <email>
 *
 * Options: --dry-run (touch nothing, needs no sign-in)   --by <name> (default: your login name)
 *
 * Rows made here have source "manual": the importer keeps them. Only @example.org addresses, in
 * lower case, because the rules look a person up by their lower-case email.
 * No key files: gcloud auth application-default login.
 */
import os from "node:os";
import { pathToFileURL } from "node:url";
import { resolveSentinels } from "./lib/snapshot.mjs";

const DOMAIN_RE = /^[a-z0-9._%+'-]+@example\.org$/;
export const COMMANDS = ["list", "add", "remove"];
export const PROJECT = process.env.FIRESTORE_EMULATOR_HOST ? "demo-seat-planner" : "<your-project>";

export function normaliseEmail(raw) {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("I need an email address, for example: npm run access -- add name@example.org");
  const email = raw.trim().toLowerCase();
  if (!DOMAIN_RE.test(email)) throw new Error(`"${email}" is not an @example.org address. Only staff accounts can be added.`);
  return email;
}

export function parseArgs(argv, username = os.userInfo().username) {
  const rest = [];
  let dry = false, by = null, name = null, staffId = null, admin = false;
  const value = (i, flag, hint) => {
    const v = argv[i];
    if (!v || v.startsWith("--")) throw new Error(`${flag} needs ${hint}`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") dry = true;
    else if (a === "--admin") admin = true;
    else if (a === "--by") by = value(++i, "--by", "a name, for example: --by the owner");
    else if (a === "--name") name = value(++i, "--name", 'a name, for example: --name "R. Haddad"');
    else if (a === "--staff-id") {
      const v = value(++i, "--staff-id", "a number, for example: --staff-id 204");
      if (!/^\d+$/.test(v)) throw new Error(`--staff-id must be a whole number, not "${v}".`);
      staffId = Number(v);
    } else if (a.startsWith("--")) throw new Error(`Unknown option ${a}.`);
    else rest.push(a);
  }
  const [command, rawEmail, ...extra] = rest;
  if (!command || !COMMANDS.includes(command)) throw new Error(`Unknown or missing command. Use one of: ${COMMANDS.join(", ")}`);
  if (extra.length) throw new Error(`Unexpected extra argument "${extra[0]}".`);
  if (command === "list") {
    if (rawEmail) throw new Error("list does not take an email address.");
    if (name !== null || staffId !== null || admin) throw new Error("list does not take --name, --staff-id or --admin.");
    return { command, email: null, name: null, staffId: null, admin: false, dry, by: by ?? username };
  }
  const email = normaliseEmail(rawEmail);
  if (command === "remove" && (name !== null || staffId !== null || admin)) throw new Error("remove does not take --name, --staff-id or --admin.");
  return { command, email, name, staffId, admin, dry, by: by ?? username };
}

/** The access/{email} document, in the data contract's shape. */
export function buildAccessDoc({ email, name, staffId, admin, by }, now = new Date().toISOString()) {
  return {
    staffId: staffId ?? null,
    fullName: name ?? email.split("@")[0],
    role: admin ? "admin" : "staff",
    source: "manual",
    addedAt: { __time: now },
    addedBy: by,
  };
}

/**
 * `add` on a row that already exists: keep its staffId and fullName unless --staff-id / --name
 * were given, so re-adding an imported teacher never makes them view-only. Returns the doc to
 * write and a line per value carried over (empty when nothing was kept).
 */
export function mergeAccessDoc(existing, opts, now = new Date().toISOString()) {
  if (!existing) return { doc: buildAccessDoc(opts, now), kept: [] };
  const kept = [];
  let { name, staffId } = opts;
  if (staffId == null && existing.staffId != null) { staffId = existing.staffId; kept.push(`staffId ${existing.staffId}`); }
  if (name == null && typeof existing.fullName === "string" && existing.fullName.trim()) {
    name = existing.fullName; kept.push(`name "${existing.fullName}"`);
  }
  return { doc: buildAccessDoc({ ...opts, name, staffId }, now), kept };
}

export const removalWarning = (source) =>
  source === "mis" || source === "staff-list"
    ? `This row came from the ${source} import, so it will come back on the next import. To keep them out, remove them from the source list.`
    : null;

export const formatRow = (id, v) =>
  [id, v.fullName ?? "", v.staffId ?? "-", v.role ?? "", v.source ?? ""].join("   ");

async function main() {
  process.env.GOOGLE_CLOUD_PROJECT = PROJECT;
  process.env.GOOGLE_CLOUD_QUOTA_PROJECT = PROJECT;
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error("\n✖ " + e.message + "\n"); process.exit(1); }

  if (o.dry) {
    if (o.command === "list") console.log("\n--dry-run: would list every access row. Nothing read.\n");
    else if (o.command === "add") {
      console.log(`\n--dry-run: would write access/${o.email} ${JSON.stringify(buildAccessDoc(o))}. Nothing written.`);
      console.log("  If that row already exists, its staffId and name are kept unless --staff-id / --name are given.\n");
    }
    else console.log(`\n--dry-run: would remove access/${o.email} (any source). Nothing written.\n`);
    return;
  }
  let admin;
  try { admin = (await import("firebase-admin")).default; } catch { console.error("\n✖ firebase-admin is not installed. Run:  npm install --include=dev\n"); process.exit(1); }
  admin.initializeApp({ credential: admin.credential.applicationDefault(), projectId: PROJECT });
  const db = admin.firestore();
  try {
    if (o.command === "list") {
      const snap = await db.collection("access").get();
      console.log(`\naccess in ${PROJECT} (${snap.size})\n  email   name   staffId   role   source`);
      for (const d of snap.docs.sort((a, b) => a.id.localeCompare(b.id))) console.log("  " + formatRow(d.id, d.data()));
      console.log("");
      return;
    }
    const ref = db.collection("access").doc(o.email);
    const existing = await ref.get();
    if (o.command === "add") {
      if (existing.exists && existing.get("source") !== "manual") console.log(`\nnote: ${o.email} was a ${existing.get("source")} row; it becomes manual and the importer will keep it.`);
      const { doc, kept } = mergeAccessDoc(existing.exists ? existing.data() : null, o);
      await ref.set(resolveSentinels(doc, admin.firestore.Timestamp));
      console.log(`\n✔ ${o.email} added${o.admin ? " as admin" : ""}.`);
      if (kept.length) console.log(`  kept from the existing row: ${kept.join(", ")}.`);
      if (doc.staffId == null) console.log("  No staffId, so this person is view only. Pass --staff-id N to let them edit their classes.");
      console.log("");
    } else {
      if (!existing.exists) { console.error(`\n✖ ${o.email} is not on the list, so there is nothing to remove.\n`); process.exit(1); }
      const warn = removalWarning(existing.get("source"));
      await ref.delete();
      console.log(`\n✔ ${o.email} removed.${warn ? "\n  warning: " + warn : ""}\n`);
    }
  } catch (e) {
    const m = String(e.message ?? e);
    if (/reauth/i.test(m)) console.error("\n✖ Your Google sign-in has lapsed. Run  gcloud auth application-default login  in a terminal, then try again.\n");
    else console.error("\n✖ Firestore refused the request - " + m + "\n");
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
