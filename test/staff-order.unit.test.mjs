// The Teacher dropdown in first-name order (the developer via the owner, 15 Nov 2026: "teacher drop down
// needs sorting alphabetical on first name"). Synthetic staff only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sortStaffByFirstName } from "../public/src/staff-order.js";

const s = (id, fullName) => ({ id, fullName });
const shown = (list) => list.map((x) => x.fullName);

test("sorted by the name as written, first word first", () => {
  assert.deepEqual(shown(sortStaffByFirstName([s(1, "Basil Aziz"), s(2, "Amal Zaid")])), ["Amal Zaid", "Basil Aziz"]);
});
test("not case-sensitive", () => {
  assert.deepEqual(shown(sortStaffByFirstName([s(1, "basil Aziz"), s(2, "Amal Zaid"), s(3, "BADR Odeh")])),
    ["Amal Zaid", "BADR Odeh", "basil Aziz"]);
});
test("a leading title is ignored for the order, with or without a full stop", () => {
  const got = shown(sortStaffByFirstName([s(1, "Dr Zeina Haddad"), s(2, "Ms. Amal Zaid"), s(3, "Basil Aziz"),
    s(4, "Prof. Yara Odeh"), s(5, "Mr Carl Nasser"), s(6, "Mrs Dana Khalil"), s(7, "Miss Eman Saleh")]));
  assert.deepEqual(got, ["Ms. Amal Zaid", "Basil Aziz", "Mr Carl Nasser", "Mrs Dana Khalil", "Miss Eman Saleh",
    "Prof. Yara Odeh", "Dr Zeina Haddad"]);
});
test("leading, trailing and doubled spaces are ignored", () => {
  assert.deepEqual(shown(sortStaffByFirstName([s(1, "Amal  Zaid"), s(2, "  Amal Basil "), s(3, "Amal Odeh")])),
    ["  Amal Basil ", "Amal Odeh", "Amal  Zaid"]);
});
test("the same first name orders by the rest of the name", () => {
  assert.deepEqual(shown(sortStaffByFirstName([s(1, "Omar Zaid"), s(2, "Omar Aziz"), s(3, "Omar Khalil")])),
    ["Omar Aziz", "Omar Khalil", "Omar Zaid"]);
});
test("a missing or empty fullName sorts last", () => {
  const got = sortStaffByFirstName([{ id: 1 }, s(2, "  "), s(3, "Amal Zaid"), s(4, ""), s(5, "Basil Aziz"), { id: 6, fullName: null }]);
  assert.deepEqual(got.slice(0, 2).map((x) => x.id), [3, 5]);
  assert.deepEqual(got.slice(2).map((x) => x.id).sort(), [1, 2, 4, 6]);
});
test("the input is not changed and every fullName comes back exactly as given", () => {
  const input = [s(1, "Dr Zeina Haddad"), s(2, "  Amal  Zaid "), s(3, "basil Aziz")];
  const copy = JSON.parse(JSON.stringify(input));
  const got = sortStaffByFirstName(input);
  assert.deepEqual(input, copy);
  assert.notEqual(got, input);
  assert.deepEqual(new Set(shown(got)), new Set(shown(copy)));
  for (const x of got) assert.ok(input.includes(x));      // the same objects, untouched
});
