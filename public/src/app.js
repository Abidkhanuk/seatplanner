// Wires the three views, behind the sign-in gate at the bottom (live and
// emulator mode only — see config.js). The database lives under data/.
//
//   classes  the landing page: the teacher's own classes as cards, plus filters
//   seating  one class, opened from a card
//   layout   desk positions for the open class — every class has its own
//
// Seating and layout stay separate deliberately: it avoids one grid where
// dragging would mean two different things.

import {
  listRooms,
  listClasses, filterClasses, listClassFilters, getClass, saveSeating,
  getStudentProfile, getOutOfClassVisits, getOpenVisits, startOutOfClassVisit, endOutOfClassVisit,
  listStaff,
  getClassLayout, saveClassLayout, adoptClassLayout,
  listCopyTargets, copyLayoutTo, otherClassCount,
  getClassOrder, saveClassOrder,
  needsSignIn, startSession, signIn, signOut, session, onSignedOut,
} from "./data/index.js";
import { createRoomEditor, ROT_STEP } from "./ui/room-editor.js";
import { createSeatingView } from "./ui/seating-view.js";
import { fitSeatNames } from "./ui/fit-names.js";
import { totalSeats, seatIdsOf, layoutSig } from "./desks.js";
import { esc } from "./html.js";
import { pickNext, roundProgress } from "./picker.js";
import { orderClasses, moveClass } from "./class-order.js";
import { sortStaffByFirstName } from "./staff-order.js";
import {
  groupTargets, copyEffect, defaultTicks, canTickSeating, rowText, rowTone, subText, summaryText, goText,
  offerText, leadText, whyText, moreText, noteText, headingText, planWrites, resultText,
  seatingBlockedText, othersControl,
} from "./copy-layout.js";

const $ = (s) => document.querySelector(s);

let editor = null;
let seatingView = null, currentClass = null, seatingLayoutSig = null;
let seatingIsDirty = false, layoutIsDirty = false;
let currentView = "classes";

// Opening a class rebuilds its seating view from stored data, so navigating
// away with unsaved changes throws them away. Ask first — silently discarding a
// teacher's rearranged chart is the worst thing this app could do.
function okToLeave() {
  if (!seatingIsDirty && !layoutIsDirty) return true;
  const what = seatingIsDirty && layoutIsDirty ? "seating and layout changes"
             : seatingIsDirty ? "seating changes" : "layout changes";
  return window.confirm(`You have unsaved ${what}. Leave without saving?`);
}

// ===== routes =====
//
// The address says where you are, so a class can be bookmarked, a refresh stays
// put, and the browser's Back button moves within the app instead of leaving:
//
//   #/                     My classes
//   #/class/881            that class's seating chart
//   #/class/881/layout     its desk layout (owner only; anyone else gets seating)
//
// Every move goes through the address: buttons call navigate(), which changes
// the hash, and applyRoute() draws whatever the hash says. Back, Forward, a
// bookmark and a typed address all arrive the same way.

const classHash = (id, view = "seating") => `#/class/${id}${view === "layout" ? "/layout" : ""}`;

function parseHash(hash = location.hash) {
  const m = /^#\/class\/(\d+)(\/layout)?$/.exec(hash);
  return m ? { classId: Number(m[1]), view: m[2] ? "layout" : "seating" } : { classId: null, view: "classes" };
}

// Leaving the open class is the only move that can discard work. Switching
// between its own Seating and Desk layout never does.
const leavesOpenClass = (classId) =>
  currentView !== "classes" && currentClass != null && currentClass.id !== classId;

// Set by navigate() once the teacher has agreed to leave, so applyRoute()
// doesn't ask a second time for the same move.
let leaveConfirmed = false;

// `onLeave` runs only once the move is certain (nothing unsaved, or the
// teacher said leave), before the new view is drawn. My classes uses it to
// clear the filters, so answering no to the question leaves them as they were.
function navigate(hash, onLeave) {
  if (leavesOpenClass(parseHash(hash).classId) && !okToLeave()) return;
  onLeave?.();
  leaveConfirmed = true;
  if (location.hash === hash) route(); else location.hash = hash;
}

async function applyRoute() {
  const { classId, view } = parseHash();
  $("#route-error").hidden = true;       // a failed open is reported until the next move

  // Back, Forward or a typed address with unsaved work: ask, and if the answer
  // is no, put the address back where it was. (pushState raises no hashchange.)
  if (leavesOpenClass(classId) && !leaveConfirmed && !okToLeave()) {
    history.pushState(null, "", classHash(currentClass.id, currentView));
    return;
  }
  // A copy being written finishes where it started: its result belongs on
  // this class's Desk layout (the list says "Copying…" meanwhile).
  if (copyWriting) {
    leaveConfirmed = false;
    history.pushState(null, "", classHash(currentClass.id, currentView));
    return;
  }
  leaveConfirmed = false;

  if (classId == null) {
    seatingDirty(false); layoutDirty(false);
    await renderCards();                 // seat counts may have changed
    await showView("classes");
    document.title = "Seat Planner";
    return;
  }

  // Coming from My classes always rebuilds from what is stored, as opening a
  // card always has. Moving between the class's own two views does not.
  if (currentClass?.id !== classId || currentView === "classes") {
    // Read once and handed on: a second read would wait on the photos again.
    const cls = await getClass(classId);
    if (!cls) {                          // an old bookmark, or a mistyped address
      history.replaceState(null, "", "#/");
      return applyRoute();
    }
    await openClass(classId, { cls });
  }
  const want = view === "layout" && canEditLayout() ? "layout" : "seating";
  if (want !== view) history.replaceState(null, "", classHash(classId, want));
  await showView(want);
  document.title = `${currentClass.name} — Seat Planner`;
}

// One route at a time: a second Back press while a class is still opening
// waits its turn instead of drawing over it.
let routing = Promise.resolve();
function route() {
  // The last catch keeps the chain alive: a rejected `routing` would skip every later route.
  routing = routing.then(applyRoute).catch(routeFailed).catch((err) => console.error(err));
  return routing;
}

// Opening a class can fail — offline, or a write the rules refuse when its
// teacher's first open fixes the layout. Silently doing nothing looked like a
// dead card. Back to My classes, nothing half-open, and say what happened.
async function routeFailed(err) {
  console.error(err);
  currentClass = null;                   // never save one class's chart onto another
  seatingView?.destroy();
  seatingView = null;
  arranging = false;
  seatingDirty(false); layoutDirty(false);
  history.replaceState(null, "", "#/");
  try { await renderCards(); } catch { /* the message below still shows */ }
  await showView("classes");
  document.title = "Seat Planner";
  const note = $("#route-error");
  note.textContent = `That class could not be opened — ${err?.message || "something went wrong"}. ` +
    "Try again, or reload the page.";
  note.hidden = false;
}

// ===== views =====

async function showView(which) {
  // A layout saved on the Desk layout tab may differ from the one this seating
  // view was built on. Rebuild only when it actually does, carrying unsaved
  // seating across so navigation never discards work.
  if (which === "seating" && currentClass) {
    const { layout } = await getClassLayout(currentClass.id);
    if (layout && layoutSig(layout) !== seatingLayoutSig) {
      await openClass(currentClass.id, { keepSeating: seatingView.seating });
    }
  }

  // The copy list belongs to the Desk layout it was opened from: leaving that
  // view (My classes, Seating, Back) closes it, and a late list read is dropped.
  if (which !== "layout") {
    copyToken++;
    if ($("#copy-dialog").open) $("#copy-dialog").close();
  }

  $("#view-classes").hidden = which !== "classes";
  $("#view-seating").hidden = which !== "seating";
  $("#view-layout").hidden  = which !== "layout";
  // One header, two faces. On My classes it is just the app's name — no tabs,
  // since the cards are the way in. In a class it names the class, room and
  // teacher on the left, with the tabs on the right: Seating and Desk layout
  // (the latter only for the class's teacher, since nobody else can change
  // it), then the way back out: Back to results while a filter is set (the
  // class was found through it), and My classes last.
  const inClass = which !== "classes" && currentClass != null;
  currentView = which;
  if (inClass) {
    $("#class-title").textContent = which === "layout"
      ? `Editing desk layout — ${currentClass.name}`
      : currentClass.name;
  }
  $("#app-title").hidden = inClass;
  $("#class-head").hidden = !inClass;
  $("#tab-classes").hidden = !inClass;
  $("#tab-results").hidden = !inClass || !filtersSet();
  $("#who").hidden = inClass || !session();      // name + Sign out: My classes face only
  $("#tab-seating").hidden = !inClass;
  $("#tab-layout").hidden = !inClass || !canEditLayout();
  $("#tab-seating").classList.toggle("active", which === "seating");
  $("#tab-layout").classList.toggle("active", which === "layout");
  $("#print-chart").hidden = which !== "seating";   // anyone who can see a chart can print it
  syncPicker();
  syncSeatingToolbar();

  // Fit measures the plan, and the plan has no width until this line has run:
  // openClass builds the chart while the section is still hidden. Re-fit here,
  // once it is actually on screen.
  if (which === "seating") applyFit();
}

// ===== landing page: class cards =====

// MIS numbers the Early Years below Year 1: -1 is EY1 and 0 is EY2.
const EARLY_YEARS = { "-1": "EY1", "0": "EY2" };
const yearLabel = (y) => EARLY_YEARS[String(y)] ?? `Year ${y}`;

// Subject, year and teacher all narrow the same list, and any one of them
// switches the page from "My classes" to results across every class.
// A redraw first ends any card drag, and no drag can start until it has
// drawn: the cards are about to be replaced, and a drag begun on them would
// hold nodes no longer on the page (the grips then stopped answering).
let cardsRedrawing = 0;

// Any filter set means the cards are results, not My classes. The selects
// keep their values while a class is open, so this also says whether the
// class was reached through them (the header's Back to results tab).
const filtersSet = () => ["#teacher", "#subject", "#year"].some((id) => $(id).value !== "");

async function renderCards() {
  cancelCardDrag();
  cardsRedrawing++;
  try { await drawCards(); } finally { cardsRedrawing--; }
}

async function drawCards() {
  const teacherId = $("#teacher").value;
  const subjectId = $("#subject").value;
  const yearId = $("#year").value;
  const searching = filtersSet();

  const staff = await listStaff();
  const nameOf = (id) => staff.find((s) => s.id === id)?.fullName ?? "?";
  const rooms = await listRooms();

  // My classes: the teacher's own order first, the rest alphabetically. Filter
  // results keep their year-then-code order and are never reordered.
  // If the order cannot be read (offline, refused), the cards still show, A–Z,
  // with no grips: a move then would save over the order we could not read.
  // Nothing is said on the page; the next visit reads again (the data layer
  // keeps no failed read).
  let savedOrder = [], orderRead = !searching;
  if (!searching) {
    try { savedOrder = await getClassOrder(); }
    catch (err) { console.warn("My classes order not read; showing A–Z", err); orderRead = false; }
  }
  const list = searching
    ? await filterClasses({ teacherId, subjectId, yearId })
    : orderClasses(await listClasses(), savedOrder);
  const reorderable = orderRead && list.length >= 2;

  // The title restates every active filter, in the order you'd say it aloud:
  // "3 results — Mathematics · Year 9 · taught by R. Haddad".
  const subjectName = $("#subject").selectedOptions[0]?.textContent;
  const narrowing = [
    subjectId && subjectName,
    yearId && yearLabel(yearId),
    teacherId && `taught by ${nameOf(Number(teacherId))}`,
  ].filter(Boolean);

  $("#clear-filters").hidden = !searching;
  $("#reorder-az").hidden = !(reorderable && savedOrder.length > 0);
  if (searching) setReorderStatus("");
  $("#grid-title").textContent = searching
    ? `${list.length} ${list.length === 1 ? "result" : "results"} — ${narrowing.join(" · ")}`
    : "My classes";

  if (list.length === 0) {
    cancelCardDrag();                    // the grid is replaced here
    $("#class-grid").innerHTML = `<p class="empty-state">${
      searching
        ? "No class matches. Try a different subject, year or teacher."
        : "You don't teach any classes. Use the filters above to find a class — " +
          "including one you are covering."
    }</p>`;
    return;
  }

  const cards = await Promise.all(list.map(async (c) => {
    const room = rooms.find((r) => r.id === c.roomId);
    const deskList = (await getClassLayout(c.id))?.layout.desks ?? [];
    const seats = totalSeats(deskList);        // the teacher desk offers none
    // Only seats that exist: a student whose desk has gone is not seated.
    const live = new Set(deskList.flatMap(seatIdsOf));
    const seated = Object.keys(c.seating).filter((seatId) => live.has(seatId)).length;
    const total = c.students.length;
    const pct = total ? Math.round((seated / total) * 100) : 0;

    const inside = `
        <span class="card-top">
          <span class="card-name">${esc(c.name)}</span>
          <span class="card-code">${esc(c.code)}</span>
        </span>
        <span class="card-meta">${room ? esc(room.name) : "no room"} · ${seats} seats ·
          ${esc(c.teacherIds.map(nameOf).join(", "))}</span>
        <span class="card-bar"><span style="width:${pct}%"></span></span>
        <span class="card-meta">${seated} of ${total} students seated</span>
        <span class="card-tags">
          ${c.access === "owner" ? "" : `<span class="role ${c.access}">read only</span>`}
        </span>`;
    // A button may not hold a button, so a card with a grip is a frame holding
    // two: the card that opens the class, and the grip that moves it.
    return reorderable
      ? `
      <div class="card has-grip" data-id="${esc(c.id)}">
        <button type="button" class="card-open" data-open="${esc(c.id)}">${inside}
        </button>
        <button type="button" class="card-grip" aria-label="Move ${esc(c.name)}"
                aria-describedby="reorder-how">${GRIP_ICON}</button>
      </div>`
      : `
      <button class="card" data-open="${esc(c.id)}">${inside}
      </button>`;
  }));

  cancelCardDrag();                      // the grid is replaced here
  $("#class-grid").innerHTML = cards.join("");
}

// ===== My classes order =====
//
// V1 Handle (owner, 15 Nov 2026: "Approve with V1"): a grip on every card of
// My classes, when the teacher has two or more. Drag the grip at any time, or
// focus it and use the arrow keys (Home / End: first / last). Every move saves
// at once, per teacher (teacherPrefs/{staffId}), so the order follows them to
// any device; "Back to A–Z" clears it. The order is a preference, not work:
// nothing asks before leaving, and a failed save says so and the next move
// tries again. The grip never opens the class.

const GRIP_ICON = '<svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="4" cy="2.5" r="1.4"/>' +
  '<circle cx="10" cy="2.5" r="1.4"/><circle cx="4" cy="7" r="1.4"/><circle cx="10" cy="7" r="1.4"/>' +
  '<circle cx="4" cy="11.5" r="1.4"/><circle cx="10" cy="11.5" r="1.4"/></svg>';
const CARD_DRAG_THRESHOLD = 5;           // px before a press on a grip becomes a drag (as seats)
const EDGE_SCROLL = 48;                  // px from the window's top or bottom that scrolls the page

const orderCards = () => [...$("#class-grid").querySelectorAll(".card[data-id]")];
const orderIds = () => orderCards().map((c) => Number(c.dataset.id));
const cardName = (card) => card.querySelector(".card-name")?.textContent ?? "This class";

function setReorderStatus(text, failed = false) {
  const status = $("#reorder-status");
  status.textContent = text;
  status.classList.toggle("save-error", failed);
}

// One save in flight at a time. A move made meanwhile replaces what is waiting,
// so it is saved once, as the latest order, when the first settles: held-down
// arrow keys never queue stale orders, and saves never land out of order.
let orderPending = null, orderSaving = null;
function saveOrder(ids) {
  orderPending = ids;
  orderSaving ??= (async () => {
    let ok = true;
    while (orderPending) {
      const next = orderPending;
      orderPending = null;
      try {
        await saveClassOrder(next);
        ok = true;
        if ($("#reorder-status").classList.contains("save-error")) setReorderStatus("");
        $("#reorder-az").hidden = next.length === 0;
      } catch (err) {
        console.error(err);
        ok = false;
        // The cards stay where the teacher put them; the next move tries again.
        setReorderStatus(`Not saved — ${err?.message || "something went wrong"}. ` +
          "Your changes are still here; try again.", true);
      }
    }
    orderSaving = null;
    return ok;
  })();
  return orderSaving;
}

// Put the cards in this order without redrawing them (a redraw would drop the
// pointer capture and the focus). Keeps the focus where it was.
function placeCards(ids) {
  const grid = $("#class-grid"), focused = document.activeElement;
  const byId = new Map(orderCards().map((c) => [Number(c.dataset.id), c]));
  for (const id of ids) if (byId.has(id)) grid.append(byId.get(id));
  if (focused && focused !== document.activeElement && grid.contains(focused)) focused.focus();
}

let cardDrag = null;   // { id, card, grip, pointerId, startX, startY, moved, before, slot, offX, offY, x, y, raf }
let suppressCardClick = false;

function startCardDrag(d) {
  const grid = $("#class-grid");
  const r = d.card.getBoundingClientRect();
  d.before = orderIds();
  d.offX = d.startX - r.left;
  d.offY = d.startY - r.top;
  d.slot = document.createElement("div");
  d.slot.className = "card-slot";
  d.slot.style.height = `${r.height}px`;
  grid.insertBefore(d.slot, d.card);
  d.card.style.width = `${r.width}px`;
  d.card.classList.add("moving");
  d.moved = true;
  // Scroll the page while the pointer is near the window's top or bottom.
  const tick = () => {
    if (cardDrag !== d) return;
    const step = d.y < EDGE_SCROLL ? -12 : d.y > innerHeight - EDGE_SCROLL ? 12 : 0;
    if (step) { window.scrollBy(0, step); followPointer(d); }
    d.raf = requestAnimationFrame(tick);
  };
  d.raf = requestAnimationFrame(tick);
}

// The lifted card follows the pointer; over another card, the slot moves there.
function followPointer(d) {
  const grid = $("#class-grid"), g = grid.getBoundingClientRect();
  d.card.style.left = `${d.x - g.left - d.offX}px`;
  d.card.style.top = `${d.y - g.top - d.offY}px`;
  const over = orderCards().find((c) => {
    if (c === d.card) return false;
    const r = c.getBoundingClientRect();
    return d.x >= r.left && d.x <= r.right && d.y >= r.top && d.y <= r.bottom;
  });
  if (!over) return;
  const slotFirst = d.slot.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_FOLLOWING;
  grid.insertBefore(d.slot, slotFirst ? over.nextSibling : over);
}

// End a drag: the card drops into its slot (or, cancelled, everything goes back).
function endCardDrag(d, keep) {
  cancelAnimationFrame(d.raf);
  if (d.grip.hasPointerCapture?.(d.pointerId)) d.grip.releasePointerCapture(d.pointerId);
  const grid = $("#class-grid");
  if (d.slot.parentNode === grid) grid.insertBefore(d.card, d.slot);
  d.slot.remove();
  d.card.classList.remove("moving");
  d.card.style.removeProperty("width");
  d.card.style.removeProperty("left");
  d.card.style.removeProperty("top");
  if (!keep) placeCards(d.before);
  return orderIds();
}

// A redraw of the grid, or a route change, drops any drag in progress.
function cancelCardDrag() {
  const d = cardDrag;
  cardDrag = null;
  if (d?.moved) endCardDrag(d, false);
}

function wireClassOrder() {
  const grid = $("#class-grid");

  grid.addEventListener("pointerdown", (e) => {
    const grip = e.target.closest(".card-grip");
    if (!grip || e.button !== 0 || cardDrag || cardsRedrawing) return;
    const card = grip.closest(".card[data-id]");
    grip.setPointerCapture(e.pointerId);
    cardDrag = { id: Number(card.dataset.id), card, grip, pointerId: e.pointerId,
                 startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, moved: false };
  });

  grid.addEventListener("pointermove", (e) => {
    const d = cardDrag;
    if (!d || e.pointerId !== d.pointerId) return;
    d.x = e.clientX; d.y = e.clientY;
    if (!d.moved) {
      if (Math.hypot(d.x - d.startX, d.y - d.startY) < CARD_DRAG_THRESHOLD) return;
      startCardDrag(d);
    }
    followPointer(d);
  });

  grid.addEventListener("pointerup", (e) => {
    const d = cardDrag;
    if (!d || e.pointerId !== d.pointerId) return;
    cardDrag = null;
    if (!d.moved) {                      // a press that never became a drag does nothing
      if (d.grip.hasPointerCapture?.(d.pointerId)) d.grip.releasePointerCapture(d.pointerId);
      return;
    }
    suppressCardClick = true;            // the click that ends a drag opens nothing
    setTimeout(() => { suppressCardClick = false; }, 0);
    const ids = endCardDrag(d, true);
    if (ids.join() !== d.before.join()) saveOrder(ids);
  });

  // The browser took the pointer (a scroll, a system gesture), or the grip
  // lost it some other way: put it all back. (Ending a drag releases the
  // capture after cardDrag is cleared, so that never lands here.)
  grid.addEventListener("pointercancel", (e) => {
    if (cardDrag && e.pointerId === cardDrag.pointerId) cancelCardDrag();
  });
  grid.addEventListener("lostpointercapture", (e) => {
    if (cardDrag && e.pointerId === cardDrag.pointerId) cancelCardDrag();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && cardDrag?.moved) { e.preventDefault(); cancelCardDrag(); }
  });

  grid.addEventListener("click", (e) => {
    if (suppressCardClick) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  // The keyboard: Left or Up one place earlier, Right or Down one later, Home
  // first, End last. Focus stays on the grip; the status line says where it went.
  grid.addEventListener("keydown", (e) => {
    const grip = e.target.closest(".card-grip");
    if (!grip || cardDrag || cardsRedrawing) return;
    const card = grip.closest(".card[data-id]");
    const ids = orderIds(), id = Number(card.dataset.id), at = ids.indexOf(id);
    const to = { ArrowLeft: at - 1, ArrowUp: at - 1, ArrowRight: at + 1, ArrowDown: at + 1,
                 Home: 0, End: ids.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = moveClass(ids, id, to);
    if (next.join() === ids.join()) return;
    placeCards(next);
    grip.focus();
    setReorderStatus(`${cardName(card)} moved to position ${next.indexOf(id) + 1} of ${next.length}`);
    saveOrder(next);
  });

  $("#reorder-az").addEventListener("click", async () => {
    if (await saveOrder([])) {
      setReorderStatus("");
      await renderCards();
    }
  });
}

// ===== desk layout view =====

// Desks are not numbered, so the counts live here instead.
function showCounts() {
  $("#count").textContent = `${editor.deskCount} desks`;
  $("#seat-count").textContent = `${editor.seatCount} seats`;
}

// Which piece of furniture clicking an empty cell will place. A tool is the
// footprint itself — {w, h} in cells — so adding a shape needs no new branches.
const TOOLS = {
  "tool-single":   { w: 1, h: 1 },
  "tool-double-h": { w: 2, h: 1 },
  "tool-double-v": { w: 1, h: 2 },
  "tool-quad":     { w: 2, h: 2 },
  "tool-none":     null,
};

let currentToolId = "tool-none";
function setTool(id) {
  currentToolId = id;
  editor?.setTool(TOOLS[id]);
  for (const key of Object.keys(TOOLS)) $(`#${key}`).classList.toggle("active", key === id);
}

// Rotation applies to the selected desk, or to every desk when none is picked.
function showRotationTarget(deskId) {
  $("#rot-target").textContent = deskId ? "Turns the selected desk" : "Turns every desk — select one to turn just that";
}

// The teacher desk is a conversion, not a palette shape, so the button has to
// say what it will do to the current selection — otherwise nothing on screen
// explains why clicking it does nothing. Its label IS the documentation.
function showTeacherAction(deskId) {
  const btn = $("#teacher-desk");
  const existing = editor?.teacherDeskId ?? null;
  btn.disabled = !deskId;
  if (!deskId) {
    $("#teacher-desk-label").textContent = "Teacher desk";
    btn.title = "Select a desk first, then click to make it the teacher desk";
  } else if (deskId === existing) {
    $("#teacher-desk-label").textContent = "Make student desk";
    btn.title = "Give this desk its seats back";
  } else if (existing) {
    // Same words as when there is none (owner, 15 Nov 2026); the tooltip says
    // the current teacher desk becomes an ordinary desk again.
    $("#teacher-desk-label").textContent = "Make teacher desk";
    btn.title = "A room has one teacher desk — the current one becomes an ordinary desk again";
  } else {
    $("#teacher-desk-label").textContent = "Make teacher desk";
    btn.title = "Seats nobody. Anyone sitting here now is returned to Unseated";
  }
}

function onDeskSelected(deskId) {
  showRotationTarget(deskId);
  showTeacherAction(deskId);
  $("#remove-desk").disabled = !deskId;   // enabled exactly when Teacher desk is
}

function layoutDirty(v) {
  layoutIsDirty = v;
  $("#save").disabled = !v;
  $("#status").textContent = v ? "unsaved changes" : "";
  $("#status").classList.remove("save-error");
  // The copy takes the SAVED layout (D7), so unsaved changes withdraw the offer.
  if (v) $("#copy-offer").hidden = true;
  syncCopyButton();
}

// The Desk layout tab edits the open class's own layout, so it needs a class
// you teach — with or without a room. A class the timetable gives no room
// starts from a blank grid and copies from nobody; without this its teacher
// could never draw desks, and so never seat anyone.
const canEditLayout = () => currentClass?.access === "owner";

async function renderLayoutEditor() {
  const { layout, copiedFrom, fromSameRoom } = await getClassLayout(currentClass.id);

  editor = createRoomEditor({
    mount: $("#grid"),
    layout,
    onChange: () => { layoutDirty(true); showCounts(); },
    onSelect: onDeskSelected,
  });
  onDeskSelected(null);
  setTool(currentToolId);          // the palette choice survives a re-render
  $("#rows").value = layout.gridRows;
  $("#cols").value = layout.gridCols;
  $("#board").value = layout.boardEdge ?? "top";
  $("#layout-plan").className = `plan edge-${layout.boardEdge ?? "top"}`;
  showCounts();
  layoutDirty(false);

  // Only a layout the teacher hasn't saved yet needs explaining: where its
  // starting point came from. Once saved, the layout simply is the class's.
  const hint = $("#layout-hint");
  const blank = !copiedFrom && layout.desks.length === 0 && !layout.lastEditedAt;
  hint.hidden = !copiedFrom && !blank;
  if (copiedFrom) {
    // "for this room" only where the source meets in this room: a copy from a
    // class with no room, or from another room, must not claim one.
    hint.innerHTML = `Copied from <strong>${esc(copiedFrom)}</strong>'s layout${fromSameRoom ? " for this room" : ""}.
       Change anything you like — only ${esc(currentClass.name)} is affected.`;
  } else if (blank && currentClass.roomId == null) {
    hint.innerHTML = `${esc(currentClass.name)} has no room in the timetable, so it starts
       from a blank grid. Add desks to match where it meets.`;
  } else if (blank) {
    hint.innerHTML = `Nobody has laid out this room yet. Add desks to match it — other
       classes in the room can then start from ${esc(currentClass.name)}'s layout.`;
  }

  const staff = await listStaff();
  const who = staff.find((s) => s.id === layout.lastEditedBy);
  $("#layout-attrib").textContent = layout.lastEditedAt
    ? `Last changed by ${who?.fullName ?? "unknown"} · ${new Date(layout.lastEditedAt).toLocaleString()}`
    : "Not saved yet";
}

// ===== copy this layout to your other classes =====
//
// Owner's ruling, 16 Nov 2026: V2, R1 to R5 (plan 2026-11-16-copy-layout-to-
// other-classes.md, D1 to D9). A button beside Save layout, an offer straight
// after a successful save, one dialog, and a result strip. What is offered,
// ticked, said and written is decided in copy-layout.js; this only draws it.

let copyOthers = 0;          // how many other classes the viewer teaches (directory only)
let copyState = null;        // the open dialog's list and ticks
let copyToken = 0;           // a late list read for an older class or save is dropped
let copyBusy = false;        // the list is being read, or the copy written
let copyWriting = false;     // the copy is being written: the route stays put until it is done

function syncCopyButton() {
  const btn = $("#copy-layout");
  const show = canEditLayout() && copyOthers > 0;
  btn.hidden = !show;
  if (!show) return;
  // D7: the copy is of what is SAVED, and a layout with no desks gives nothing.
  const empty = (editor?.deskCount ?? 0) === 0;
  btn.disabled = layoutIsDirty || empty || copyBusy;
  btn.title = layoutIsDirty ? "Save layout first" : empty ? "Add desks and save the layout first" : "";
  $("#copy-offer-go").disabled = copyBusy;
}

function clearCopyStrips() {
  copyToken++;
  $("#copy-offer").hidden = true;
  $("#copy-result").hidden = true;
}

function showCopyResult(text, tone) {
  const strip = $("#copy-result");
  strip.textContent = text;
  strip.classList.toggle("is-ok", tone === "ok");
  strip.hidden = false;
  $("#copy-offer").hidden = true;
}

// The teacher's other classes, grouped, with what a copy would do to each.
async function loadCopyList() {
  const classId = currentClass.id;
  const { staffId, source, candidates } = await listCopyTargets(classId);
  const { group, others, groupLabel } = groupTargets(source, candidates);
  const row = (candidate) => ({ candidate, effect: copyEffect(source, candidate, staffId) });
  return { classId, source, groupLabel, group: group.map(row), others: others.map(row) };
}

// D8: straight after a successful Save layout, and only when some class in the
// group does not have this layout yet. A failed read shows nothing.
async function offerAfterSave() {
  if (!canEditLayout() || copyOthers === 0 || !editor?.deskCount) return;
  const token = ++copyToken;
  const classId = currentClass.id;
  let list;
  try { list = await loadCopyList(); } catch (err) { console.error(err); return; }
  if (token !== copyToken || currentClass?.id !== classId || layoutIsDirty || currentView !== "layout") return;
  const differing = list.group.filter((r) => r.effect.kind !== "same").length;
  const text = offerText(list.groupLabel.phrase, list.group.length, differing);
  if (!text) return;
  $("#copy-offer-text").textContent = text;
  $("#copy-offer").hidden = false;
}

async function openCopyDialog() {
  if (layoutIsDirty || copyBusy || !canEditLayout()) return;
  const token = ++copyToken;
  const classId = currentClass.id;
  // Still on this class's Desk layout, with nothing unsaved: else the answer is dropped.
  const stillHere = () => token === copyToken && currentClass?.id === classId && currentView === "layout" && !layoutIsDirty;
  copyBusy = true;
  syncCopyButton();
  let list;
  try {
    list = await loadCopyList();
  } catch (err) {
    console.error(err);
    if (stillHere()) showCopyResult(`Could not open the list — ${err?.message || "something went wrong"}. Try again.`, "warn");
    return;
  } finally {
    copyBusy = false;
    syncCopyButton();
  }
  if (!stillHere()) return;
  $("#copy-offer").hidden = true;          // opening the list answers the offer
  $("#copy-result").hidden = true;
  const ticks = defaultTicks(list.group.map((r) => r.effect));
  copyState = {
    ...list,
    rows: [
      ...list.group.map((r, i) => ({ ...r, inGroup: true, desks: ticks[i], seating: false })),
      ...list.others.map((r) => ({ ...r, inGroup: false, desks: false, seating: false })),
    ],
    othersOpen: list.group.length === 0,  // nothing in the group: show the rest at once
    // "Who sits where" copies the STORED seating, so not while the Seating tab
    // holds unsaved seat changes (the owner, 16 Nov 2026).
    seatingUnsaved: seatingIsDirty,
  };
  drawCopyDialog();
  $("#copy-dialog").showModal();
  // Start on the first control, not on the scrolling list itself (which Chrome
  // can focus): Tick all, or Show when this room has no other class of theirs.
  (list.group.length ? $("#cp-tick-all") : $("#cp-more")).focus();
}

function copyRowHtml(r) {
  const e = r.effect, id = esc(e.setId);
  const room = r.inGroup ? "" : ` · ${r.candidate.roomName ?? "no room recorded"}`;
  return `<div class="cp-row${e.kind === "same" ? " is-done" : ""}" data-id="${id}">
    <input type="checkbox" class="cp-tick" id="cp-t-${id}" aria-describedby="cp-e-${id}"${e.kind === "same" ? " disabled" : ""}>
    <span class="cp-what">
      <label class="cp-name" for="cp-t-${id}">${esc(e.name)}${room ? `<span class="cp-room">${esc(room)}</span>` : ""}${
        e.sameStudents ? `<span class="cp-tag">Same students</span>` : ""}</label>
      <span class="cp-effect" id="cp-e-${id}"></span>
      ${e.sameStudents ? `<label class="cp-sub"><input type="checkbox" class="cp-seat"><span class="cp-sub-text"></span></label>` : ""}
    </span>
  </div>`;
}

function drawCopyDialog() {
  const st = copyState;
  const name = st.source.set.name;
  const group = st.rows.filter((r) => r.inGroup), others = st.rows.filter((r) => !r.inGroup);
  $("#cp-lead").textContent = leadText(name, st.groupLabel, group.length);
  const same = st.rows.filter((r) => r.effect.sameStudents).length;
  $("#cp-why").hidden = same === 0;            // only when a row carries the tag
  $("#cp-why-text").textContent = same ? whyText(name, same) : "";
  $("#cp-blocked").hidden = !(same && st.seatingUnsaved);
  $("#cp-blocked").textContent = same && st.seatingUnsaved ? seatingBlockedText(name) : "";
  $("#cp-group-head").hidden = group.length === 0;
  $("#cp-heading").textContent = headingText(st.groupLabel, group.length);
  $("#cp-list").innerHTML = group.map(copyRowHtml).join("");
  $("#cp-list").hidden = group.length === 0;
  $("#cp-more").hidden = others.length === 0;
  $("#cp-more-text").textContent = others.length ? moreText(st.source.set.roomId != null, others.map((r) => r.candidate)) : "";
  $("#cp-others").innerHTML = others.map(copyRowHtml).join("");
  $("#cp-note").textContent = noteText(same > 0);
  $("#cp-error").hidden = true;
  showCopyOthers();
  refreshCopyDialog();
}

// While a class behind Show is ticked it stays on screen (the owner, 16 Nov 2026),
// so the button's count is always the ticked rows the teacher can see.
function showCopyOthers() {
  const ctrl = othersControl(copyState.othersOpen, copyState.rows);
  copyState.othersOpen = ctrl.open;
  $("#cp-others").hidden = !ctrl.open;
  const more = $("#cp-more");
  more.setAttribute("aria-expanded", String(ctrl.open));
  more.disabled = ctrl.locked;
  more.title = ctrl.locked ? "A class here is ticked. Untick it to hide this list." : "";
  $("#cp-more-chev").innerHTML = ctrl.locked ? esc(ctrl.label) : `${ctrl.label} <b>${ctrl.open ? "▴" : "▾"}</b>`;
}

// Every tick changes its row's sentence, the summary and the button's count.
function refreshCopyDialog() {
  const st = copyState;
  if (!st) return;
  const name = st.source.set.name;
  for (const r of st.rows) {
    const node = $("#copy-dialog").querySelector(`.cp-row[data-id="${r.effect.setId}"]`);
    if (!node) continue;
    const seatOk = canTickSeating(r.effect, r.desks, { seatingUnsaved: st.seatingUnsaved });
    if (!seatOk) r.seating = false;
    node.querySelector(".cp-tick").checked = r.desks;
    const sub = node.querySelector(".cp-sub");
    if (sub) {
      const box = sub.querySelector(".cp-seat");
      box.disabled = !seatOk || copyBusy;
      box.checked = r.seating;
      sub.classList.toggle("is-off", !seatOk);
      const [first, ...rest] = subText(r.effect).split(" · ");
      sub.querySelector(".cp-sub-text").innerHTML =
        `${esc(first)}${rest.length ? `<span class="cp-room"> · ${esc(rest.join(" · "))}</span>` : ""}`;
    }
    node.querySelector(".cp-tick").disabled = r.effect.kind === "same" || copyBusy;
    const fx = node.querySelector(".cp-effect");
    fx.textContent = rowText(r.effect, { withSeating: r.seating, sourceName: name });
    const tone = rowTone(r.effect, { withSeating: r.seating });
    fx.classList.toggle("is-loss", tone === "loss");
    fx.classList.toggle("is-ask", tone === "ask");
  }
  if (!$("#cp-more").hidden) showCopyOthers();
  const rows = st.rows.map((r) => ({ effect: r.effect, desks: r.desks, seating: r.seating }));
  $("#cp-sum").textContent = summaryText(rows);
  const go = $("#cp-go");
  go.textContent = copyBusy ? "Copying…" : goText(rows);
  go.disabled = copyBusy || st.stale || !rows.some((r) => r.desks || r.seating);
  $("#cp-cancel").disabled = copyBusy;
  $("#cp-tick-all").disabled = copyBusy;
  $("#cp-untick-all").disabled = copyBusy;
}

async function doCopy() {
  const st = copyState;
  if (!st || copyBusy) return;
  const picks = st.rows.map((r) => ({ candidate: r.candidate, desks: r.desks, seating: r.seating }));
  const writes = planWrites(st.source, picks, { seatingUnsaved: st.seatingUnsaved });
  if (!writes.length) return;
  copyBusy = true;
  copyWriting = true;
  $("#cp-error").hidden = true;
  refreshCopyDialog();
  let results;
  try {
    results = await copyLayoutTo(st.classId, writes, st.source.stamp);
  } catch (err) {
    console.error(err);
    copyBusy = false;
    copyWriting = false;
    syncCopyButton();
    if (err?.stale) st.stale = true;    // the same copy would be refused again
    $("#cp-error").textContent = err?.stale ? err.message
      : `Nothing was copied — ${err?.message || "something went wrong"}. Try again.`;
    $("#cp-error").hidden = false;
    refreshCopyDialog();
    return;
  }
  copyBusy = false;
  copyWriting = false;
  syncCopyButton();
  const rowOf = new Map(st.rows.map((r) => [r.effect.setId, r]));
  const outcomes = writes.map((w, i) => {
    const res = results[i] ?? { skipped: "failed" };
    return { name: rowOf.get(w.setId)?.effect.name ?? String(w.setId), desks: !w.keepLayout,
             seating: w.withSeating, unseated: res.unseated ?? 0, skipped: res.skipped };
  });
  $("#copy-dialog").close();
  const { text, tone } = resultText(outcomes);
  showCopyResult(text, tone);
}

function wireCopyLayout() {
  const dialog = $("#copy-dialog");
  $("#copy-layout").addEventListener("click", openCopyDialog);
  $("#copy-offer-go").addEventListener("click", openCopyDialog);
  $("#copy-offer-no").addEventListener("click", () => { $("#copy-offer").hidden = true; });
  $("#cp-cancel").addEventListener("click", () => dialog.close());
  $("#cp-go").addEventListener("click", doCopy);
  // Esc closes, as Cancel does, except while the copy is being written.
  dialog.addEventListener("cancel", (e) => { if (copyBusy) e.preventDefault(); });
  dialog.addEventListener("close", () => {
    copyState = null;
    const btn = $("#copy-layout");
    if (!btn.hidden && !btn.disabled) btn.focus();
  });
  const setGroup = (on) => {
    for (const r of copyState?.rows ?? []) if (r.inGroup && r.effect.kind !== "same") r.desks = on;
    refreshCopyDialog();
  };
  $("#cp-tick-all").addEventListener("click", () => setGroup(true));
  $("#cp-untick-all").addEventListener("click", () => setGroup(false));
  $("#cp-more").addEventListener("click", () => {
    if (othersControl(copyState.othersOpen, copyState.rows).locked) return;
    copyState.othersOpen = !copyState.othersOpen;
    showCopyOthers();
  });
  dialog.addEventListener("change", (e) => {
    const node = e.target.closest(".cp-row");
    const r = node && copyState?.rows.find((x) => String(x.effect.setId) === node.dataset.id);
    if (!r) return;
    if (e.target.classList.contains("cp-tick")) r.desks = e.target.checked;
    if (e.target.classList.contains("cp-seat")) r.seating = e.target.checked;
    refreshCopyDialog();
  });
  // A click anywhere on a row (not on a tick or its words) ticks it, as on the screens.
  dialog.addEventListener("click", (e) => {
    const node = e.target.closest(".cp-row");
    if (!node || e.target.closest("input, label")) return;
    const box = node.querySelector(".cp-tick");
    if (box.disabled) return;
    box.checked = !box.checked;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

// ===== seating view =====


function showOutCount(n) {
  $("#out-count").textContent = n > 0 ? `${n} out of the room` : "";
  syncPickerCount();                // who may be picked just changed
}

// No zoom control: the chart always fits the window, in BOTH directions, so
// the whole room is on screen without scrolling. Cell size drives the seat text too (in CSS, from
// --seat-cell), so a bigger fit genuinely means easier to read.
//
// Clamped at both ends: below ~44px the names stop being readable, so a room
// too big for the window scrolls rather than shrinking past that; and above
// ~120px a small room would turn its names into headlines.
const FIT_MIN = 44, FIT_MAX = 120;
const SEAT_GAP = 8;

// The largest cell that lets the whole room fit both the width the plan has
// and the height left below it in the window. Measured from the PLAN, never
// from the grid itself: sizing the grid off its own size feeds back into the
// next measurement.
//
// `page` is the printable area in px when fitting for paper instead of the
// window — see the print handlers in init().
function fitCell(gap, page = null) {
  const grid = $("#seating").querySelector(".seatgrid");
  const plan = grid?.parentElement;
  if (!plan) return FIT_MIN;                         // nothing rendered yet
  const style = getComputedStyle(grid);
  const cols = Number(style.getPropertyValue("--cols")) || 15;
  const rows = Number(style.getPropertyValue("--rows")) || 15;
  // Empty tracks draw narrower than a cell, so the size to divide is in "cell
  // units", not tracks — dividing by the track count would leave Fit short.
  const colUnits = Number(style.getPropertyValue("--col-units")) || cols;
  const rowUnits = Number(style.getPropertyValue("--row-units")) || rows;

  // The plan's padding includes the board strip on whichever wall it is —
  // that is wall, not room to fill. Its borders count too.
  const ps = getComputedStyle(plan);
  const padX = parseFloat(ps.paddingLeft) + parseFloat(ps.paddingRight);
  const padY = parseFloat(ps.paddingTop) + parseFloat(ps.paddingBottom)
             + parseFloat(ps.borderTopWidth) + parseFloat(ps.borderBottomWidth);
  const availW = (page ? page.width : plan.clientWidth) - padX;
  // From the plan's top in the PAGE, not the viewport, so a scrolled page
  // doesn't make the window look taller than it is.
  // The page's own bottom padding sits under the plan, so it is not room either.
  const planTop = plan.getBoundingClientRect().top + window.scrollY;
  const below = parseFloat(getComputedStyle($("main")).paddingBottom) || 0;
  const availH = page ? page.height - padY : window.innerHeight - planTop - padY - below;

  // n tracks, plus the gaps between them AND the grid's own padding (hence
  // n + 1). Floor, never round: rounding up overflows and raises a scrollbar.
  const byWidth  = Math.floor((availW - (cols + 1) * gap) / colUnits);
  const byHeight = Math.floor((availH - (rows + 1) * gap) / rowUnits);
  return Math.min(FIT_MAX, Math.max(FIT_MIN, Math.min(byWidth, byHeight)));
}

function applyFit() {
  const s = $("#seating").style;
  s.setProperty("--seat-gap", `${SEAT_GAP}px`);
  // Written only when it actually changes, so a resize settles in one pass.
  const cell = `${fitCell(SEAT_GAP)}px`;
  if (s.getPropertyValue("--seat-cell") !== cell) s.setProperty("--seat-cell", cell);
  // Names are fitted to the seat size, so after it is applied. Even when the
  // size didn't change: the chart may have been drawn while hidden, unfitted.
  fitSeatNames($("#seating"));
}

// Seats move only in this mode, which the owner enters deliberately. Rearranging
// happens at the start of term, not mid-lesson, so the everyday chart is locked
// and a click on a student just opens their card.
let arranging = false;

function seatingDirty(v) {
  seatingIsDirty = v;
  $("#save-seating").disabled = !v;
  $("#seating-status").textContent = v ? "unsaved changes" : "";
  $("#seating-status").classList.remove("save-error");
  syncSeatingToolbar();
}

// Save stays visible outside arranging only when there is something to save —
// stored seating that still points at a missing desk leaves the chart dirty
// without a move. (A layout saved here prunes the stored seating itself, so
// that one does not.)
// All of it lives in the header now, so it shows on the Seating tab only:
// Desk layout has its own Save, and two would be ambiguous.
function syncSeatingToolbar() {
  const owner = currentClass?.access === "owner" && currentView === "seating";
  $("#seat-actions").hidden = !owner;
  $("#move-seats").hidden = !owner || arranging;
  $("#cancel-move").hidden = !owner || !arranging;
  $("#save-seating").hidden = !owner || (!arranging && !seatingIsDirty);
  $("#seating-status").hidden = !owner;
}

function setArranging(on) {
  arranging = on;
  seatingView?.setArranging(on);
  syncSeatingToolbar();
  syncPicker();
}

// ===== random student picker =====
//
// "Pick a student", under the Students card, draws someone to answer from the
// students seated and in the room, with nobody picked twice until everyone has
// been (picker.js); then a new round starts by itself. After a pick the button
// gives way to a "Picked" card built like the Students card: the name, "3 of
// 17" (or "New round · 1 of 17"), and Pick again / Clear. Their seat gets a
// steady ring. For anyone who can see the chart (a cover teacher included),
// and it writes nothing: a round lasts while the page is open, kept per class.
// Not while seats are being changed: a lit seat there would read as a
// selection. The box is re-attached by the seating view on every render, so
// only its stable nodes are touched here (hidden, textContent).

const pickerRounds = new Map();           // classId -> ids picked this round
let pickedNow = null;                     // { classId, id, restarted } on screen, or null

function syncPicker() {
  const show = currentView === "seating" && currentClass != null && !arranging;
  $("#picker-box").hidden = !show;
  const open = show && pickedNow?.classId === currentClass?.id;
  $("#pick-student").hidden = open;
  $("#picker-result").hidden = !open;
  seatingView?.setPicked(open ? pickedNow.id : null);
  syncPickerCount();
}

// The count only: also run when someone goes out or comes back (showOutCount),
// without redrawing the chart.
function syncPickerCount() {
  const open = pickedNow != null && pickedNow.classId === currentClass?.id;
  let text = "";
  if (open && pickedNow.id != null) {
    const present = seatingView?.pickable ?? [];
    const { done, of } = roundProgress(present, pickerRounds.get(currentClass.id) ?? []);
    if (of) text = `${pickedNow.restarted ? "New round · " : ""}${done} of ${of}`;
  }
  $("#picker-progress").textContent = text;
}

function pickStudent() {
  if (!currentClass || !seatingView) return;
  const present = seatingView.pickable;
  const round = pickerRounds.get(currentClass.id) ?? [];
  const { id, picked, restarted } = pickNext(present, round);
  pickerRounds.set(currentClass.id, picked);
  pickedNow = { classId: currentClass.id, id, restarted };
  const stu = currentClass.students.find((s) => s.id === id);
  // The restart is said to screen readers only: on screen, the count says it.
  $("#picker-restart").textContent = restarted ? "New round. " : "";
  $("#picker-who").textContent = id == null ? "No one is seated and in the room." : (stu?.name ?? "");
  $("#picker-name").classList.toggle("empty", id == null);
  syncPicker();
  // The chart's redraw re-attaches the box, which drops focus; and the first
  // pick hides the button that was pressed. Keep the keyboard on Pick again.
  $("#pick-again").focus({ preventScroll: true });   // the lit seat may have just been scrolled to
}

const sameSeating = (a, b) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

// After this page's own save, what is stored is what it just wrote — so the
// unsaved-changes test above compares against that, not the class as opened.
// A fresh object every time: the fixture backend hands out its own stored map,
// and this must never alias it. Only the seating changes; the data layer's
// staleness baseline is the data layer's business and is not touched here.
function storedSeatingIs(seating) {
  currentClass = { ...currentClass, seating: { ...seating } };
}

async function openClass(classId, { keepSeating = null, cls = null } = {}) {
  // A rebuild that carries unsaved seating across is the same session, so it
  // stays in whatever mode it was in. Opening a class fresh always starts locked.
  if (keepSeating == null) arranging = false;
  // A rebuild that carries unsaved seating keeps the class as it was read when
  // opened: re-reading it would tell the data layer the chart is up to date
  // with whatever is stored now, and the save would overwrite a colleague's.
  // `cls` is a getClass result the caller has just read.
  if (keepSeating == null || currentClass?.id !== classId) currentClass = cls ?? await getClass(classId);
  // Before anything is built on it: a class's first open by its teacher fixes
  // its starting desk layout, so seating can't be saved against a different one.
  await adoptClassLayout(classId);
  const { layout } = await getClassLayout(classId);
  seatingLayoutSig = layoutSig(layout);

  // Header: class name, then room and teacher.
  const room = (await listRooms()).find((r) => r.id === currentClass.roomId);
  const staff = await listStaff();
  const teachers = currentClass.teacherIds
    .map((id) => staff.find((s) => s.id === id)?.fullName).filter(Boolean).join(", ");
  $("#class-title").textContent = currentClass.name;
  $("#class-meta").textContent = [room?.name ?? "No room assigned", teachers].filter(Boolean).join(" · ");

  // Anyone but the owner looks without touching. Enforced in the data layer too
  // (and in firestore.rules once wired) — this only removes the temptation.
  // The out-of-class log is the one exception: it stays writable read-only or
  // not, since whoever is in the room is routinely not the class owner.
  const access = currentClass.access;
  const readOnly = access !== "owner";

  seatingView?.destroy();           // its timer would otherwise tick on, detached
  seatingView = createSeatingView({
    mount: $("#seating"),
    layout,
    students: currentClass.students,
    seating: keepSeating ?? currentClass.seating,
    onChange: () => seatingDirty(true),
    loadProfile: getStudentProfile,
    loadVisits: getOutOfClassVisits,
    classId: currentClass.id,
    readOnly,
    arranging: arranging && !readOnly,
    loadOpenVisits: getOpenVisits,
    startVisit: startOutOfClassVisit,
    endVisit: endOutOfClassVisit,
    onOutChange: showOutCount,
    actions: $("#seat-actions"),
    picker: $("#picker-box"),
  });

  $("#seating").firstElementChild.classList.toggle("readonly", readOnly);
  // Only "read only" earns a badge: your own class is the normal case.
  $("#role").hidden = access === "owner";
  $("#role").textContent = "read only";
  $("#role").className = `role ${access}`;

  const banner = $("#cover-banner");
  banner.hidden = !readOnly;
  if (readOnly) {
    banner.innerHTML = `<strong>Read only.</strong> ${esc(currentClass.name)} is taught by
      ${teachers ? esc(teachers) : "another teacher"}. You can see the chart — including if you are
      covering the lesson — but only its teacher can change it.`;
  }

  if (readOnly) arranging = false;
  // Unsaved means the chart on screen (after any seats on missing desks were
  // dropped) differs from what is stored. One rule covers every case: carried
  // seating after merely turning desks matches, so it must not cry wolf; a
  // layout saved here already pruned the stored seating (the save handler
  // mirrors that into currentClass), so its dropped seats are not unsaved
  // either; but stored seating that still points at a missing desk is, so
  // Save stays armed rather than pretending the view is clean.
  seatingDirty(!readOnly && !sameSeating(seatingView.seating, currentClass.seating));
  if (readOnly) $("#save-seating").disabled = true;

  // The copy button needs another class this teacher teaches; the strips and
  // the list belong to the class they were made for.
  clearCopyStrips();
  if ($("#copy-dialog").open) $("#copy-dialog").close();
  copyOthers = canEditLayout() ? await otherClassCount(currentClass.id) : 0;
  syncCopyButton();

  // The layout editor may be showing the previous class's desks.
  if (canEditLayout()) await renderLayoutEditor();

  // A rebuilt chart (Cancel, a layout change) keeps the picker's lit seat.
  syncPicker();
}

// ===== saving =====

// A save that fails must say so where the teacher is looking. Without this a
// rejected save (offline, a refused permission once Firestore is wired) left
// the screen exactly as it was, and "unsaved changes" reads like a stale label
// — the teacher walks away believing the chart is saved. The button is
// disabled while saving so a double click can't send two writes. Rethrows, so
// the caller skips its "saved" path and the work stays dirty and on screen.
async function saveFailingLoudly(button, status, save) {
  button.disabled = true;
  status.classList.remove("save-error");
  status.textContent = "saving…";
  try {
    return await save();
  } catch (err) {
    console.error(err);
    status.classList.add("save-error");
    // A stale save would be refused again, so it says what to do instead.
    status.textContent = err?.stale
      ? `Not saved. ${err.message}`
      : `Not saved — ${err?.message || "something went wrong"}. Your changes are still here; try again.`;
    throw err;
  } finally {
    button.disabled = false;
  }
}

// ===== init =====

async function init() {
  // Alphabetical by first name (MIS stores staff in id order). Only this list
  // uses the order: everything else looks staff up by id.
  const staff = await listStaff();
  $("#teacher").innerHTML =
    `<option value="">All teachers</option>` +
    sortStaffByFirstName(staff).map((s) => `<option value="${esc(s.id)}">${esc(s.fullName)}</option>`).join("");

  const { subjects, years } = await listClassFilters();
  $("#subject").innerHTML =
    `<option value="">All subjects</option>` +
    subjects.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  $("#year").innerHTML =
    `<option value="">All years</option>` +
    years.map((y) => `<option value="${y}">${yearLabel(y)}</option>`).join("");

  const clearFilters = () => {
    for (const id of ["#subject", "#year", "#teacher"]) $(id).value = "";
  };

  // ---- navigation ----
  // Back to results returns to the list as the filters left it. My classes
  // means the teacher's own cards, so it clears the filters, but only once
  // leaving is certain.
  $("#tab-results").addEventListener("click", () => navigate("#/"));
  $("#tab-classes").addEventListener("click", () => navigate("#/", clearFilters));
  // Between the class's own two views nothing is discarded — the chart and the
  // editor each keep their unsaved state — so neither route asks to confirm.
  $("#tab-seating").addEventListener("click", () => navigate(classHash(currentClass.id)));
  $("#tab-layout").addEventListener("click", () => navigate(classHash(currentClass.id, "layout")));
  window.addEventListener("hashchange", route);

  // okToLeave guards moves within the app, Back and Forward included. Refresh,
  // closing the tab and following a link elsewhere go straight past it, so the
  // browser asks instead.
  window.addEventListener("beforeunload", (e) => {
    if (!seatingIsDirty && !layoutIsDirty) return;
    e.preventDefault();
    e.returnValue = "";            // older browsers need this to show the prompt
  });

  for (const id of ["#teacher", "#subject", "#year"]) $(id).addEventListener("change", renderCards);
  $("#clear-filters").addEventListener("click", async () => {
    clearFilters();
    await renderCards();
  });

  $("#class-grid").addEventListener("click", (e) => {
    const card = e.target.closest("[data-open]");
    if (card) navigate(classHash(card.dataset.open));
  });
  wireClassOrder();

  // ---- desk layout ----
  $("#save").addEventListener("click", async () => {
    let unseated;
    clearCopyStrips();
    try {
      ({ unseated } = await saveFailingLoudly($("#save"), $("#status"),
        () => saveClassLayout(currentClass.id, editor.layout)));
    } catch { return; }                  // message shown; the edits stay on screen
    // The save dropped seats on desks that are gone from the STORED seating in
    // the same write. Mirror that here, or returning to Seating would treat the
    // already-saved unseating as unsaved work (a live red Save while locked).
    const live = new Set(editor.layout.desks.flatMap(seatIdsOf));
    storedSeatingIs(Object.fromEntries(
      Object.entries(currentClass.seating).filter(([seatId]) => live.has(seatId))));
    // After the re-render, not before: renderLayoutEditor calls layoutDirty(false),
    // which clears #status.
    await renderLayoutEditor();
    $("#status").textContent = unseated
      ? `saved — ${unseated} student${unseated === 1 ? "" : "s"} lost a desk and ${unseated === 1 ? "is" : "are"} now unseated`
      : "saved";
    offerAfterSave();                    // not awaited: the save is done; the offer may follow
  });
  wireCopyLayout();

  const resize = () => editor?.resize(+$("#rows").value, +$("#cols").value);
  $("#rows").addEventListener("change", resize);
  $("#cols").addEventListener("change", resize);
  $("#rot-ccw").addEventListener("click", () => editor?.rotate(-ROT_STEP));
  $("#rot-cw").addEventListener("click", () => editor?.rotate(ROT_STEP));
  $("#rot-reset").addEventListener("click", () => editor?.resetRotation());
  $("#clear").addEventListener("click", () => editor?.clear());
  $("#teacher-desk").addEventListener("click", () => {
    const id = editor?.selectedDeskId;
    if (!id) return;
    editor.toggleTeacherDesk(id);
    showTeacherAction(id);       // the button now offers the reverse action
  });                            // counts refresh via the editor's onChange
  // Double-click's removal, from a button: no confirm, as double-click has
  // none. The editor clears the selection (disabling both buttons) and marks
  // the layout unsaved through onChange.
  $("#remove-desk").addEventListener("click", () => {
    const id = editor?.selectedDeskId;
    if (id) editor.removeDesk(id);
  });
  for (const id of Object.keys(TOOLS)) {
    $(`#${id}`).addEventListener("click", () => setTool(id));
  }
  // Two ways to move the board, one outcome: the dropdown (keyboard-friendly)
  // and dragging the board label to a wall (what people try first).
  const setBoardEdge = (edge) => {
    $("#board").value = edge;
    editor?.setBoardEdge(edge);
    $("#layout-plan").className = `plan edge-${edge}`;
  };
  $("#board").addEventListener("change", (e) => setBoardEdge(e.target.value));

  // Drop on whichever wall the pointer is nearest; that wall lights up while
  // dragging so the landing spot is never a surprise.
  const plan = $("#layout-plan"), marker = $("#board-marker");
  const nearestWall = (e) => {
    const r = plan.getBoundingClientRect();
    const d = { top: e.clientY - r.top, bottom: r.bottom - e.clientY,
                left: e.clientX - r.left, right: r.right - e.clientX };
    return Object.keys(d).reduce((a, b) => (d[a] <= d[b] ? a : b));
  };
  let boardPointer = null;
  marker.addEventListener("pointerdown", (e) => {
    boardPointer = e.pointerId;
    marker.setPointerCapture(e.pointerId);
    plan.classList.add("moving-board");
    plan.dataset.target = nearestWall(e);
  });
  marker.addEventListener("pointermove", (e) => {
    if (e.pointerId === boardPointer) plan.dataset.target = nearestWall(e);
  });
  const endBoardDrag = (e, drop) => {
    if (e.pointerId !== boardPointer) return;
    boardPointer = null;
    const edge = plan.dataset.target;
    delete plan.dataset.target;
    plan.classList.remove("moving-board");
    if (drop && edge && edge !== $("#board").value) setBoardEdge(edge);
  };
  marker.addEventListener("pointerup", (e) => endBoardDrag(e, true));
  marker.addEventListener("pointercancel", (e) => endBoardDrag(e, false));

  // ---- seating ----
  // Re-fit on resize. Debounced on a timer rather than requestAnimationFrame:
  // rAF is tied to the rendering loop and doesn't run in a backgrounded or
  // unpainted tab, so the chart would come back from a resize still sized for
  // the old window.
  let fitTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(applyFit, 100);
  });

  // ---- printing ----
  // The chart is sized for the window; paper is a different shape. Just before
  // printing (the button or Ctrl+P) it is re-fitted to a landscape page, then
  // put back. The size is what fits both A4 and Letter inside 10mm margins,
  // less room for the heading and the "Not seated" line; styles.css (@media
  // print) does the rest.
  const PRINT_PAGE = { width: 960, height: 540 };
  window.addEventListener("beforeprint", () => {
    if (currentView !== "seating") return;
    $("#print-date").textContent = `Printed ${new Date().toLocaleDateString(undefined,
      { day: "numeric", month: "short", year: "numeric" })}`;
    // The print styles only apply after this handler, so html.printing lays the
    // seats out as they will print (styles.css) for the names to be fitted
    // to paper: no pictures, an out pupil's name shown, the print type size.
    document.documentElement.classList.add("printing");
    $("#seating").style.setProperty("--seat-cell", `${fitCell(SEAT_GAP, PRINT_PAGE)}px`);
    fitSeatNames($("#seating"));
  });
  // afterprint clears html.printing and puts the window fit back.
  const endPrint = () => {
    const root = document.documentElement;
    if (!root.classList.contains("printing")) return;
    root.classList.remove("printing");
    applyFit();                        // the window's size, and names fitted to it
  };
  window.addEventListener("afterprint", endPrint);
  $("#print-chart").addEventListener("click", () => window.print());

  $("#pick-student").addEventListener("click", pickStudent);
  $("#pick-again").addEventListener("click", pickStudent);
  $("#picker-close").addEventListener("click", () => {
    pickedNow = null;
    syncPicker();
    $("#pick-student").focus({ preventScroll: true });   // Clear's own button has just been hidden
  });

  $("#move-seats").addEventListener("click", () => setArranging(true));

  // Saving ends the rearrangement: it is an occasional job, done in one go.
  $("#save-seating").addEventListener("click", async () => {
    const saving = seatingView.seating;
    try {
      await saveFailingLoudly($("#save-seating"), $("#seating-status"),
        () => saveSeating(currentClass.id, saving));
    } catch { return; }                  // still arranging, still unsaved
    storedSeatingIs(saving);
    seatingDirty(false);
    setArranging(false);
    $("#seating-status").textContent = "saved";
  });

  // Cancel rebuilds from stored data, which is the only honest "undo" — and it
  // asks first, since it throws away every move made since Change seating.
  $("#cancel-move").addEventListener("click", async () => {
    if (seatingIsDirty && !window.confirm("Discard your seat changes?")) return;
    arranging = false;
    seatingDirty(false);
    await openClass(currentClass.id);
  });

  // Whatever the address says: My classes, or straight into a bookmarked class.
  await route();
}

// ===== the gate =====
//
// In "fixtures" mode there is no sign-in: the app starts as it always has. On
// the live site and the emulators nothing above runs until someone on the staff
// list is signed in — init() attaches listeners, so it runs exactly once.

function showGate(state) {
  const msg = $("#gate-msg"), btn = $("#gate-btn");
  btn.hidden = false;
  btn.disabled = false;
  switch (state.status) {
    case "loading":
      msg.textContent = "Loading…";
      btn.hidden = true;
      break;
    case "signed-out":
      msg.textContent = "For school staff. Sign in with your school Google account.";
      btn.textContent = "Sign in with Google";
      btn.dataset.action = "sign-in";
      break;
    case "sign-in-error":
      msg.textContent = state.message;
      btn.textContent = "Sign in with Google";
      btn.dataset.action = "sign-in";
      break;
    case "not-listed":
      msg.textContent = `You are signed in as ${state.email || "an account with no email"}, but you ` +
        "are not on the Seat Planner staff list. Ask the project owner.";
      btn.textContent = "Use a different account";
      btn.dataset.action = "sign-out";
      break;
    default:                                       // "offline": could not load, or could not check
      msg.textContent = "Seat Planner could not check who you are. Check your connection and try again.";
      btn.textContent = "Try again";
      btn.dataset.action = "retry";
  }
}

function enter() {
  document.body.classList.remove("gated");
  $("#gate").hidden = true;
  $("#who-name").textContent = session().fullName;
  $("#who").hidden = false;
  $("#sign-out").addEventListener("click", async () => {
    await signOut();
    location.reload();                             // a clean page for whoever signs in next
  });
  onSignedOut(() => location.reload());            // signed out in another tab
  init();
}

async function boot() {
  if (!needsSignIn) return init();
  document.body.classList.add("gated");
  $("#gate").hidden = false;

  const settle = (state) => (state.status === "in" ? enter() : showGate(state));

  // signIn() is called straight from the click: browsers allow the popup only then.
  $("#gate-btn").addEventListener("click", async (e) => {
    const action = e.currentTarget.dataset.action;
    e.currentTarget.disabled = true;
    if (action === "sign-in") settle(await signIn());
    else if (action === "sign-out") settle(await signOut());
    else { showGate({ status: "loading" }); settle(await startSession()); }
  });

  showGate({ status: "loading" });
  settle(await startSession());
}

boot();
