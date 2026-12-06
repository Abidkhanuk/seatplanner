// The order of the My classes cards. Pure: no DOM, no storage.
//   orderClasses(classes, savedOrder)  the teacher's own order first, the rest alphabetically
//   moveClass(ids, id, toIndex)        a new id list with one class moved
// "Alphabetical" is by class name with numbers read as numbers (9 before 10),
// not case-sensitive, then by code, then by id.
const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const alphabetical = (a, b) =>
  byName.compare(String(a.name ?? ""), String(b.name ?? "")) ||
  byName.compare(String(a.code ?? ""), String(b.code ?? "")) || a.id - b.id;

export function orderClasses(classes, savedOrder) {
  const byId = new Map(classes.map((c) => [c.id, c]));
  const first = [];
  for (const id of Array.isArray(savedOrder) ? savedOrder : []) {
    if (Number.isInteger(id) && byId.has(id)) { first.push(byId.get(id)); byId.delete(id); }
  }
  return [...first, ...[...byId.values()].sort(alphabetical)];
}

export function moveClass(ids, id, toIndex) {
  const from = ids.indexOf(id);
  if (from < 0) return ids.slice();
  const out = ids.filter((x) => x !== id);
  out.splice(Math.max(0, Math.min(out.length, toIndex)), 0, id);
  return out;
}
