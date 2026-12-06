// Support bands.
//
// The CODE (A-D) is what's stored on a student; the label is display only, so
// renaming a band never touches stored data. A student with no band simply has
// no `band` field — "none" is the common case, not a fifth band.
//
// ⚠️ A band is a record of a named child's support need: the most sensitive
// thing this app holds, and visible to every signed-in staff member under the
// access model (see CLAUDE.md). That breadth is deliberate — a covering teacher
// needs to know who has 1:1 support — but it is a decision to be signed off,
// not a default to drift into. Synthetic fixtures only until it is.

export const BANDS = {
  A: "Band A — 1:1 support",
  B: "Band B",
  C: "Band C",
  D: "Band D — monitor",
};

export const BAND_CODES = Object.keys(BANDS);

export const bandLabel = (code) => BANDS[code] ?? "";
