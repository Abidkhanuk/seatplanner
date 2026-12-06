// Exam access arrangements.
//
// Reference data, like bands: it comes from the school's own records and Seat
// Planner never writes it. Stored as CODES, so a label can be reworded without
// touching stored data. Most students have none — that is an empty list, not a
// code of its own. Free-text notes travel alongside, as `notes`.

export const EXAM_ARRANGEMENTS = {
  largeFont:        "Larger font size",
  restBreaks:       "Supervised rest breaks",
  readingAloud:     "Reading aloud",
  wpNoSc:           "Word processor (no SC)",
  wpSc:             "Word processor (with SC)",
  transcript:       "Transcript",
  prompter:         "Prompter",
  colouredOverlay:  "Coloured overlay",
  bilingualDict:    "Bi-lingual dictionary",
  smallerHall:      "Smaller exam hall",
  separateRoom:     "Separate/individual invigilation room",
  extraTime25:      "25% extra time",
  extraTime50:      "50% extra time",
  reader:           "Reader/computer reader",
  physicalAssist:   "Physical assistance",
  scribe:           "Scribe",
};

// Unknown codes are dropped rather than shown raw: a code the app doesn't know
// would otherwise reach a teacher as "wpNoSc".
export const arrangementLabels = (codes = []) =>
  codes.filter((c) => c in EXAM_ARRANGEMENTS).map((c) => EXAM_ARRANGEMENTS[c]);
