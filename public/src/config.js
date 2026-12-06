// Where the page is running decides where its data comes from. This is the ONLY
// place that is chosen (docs/DATA-CONTRACT.md, "Three ways the page runs").
//
// DEMO MODE (the default in this copy): every address shows the made-up test
// data in public/fixtures/. No sign-in, no database, nothing leaves the
// browser; changes are kept only in that browser (localStorage). This is what
// lets the demo run on GitHub Pages or any plain web server.
//
// To connect a real Firebase project, set DEMO to false (see README.md,
// "Connecting real data"). Then:
//
//   <your-project>.web.app / .firebaseapp.com      "live"      Firestore, live
//   localhost or 127.0.0.1 on port 5003            "emulator"  Firestore + Auth emulators
//   any other local address                        "fixtures"  the fixture file, no sign-in
//
// With DEMO false, any other host is treated as live. That fails closed: with
// no /__/firebase/init.json there it stops at "could not check who you are"
// instead of showing a fixture app.
//
// No API key lives here. The live settings are fetched at runtime from
// /__/firebase/init.json, which Firebase Hosting serves for the site itself.

export const DEMO = true;

const host = location.hostname;
const port = location.port;

const isFirebaseHost = /\.(web\.app|firebaseapp\.com)$/.test(host);
const isLocal =
  host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1" ||
  host.endsWith(".localhost") ||
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
const isEmulator = isLocal && port === "5003" && (host === "localhost" || host === "127.0.0.1");

export const MODE = isEmulator ? "emulator"
                  : DEMO ? "fixtures"
                  : isFirebaseHost ? "live"
                  : isLocal ? "fixtures"
                  : "live";

// The Firebase web SDK version, loaded from gstatic.
export const SDK_VERSION = "10.14.1";

// Nudges Google's account chooser towards your organisation's accounts. Not a
// lock: the access/{email} list and the security rules are the lock. Change
// it, and the same domain in firestore.rules and scripts/access.mjs.
export const ALLOWED_DOMAIN = "example.org";

// Emulator mode only. A demo-* project id keeps the emulators from ever
// reaching a real project; the key is a placeholder the emulator ignores.
export const EMULATOR_CONFIG = {
  apiKey: "demo-api-key",
  projectId: "demo-seat-planner",
  authDomain: "demo-seat-planner.firebaseapp.com",
};
export const EMULATOR_PORTS = { auth: 9099, firestore: 8080 };
