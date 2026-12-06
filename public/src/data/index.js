// The data layer's public interface.
//
// The UI imports ONLY from this file and never touches Firestore directly.
// Which backend is used follows MODE in config.js, chosen from the page's
// address: "fixtures" uses the fixture file, "live" and "emulator" Firestore.
//
// Vocabulary: the app says "class". MIS says "set". The translation lives in
// the backend modules, so nothing above this line knows the word "set".

import { MODE } from "../config.js";
import * as fixtures from "./fixtures.js";
import * as firestore from "./firestore.js";

const backend = MODE === "fixtures" ? fixtures : firestore;

export { NO_RETURN_AFTER_MIN } from "./policy.js";

// staff — the signed-in user is fixed in fixtures; from sign-in + access/{email} in Firestore
export const listStaff         = (...a) => backend.listStaff(...a);

// rooms — synced from MIS by the import, read-only
export const listRooms      = (...a) => backend.listRooms(...a);
export const getRoom        = (...a) => backend.getRoom(...a);

// desk layouts — owned by Seat Planner, one per class. A class with none yet
// starts from a copy of another class's layout in the same room.
export const getClassLayout  = (...a) => backend.getClassLayout(...a);
export const saveClassLayout = (...a) => backend.saveClassLayout(...a);
export const adoptClassLayout = (...a) => backend.adoptClassLayout(...a);
// "Copy this layout to your other classes": the teacher's other classes and
// what a copy would do (listCopyTargets), then one write per class (copyLayoutTo).
// The rules are in src/copy-layout.js.
export const listCopyTargets = (...a) => backend.listCopyTargets(...a);
export const copyLayoutTo    = (...a) => backend.copyLayoutTo(...a);
export const otherClassCount = (...a) => backend.otherClassCount(...a);   // directory only: no doc reads

// student profiles — read-only reference from the school's sheets. Nothing
// writes these; the adapter that fills them is not built yet.
export const getStudentProfile = (...a) => backend.getStudentProfile(...a);

// out-of-class log — owned by Seat Planner. Marked from a student's profile
// card: toilet or nurse, writable by any signed-in staff member.
export const getOutOfClassVisits  = (...a) => backend.getOutOfClassVisits(...a);
export const getOpenVisits        = (...a) => backend.getOpenVisits(...a);
export const startOutOfClassVisit = (...a) => backend.startOutOfClassVisit(...a);
export const endOutOfClassVisit   = (...a) => backend.endOutOfClassVisit(...a);

// classes — upstream identity + our student list and seating
export const listClasses    = (...a) => backend.listClasses(...a);
export const filterClasses  = (...a) => backend.filterClasses(...a);
export const listClassFilters = (...a) => backend.listClassFilters(...a);
export const getClass       = (...a) => backend.getClass(...a);
export const saveSeating    = (...a) => backend.saveSeating(...a);

// teacher preferences — the order of a teacher's My classes cards, kept per
// teacher (teacherPrefs/{staffId}). [] means alphabetical.
export const getClassOrder  = (...a) => backend.getClassOrder(...a);
export const saveClassOrder = (...a) => backend.saveClassOrder(...a);

// sign-in — only in "live" and "emulator" mode. In "fixtures" there is no
// sign-in at all and app.js starts straight away.
export const needsSignIn = MODE !== "fixtures";
export { startSession, signIn, signOut, session, onSignedOut } from "./firebase.js";
