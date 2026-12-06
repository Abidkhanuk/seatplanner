[DATA-CONTRACT.md](https://github.com/user-attachments/files/35933471/DATA-CONTRACT.md)
# Seat Planner — data contract

Written 10 Nov 2026 for the move to hosting. This is the one description of what is stored where,
who may write it, and what any importer or sync must produce. The rules, the Firestore backend, the
importer and the future MIS job are all built to this page. Change the page first.

Project: **`<your-project>`** (its own Firebase project, europe-west1). It reads nothing from
`another project` or any other project.

## The one rule that shapes everything

**Synced data and human-made data never share a document.**

- *Synced* data comes from MIS and the school's sheets. It is written only by scripts using the
  Admin SDK, and each run **replaces** it. Browsers can read it and can never write it.
- *Human-made* data is what teachers do in the app: desk layouts, seating, the out-of-class log,
  and a teacher's own preferences (the order of their My classes cards). Nothing else has a copy. No importer or sync ever writes, replaces or deletes it.

(The earlier plan put `students[]` and `seating` in one `classes/{setId}` document. A nightly sync
replacing the student list would have wiped the seating with it.)

## Who is signed in

Sign-in is Google, school accounts. Being `@example.org` is **not** enough — students share the domain.
A person gets in only if `access/{their email}` exists.

```
access/{email}                 doc id = the sign-in email, lower case        SYNCED (+ manual)
  { staffId: number | null,    MIS staff id; null = no MIS record (view only)
    fullName: string,
    role: "staff" | "admin",   "admin" has no extra powers in the app yet; reserved
    source: "mis" | "staff-list" | "manual",
    addedAt: timestamp, addedBy: string }
```

- A person with several addresses (someone may have three) gets **one doc per address**, same `staffId`.
- A teacher *owns* a class when their `staffId` is in that class's `teacherIds`. Everyone else on
  the list is a viewer. There is no coverage grant.
- `source: "manual"` rows (added with `npm run access`) are **kept** by the importer; `mis` and
  `staff-list` rows are replaced on every import. `access add` on an address that already has a
  row keeps that row's `staffId` and `fullName` unless `--staff-id` / `--name` are given (and says
  what it kept), so re-adding an imported teacher never turns them view-only.
- A client may `get` only its own access doc. No listing.

## Synced collections (clients read only)

```
sets/{setId}                   one per MIS teaching set — the rules read this for ownership
  { id: number, code: string, name: string, subjectId: number, yearId: number,
    teacherIds: number[], primaryTeacherId: number | null,
    roomId: number | null }    the room the set most often meets in (from the timetable)

rosters/{setId}                who is in the class
  { setId: number, syncedAt: timestamp,
    students: [ { id: number, name: string, first?: string, last?: string,
                  band?: "A"|"B"|"C"|"D", photo?: true } ] }

studentProfiles/{studentId}    read one at a time, when a student card is opened
  { band?: "A"|"B"|"C"|"D", strategies: string[],
    examArrangements: { codes: string[], notes: string } | null,
    source: string, syncedAt: timestamp }

photos/{studentId}             one per pupil with an MIS photo; read one at a time when a class opens
  { jpeg: bytes,               JPEG, ≤ 16 KB, no metadata (EXIF, ICC, comments)
    syncedAt: timestamp }

directory/sets                 one doc: { members: [ ...every sets/{id} doc... ], syncedAt }
directory/staff                one doc: { members: [ { id, fullName } ], syncedAt }   no emails
directory/rooms                one doc: { members: [ { id, name, buildingId, buildingName } ], syncedAt }
directory/subjects             one doc: { members: [ { id, name } ], syncedAt }
directory/meta                 { syncedAt, source, counts: { sets, staff, rooms, students, photos } }
```

The app loads the four `directory/*` docs once per visit (four reads) instead of scanning
collections. `sets/{setId}` exists as separate docs only because security rules cannot search
inside the aggregate.

`name` is the full name. `first` is the MIS preferred name, or the whole forename as written when
there is none ("Abdel Rahman" stays whole); `last` is the MIS surname. Both are optional, so older
data still works, and absent when MIS has nothing. A seat does not show `name`: the browser builds
a short label per class from `first` and `last` (`public/src/ui/seat-labels.js`, owner's ruling,
15 Nov 2026, which replaced the 13 Nov `Gabriel T.`) — the first name alone (`Gabriel`). Only where
two or more pupils in the same class share a first name (ignoring case and extra spaces) do those
pupils get the surname's first letter upper-cased and "." (`Omar J.`), then further surname letters
until their labels differ (`Omar Kh.` / `Omar Ka.`); two with the same first name and the same whole
surname show their full names. A pupil with no `first` or `last` falls back to the first and last
words of `name`. The full name stays in the seat's tooltip, on the student card and in the class
list. Printing uses the same labels.

`photo: true` is set by the importer on a roster entry exactly when `photos/{id}` is written; any
`photo` field in the snapshot's rosters is ignored. A client may `get` a photo if it is on the
access list (the staff list, never the domain); no listing, no writes. Photos are shown from memory
(`blob:` URLs for the visit only), never from a stored or shareable link. They are read only when a
class is opened, not for the class cards, and the class waits at most 1.5 s for them; a photo not
read by then shows the placeholder for that opening. There is no Cloud Storage bucket. See `sync/README.md`.

## Human-made collections (clients write, under the rules)

```
classes/{setId}                created the first time the class's teacher opens it
  { setId: number,
    seating: { "<deskId>#<n>": studentId },
    layout: null | { gridRows, gridCols, boardEdge, desks: [ {id,r,c,rot,w,h,kind?} ],
                     copiedFrom?: string, lastEditedBy?: staffId, lastEditedAt?: timestamp },
    lastEditedBy: staffId, lastEditedAt: timestamp }
```
- Read: anyone on the access list. Write: only a teacher of that set (`staffId` in
  `sets/{setId}.teacherIds`). Never deleted by a client.
- The rules check what rules can check: only these keys; `gridRows`/`gridCols` whole numbers 1–25;
  `boardEdge` one of four; `desks` a list of at most 625; `seating` a map of at most 700 entries;
  `lastEditedBy` equal to the writer's own `staffId` and `lastEditedAt` equal to the server time.
  Inside the layout: `lastEditedAt`, when present, is a timestamp (not tied to the server time —
  a seating-only save sends the stored layout back unchanged); `lastEditedBy`, when present, is
  the writer's own `staffId` **or** unchanged from the stored layout's. Rules cannot loop over a list, so each desk's
  fields are **not** checked there — `normaliseLayout` (`desks.js`) still runs on every read and
  save, and stays the defence against a malformed desk.
- "Copy a colleague's layout": the app finds the other sets with the same `roomId` in
  `directory/sets`, reads those `classes` docs, and takes the most recently edited layout.
  Adopting is a transaction that re-checks `layout == null`. A set with `roomId: null` copies from
  nobody: its teacher starts from a blank grid, and can still draw and save a layout.
- `copiedFrom` is written in two ways: by that first-open adoption (the layout then has no
  `lastEditedBy` / `lastEditedAt` of its own), and by a teacher's own copy (below), which also
  stamps the layout's own `lastEditedBy` (the copying teacher) and `lastEditedAt` (the time of the
  copy). Either way it names the source class, and the next Save layout on the target drops it.
- **Copy to my other classes** (owner's ruling, 16 Nov 2026, V2 with R1 to R5). From Desk layout, a
  teacher can give the class's **saved** layout to their other classes.
  - *Who can be a target:* only a set whose `teacherIds` contains the copying teacher's `staffId` —
    the same sets the rules let them write. A set taught with a colleague is listed too, unticked,
    naming the colleague. *Same room* means the same non-empty `roomId`; if the source has no room,
    the teacher's other sets with no room are treated as one room. Every other set they teach is
    listed behind a "show" control, unticked.
  - *What is written:* the target's `classes/{setId}` gets the source's stored `desks`,
    `gridRows`, `gridCols` and `boardEdge`, with `copiedFrom: <source class name>`,
    `layout.lastEditedBy` = the copying teacher and `layout.lastEditedAt` = server time; the doc's
    own `lastEditedBy` / `lastEditedAt` are stamped as for any save.
  - *Seating:* seats are kept by desk id, not by position — a target keeps every seat whose seat id
    (`<deskId>#<n>`) is in the copied layout and loses the rest, as a layout save prunes. A seat that
    already pointed at a desk the target did not have is dropped too, so a desk id that comes back
    with the copy never revives an old seat.
    A layout drawn separately loses every seat even with desks in the same places, and the list
    says so before anything is written. Where the target's roster is the same non-empty set of
    student ids as the source's, the teacher may also tick "Also copy who sits where": the
    target's seating then becomes the source's stored seating, limited to seats that exist in the
    copied layout, so nobody there is unseated (a student seated there now but unseated in the
    source does become unseated, and the list says how many). On a class that already has this
    exact layout, "who sits where" can be ticked alone: then only `seating`, `lastEditedBy` and
    `lastEditedAt` are written, the layout goes back exactly as stored and no `copiedFrom` is
    added. The seating is written as one map value (seat ids contain `#`), never as field paths.
  - *One transaction per target.* Each ticked class is written in its own transaction; one that
    changed after the list was read is skipped and named, and the others are still copied.
    Nothing is retried silently. No new field, collection or rule: the write is an ordinary
    `classes/{setId}` write by a teacher of that set.
- **No silent overwrites.** Every save is a transaction that re-reads the doc. The page remembers,
  per class, the stored `lastEditedAt` it opened the class on (and the layout's own state), and
  moves that on only after its own writes. A seating save is refused when the stored
  `lastEditedAt` differs; a layout save when the stored layout differs (a colleague's seating-only
  change does not block it). The teacher is told someone else changed the class, to copy what
  they need and reload. A first save on a doc that does not exist yet, and a page's own
  consecutive saves, go through. (The fixture backend has one user and no such check.)
  A **copy** checks two things. The source must still be what this page loaded (its stored layout
  is the one the page saw), or the whole copy is refused. Each **target** — a class this page never
  opened, so it has no seen-state — is checked against the doc-level `lastEditedAt` read when the
  list was built (`"absent"` for no doc): if it has moved, that target alone is skipped. After a
  copy, a colleague who had the target open is refused on their next save by the check above: a
  copy of the desks moves the doc's `lastEditedAt` and its layout, so both their seating save and
  their layout save are refused; "who sits where" alone moves only `lastEditedAt`, so their seating
  save is refused and their layout save, as after any seating-only change, is not.

```
visits/{autoId}                the out-of-class log — append only
  { studentId: number, classId: number, reason: "toilet" | "nurse",
    out: timestamp (server time), in: timestamp | null,
    byStaffId: number | null, byEmail: string,
    closedByStaffId?: number | null, closedByEmail?: string }
```
- Read and create: anyone on the access list (whoever is in the room is often not the class
  teacher). `byEmail` must be the writer's own email, `out` must be the server time, `in` must be
  null on create.
- Update: only to close a visit — `in` goes from null to the server time and the two `closedBy`
  fields are set; nothing else may change. Never deleted by a client.
- "Did not return" (60 minutes) is worked out on read, never stored.
- Queries: a student's visits today = `studentId ==` + `out >=` start of today (one composite
  index). A class's open visits = all visits with `out >=` 60 minutes ago, filtered in the browser
  to the class's students with `in == null` (no index; a few dozen docs at most).

```
teacherPrefs/{staffId}         one per teacher who has put their classes in their own order
  { classOrder: number[],      set ids, first card first; at most 200
    updatedAt: timestamp (server time), updatedByEmail: string }
```
- Read (`get`) and write (create, update): only the person whose own `staffId` is the document id.
  No listing, no delete. A view-only person (`staffId` null) has no classes and no document.
- Keyed by `staffId`, not email, so a person with several sign-in addresses has one order (owner's
  ruling, 15 Nov 2026: "Follow the teacher").
- The rules check: only these keys; `classOrder` is a list of at most 200; `updatedAt` equals the
  server time; `updatedByEmail` is the writer's own. Rules cannot loop over a list, so the ids are
  not checked there: on read the app keeps whole numbers only, ignores ids of classes the person
  does not teach, and puts classes missing from the list after it, alphabetically. An empty list
  means alphabetical.
- Human-made: no importer or sync reads, replaces or deletes it.

Anything not named on this page is denied.

## The snapshot — what every importer produces

The static file given on 10 Nov 2026 and the future MIS job feed the **same** script,
`scripts/import-snapshot.mjs`, by producing the same JSON file first. So replacing the static file
with a live sync changes where the snapshot comes from and nothing else.

```jsonc
{
  "generatedAt": "2026-11-10T12:00:00Z",
  "source": "static-file" | "mis" | "fixtures",
  "staff":    [ { "id": 204, "fullName": "R. Haddad", "emails": ["r.haddad@example.org"] } ],
  "extraAccess": [ { "email": "…@example.org", "fullName": "…", "staffId": null } ],  // leadership etc.
  "admins":   [ "…@example.org" ],
  "rooms":    [ { "id": 142, "name": "Room 204", "buildingId": 3, "buildingName": "Secondary Block" } ],
  "subjects": [ { "id": 12, "name": "Mathematics" } ],
  "sets":     [ { "id": 881, "code": "9A/Ma1", "name": "9A Mathematics", "subjectId": 12, "yearId": 9,
                  "teacherIds": [204], "primaryTeacherId": 204, "roomId": 142 } ],
  "rosters":  { "881": [ { "id": 40163, "name": "Sami Khalil", "first": "Sami", "last": "Khalil", "band": "C" } ] },
  "studentProfiles": { "40163": { "band": "C", "strategies": [], "examArrangements": null,
                                  "source": "…" } },
  "photos": { "40163": "<base64 JPEG>" }
}
```

`photos` is optional. Absent means none, so importing a snapshot without it removes every stored
photo, and the 20% guard catches that. `sync/build_snapshot.py` includes the photos by default,
from `private/photos/photos.json`, and refuses to build without them unless `--no-photos` is given,
so the normal rebuild always carries them.

`import-snapshot.mjs` validates the snapshot, prints what would change, and writes only with
`--write`. It replaces `access` (except `manual` rows), `sets`, `rosters`, `studentProfiles`, `photos` and
`directory/*`. It deletes synced docs that are no longer in the snapshot. It never touches
`classes`, `visits` or `teacherPrefs`. It reports — and does not fail on — staff with no email, emails that are not
`@example.org`, sets with no teacher, sets with no room, students in a roster with no profile, and
(as a count) exam arrangement codes the app does not know.

It **fails** on, among the structural checks: an empty `staff`, `sets` or `rosters` (a truncated
export would otherwise delete every imported access row and roster); `examArrangements` that is
not `{ codes: string[], notes: string }` or null; `strategies` that is not a list of strings; a
`rosters` or `studentProfiles` key that is not a number, or two keys for the same number
(`"0881"` and `"881"` — doc ids are written as `String(Number(key))`); a `photos` key that is not a
number; a roster entry's `first` or `last` that is present but not a non-empty string; a photo for
a pupil on no roster; a photo value that is not base64 JPEG, or is over 16 KB.

`--write` refuses to delete more than 20% of the docs in any of `access`, `sets`, `rosters`,
`studentProfiles`, `photos` unless `--force` is given, and prints the counts. Writes go in batches of 400,
which are not one transaction, with `directory/*` and the deletes last: if one fails, the script
says the import is **incomplete** and exits non-zero. Re-running the same command finishes it.

**Real student data never enters the repo.** Source files and snapshots built from them live in
`private/` (git-ignored) on the machine that runs the import. The importer refuses any snapshot
whose `source` is not `"fixtures"` if the file is inside the repo but outside `private/` — dry
runs and the emulator included. Development, tests and screenshots
use the synthetic fixtures only.

## Three ways the page runs

| Where the page is opened | Data |
|---|---|
| `<your-project>.web.app` (or `.firebaseapp.com`) | Firestore, live |
| `localhost` / `127.0.0.1` on port **5003** (`npm run serve`) | Firestore and Auth **emulators**, seeded from the fixtures by `npm run seed` |
| any other local address (`python scripts/dev-server.py 8011`) | the fixture file in the browser, as before — no sign-in |

`public/src/config.js` is still the only place this is chosen.
