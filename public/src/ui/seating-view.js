// Seating view — assign a class's students to the desks of its room.
//
// Desk POSITIONS are not editable here: the layout belongs to the room and is
// shared by every class that uses it (see CLAUDE.md, Room != Class). This view
// only changes `seating`, a { deskId: studentId } map owned by the class.
//
// Locked by default: seats move only while `arranging`, which the owner turns
// on with Change seating. Teachers rearrange at the start of term, not mid-lesson,
// so day to day a click on a student opens their card and nothing else — the
// chart cannot be rearranged by accident.

import { BANDS, bandLabel } from "../bands.js";
import { isTeacherDesk, seatIdsOf, normaliseLayout, turnedDeskReach } from "../desks.js";
import { arrangementLabels } from "../exam-arrangements.js";
import { NO_RETURN_AFTER_MIN } from "../data/index.js";
import { fitSeatNames } from "./fit-names.js";
import { seatLabels } from "./seat-labels.js";

// Names and free text from outside the app reach innerHTML — see html.js.
import { esc } from "../html.js";

// Resolved against this module's URL, not the page's, so it survives any route.
const PLACEHOLDER_PHOTO = new URL("../../assets/student-placeholder.png", import.meta.url).href;

// A door frame with an arrow leaving it — "out of the room". Inline so it
// takes currentColor and needs no request.
const EXIT_ICON = `
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none"
       stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M13 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h7"/>
    <path d="M20 12H10"/>
    <path d="M16 8l4 4-4 4"/>
  </svg>`;

export function createSeatingView({ mount, layout: storedLayout, students, seating, onChange,
                                   loadProfile, loadVisits,
                                   classId, readOnly = false, arranging: arrangingAtStart = false,
                                   loadOpenVisits, startVisit, endVisit, onOutChange,
                                   actions = null, picker = null }) {
  // Desks can be deleted from the room layout at any time, by anyone sharing
  // the room. A seat pointing at a desk that no longer exists would make its
  // student invisible: absent from the grid AND excluded from "unseated"
  // (they'd still count as seated). Prune on load so they resurface as
  // unseated instead of silently disappearing.
  // Each desk offers one seat per `size`, addressed `${deskId}#${i}`.
  // A teacher desk offers none, so converting a desk orphans its sitters the
  // same way deleting it would — and they resurface in Unseated below.
  // The data layer already normalises; doing it again here means this view is
  // safe to draw whatever it is handed.
  const layout = normaliseLayout(storedLayout);
  const liveSeatIds = new Set(layout.desks.flatMap(seatIdsOf));
  const kept = Object.entries(seating).filter(([seatId]) => liveSeatIds.has(seatId));
  const droppedCount = Object.keys(seating).length - kept.length;

  let seats = Object.fromEntries(kept);
  let selectedStudentId = null;
  let pickedStudentId = null;            // the random picker's choice; lit, not selected
  let arranging = arrangingAtStart && !readOnly;
  const locked = () => !arranging;          // readOnly can never arrange

  const el = document.createElement("div");
  el.className = "seating";
  mount.replaceChildren(el);

  const byId = new Map(students.map((s) => [s.id, s]));
  // A seat shows a short name, worked out once for the whole class (it only
  // has to tell this class's pupils apart). The full name stays in the seat's
  // title, on the card and in the class list. See seat-labels.js.
  const labels = seatLabels(students);
  const seatName = (stu) => labels.get(stu.id) ?? stu.name;
  const seatedIds = () => new Set(Object.values(seats));
  const deskFor = (studentId) =>
    Object.keys(seats).find((d) => seats[d] === studentId) ?? null;

  // Every seat the layout offers, in reading order: front-to-back, left-to-right.
  const allSeatIds = () =>
    layout.desks
      .slice()
      .sort((a, b) => a.r - b.r || a.c - b.c)
      .flatMap(seatIdsOf);          // teacher desk contributes nothing to fill

  // The avatar slot: a student's photo when they have one, a generic
  // placeholder when they don't. One element either way, so a photo arriving
  // changes nothing about the layout. onerror covers a photoUrl that 404s —
  // a broken-image glyph in the middle of a seating chart reads as a fault in
  // the chart rather than in one URL.
  // draggable="false": an <img> is draggable by default, so a mouse press on
  // the photo started the browser's own image drag (dragstart, then
  // pointercancel) and the seat never moved. Look F makes the photo most of
  // the seat, so the pointer drag below must start there too.
  const avatar = (stu) => `
    <img class="avatar" alt="" draggable="false" ${stu.photoUrl ? "" : "data-placeholder"}
         src="${esc(stu.photoUrl || PLACEHOLDER_PHOTO)}"
         onerror="this.onerror=null; this.setAttribute('data-placeholder',''); this.src='${PLACEHOLDER_PHOTO}'">`;

  // Colour alone can't carry four bands — it fails for colourblind readers and
  // dies on a photocopier, and these charts get printed for cover staff. The
  // LETTER is the identity; colour only reinforces it.
  const bandChip = (stu) =>
    stu.band && stu.band in BANDS
      ? `<span class="band band-${stu.band}" title="${bandLabel(stu.band)}"
              aria-label="${bandLabel(stu.band)}">${stu.band}</span>`
      : "";

  // The selected student's profile — band and behavioural strategies from the
  // school's sheets, read-only. Fetched per selection rather than for the whole
  // class: a chart of thirty would otherwise be thirty reads of the most
  // sensitive data here, to show nothing most of the time.
  let detail = { id: null, profile: null, visits: [], loading: false };

  // Which sections are expanded. Deliberately reset whenever the selection
  // changes, so strategies are never already-open for the next student: a
  // teacher's screen is often visible to the room, and this is the one place
  // the app shows a narrative about a named child.
  let openSections = new Set();

  // ---- out of class ----
  //
  // Marked from a student's profile card — toilet or nurse — not by tapping the
  // chart. A student who is out stays exactly where they're seated; the seat
  // just shows how long they've been gone, so the chart never lies about who
  // sits where.
  let openVisits = new Map();          // studentId -> { id, reason, out }
  let outError = null;                 // { studentId, message }: the last mark out/in that failed
  let tick = null;                     // re-render while someone is out, for the timer

  async function refreshOpenVisits() {
    if (classId == null) return;
    try {
      const rows = (await loadOpenVisits?.(classId)) ?? [];
      openVisits = new Map(rows.map((v) => [v.studentId, v]));
    } catch { openVisits = new Map(); }
    onOutChange?.(openVisits.size);
    retime();
    render();
  }

  // Ticks every second while anyone is out, rewriting ONLY the timer text. A
  // full render() per second would rebuild the DOM under the user — snapping an
  // open reason dropdown shut, and swapping the seat out from under a drag.
  //
  // It also catches a visit crossing NO_RETURN_AFTER_MIN, and only then does a
  // real refresh: the data layer stops calling that visit open, so the seat goes
  // back to normal and the card's history reloads to say "did not return".
  function retime() {
    clearInterval(tick);
    tick = null;
    if (openVisits.size > 0) {
      tick = setInterval(() => {
        const limit = NO_RETURN_AFTER_MIN * 60000;
        const lapsed = [...openVisits.values()].filter((v) => Date.now() - new Date(v.out) >= limit);
        if (lapsed.length) {
          clearInterval(tick);                    // one refresh, not one per second while it runs
          if (lapsed.some((v) => v.studentId === detail.id)) detail = { ...detail, id: null };
          refreshOpenVisits();
          return;
        }
        for (const t of el.querySelectorAll(".out-timer")) t.textContent = elapsed(t.dataset.since);
      }, 1000);
    }
  }

  // m:ss, or h:mm:ss past the hour — a trip that long is exactly the one that
  // needs to read clearly.
  const elapsed = (iso) => {
    const s = Math.max(0, Math.floor((Date.now() - new Date(iso)) / 1000));
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h ? `${h}:${pad(m)}:${pad(ss)}` : `${m}:${pad(ss)}`;
  };
  const timer = (iso) => `<span class="out-timer" data-since="${esc(iso)}">${elapsed(iso)}</span>`;

  function ensureDetail() {
    const id = selectedStudentId;
    if (id == null) { detail = { id: null, profile: null, visits: [], loading: false }; return; }
    if (detail.id === id) return;                       // already loaded, or in flight
    detail = { id, profile: null, visits: [], loading: true };
    openSections = new Set();
    Promise.all([
      Promise.resolve(loadProfile?.(id) ?? null).catch(() => null),
      Promise.resolve(loadVisits?.(id) ?? []).catch(() => []),
    ]).then(([profile, visits]) => {
      if (selectedStudentId !== id) return;             // selection moved on meanwhile
      detail = { id, profile, visits: visits ?? [], loading: false };
      render();
    });
  }

  const emit = () => onChange?.({ ...seats });

  // The chart crops to the furniture rather than drawing the whole room.
  //
  // A room is typically defined much larger than its furniture — 15x15 by
  // default, against maybe 8x9 of actual desks — and Fit has to make EVERY
  // column fit, so the empty ones shrink the seats that matter. Empty cells
  // render nothing here anyway (unlike the layout editor, which draws them as
  // drop targets), so the space being cropped is blank in every sense.
  //
  // Presentation only: {r,c} in the stored layout is untouched, and the Desk
  // layout tab still shows the room at its true size.
  const bounds = () => {
    if (layout.desks.length === 0) return { r0: 0, c0: 0, rows: layout.gridRows, cols: layout.gridCols };
    let r0 = Infinity, c0 = Infinity, r1 = -Infinity, c1 = -Infinity;
    for (const d of layout.desks) {
      r0 = Math.min(r0, d.r); c0 = Math.min(c0, d.c);
      r1 = Math.max(r1, d.r + (d.h ?? 1) - 1);
      c1 = Math.max(c1, d.c + (d.w ?? 1) - 1);
    }
    return { r0, c0, rows: r1 - r0 + 1, cols: c1 - c0 + 1 };
  };

  // Rows and columns inside the crop that no furniture touches — the aisles
  // between rows of desks, say — draw at a fraction of a cell. They are the
  // room's spacing, not places anyone sits, and at full size they spent most of
  // the chart on blank space. Presentation only, like the crop.
  const EMPTY_TRACK = 0.4;
  const tracks = (box) => {
    const usedR = new Set(), usedC = new Set();
    for (const d of layout.desks) {
      for (let i = 0; i < (d.h ?? 1); i++) usedR.add(d.r - box.r0 + i);
      for (let j = 0; j < (d.w ?? 1); j++) usedC.add(d.c - box.c0 + j);
    }
    const none = layout.desks.length === 0;           // an empty room stays full size
    const units = (n, used) => Array.from({ length: n }, (_, i) => (none || used.has(i) ? 1 : EMPTY_TRACK));
    const rowU = units(box.rows, usedR), colU = units(box.cols, usedC);
    const list = (u) => u.map((x) => (x === 1 ? "var(--cell)" : `calc(var(--cell) * ${x})`)).join(" ");
    // A turned desk at the room's edge swings out past its cells; the grid pads
    // that edge by exactly the overhang (zero unless an edge desk is turned), so
    // the room doesn't cut it off. See turnedDeskReach in desks.js.
    const reach = turnedDeskReach(layout.desks, box, rowU, colU);
    const base = (n, used) => (none ? n : used.size + (n - used.size) * EMPTY_TRACK);
    return {
      rows: list(rowU),
      cols: list(colU),
      reach,
      // Size in cells, for Fit: a narrow track is worth EMPTY_TRACK of one, and
      // the padding kept for a turned desk counts like any other cell.
      colUnits: base(box.cols, usedC) + reach.left + reach.right,
      rowUnits: base(box.rows, usedR) + reach.top + reach.bottom,
    };
  };

  // The timestamp is always "now" — corrections belong on the card, not
  // second-guessed at the moment of marking. NO readOnly check: whoever is in
  // the room may not be the class owner, and a log only the owner can write is
  // a log that goes unwritten on exactly the days it matters.
  // A refused or failed write is said on the card, where the teacher just
  // acted — otherwise it looks exactly like nothing happened.
  async function markOut(studentId, reason) {
    outError = null;
    try {
      await startVisit?.(studentId, classId, reason);
    } catch (err) {
      console.warn("out of class:", err.message);
      outError = { studentId, message: `Not marked out — ${err?.message || "something went wrong"}. Try again.` };
    }
    if (detail.id === studentId) detail = { ...detail, id: null };   // card reloads
    await refreshOpenVisits();
  }

  async function markIn(studentId) {
    const open = openVisits.get(studentId);
    if (!open) return;
    outError = null;
    try {
      await endVisit?.(open.id);
    } catch (err) {
      console.warn("out of class:", err.message);
      outError = { studentId, message: `Not marked back in — ${err?.message || "something went wrong"}. Try again.` };
    }
    if (detail.id === studentId) detail = { ...detail, id: null };   // card reloads
    await refreshOpenVisits();
  }

  const reasonLabel = (r) => (r === "nurse" ? "Nurse" : "Toilet");
  const hhmm = (iso) =>
    new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const minutesBetween = (a, b) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000));

  // A collapsed row: the count IS the indicator, so you can see that there is
  // something to read without reading it. A section with nothing in it is not
  // drawn at all — a row of "none"s is clutter on a card read at a glance.
  const section = (key, label, count, detailHtml, note = "") => count === 0 ? "" : `
    <button class="disclosure${openSections.has(key) ? " open" : ""}"
            data-section="${key}" aria-expanded="${openSections.has(key)}">
      <span class="disclosure-label">${label}</span>
      <span class="disclosure-count">${note || count}</span>
      <span class="chev" aria-hidden="true">${openSections.has(key) ? "▾" : "▸"}</span>
    </button>
    ${openSections.has(key) ? detailHtml : ""}`;

  // Band and strategies are read-only reference from the school's sheets — no
  // control here touches them. The out-of-class action is the one write this
  // card carries.
  function profileCard(stu) {
    const p = detail.profile;
    const sheetBand = p?.band && p.band in BANDS ? p.band : null;
    const band = sheetBand ?? (stu.band in BANDS ? stu.band : null);
    const disagrees = sheetBand && stu.band && sheetBand !== stu.band;

    const strategies = p?.strategies ?? [];
    const arrangements = arrangementLabels(p?.examArrangements?.codes);
    const examNotes = p?.examArrangements?.notes?.trim() ?? "";
    // From openVisits, not detail.visits: it's already loaded and kept fresh,
    // so the action never flashes "mark out" for a student who is already out
    // while their history is still fetching.
    const out = openVisits.get(stu.id);

    // Out now: since when, and a way back in. Not out: pick a reason to leave —
    // picking IS the action, so there is no separate "go" button to miss.
    const outAction = out
      ? `<div class="out-action out-now">
           <p class="out-now-line"><strong>${reasonLabel(out.reason)}</strong> ${timer(out.out)}</p>
           <button id="mark-in" data-student="${esc(stu.id)}">Mark back in</button>
         </div>`
      : `<div class="out-action">
           <label for="out-reason" class="out-icon" title="Mark out of class">
             ${EXIT_ICON}<span class="sr-only">Mark out of class</span>
           </label>
           <select id="out-reason" data-student="${esc(stu.id)}">
             <option value="" selected disabled>Select reason…</option>
             <option value="toilet">Toilet</option>
             <option value="nurse">Nurse</option>
           </select>
         </div>`;

    const body = detail.loading
      ? `<p class="profile-empty">Loading…</p>`
      : `
        ${section("strategies", "Strategies", strategies.length,
            `<ul class="strategies">${strategies.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>`)}

        ${section("exams", "Exam arrangements", arrangements.length + (examNotes ? 1 : 0),
            `<ul class="arrangements">${arrangements.map((a) => `<li>${a}</li>`).join("")}</ul>
             ${examNotes ? `<p class="arrangement-notes">${esc(examNotes)}</p>` : ""}`,
            arrangements.length ? String(arrangements.length) : "notes")}

        ${section("visits", "Out of class today", detail.visits.length,
            `<ul class="visits">${detail.visits.map((v) => `
               <li>${v.in
                 ? `${reasonLabel(v.reason)}: ${hhmm(v.out)} – ${hhmm(v.in)}
                    <span class="visit-mins">${minutesBetween(v.out, v.in)} min</span>`
                 : v.notReturned
                 ? `${reasonLabel(v.reason)}: ${hhmm(v.out)}
                    <span class="no-return">did not return</span>`
                 : `<strong>${reasonLabel(v.reason)} — out since ${hhmm(v.out)}</strong>
                    <span class="visit-mins">${timer(v.out)}</span>`}</li>`)
               .join("")}</ul>`,
            out ? "out now" : "")}`;

    return `
      <div class="profile">
        <button class="profile-back" id="profile-back" title="Hide this card and show the student list">Hide</button>
        ${avatar(stu)}
        <p class="profile-name">${esc(stu.name)}</p>
        ${band
          ? `<p class="profile-band"><span class="band band-${band}">${band}</span>
               ${bandLabel(band)}</p>`
          : ""}
        ${disagrees
          ? `<p class="notice">The class list says band ${esc(stu.band)}; the sheet says
               ${sheetBand}. The sheet is shown.</p>`
          : ""}
        ${arranging && deskFor(stu.id)
          ? `<button id="remove-seat">Remove from seat</button>`
          : ""}
        ${outAction}
        ${outError?.studentId === stu.id ? `<p class="notice" role="alert">${esc(outError.message)}</p>` : ""}
        ${body}
      </div>`;
  }

  function render() {
    ensureDetail();
    const seated = seatedIds();
    const unseated = students.filter((s) => !seated.has(s.id));
    const box = bounds();
    const track = tracks(box);

    const deskCells = layout.desks.map((d) => {
      const w = d.w ?? 1, h = d.h ?? 1;

      // Furniture, not a seat: rendered with no .seat inside it, which is also
      // what makes it reject drops — the drag handler resolves its target with
      // closest(".seat") and finds nothing here.
      if (isTeacherDesk(d)) {
        return `
          <div class="deskgroup teacher"
               style="--r:${d.r - box.r0}; --c:${d.c - box.c0}; --w:${w}; --h:${h}; --rot:${d.rot ?? 0}deg"
               title="Teacher desk">
            <span class="desk-label">Teacher</span>
          </div>`;
      }

      const slots = Array.from({ length: w * h }, (_, i) => {
        const seatId = `${d.id}#${i}`;
        const stu = byId.get(seats[seatId]);
        const isSel = stu && stu.id === selectedStudentId;
        const isPicked = stu && stu.id === pickedStudentId;
        return `
          <button class="seat ${stu ? "taken" : "free"} ${isSel ? "sel" : ""} ${isPicked ? "picked" : ""}
                         ${stu && openVisits.has(stu.id) ? "out" : ""}"
                  data-desk="${esc(seatId)}" data-student="${stu ? esc(stu.id) : ""}"
                  title="${stu ? esc(stu.name) : "Empty seat"}">
            <span class="label">${
              // Out: the timer alone. The seat's job right now is "how long have
              // they been gone" — the name is on hover, and a click opens the card.
              // On paper the timer means nothing, so the name (and band) print
              // in its place.
              stu && openVisits.has(stu.id)
                ? `${timer(openVisits.get(stu.id).out)}
                   ${bandChip(stu).replace('class="band', 'class="print-only band')}
                   <span class="nm print-only">${esc(seatName(stu))}</span>`
              : stu
                ? `${bandChip(stu)}
                   ${avatar(stu)}
                   <span class="nm">${esc(seatName(stu))}</span>`
              : `<span class="plus">+</span>`}</span>
          </button>`;
      }).join("");

      // Turned an odd multiple of 45° (45°, 135°…; other angles keep the corner): the seat is a diamond on screen,
      // and the band chip moves from the label's corner (outside the diamond)
      // to the seat's top point (styles.css, .deskgroup[data-diag]).
      const diag = ((((d.rot ?? 0) % 360) + 360) % 360) % 90 === 45;
      return `
        <div class="deskgroup" ${diag ? "data-diag" : ""}
             style="--r:${d.r - box.r0}; --c:${d.c - box.c0}; --w:${w}; --h:${h}; --rot:${d.rot ?? 0}deg">
          ${slots}
        </div>`;
    });

    // The column is two-state: the class list, or the selected student's card.
    // Selection already exists and is already the primary gesture, so the card
    // needs no new one — and while planning it appears exactly when you are
    // deciding where that student should sit.
    const selected = selectedStudentId != null ? byId.get(selectedStudentId) : null;

    el.classList.toggle("arranging", arranging);

    el.innerHTML = `
      <div class="side">
      <aside class="roster">
        ${selected ? profileCard(selected) : `
        <div class="roster-head">
          <strong>Students</strong>
        </div>
        ${arranging
          ? `<p class="hint arrange-hint">Drag a student onto a desk, or click one
               then a desk. Dropping on someone swaps them.</p>`
          : ""}
        ${droppedCount > 0
          // What happened, not an instruction: after a layout save the
          // unseating is already stored, and the Save button (red only when
          // something is unsaved) says whether anything is left to save.
          ? `<p class="notice">${droppedCount} student${droppedCount === 1 ? "" : "s"}
               lost a desk when the room layout changed and ${droppedCount === 1 ? "is" : "are"}
               now unseated.</p>`
          : ""}
        <ul class="students">
          ${unseated.length === 0
            ? `<li class="empty">Everyone has a seat${
                // Locked, the chart looks finished and nothing says how to
                // change it. Only the owner can, so only the owner is told.
                !readOnly && !arranging
                  ? `<span class="empty-hint">To make any changes, click
                       <strong>Change seating</strong> above.</span>`
                  : ""}</li>`
            : unseated.map((s) => `
                <li><button class="student ${s.id === selectedStudentId ? "sel" : ""}"
                            data-student="${esc(s.id)}"><span class="student-name">${esc(s.name)}</span>${bandChip(s)}</button></li>`).join("")}
        </ul>`}
        ${arranging
          ? `<div class="roster-foot">
               <button id="autoseat">Fill empty desks</button>
               <button id="unseatall">Unseat all</button>
             </div>`
          : ""}
      </aside>
      </div>

      <div class="plan edge-${layout.boardEdge ?? "top"}">
        <div class="board">Front of room / board</div>
        <div class="editor seatgrid"
             style="--rows:${box.rows}; --cols:${box.cols};
                    --col-units:${track.colUnits}; --row-units:${track.rowUnits};
                    --reach-t:${track.reach.top}; --reach-r:${track.reach.right};
                    --reach-b:${track.reach.bottom}; --reach-l:${track.reach.left};
                    --cell:var(--seat-cell, 56px); --gap:var(--seat-gap, 7px);
                    grid-template-rows:${track.rows}; grid-template-columns:${track.cols}">
          ${deskCells.join("")}
        </div>
      </div>
      ${unseated.length
        ? `<p class="print-only unseated-print"><strong>Not seated:</strong>
             ${unseated.map((s) => esc(s.name)).join(", ")}</p>`
        : ""}`;

    // The owner's Change seating / Save / Cancel sit above the card, first thing
    // in the column. The same node is re-attached after every render, so its
    // listeners survive.
    if (actions) el.querySelector(".side").prepend(actions);
    // The random picker sits under the card, the same way (app.js).
    if (picker) el.querySelector(".side").append(picker);

    // The seats were just rebuilt with full names and no fit steps, so fit
    // them again. It measures: while the chart is hidden (a class opening)
    // nothing has line boxes and nothing changes; app.js fits again once the
    // cell size is applied (applyFit).
    fitSeatNames(el);
  }

  // Move a student to a desk, displacing or swapping with whoever is there.
  // Shared by both interactions below. Returns false if nothing changed.
  function place(studentId, deskId) {
    const previous = deskFor(studentId);
    if (previous === deskId) return false;
    const sitting = seats[deskId];
    if (previous) delete seats[previous];
    // A seated student swaps into the desk they came from. An unseated one has
    // nowhere to swap into, so whoever was there is simply displaced.
    if (sitting != null && sitting !== studentId && previous) seats[previous] = sitting;
    seats[deskId] = studentId;
    return true;
  }

  // ---- drag a student onto a desk ----
  //
  // The layout editor drags desks, so dragging students is what people try
  // first. Click-to-select still works and is the keyboard/touch-friendly path;
  // this is the discoverable one.

  let drag = null;        // { studentId, pointerId, startX, startY, moved, ghost }
  let suppressClick = false;
  const DRAG_THRESHOLD = 5;   // px before a press counts as a drag, not a click

  function studentIdFrom(target) {
    const stu = target.closest(".student");
    if (stu) return Number(stu.dataset.student);
    const seat = target.closest(".seat.taken");
    if (seat) return seats[seat.dataset.desk] ?? null;
    return null;
  }

  // A photo that fails after the chart is drawn becomes the placeholder (the
  // img's inline onerror), which takes the other ladder in fit-names.js (seat
  // look F is for a real photo only), so that seat's name is fitted again.
  // Capturing, because error does not bubble; it runs before the inline
  // handler, so the re-fit waits a tick for the swap. Attached once, here.
  el.addEventListener("error", (e) => {
    if (e.target instanceof HTMLImageElement && e.target.classList.contains("avatar")) {
      setTimeout(() => fitSeatNames(el), 0);
    }
  }, true);

  el.addEventListener("pointerdown", (e) => {
    if (locked()) return;                     // seats move only while arranging
    const studentId = studentIdFrom(e.target);
    if (studentId == null) return;
    drag = { studentId, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
             moved: false, ghost: null };
  });

  el.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < DRAG_THRESHOLD) return;
      drag.moved = true;
      drag.ghost = document.createElement("div");
      drag.ghost.className = "drag-ghost";
      drag.ghost.textContent = byId.get(drag.studentId)?.name ?? "";
      document.body.append(drag.ghost);
      el.classList.add("dragging-student");
    }
    drag.ghost.style.left = `${e.clientX}px`;
    drag.ghost.style.top = `${e.clientY}px`;

    // Highlight whatever desk is under the pointer.
    el.querySelectorAll(".seat.drop").forEach((n) => n.classList.remove("drop"));
    drag.ghost.hidden = true;
    document.elementFromPoint(e.clientX, e.clientY)?.closest(".seat")?.classList.add("drop");
    drag.ghost.hidden = false;
  });

  function endStudentDrag(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const { studentId, moved, ghost } = drag;
    drag = null;

    if (!moved) return;                       // a plain click; let the click handler run
    ghost.hidden = true;
    const seat = document.elementFromPoint(e.clientX, e.clientY)?.closest(".seat");
    ghost.remove();
    el.classList.remove("dragging-student");
    el.querySelectorAll(".seat.drop").forEach((n) => n.classList.remove("drop"));

    suppressClick = true;                     // don't let this gesture also select
    setTimeout(() => { suppressClick = false; }, 0);

    if (!seat) return;                        // dropped outside the grid
    if (place(studentId, seat.dataset.desk)) {
      selectedStudentId = null;
      render();
      emit();
    }
  }

  el.addEventListener("pointerup", endStudentDrag);
  el.addEventListener("pointercancel", endStudentDrag);

  // The selected student back to Unseated: the selection clears, so the list
  // shows again. One path for both ways in: clicking their own desk while
  // arranging, and the card's Remove from seat button (arranging, seated only).
  function unseatSelected() {
    const deskId = selectedStudentId != null ? deskFor(selectedStudentId) : null;
    if (deskId == null) return;
    delete seats[deskId];
    selectedStudentId = null;
    render(); emit();
  }

  // ---- select a student, then click a desk ----

  el.addEventListener("click", (e) => {
    if (suppressClick) return;

    const disc = e.target.closest(".disclosure");
    if (disc) {
      const key = disc.dataset.section;
      openSections.has(key) ? openSections.delete(key) : openSections.add(key);
      render();
      return;
    }

    if (e.target.closest("#profile-back")) {
      selectedStudentId = null;               // clearing selection restores the list
      render();
      return;
    }

    if (e.target.closest("#remove-seat")) {
      if (!locked()) unseatSelected();
      return;
    }

    const markInBtn = e.target.closest("#mark-in");
    if (markInBtn) {
      markIn(Number(markInBtn.dataset.student));
      return;
    }

    const stuBtn = e.target.closest(".student");
    if (stuBtn) {
      const id = Number(stuBtn.dataset.student);
      selectedStudentId = selectedStudentId === id ? null : id;
      render();
      return;
    }

    const seat = e.target.closest(".seat");

    if (seat) {
      const deskId = seat.dataset.desk;
      const sitting = seats[deskId];

      // Placing only while arranging. Otherwise a click on an occupied seat
      // just opens that student's card, below.
      if (!locked() && selectedStudentId != null) {
        // Clicking the selected student's own desk unseats them — otherwise a
        // single student could only be removed via "Unseat all".
        if (deskFor(selectedStudentId) === deskId) {
          unseatSelected();
          return;
        }

        const moved = place(selectedStudentId, deskId);
        selectedStudentId = null;
        render();
        if (moved) emit();                        // place() is a no-op sometimes
        return;
      }

      if (sitting != null) {
        // Picking someone up is a READ, not a change — it opens their card.
        // Emitting here marked the chart unsaved for merely looking at a
        // student, and then every route out asked to confirm.
        selectedStudentId = sitting;
        render();
        return;
      }
      return;                                     // empty desk, nothing selected
    }

    if (e.target.id === "autoseat") {
      const seated = seatedIds();
      const queue = students.filter((s) => !seated.has(s.id));
      // Seats, not desks: one desk can offer up to four of them. Front-to-back,
      // left-to-right, so filling follows the order a teacher reads the room.
      for (const seatId of allSeatIds()) {
        if (queue.length === 0) break;
        if (seats[seatId] == null) seats[seatId] = queue.shift().id;
      }
      selectedStudentId = null;
      render(); emit();
      return;
    }

    if (e.target.id === "unseatall") {
      seats = {};
      selectedStudentId = null;
      render(); emit();
    }
  });

  // Picking a reason IS the action — no separate "go" button to miss.
  el.addEventListener("change", (e) => {
    const select = e.target.closest("#out-reason");
    if (!select || !select.value) return;
    markOut(Number(select.dataset.student), select.value);
  });

  render();

  refreshOpenVisits();

  return {
    // Random student picker (app.js): who may be drawn — seated and in the
    // room — and which seat to light up.
    get pickable() {
      return Object.values(seats).filter((id) => byId.has(id) && !openVisits.has(id));
    },
    // Unchanged, nothing to redraw. A new view starts with nobody lit, so the
    // first call after openClass (which builds a new view) always draws.
    setPicked(id) {
      if ((id ?? null) === pickedStudentId) return;
      pickedStudentId = id ?? null;
      render();
      if (pickedStudentId != null) {
        el.querySelector(".seat.picked")?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    },
    setArranging(on) {
      arranging = on && !readOnly;
      selectedStudentId = null;      // a student armed in one mode shouldn't carry over
      render();
    },
    get outCount() { return openVisits.size; },
    destroy() { clearInterval(tick); },
    get seating() { return { ...seats }; },
    get droppedCount() { return droppedCount; },
    get unseatedCount() {
      const seated = seatedIds();
      return students.filter((s) => !seated.has(s.id)).length;
    },
  };
}
