// Firebase: loading the SDK, the settings, Google sign-in, and who is signed in.
//
// Inert until startSession() is called — index.js links this module in every
// mode, and in "fixtures" mode nothing here ever runs. The SDK is fetched from
// gstatic with dynamic import(), because there is no build step.
//
// Pattern copied from the sibling tools (lockdown-roll-call's boot.js): settings
// from /__/firebase/init.json, the page's own host as authDomain, a popup that
// falls back to a redirect, then a read of the person's own access doc.

import { MODE, SDK_VERSION, ALLOWED_DOMAIN, EMULATOR_CONFIG, EMULATOR_PORTS } from "../config.js";

let fb = null;           // { app, auth, store } — the three SDK modules
let auth = null;
let db = null;
let current = null;      // the session once someone is in: { email, staffId, fullName, role }
let starting = null;     // the one in-flight startSession()

// What the gate shows. One of:
//   { status: "in", session }
//   { status: "signed-out" }
//   { status: "sign-in-error", message }
//   { status: "not-listed", email }
//   { status: "offline" }                 could not load, or could not check the list
let state = { status: "signed-out" };

export const session = () => current;

// For firestore.js: the database and the SDK's Firestore functions.
export function firestore() {
  if (!db || !current) throw new Error("Not signed in");
  return { db, fs: fb.store };
}

// ---- settings ----

// On the live site, sign in through the page's own address, so browsers that
// block third-party storage (Safari) still work. A preview channel (its host
// contains "--") has no auth handler of its own, so it keeps the default.
function authDomainFor(current) {
  const h = location.hostname;
  if (/\.(web\.app|firebaseapp\.com)$/.test(h) && !h.includes("--")) return location.host;
  return current;
}

async function loadConfig() {
  if (MODE === "emulator") return { ...EMULATOR_CONFIG };
  const res = await fetch("/__/firebase/init.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`init.json ${res.status}`);
  const cfg = await res.json();
  if (!cfg || typeof cfg !== "object" || !cfg.projectId) throw new Error("no projectId");
  return { ...cfg, authDomain: authDomainFor(cfg.authDomain) };
}

async function loadSdk() {
  if (fb) return;
  const base = `https://www.gstatic.com/firebasejs/${SDK_VERSION}`;
  const cfg = await loadConfig();
  const [app, authMod, store] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
  ]);
  const application = app.initializeApp(cfg);
  const a = authMod.getAuth(application);
  // Memory cache only (the default). A persistent cache would leave student
  // names on shared staff-room machines, and a cached access doc would let a
  // removed person back in while offline.
  const d = store.getFirestore(application);
  if (MODE === "emulator") {
    authMod.connectAuthEmulator(a, `http://${location.hostname}:${EMULATOR_PORTS.auth}`,
      { disableWarnings: true });
    store.connectFirestoreEmulator(d, location.hostname, EMULATOR_PORTS.firestore);
  }
  fb = { app, auth: authMod, store };
  auth = a;
  db = d;
}

const firstUser = () => new Promise((resolve) => {
  const stop = fb.auth.onAuthStateChanged(auth, (user) => { stop(); resolve(user); });
});

// ---- who is this? ----

// Being @example.org is not enough — students share the domain. The rules let a
// person get only their own access doc, so a refusal and a missing doc both mean
// "not on the list". Any other failure (no connection) says nothing about the
// list, and must not be reported as if it did.
async function decide(user) {
  current = null;
  if (!user) return (state = { status: "signed-out" });
  const email = String(user.email || "").toLowerCase();
  if (!email) return (state = { status: "not-listed", email: "" });
  let snap;
  try {
    snap = await fb.store.getDoc(fb.store.doc(db, "access", email));
  } catch (err) {
    if (err?.code === "permission-denied") return (state = { status: "not-listed", email });
    console.error("access check:", err);
    return (state = { status: "offline" });
  }
  if (!snap.exists()) return (state = { status: "not-listed", email });
  const a = snap.data();
  current = {
    email,
    staffId: typeof a.staffId === "number" ? a.staffId : null,   // null = view only
    fullName: typeof a.fullName === "string" && a.fullName ? a.fullName : email,
    role: a.role === "admin" ? "admin" : "staff",
  };
  return (state = { status: "in", session: current });
}

const SIGN_IN_FAILED = "Signing in did not work. Please try again.";

// Loads everything, finishes a redirect sign-in if one is coming back, and
// checks the list. Safe to call again (the "Try again" button does).
export function startSession() {
  if (starting) return starting;
  starting = (async () => {
    try {
      await loadSdk();
    } catch (err) {
      console.error("firebase load:", err);
      return (state = { status: "offline" });
    }
    let problem = null;
    try {
      await fb.auth.getRedirectResult(auth);
    } catch (err) {
      console.error("sign-in (redirect):", err);
      problem = err?.code || "sign-in";
    }
    const result = await decide(await firstUser());
    if (problem && result.status === "signed-out") {
      return (state = { status: "sign-in-error", message: SIGN_IN_FAILED });
    }
    return result;
  })().finally(() => { starting = null; });
  return starting;
}

// Must be called straight from the click: browsers only allow the popup then.
// A blocked or unsupported popup falls back to a full-page redirect, which
// comes back through startSession()'s getRedirectResult.
export function signIn() {
  if (!fb) return Promise.resolve(state);
  const provider = new fb.auth.GoogleAuthProvider();
  provider.setCustomParameters({ hd: ALLOWED_DOMAIN, prompt: "select_account" });
  return fb.auth.signInWithPopup(auth, provider).then(
    (cred) => decide(cred.user),
    async (err) => {
      const code = err?.code || "";
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        return (state = { status: "signed-out" });
      }
      if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
        await fb.auth.signInWithRedirect(auth, provider);
        return new Promise(() => {});          // the page is leaving
      }
      console.error("sign-in:", err);
      return (state = { status: "sign-in-error", message: SIGN_IN_FAILED });
    });
}

export async function signOut() {
  current = null;
  if (fb) await fb.auth.signOut(auth);
  return (state = { status: "signed-out" });
}

// Called once someone is in: if they are signed out elsewhere (another tab,
// a revoked session), the app stops rather than carrying on half-signed-in.
export function onSignedOut(callback) {
  if (!fb) return;
  fb.auth.onAuthStateChanged(auth, (user) => { if (!user && current) callback(); });
}
