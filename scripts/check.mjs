#!/usr/bin/env node
/**
 * Static checks for Seat Planner. Run before committing or deploying:  npm run check
 * Nothing here needs a network. Exits non-zero, listing every problem.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFile(path.join(ROOT, p), "utf8");
const problems = [];
const fail = (rule, detail) => problems.push({ rule, detail });

async function listFiles(dir, skip = []) {
  const out = [];
  async function walk(d) {
    let entries;
    try { entries = await readdir(path.join(ROOT, d)); } catch { return; }
    for (const e of entries) {
      if (skip.includes(e)) continue;
      const rel = path.posix.join(d, e);
      if ((await stat(path.join(ROOT, rel))).isDirectory()) await walk(rel);
      else out.push(rel);
    }
  }
  await walk(dir);
  return out;
}

const FIREBASE_CDN = "https://www.gstatic.com/firebasejs/";
const FIXTURE = "public/fixtures/sample-data.json";

/** Pure: script/module loads from anywhere but the Firebase CDN. Exported for tests. */
export function externalLoads(file, src) {
  const bad = [];
  const ok = (url) => url.startsWith(FIREBASE_CDN);
  const isRemote = (u) => /^(https?:)?\/\//i.test(u);
  if (/\.html$/.test(file)) {
    for (const m of src.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)) if (isRemote(m[1]) && !ok(m[1])) bad.push(m[1]);
    for (const m of src.matchAll(/<link\b[^>]*\brel\s*=\s*["']?modulepreload[^>]*\bhref\s*=\s*["']?([^"'\s>]+)/gi)) if (isRemote(m[1]) && !ok(m[1])) bad.push(m[1]);
  }
  if (/\.(js|html)$/.test(file)) {
    for (const m of src.matchAll(/\bimport\b[^;\n]*?\bfrom\s*["']((?:https?:)?\/\/[^"']+)["']/g)) if (!ok(m[1])) bad.push(m[1]);
    for (const m of src.matchAll(/\bimport\s*["']((?:https?:)?\/\/[^"']+)["']/g)) if (!ok(m[1])) bad.push(m[1]);
    for (const m of src.matchAll(/\bimport\s*\(\s*["']((?:https?:)?\/\/[^"']+)["']/g)) if (!ok(m[1])) bad.push(m[1]);
    for (const m of src.matchAll(/\bimportScripts\s*\(\s*["']((?:https?:)?\/\/[^"']+)["']/g)) if (!ok(m[1])) bad.push(m[1]);
  }
  return bad;
}

export async function runChecks() {
  /* 1 - no build step, no runtime packages */
  {
    const pkg = JSON.parse(await read("package.json"));
    if (Object.keys(pkg.dependencies || {}).length) fail("no build step", "package.json has runtime dependencies. The page loads none: move them to devDependencies.");
    if (pkg.scripts?.build) fail("no build step", "package.json defines a build script. The page is served exactly as committed.");
  }

  /* 2 - public/ holds only page files; only the fixture is JSON; scripts load only from the Firebase CDN */
  const served = await listFiles("public");
  for (const f of served) {
    if (f.endsWith(".json")) {
      if (f !== FIXTURE) fail("served files", `${f} is JSON under public/. Only ${FIXTURE} may be, and it is excluded from Hosting.`);
    } else if (/^public\/fixtures\/photos\/standin-\d\.jpg$/.test(f)) {
      // the synthetic stand-in photos (sync/make_standins.py); fixtures/** is excluded from Hosting, checked below
    } else if (!/\.(html|js|css|svg|png|md)$/.test(f)) {
      fail("served files", `${f} is in public/ but is not a page file (html, js, css, svg, png, or an md note, which Hosting never serves).`);
    }
    if (!/\.(html|js)$/.test(f)) continue;
    for (const url of externalLoads(f, await read(f))) fail("external origin", `${f} loads script or a module from ${url}. Only ${FIREBASE_CDN} is allowed.`);
  }

  /* 3 - Hosting serves public/ only, never data, docs or tests */
  {
    const fbj = JSON.parse(await read("firebase.json"));
    if (fbj.hosting?.public !== "public") fail("deploy config", `firebase.json hosting.public is "${fbj.hosting?.public}", expected "public".`);
    if (!(fbj.hosting?.ignore || []).includes("**/*.json")) fail("deploy config", 'firebase.json hosting.ignore no longer contains "**/*.json", so the fixtures would be served.');
    if (!(fbj.hosting?.ignore || []).includes("fixtures/**")) fail("deploy config", 'firebase.json hosting.ignore no longer contains "fixtures/**", so the stand-in photos would be served.');
    if (/"(pre|post)deploy"/.test(JSON.stringify(fbj))) fail("deploy config", "firebase.json has a predeploy or postdeploy hook.");
  }

  /* 4 - real student data stays out of the repo */
  {
    let gi = "";
    try { gi = await read(".gitignore"); } catch { fail("gitignore", ".gitignore is missing."); }
    if (!gi.split(/\r?\n/).some((l) => l.trim() === "private/")) fail("gitignore", ".gitignore does not contain private/, where real snapshots live.");
  }

  /* 5 - the fixtures say they are synthetic */
  try {
    if (JSON.parse(await read(FIXTURE)).synthetic !== true) fail("fixtures", `${FIXTURE} is not marked "synthetic": true.`);
  } catch (e) { fail("fixtures", `${FIXTURE} cannot be read as JSON (${e.message}).`); }

  /* 6 - no key files anywhere in the repo */
  for (const f of await listFiles(".", ["node_modules", ".git"])) {
    const base = path.posix.basename(f);
    if (/\.pem$/i.test(base) || /^service-account.*\.json$/i.test(base) || base === "credentials.json") fail("key files", `${f} is named like a key or credential file. Remove it from the repo.`);
  }
  return problems;
}

import { pathToFileURL } from "node:url";
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const list = await runChecks();
  if (list.length === 0) { console.log("\n✔ Checks passed.\n"); process.exit(0); }
  console.error(`\n✖ ${list.length} problem${list.length > 1 ? "s" : ""}:\n`);
  for (const { rule, detail } of list) console.error(`  [${rule}]\n    ${detail}\n`);
  process.exit(1);
}
