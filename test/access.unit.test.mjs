import { test } from "node:test";
import assert from "node:assert/strict";
import { normaliseEmail, parseArgs, buildAccessDoc, mergeAccessDoc, removalWarning, formatRow } from "../scripts/access.mjs";

test("normaliseEmail lower-cases, and refuses other domains and junk", () => {
  assert.equal(normaliseEmail("  R.Haddad@EXAMPLE.ORG "), "r.haddad@example.org");
  for (const bad of ["a@gmail.com", "a@example.org.evil.com", "a@xexample.org", "@example.org", "a b@example.org", "a/b@example.org", "", undefined]) {
    assert.throws(() => normaliseEmail(bad), undefined, String(bad));
  }
});
test("parseArgs: add with every option", () => {
  assert.deepEqual(parseArgs(["add", "A.B@example.org", "--name", "A B", "--staff-id", "204", "--admin", "--dry-run", "--by", "the owner"], "me"),
    { command: "add", email: "a.b@example.org", name: "A B", staffId: 204, admin: true, dry: true, by: "the owner" });
  assert.deepEqual(parseArgs(["add", "a@example.org"], "me"),
    { command: "add", email: "a@example.org", name: null, staffId: null, admin: false, dry: false, by: "me" });
});
test("parseArgs: list and remove", () => {
  assert.equal(parseArgs(["list"], "x").command, "list");
  assert.equal(parseArgs(["remove", "a@example.org"], "x").command, "remove");
});
test("parseArgs refuses bad input", () => {
  for (const argv of [[], ["add"], ["add", "a@gmail.com"], ["frob", "a@example.org"], ["list", "a@example.org"],
    ["add", "a@example.org", "extra"], ["add", "a@example.org", "--staff-id", "x"], ["add", "a@example.org", "--staff-id", "-3"],
    ["add", "a@example.org", "--name"], ["add", "a@example.org", "--by"], ["add", "a@example.org", "--nope"],
    ["remove", "a@example.org", "--admin"], ["list", "--name", "x"]]) {
    assert.throws(() => parseArgs(argv, "x"), undefined, JSON.stringify(argv));
  }
});
test("buildAccessDoc follows the contract and is always manual", () => {
  const d = buildAccessDoc({ email: "a.b@example.org", name: null, staffId: null, admin: false, by: "me" }, "2026-11-10T00:00:00Z");
  assert.deepEqual(d, { staffId: null, fullName: "a.b", role: "staff", source: "manual", addedAt: { __time: "2026-11-10T00:00:00Z" }, addedBy: "me" });
  const a = buildAccessDoc({ email: "x@example.org", name: "X Y", staffId: 7, admin: true, by: "me" });
  assert.deepEqual([a.staffId, a.fullName, a.role, a.source], [7, "X Y", "admin", "manual"]);
});
test("removal warns for imported rows only", () => {
  assert.match(removalWarning("mis"), /come back on the next import/);
  assert.match(removalWarning("staff-list"), /come back/);
  assert.equal(removalWarning("manual"), null);
});
test("formatRow prints email, name, staffId, role, source", () => {
  assert.equal(formatRow("a@example.org", { fullName: "A", staffId: null, role: "staff", source: "manual" }), "a@example.org   A   -   staff   manual");
});
test("mergeAccessDoc: re-adding an existing row keeps its staffId and name", () => {
  const now = "2026-11-10T00:00:00Z";
  const o = { email: "r.haddad@example.org", name: null, staffId: null, admin: false, by: "me" };
  const existing = { staffId: 204, fullName: "R. Haddad", role: "staff", source: "mis" };
  const { doc, kept } = mergeAccessDoc(existing, o, now);
  assert.deepEqual([doc.staffId, doc.fullName, doc.source], [204, "R. Haddad", "manual"]);
  assert.deepEqual(kept, ["staffId 204", 'name "R. Haddad"']);
});
test("mergeAccessDoc: --staff-id and --name win over the existing row", () => {
  const existing = { staffId: 204, fullName: "R. Haddad" };
  const { doc, kept } = mergeAccessDoc(existing, { email: "r.haddad@example.org", name: "Rana Haddad", staffId: 205, admin: true, by: "me" });
  assert.deepEqual([doc.staffId, doc.fullName, doc.role, kept], [205, "Rana Haddad", "admin", []]);
});
test("mergeAccessDoc: no existing row is the same as buildAccessDoc", () => {
  const o = { email: "a.b@example.org", name: null, staffId: null, admin: false, by: "me" };
  assert.deepEqual(mergeAccessDoc(null, o, "t"), { doc: buildAccessDoc(o, "t"), kept: [] });
  // an existing view-only row stays view only, and keeps its name
  assert.deepEqual(mergeAccessDoc({ staffId: null, fullName: "A. B" }, o, "t").doc.fullName, "A. B");
});
