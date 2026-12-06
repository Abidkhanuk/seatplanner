// The short name a seat shows (owner's ruling, 15 Nov 2026: "No initials is
// good unless duplicate name"; it replaces the 13 Nov "Gabriel T.").
//
//   seatLabels(students) -> Map<studentId, label>
//
// One class at a time: a label only has to tell a pupil apart from the others
// in the same class, so it is worked out from the class's whole student list.
//
//   1. The first name alone: "Gabriel". The first name is `first` (the MIS
//      preferred name, else the whole forename as written: "Abdel Rahman"
//      stays whole). Missing: the first word of `name`.
//   2. Where two or more pupils in the class share a first name, those pupils
//      only get the surname's initial upper-cased and "." ("Omar J."), then
//      more surname letters until their labels differ ("Omar Kh." /
//      "Omar Ka."), each stopping as soon as theirs is its own. The surname is
//      `last`, else the last word of `name`. A surname shown whole has no full
//      stop ("Omar Khan" / "Omar Khann."). Two who still can't be told apart
//      (same first name, same whole surname) show their full names.
//   3. A last pass: any label still shared by two or more pupils in the class
//      falls back to those pupils' full names.
//
// Clashes are found ignoring case and extra spaces, so "omar" and "Omar "
// share a first name, and "Al Masri" and "Al Mansour" step through "Al" and
// "Al " to "Al Mas." / "Al Man.". Letters are counted by code point, so a step
// never splits a surrogate pair.
//
// The full name stays in the seat's title, on the student card and in the
// class list; only the seat (on screen and on paper) shows the label.

const clean = (s) => (typeof s === "string" ? s.normalize("NFC").trim().replace(/\s+/g, " ") : "");
const fold = (s) => s.toLowerCase();

function partsOf(stu) {
  const words = clean(stu.name).split(" ").filter(Boolean);
  const first = clean(stu.first) || words[0] || "";
  const last = clean(stu.last) || (words.length > 1 ? words[words.length - 1] : "");
  return { stu, first, letters: Array.from(last) };
}

// The surname's first k letters as shown, and whether that is the whole surname.
function head(p, k) {
  const shown = p.letters.slice(0, k);
  if (shown.length) shown[0] = shown[0].toUpperCase();
  return { text: shown.join("").trimEnd(), whole: k >= p.letters.length };
}

const keyOf = (p, k) => {
  const { text } = head(p, k);
  return `${fold(p.first)}\u0000${fold(text)}`;
};

function labelOf(p, k) {
  if (!p.letters.length) return p.first;
  const h = head(p, k);
  return `${p.first} ${h.text}${h.whole ? "" : "."}`;
}

const fullName = (p) => clean(p.stu.name) || [p.first, p.letters.join("")].filter(Boolean).join(" ");

function groupBy(items, key) {
  const groups = new Map();
  for (const it of items) {
    const k = key(it);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  return [...groups.values()];
}

export function seatLabels(students) {
  const out = new Map();
  const settle = (members, k) => {
    for (const group of groupBy(members, (p) => keyOf(p, k))) {
      if (group.length === 1) out.set(group[0].stu.id, labelOf(group[0], k));
      else if (group.every((p) => k >= p.letters.length)) for (const p of group) out.set(p.stu.id, fullName(p));
      else settle(group, k + 1);
    }
  };
  const parts = students.map(partsOf);
  // The first name alone, unless someone else in the class has it too (owner's
  // ruling, 15 Nov 2026: "No initials is good unless duplicate name"). Only the
  // pupils who share a first name go through the surname tie-break.
  for (const group of groupBy(parts, (p) => fold(p.first))) {
    if (group.length === 1 && group[0].first) out.set(group[0].stu.id, group[0].first);
    else settle(group, 1);
  }
  // Last resort: a label still shared (a first name that ends where a surname
  // begins can spell the same text two ways) falls back to full names.
  for (const group of groupBy(parts, (p) => out.get(p.stu.id))) {
    if (group.length > 1) for (const p of group) out.set(p.stu.id, fullName(p));
  }
  return out;
}
