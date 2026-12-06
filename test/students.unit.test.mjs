// The Firestore backend's roster mapper keeps only the fields it names, so a field the
// importer writes but toStudent forgets never reaches the page. The dev server runs the
// fixture backend, which passes students through whole, so only this test sees it.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.location ??= new URL("http://127.0.0.1:8011/"); // config.js reads the page's address
const { toStudent } = await import("../public/src/data/firestore.js");

test("toStudent carries first and last, and still drops what it does not name", () => {
  assert.deepEqual(
    toStudent({ id: 1, name: "Sami Khalil", first: "Sami", last: "Khalil", band: "C", photo: true, extra: "x" }),
    { id: 1, name: "Sami Khalil", first: "Sami", last: "Khalil", band: "C", photo: true });
});
test("toStudent: first and last are optional (older rosters)", () => {
  assert.deepEqual(toStudent({ id: 2, name: "Leen Barakat" }), { id: 2, name: "Leen Barakat" });
});
