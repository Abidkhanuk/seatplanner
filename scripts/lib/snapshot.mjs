// Pure snapshot logic for Seat Planner: validate, plan, diff. No Firebase import, no I/O.
// The specification is docs/DATA-CONTRACT.md ("The snapshot — what every importer produces").
// Exam arrangement codes are the app's own list, so the importer warns about any the app would hide.
import { EXAM_ARRANGEMENTS } from "../../public/src/exam-arrangements.js";

// Timestamps are written as a sentinel { __time: "<ISO>" } and photo bytes as { __bytes: "<base64>" };
// resolveSentinels() swaps in real Firestore Timestamps and Buffers at write time, so everything
// here stays testable without Firebase.

export const DOMAIN = "@example.org";
export const BANDS = ["A", "B", "C", "D"];
export const MAX_DOC_BYTES = 900 * 1024;
export const MAX_PHOTO_BYTES = 16 * 1024;

/** Collections the importer owns. Anything else (classes, visits) is never read, written or deleted. */
export const SYNCED_COLLECTIONS = ["access", "sets", "rosters", "studentProfiles", "photos", "directory"];

const isNum = (n) => typeof n === "number" && Number.isFinite(n);
const isObj = (o) => o !== null && typeof o === "object" && !Array.isArray(o);
const isStr = (s) => typeof s === "string" && s.trim() !== "";
export const normEmail = (e) => String(e ?? "").trim().toLowerCase();
const stamp = (iso) => ({ __time: iso });
/** The doc id for a numeric map key: "0881" and "881" are the same set. Assumes /^\d+$/. */
export const canonicalId = (key) => String(Number(key));

const sample = (items, n = 5) => {
  const shown = items.slice(0, n).join(", ");
  return items.length > n ? `${shown} and ${items.length - n} more` : shown;
};

const isPlain = (o) => o !== null && typeof o === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(o));

/**
 * { __time } sentinels -> real Timestamps; { __bytes } sentinels -> Buffers (written as Firestore bytes).
 * `Timestamp` is firebase-admin's class, passed in. Only plain objects and arrays are walked, so a
 * Buffer, a Uint8Array or an existing Timestamp comes back untouched.
 */
export function resolveSentinels(value, Timestamp) {
  if (isPlain(value) && Object.keys(value).length === 1) {
    if (typeof value.__time === "string") return Timestamp.fromDate(new Date(value.__time));
    if (typeof value.__bytes === "string") return Buffer.from(value.__bytes, "base64");
  }
  if (Array.isArray(value)) return value.map((v) => resolveSentinels(v, Timestamp));
  if (isPlain(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveSentinels(v, Timestamp)]));
  return value;
}

// ---------------------------------------------------------------------------------------------
// validate

export function validateSnapshot(snapshot) {
  const errors = [];
  const warnings = [];
  if (!isObj(snapshot)) return { errors: ["The snapshot is not a JSON object."], warnings };

  if (!isStr(snapshot.generatedAt) || Number.isNaN(Date.parse(snapshot.generatedAt))) errors.push("generatedAt is missing or is not a date string.");
  if (!isStr(snapshot.source)) errors.push("source is missing or is not a string.");
  for (const k of ["staff", "extraAccess", "admins", "rooms", "subjects", "sets"]) {
    if (!Array.isArray(snapshot[k])) errors.push(`${k} is missing or is not a list.`);
  }
  for (const k of ["rosters", "studentProfiles"]) {
    if (!isObj(snapshot[k])) errors.push(`${k} is missing or is not an object.`);
  }
  // Present but empty: a truncated export. Importing it would delete every access row, set or roster.
  for (const k of ["staff", "sets"]) if (Array.isArray(snapshot[k]) && snapshot[k].length === 0) errors.push(`${k} is empty. A real export always has some; this looks truncated.`);
  if (isObj(snapshot.rosters) && Object.keys(snapshot.rosters).length === 0) errors.push("rosters is empty. A real export always has some; this looks truncated.");
  if (errors.length) return { errors, warnings }; // structure is wrong; deeper checks would only add noise

  // Map keys become doc ids, so two spellings of one number would write the same doc twice.
  const keyClashes = (label, obj) => {
    const seen = new Map();
    for (const key of Object.keys(obj)) {
      if (!/^\d+$/.test(key)) continue;
      const id = canonicalId(key);
      if (seen.has(id)) errors.push(`${label} keys "${seen.get(id)}" and "${key}" are the same id ${id}.`);
      else seen.set(id, key);
    }
  };
  keyClashes("rosters", snapshot.rosters);
  keyClashes("studentProfiles", snapshot.studentProfiles);
  const profileIds = new Set(Object.keys(snapshot.studentProfiles).filter((k) => /^\d+$/.test(k)).map(canonicalId));

  const dupes = (label, ids) => {
    const seen = new Set();
    for (const id of ids) {
      if (seen.has(id)) errors.push(`Duplicate ${label} id ${id}.`);
      seen.add(id);
    }
  };

  // staff
  const noEmail = [];
  const badDomain = [];
  snapshot.staff.forEach((s, i) => {
    if (!isObj(s) || !isNum(s.id)) { errors.push(`staff[${i}] has no numeric id.`); return; }
    if (!isStr(s.fullName)) errors.push(`Staff ${s.id} has no fullName.`);
    if (!Array.isArray(s.emails)) { errors.push(`Staff ${s.id} has no emails list (use [] for none).`); return; }
    const emails = s.emails.map(normEmail).filter(Boolean);
    if (emails.length === 0) noEmail.push(`${s.fullName ?? "?"} (${s.id})`);
    for (const e of emails) if (!e.endsWith(DOMAIN)) badDomain.push(`${e} (staff ${s.id})`);
  });
  dupes("staff", snapshot.staff.filter((s) => isObj(s) && isNum(s.id)).map((s) => s.id));

  snapshot.extraAccess.forEach((x, i) => {
    if (!isObj(x) || !isStr(x.email)) { errors.push(`extraAccess[${i}] has no email.`); return; }
    if (!isStr(x.fullName)) errors.push(`extraAccess ${x.email} has no fullName.`);
    if (x.staffId !== null && x.staffId !== undefined && !isNum(x.staffId)) errors.push(`extraAccess ${x.email} has a staffId that is neither a number nor null.`);
    if (!normEmail(x.email).endsWith(DOMAIN)) badDomain.push(`${normEmail(x.email)} (extraAccess)`);
  });
  snapshot.admins.forEach((a, i) => { if (!isStr(a)) errors.push(`admins[${i}] is not an email string.`); });

  // email claims: the first claimant keeps the address; a different person claiming it is an error
  const claimedBy = new Map(); // email -> { who, staffId }
  const claim = (emailRaw, staffId, who) => {
    const email = normEmail(emailRaw);
    if (!email) return;
    const prior = claimedBy.get(email);
    if (!prior) { claimedBy.set(email, { who, staffId }); return; }
    if (prior.staffId !== staffId) {
      errors.push(`Email ${email} is claimed by two different people: ${prior.who} first, then ${who}. The second claim is the error.`);
    }
  };
  for (const s of snapshot.staff) {
    if (isObj(s) && isNum(s.id) && Array.isArray(s.emails)) for (const e of s.emails) claim(e, s.id, `staff ${s.id}`);
  }
  for (const x of snapshot.extraAccess) {
    if (isObj(x) && isStr(x.email)) claim(x.email, isNum(x.staffId) ? x.staffId : null, `extraAccess ${x.staffId ?? "(no staff id)"}`);
  }
  const adminsNotListed = snapshot.admins.filter((a) => isStr(a) && !claimedBy.has(normEmail(a)));

  // rooms, subjects
  snapshot.rooms.forEach((r, i) => { if (!isObj(r) || !isNum(r.id) || !isStr(r.name)) errors.push(`rooms[${i}] needs a numeric id and a name.`); });
  dupes("room", snapshot.rooms.filter((r) => isObj(r) && isNum(r.id)).map((r) => r.id));
  snapshot.subjects.forEach((r, i) => { if (!isObj(r) || !isNum(r.id) || !isStr(r.name)) errors.push(`subjects[${i}] needs a numeric id and a name.`); });
  dupes("subject", snapshot.subjects.filter((r) => isObj(r) && isNum(r.id)).map((r) => r.id));

  // sets
  const noTeacher = [];
  const noRoom = [];
  const setIds = new Set();
  snapshot.sets.forEach((s, i) => {
    if (!isObj(s) || !isNum(s.id)) { errors.push(`sets[${i}] has no numeric id.`); return; }
    setIds.add(s.id);
    const tag = `Set ${s.id}`;
    if (!isStr(s.code) || !isStr(s.name)) errors.push(`${tag} needs a code and a name.`);
    if (!isNum(s.subjectId)) errors.push(`${tag} has a subjectId that is not a number.`);
    if (!isNum(s.yearId)) errors.push(`${tag} has a yearId that is not a number.`);
    if (!Array.isArray(s.teacherIds) || !s.teacherIds.every(isNum)) errors.push(`${tag} has teacherIds that are not a list of numbers.`);
    else if (s.teacherIds.length === 0) noTeacher.push(`${s.code ?? s.id}`);
    if (s.primaryTeacherId != null && !isNum(s.primaryTeacherId)) errors.push(`${tag} has a primaryTeacherId that is neither a number nor null.`);
    if (s.roomId != null && !isNum(s.roomId)) errors.push(`${tag} has a roomId that is neither a number nor null.`);
    if (s.roomId == null) noRoom.push(`${s.code ?? s.id}`);
  });
  dupes("set", snapshot.sets.filter((s) => isObj(s) && isNum(s.id)).map((s) => s.id));

  // rosters
  let noProfile = 0;
  const noProfileExamples = [];
  for (const [key, students] of Object.entries(snapshot.rosters)) {
    if (!/^\d+$/.test(key)) { errors.push(`rosters key "${key}" is not a set id.`); continue; }
    if (!setIds.has(Number(key))) { errors.push(`Roster "${key}" belongs to a set that does not exist.`); continue; }
    if (!Array.isArray(students)) { errors.push(`Roster ${key} is not a list of students.`); continue; }
    const seen = new Set();
    students.forEach((st, i) => {
      if (!isObj(st) || !isNum(st.id)) { errors.push(`Roster ${key}, entry ${i}: the student has no numeric id.`); return; }
      if (!isStr(st.name)) errors.push(`Roster ${key}: student ${st.id} has no name.`);
      // The seat label's parts (preferred name else forename; surname). Optional, never blank.
      for (const part of ["first", "last"]) {
        if (st[part] !== undefined && !isStr(st[part])) errors.push(`Roster ${key}: student ${st.id} has a ${part} that is not a non-empty string.`);
      }
      if (st.band !== undefined && !BANDS.includes(st.band)) errors.push(`Roster ${key}: student ${st.id} has band "${st.band}", which is not A, B, C or D.`);
      if (seen.has(st.id)) errors.push(`Duplicate student id ${st.id} in roster ${key}.`);
      seen.add(st.id);
      if (!profileIds.has(String(st.id))) { noProfile++; if (noProfileExamples.length < 3) noProfileExamples.push(st.id); }
    });
  }

  // photos: optional; { "<pupilId>": "<base64 JPEG>" }
  let photoCount = 0;
  if (snapshot.photos !== undefined) {
    if (!isObj(snapshot.photos)) errors.push("photos is not an object of pupil id to base64 JPEG.");
    else {
      keyClashes("photos", snapshot.photos);
      const rostered = new Set();
      for (const students of Object.values(snapshot.rosters)) if (Array.isArray(students)) for (const st of students) if (isObj(st) && isNum(st.id)) rostered.add(String(st.id));
      for (const [key, b64] of Object.entries(snapshot.photos)) {
        if (!/^\d+$/.test(key)) { errors.push(`photos key "${key}" is not a student id.`); continue; }
        photoCount++;
        const id = canonicalId(key);
        if (!rostered.has(id)) { errors.push(`There is a photo for pupil ${id}, who is on no roster.`); continue; }
        if (typeof b64 !== "string" || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) { errors.push(`Photo ${id} is not base64.`); continue; }
        const bytes = Buffer.from(b64, "base64");
        if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) errors.push(`Photo ${id} is not a JPEG (it does not start FF D8 FF).`);
        else if (bytes.length > MAX_PHOTO_BYTES) errors.push(`Photo ${id} is ${(bytes.length / 1024).toFixed(1)} KB, over the ${MAX_PHOTO_BYTES / 1024} KB limit.`);
      }
    }
  }

  // profiles
  let unknownCodes = 0;
  for (const [key, p] of Object.entries(snapshot.studentProfiles)) {
    if (!/^\d+$/.test(key)) { errors.push(`studentProfiles key "${key}" is not a student id.`); continue; }
    if (!isObj(p)) { errors.push(`Profile ${key} is not an object.`); continue; }
    if (p.band !== undefined && !BANDS.includes(p.band)) errors.push(`Profile ${key} has band "${p.band}", which is not A, B, C or D.`);
    if (p.strategies !== undefined && !(Array.isArray(p.strategies) && p.strategies.every((x) => typeof x === "string"))) errors.push(`Profile ${key} has strategies that are not a list of text.`);
    const ea = p.examArrangements;
    if (ea != null) {
      if (!isObj(ea) || !Array.isArray(ea.codes) || !ea.codes.every((c) => typeof c === "string") || typeof ea.notes !== "string") {
        errors.push(`Profile ${key} has examArrangements that are not { codes: [text], notes: text } or null.`);
      } else {
        unknownCodes += ea.codes.filter((c) => !Object.hasOwn(EXAM_ARRANGEMENTS, c)).length;
      }
    }
  }

  // warnings
  if (noEmail.length) warnings.push(`${noEmail.length} staff with no email, so they cannot sign in: ${sample(noEmail)}.`);
  if (badDomain.length) warnings.push(`${badDomain.length} emails not ending ${DOMAIN}, left out of access: ${sample(badDomain)}.`);
  if (noTeacher.length) warnings.push(`${noTeacher.length} sets with no teacher: ${sample(noTeacher)}.`);
  if (noRoom.length) warnings.push(`${noRoom.length} sets with no room: ${sample(noRoom)}.`);
  if (snapshot.photos === undefined || photoCount === 0) warnings.push("The snapshot has no photos, so importing it removes every stored photo.");
  if (noProfile) warnings.push(`${noProfile} roster students with no profile (for example ${noProfileExamples.join(", ")}).`);
  if (unknownCodes) warnings.push(`${unknownCodes} exam arrangement codes the app does not know; teachers will not see them. Add them to public/src/exam-arrangements.js or fix the source.`);
  if (adminsNotListed.length) warnings.push(`${adminsNotListed.length} admins not in staff or extraAccess, so they get no access row: ${sample(adminsNotListed)}.`);
  return { errors, warnings };
}

// ---------------------------------------------------------------------------------------------
// plan

const pickSet = (s) => ({
  id: s.id, code: s.code, name: s.name, subjectId: s.subjectId, yearId: s.yearId,
  teacherIds: [...s.teacherIds], primaryTeacherId: s.primaryTeacherId ?? null, roomId: s.roomId ?? null,
});

/**
 * Every document the snapshot produces, as { path, data }. Assumes the snapshot validated.
 * Addresses that are not @example.org are not given access. The first claimant of an address wins.
 */
export function planFromSnapshot(snapshot, { now = new Date().toISOString() } = {}) {
  const t = stamp(now);
  const docs = [];
  const admins = new Set(snapshot.admins.map(normEmail));

  const access = new Map();
  const addAccess = (emailRaw, fullName, staffId, source) => {
    const email = normEmail(emailRaw);
    if (!email.endsWith(DOMAIN) || access.has(email)) return;
    access.set(email, {
      staffId, fullName, role: admins.has(email) ? "admin" : "staff", source, addedAt: t, addedBy: "import-snapshot",
    });
  };
  for (const s of snapshot.staff) for (const e of s.emails) addAccess(e, s.fullName, s.id, "mis");
  for (const x of snapshot.extraAccess) addAccess(x.email, x.fullName, x.staffId ?? null, "staff-list");
  for (const [email, data] of access) docs.push({ path: `access/${email}`, data });

  const sets = snapshot.sets.map(pickSet);
  for (const s of sets) docs.push({ path: `sets/${s.id}`, data: s });

  const photoB64 = new Map(); // pupil id -> base64
  for (const [k, v] of Object.entries(isObj(snapshot.photos) ? snapshot.photos : {})) if (/^\d+$/.test(k)) photoB64.set(Number(k), v);
  const students = new Set();
  for (const [setId, list] of Object.entries(snapshot.rosters)) {
    const roster = list.map((st) => {
      students.add(st.id);
      const o = { id: st.id, name: st.name };
      if (st.first !== undefined) o.first = st.first;
      if (st.last !== undefined) o.last = st.last;
      if (st.band) o.band = st.band;
      if (photoB64.has(st.id)) o.photo = true; // derived from the snapshot's photos; any photo field in the input is ignored
      return o;
    });
    docs.push({ path: `rosters/${canonicalId(setId)}`, data: { setId: Number(setId), syncedAt: t, students: roster } });
  }

  for (const [id, p] of Object.entries(snapshot.studentProfiles)) {
    const data = {
      strategies: p.strategies ?? [], examArrangements: p.examArrangements ?? null,
      source: p.source ?? snapshot.source, syncedAt: t,
    };
    if (p.band) data.band = p.band;
    docs.push({ path: `studentProfiles/${canonicalId(id)}`, data });
  }

  for (const [id, b64] of [...photoB64].sort((a, b) => a[0] - b[0])) docs.push({ path: `photos/${id}`, data: { jpeg: { __bytes: b64 }, syncedAt: t } });

  const staff = snapshot.staff.map((s) => ({ id: s.id, fullName: s.fullName })); // no emails, by contract
  const rooms = snapshot.rooms.map((r) => ({ id: r.id, name: r.name, buildingId: r.buildingId ?? null, buildingName: r.buildingName ?? null }));
  const subjects = snapshot.subjects.map((s) => ({ id: s.id, name: s.name }));
  docs.push({ path: "directory/sets", data: { members: sets, syncedAt: t } });
  docs.push({ path: "directory/staff", data: { members: staff, syncedAt: t } });
  docs.push({ path: "directory/rooms", data: { members: rooms, syncedAt: t } });
  docs.push({ path: "directory/subjects", data: { members: subjects, syncedAt: t } });
  docs.push({
    path: "directory/meta",
    data: { syncedAt: t, source: snapshot.source, counts: { sets: sets.length, staff: staff.length, rooms: rooms.length, students: students.size, photos: photoB64.size } },
  });
  return docs;
}

/** Documents whose JSON is too big to be written safely (Firestore's limit is 1 MB). */
export function oversizeDocs(plan, limit = MAX_DOC_BYTES) {
  const out = [];
  for (const d of plan) {
    const bytes = Buffer.byteLength(JSON.stringify(d.data));
    if (bytes > limit) out.push({ path: d.path, bytes });
  }
  return out;
}

export const isSyncedPath = (p) => SYNCED_COLLECTIONS.includes(String(p).split("/")[0]);

/**
 * existingPaths: every document path now present in the synced collections.
 * existingAccessSources: { email: source } or Map. An access doc whose source is "manual" — or
 * unknown — is kept: never overwritten, never deleted. classes/ and visits/ are never touched.
 */
export function diffPlan(plan, existingPaths, existingAccessSources = {}) {
  const sources = existingAccessSources instanceof Map ? existingAccessSources : new Map(Object.entries(existingAccessSources));
  const isProtected = (path) => {
    if (!path.startsWith("access/")) return false;
    const src = sources.get(path.slice("access/".length));
    return src === undefined ? true : src === "manual";
  };
  const planned = new Set(plan.map((d) => d.path));
  const toWrite = plan.filter((d) => {
    if (!isSyncedPath(d.path)) return false;
    return !(d.path.startsWith("access/") && sources.get(d.path.slice(7)) === "manual");
  });
  const keptManual = plan.filter((d) => d.path.startsWith("access/") && sources.get(d.path.slice(7)) === "manual").map((d) => d.path);
  const toDelete = [...existingPaths].filter((p) => isSyncedPath(p) && !planned.has(p) && !isProtected(p));
  return { toWrite, toDelete, keptManual };
}

// ---------------------------------------------------------------------------------------------
// fixtures -> snapshot

export function snapshotFromFixtures(fx, { admins = [], now = new Date().toISOString() } = {}) {
  if (!fx || fx.synthetic !== true) throw new Error('The fixture file is not marked "synthetic": true.');
  const rosters = {};
  for (const s of fx.sets) {
    const c = fx.classes?.[s.id];
    if (c?.students) rosters[String(s.id)] = c.students.map((st) => ({ ...st }));
  }
  const profiles = {};
  for (const [id, p] of Object.entries(fx.studentProfiles ?? {})) {
    if (!p) continue;
    const o = { strategies: p.strategies ?? [], examArrangements: p.examArrangements ?? null, source: p.source ?? "fixtures" };
    if (p.band) o.band = p.band;
    profiles[id] = o;
  }
  return {
    generatedAt: now,
    source: "fixtures",
    staff: fx.staff.map((s) => ({ id: s.id, fullName: s.fullName, emails: s.email ? [s.email] : [] })),
    extraAccess: [],
    admins: admins.map(normEmail),
    rooms: fx.rooms.map(({ id, name, buildingId, buildingName }) => ({ id, name, buildingId, buildingName })),
    subjects: fx.subjects.map(({ id, name }) => ({ id, name })),
    sets: fx.sets.map((s) => ({ ...pickSet({ ...s, roomId: fx.classes?.[s.id]?.roomId ?? null }) })),
    rosters,
    studentProfiles: profiles,
  };
}
