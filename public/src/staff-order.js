// The Teacher dropdown's order: alphabetical by first name. MIS names are
// "Forename Surname" (76 of 76 on 15 Nov 2026; one starts with a title, one has
// stray spaces), stored in MIS id order. Only the ORDER ignores a leading
// title and extra spaces; the name shown is never changed.
const TITLE = /^(mr|mrs|ms|miss|dr|prof)\.?\s+/i;
const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const key = (s) => String(s?.fullName ?? "").trim().replace(/\s+/g, " ").replace(TITLE, "");

export function sortStaffByFirstName(staff) {
  return [...staff].sort((a, b) => {
    const ka = key(a), kb = key(b);
    if (!ka || !kb) return (ka ? 0 : 1) - (kb ? 0 : 1);
    return byName.compare(ka, kb) || a.id - b.id;
  });
}
