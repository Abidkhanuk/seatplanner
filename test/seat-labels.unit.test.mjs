// The seat's short name (owner's ruling, 15 Nov 2026: "No initials is good unless duplicate
// name"): the first name alone; only pupils who share a first name in the class get the
// surname's initial and ".", then more surname letters until they differ.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { seatLabels } from "../public/src/ui/seat-labels.js";

let nextId = 1;
const pupil = (first, last, name = `${first} ${last}`) => ({ id: nextId++, name, first, last });
const labelsOf = (students) => { const m = seatLabels(students); return students.map((s) => m.get(s.id)); };

test("the first name alone when nobody else in the class has it", () => {
  assert.deepEqual(labelsOf([pupil("Gabriel", "Torres")]), ["Gabriel"]);
  assert.deepEqual(labelsOf([pupil("Lina", "van Dijk")]), ["Lina"]);
  assert.deepEqual(labelsOf([pupil("Mesut", "özil")]), ["Mesut"]);
});
test("a shared first name gets the surname's initial upper-cased, and a full stop", () => {
  assert.deepEqual(labelsOf([pupil("Mesut", "özil"), pupil("Mesut", "Aydin")]), ["Mesut Ö.", "Mesut A."]);
});
test("a two-word first name stays whole", () => {
  assert.deepEqual(labelsOf([pupil("Abdel Rahman", "Odeh")]), ["Abdel Rahman"]);
});
test("a surname with a leading particle: the first name alone", () => {
  assert.deepEqual(labelsOf([pupil("Rania", "Al Masri")]), ["Rania"]);
});
test("a clashing pair gets surname letters until the two differ; nobody else changes", () => {
  assert.deepEqual(labelsOf([pupil("Omar", "Khatib"), pupil("Omar", "Karam"), pupil("Omar", "Jaber"), pupil("Sami", "Khalil")]),
    ["Omar Kh.", "Omar Ka.", "Omar J.", "Sami"]);
});
test("first names clash regardless of case and spacing", () => {
  assert.deepEqual(labelsOf([pupil("omar", "Jaber"), pupil("Omar ", "Khatib")]), ["omar J.", "Omar K."]);
});
test("different first names never take an initial, even when one begins the other", () => {
  assert.deepEqual(labelsOf([pupil("Abdel", "Odeh"), pupil("Abdel Rahman", "Odeh")]), ["Abdel", "Abdel Rahman"]);
});
test("three-way clash: each pupil stops as soon as their label is their own", () => {
  assert.deepEqual(labelsOf([pupil("Omar", "Khalil"), pupil("Omar", "Khatib"), pupil("Omar", "Karam")]),
    ["Omar Khal.", "Omar Khat.", "Omar Ka."]);
});
test("same first name and same whole surname: full names, for those two only", () => {
  assert.deepEqual(labelsOf([pupil("Omar", "Khalil", "Omar Khalil"), pupil("Omar", "Khalil", "Omar Khalil"), pupil("Omar", "Karam")]),
    ["Omar Khalil", "Omar Khalil", "Omar Ka."]);
});
test("surnames sharing a particle step through it", () => {
  assert.deepEqual(labelsOf([pupil("Rania", "Al Masri"), pupil("Rania", "Al Mansour")]), ["Rania Al Mas.", "Rania Al Man."]);
  assert.deepEqual(labelsOf([pupil("Rania", "Al Masri"), pupil("Rania", "Aziz")]), ["Rania Al.", "Rania Az."]);
});
test("one surname a prefix of the other: the shorter shows whole, without a full stop", () => {
  assert.deepEqual(labelsOf([pupil("Omar", "Khan"), pupil("Omar", "Khanna")]), ["Omar Khan", "Omar Khann."]);
});
test("clashes are found regardless of case", () => {
  assert.deepEqual(labelsOf([pupil("omar", "Khatib"), pupil("Omar", "karam")]), ["omar Kh.", "Omar Ka."]);
});
test("missing first or last: the first word of the full name, alone when unique", () => {
  const ss = [
    { id: 101, name: "Sami Khalil" },
    { id: 102, name: "Leen Abu Barakat", first: "Leen" },
    { id: 103, name: "Tariq Nasser", last: "Nasser" },
    { id: 104, name: "Madonna" },
    { id: 105, name: "  Hadi   Odeh  ", first: "", last: "  " },
  ];
  assert.deepEqual(labelsOf(ss), ["Sami", "Leen", "Tariq", "Madonna", "Hadi"]);
  // a shared first name still takes the last word of the full name as the surname
  assert.deepEqual(labelsOf([{ id: 111, name: "Leen Abu Barakat", first: "Leen" }, { id: 112, name: "Leen Odeh" }]),
    ["Leen B.", "Leen O."]);
});
test("first/last are trimmed", () => {
  assert.deepEqual(labelsOf([{ id: 201, name: "Dana Aziz", first: "  Dana ", last: " Aziz" }]), ["Dana"]);
});
test("labels are per class: the same pupil is short where nobody clashes", () => {
  const a = pupil("Omar", "Jaber"), b = pupil("Omar", "Karam"), c = pupil("Sami", "Khalil");
  assert.equal(seatLabels([a, b]).get(a.id), "Omar J.");
  assert.equal(seatLabels([a, c]).get(a.id), "Omar");
});
test("an empty class gives an empty map; every pupil gets a label", () => {
  assert.equal(seatLabels([]).size, 0);
  const ss = Array.from({ length: 30 }, (_, i) => pupil(`P${i % 5}`, `S${i}`));
  const m = seatLabels(ss);
  assert.equal(m.size, 30);
  assert.equal(new Set(m.values()).size, 30); // all told apart
});

test("an NFD surname gets its composed initial", () => {
  const nfd = "Özil".normalize("NFD");
  assert.notEqual(nfd, "Özil");
  assert.deepEqual(labelsOf([pupil("Mesut", nfd), pupil("Mesut", "Aydin")]), ["Mesut Ö.", "Mesut A."]);
  assert.deepEqual(labelsOf([pupil("Mesut", "özil".normalize("NFD")), pupil("Mesut", "Aydin")]), ["Mesut Ö.", "Mesut A."]);
});
test("case mapping is locale-free: a lower-case i surname gives I.", () => {
  assert.deepEqual(labelsOf([pupil("Ayse", "idil"), pupil("Ayse", "Kaya")]), ["Ayse I.", "Ayse K."]);
  const src = readFileSync(new URL("../public/src/ui/seat-labels.js", import.meta.url), "utf8");
  assert.ok(!/toLocale(Upper|Lower)Case/.test(src.replace(/\/\/.*$/gm, "")));
});
test("a label still shared after the tie-break falls back to full names, for the duplicates only", () => {
  const got = labelsOf([
    pupil("Abdel", "Rahman Osman"), pupil("Abdel", "Rahman Odeh"),
    pupil("Abdel Rahman", "Osman"), pupil("Abdel Rahman", "Odeh"),
    pupil("Sami", "Khalil"),
  ]);
  assert.deepEqual(got, ["Abdel Rahman Osman", "Abdel Rahman Odeh", "Abdel Rahman Osman", "Abdel Rahman Odeh", "Sami"]);
});
