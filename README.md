# Seat Planner (demo)

Classroom seating charts that match each room's real furniture. A teacher lays
out the desks once, then seats the class by dragging names onto desks, prints a
plan for a cover teacher, marks a student out of the room, and picks a student
at random to answer.

**This copy runs entirely on made-up test data.** Every name, class, room and
photo in `public/fixtures/` is invented. There is no sign-in and no database:
anything you change is kept only in your own browser.

## Try it

- **On GitHub Pages:** see *Publishing the demo* below.
- **On your own computer:** with Python installed, from this folder:

      python scripts/dev-server.py 8011

  then open http://127.0.0.1:8011. (Any static web server pointed at `public/`
  works too.)

You are signed in as the test teacher **R. Haddad**. Things to try:

- **My classes:** open a card. Drag the grip on a card to reorder them.
- **Seating:** *Change seating*, then drag students onto desks (dropping on a
  seated student swaps them), *Fill empty desks*, *Save seating*.
- **A student's card:** click a seated student; mark them out to the toilet or
  the nurse, and back in.
- **Pick a student**, under the Students card.
- **Print** a one-page plan.
- **Desk layout:** add singles, doubles and tables, drag them, turn them in 45°
  steps, move the board to another wall, *Copy to other classes…*.
- **Filters** on My classes find other teachers' classes, which open read only.

To start again from the original test data, clear the site's data in your
browser (or remove the `seatPlannerFixtures` key from localStorage).

## Publishing the demo (GitHub Pages)

1. Create a new repository and upload the contents of this folder (*Add file →
   Upload files*, then drag everything in, including the `.github` folder).
2. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
3. Open the **Actions** tab: the *Publish demo to GitHub Pages* run publishes
   `public/` (re-run it from there if it ran before step 2). The address appears
   in **Settings → Pages**, like `https://<you>.github.io/<repository>/`.

On a free account, GitHub Pages needs the repository to be public.

## How it is built

- Plain HTML, CSS and JavaScript modules in `public/`. No framework, no build
  step: what is in `public/` is exactly what the browser loads.
- `public/src/app.js` wires the three views (My classes, Seating, Desk layout);
  `public/src/ui/` draws the seating chart and the desk editor.
- **The screens never touch a database.** They call `public/src/data/index.js`,
  which hands the call to one of two backends with the same functions:
  - `fixtures.js`: the test data file, with changes kept in the browser;
  - `firestore.js` (+ `firebase.js`): a real Firebase project with Google
    sign-in.
- `public/src/config.js` is the only place that chooses between them.
- `docs/DATA-CONTRACT.md` describes every stored collection, who may read and
  write it, and the shape of the import file. `firestore.rules` enforces it.

## Connecting real data (later)

1. **Create a Firebase project** (console.firebase.google.com). Turn on
   **Authentication → Google** and **Firestore**. Add a Hosting site.
2. **Point this folder at it:** create `.firebaserc`:

       { "projects": { "default": "<your-project-id>" } }

   and replace the placeholder `<your-project>` with the same id in
   `scripts/access.mjs` and `scripts/import-snapshot.mjs`.

3. **Your organisation's domain:** replace `example.org` in
   `public/src/config.js` (`ALLOWED_DOMAIN`), `firestore.rules` and
   `scripts/access.mjs`.
4. **Switch the demo off:** set `DEMO = false` in `public/src/config.js`.
5. **Install the tools and check:** `npm install --include=dev`, then
   `npm run check` and `npm test`. The rules tests (`npm run test:rules`) and
   the local emulators (`npm run serve`, then `npm run seed`) need a Java 21 JDK.
6. **Publish the rules and the site:** `npx firebase deploy`. Hosting serves
   only `public/`, and never the test data (`firebase.json` excludes
   `fixtures/**` and all JSON).
7. **Load your data:** build one JSON file in the shape `docs/DATA-CONTRACT.md`
   calls *the snapshot* (staff, classes, students, rooms, subjects, and
   optionally support bands and photos), from whatever system holds it — a
   spreadsheet export or a small converter script. Then:

       npm run import -- private/snapshot.json                                       # dry run, changes nothing
       npm run import -- private/snapshot.json --write --project <your-project-id>

   Keep real files in `private/`, which git ignores; the importer refuses real
   data anywhere else in the folder.
8. **Let people in:** `npm run access -- add name@yourdomain --name "Full Name"`
   adds a person to the sign-in list (`npm run access -- list` shows it).

Real student data never belongs in the repository. Before going live with real
students, agree who may see what (names, support bands, photos) with whoever
is responsible for that data where you are.

## Tests

    node --test test/*.unit.test.mjs     # 149 unit tests, no install needed
    node scripts/check.mjs               # project checks
