// Desk layout editor — arranging furniture on a snap grid.
//
// A desk is { id, r, c, rot, w, h, kind? } — a footprint in CELLS, seating w * h:
//   1x1 single · 2x1 double lengthways · 1x2 double end-on · 2x2 table (four)
// {r,c} is always the TOP-LEFT cell.
//
// `kind: "teacher"` makes a desk the room's teacher desk — any footprint, but
// seating nobody. It is a conversion rather than a palette tool, so every shape
// can be one and a desk already placed can become one. At most one per layout.
//
// Desks store as integers, never pixels: the grid can be resized or rendered at
// any scale without touching the data. Rotation is cosmetic — a rotated desk
// still occupies the same cells, so seating and collision never have to care.
//
// Desks are deliberately NOT numbered. Real desks aren't, the ordering is just
// array position, and it reshuffles whenever one is deleted.

import { TEACHER, isTeacherDesk, deskLabel, seatCountOf, totalSeats, normaliseLayout } from "../desks.js";
import { esc } from "../html.js";

const CELL = 44;   // px per grid cell — smaller now the grid is 15x15
const GAP  = 6;
export const ROT_STEP = 45;  // eight positions; finer steps looked accidental

export function createRoomEditor({ mount, layout, onChange, onSelect }) {
  // A fresh, normalised copy: the editor never draws a layout as stored.
  let { gridRows, gridCols, desks, boardEdge } = normaliseLayout(layout);
  let dragging = null;
  let selectedDeskId = null;
  let tool = null;            // "single" | "double" while placing, else null

  const el = document.createElement("div");
  el.className = "editor";
  mount.replaceChildren(el);

  // Every cell a desk covers.
  const cellsOf = (d) => {
    const out = [];
    for (let dr = 0; dr < d.h; dr++)
      for (let dc = 0; dc < d.w; dc++) out.push(`${d.r + dr},${d.c + dc}`);
    return out;
  };

  // Which desk (if any) covers this cell.
  const deskAt = (r, c) => desks.find((d) => cellsOf(d).includes(`${r},${c}`));

  const fits = (r, c, w, h, ignoreId = null) => {
    if (r < 0 || c < 0 || r + h - 1 >= gridRows || c + w - 1 >= gridCols) return false;
    for (let dr = 0; dr < h; dr++)
      for (let dc = 0; dc < w; dc++) {
        const occupant = deskAt(r + dr, c + dc);
        if (occupant && occupant.id !== ignoreId) return false;
      }
    return true;
  };

  const emit = () => onChange?.({ ...layout, gridRows, gridCols, boardEdge, desks });



  function render() {
    el.style.setProperty("--rows", gridRows);
    el.style.setProperty("--cols", gridCols);
    el.style.setProperty("--cell", `${CELL}px`);
    el.style.setProperty("--gap", `${GAP}px`);

    const parts = [];
    for (let r = 0; r < gridRows; r++) {
      for (let c = 0; c < gridCols; c++) {
        if (deskAt(r, c)) continue;
        parts.push(`<button class="cell" data-r="${r}" data-c="${c}"
                            aria-label="Row ${r + 1}, column ${c + 1}"></button>`);
      }
    }

    for (const d of desks) {
      parts.push(
        `<div class="desk${d.id === selectedDeskId ? " sel" : ""}"
              data-desk="${esc(d.id)}" data-seats="${seatCountOf(d)}"
              ${isTeacherDesk(d) ? 'data-kind="teacher"' : ""}
              style="--r:${d.r}; --c:${d.c}; --w:${d.w}; --h:${d.h}; --rot:${d.rot ?? 0}deg"
              title="${deskLabel(d)} — drag to move, click to select">
           ${isTeacherDesk(d) ? '<span class="desk-label">Teacher</span>' : ""}
         </div>`
      );
    }
    el.innerHTML = parts.join("");
  }

  // ---- place from the palette ----

  el.addEventListener("click", (e) => {
    const cell = e.target.closest(".cell");
    if (!cell || !tool) return;
    const r = +cell.dataset.r, c = +cell.dataset.c;
    const { w, h } = tool;
    if (!fits(r, c, w, h)) return;   // every cell of the footprint must be free
    desks.push({ id: `d${Date.now().toString(36)}${desks.length}`, r, c, rot: 0, w, h });
    render();
    emit();
  });

  // ---- remove a desk ----
  //
  // One path for both ways in: double-click, and the Remove desk button
  // (app.js), which passes the selected desk. Only the array shrinks; every
  // other desk keeps its id, and seat ids are `${deskId}#${i}`, so the
  // students at other desks keep their seats.

  function removeDesk(deskId) {
    if (selectedDeskId === deskId) { selectedDeskId = null; onSelect?.(null); }
    desks = desks.filter((d) => d.id !== deskId);
    render();
    emit();
  }

  el.addEventListener("dblclick", (e) => {
    const deskEl = e.target.closest(".desk");
    if (!deskEl) return;
    removeDesk(deskEl.dataset.desk);
  });

  // ---- drag to move ----

  el.addEventListener("pointerdown", (e) => {
    const deskEl = e.target.closest(".desk");
    if (!deskEl) return;
    const box = deskEl.getBoundingClientRect();
    dragging = {
      deskId: deskEl.dataset.desk,
      pointerId: e.pointerId,
      offsetX: e.clientX - box.left,
      offsetY: e.clientY - box.top,
    };
    deskEl.classList.add("dragging");
    deskEl.setPointerCapture(e.pointerId);
  });

  el.addEventListener("pointermove", (e) => {
    if (!dragging || e.pointerId !== dragging.pointerId) return;
    const deskEl = el.querySelector(`[data-desk="${dragging.deskId}"]`);
    if (!deskEl) return;
    const d = desks.find((x) => x.id === dragging.deskId);
    const grid = el.getBoundingClientRect();
    deskEl.style.transform =
      `translate(${e.clientX - grid.left - dragging.offsetX - deskEl.offsetLeft}px,` +
      `${e.clientY - grid.top - dragging.offsetY - deskEl.offsetTop}px) ` +
      `rotate(${d?.rot ?? 0}deg)`;
  });

  function endDrag(e) {
    if (!dragging || e.pointerId !== dragging.pointerId) return;
    const deskEl = el.querySelector(`[data-desk="${dragging.deskId}"]`);
    const moved = desks.find((d) => d.id === dragging.deskId);
    dragging = null;
    if (!deskEl || !moved) return;

    // Snap by the desk's TOP-LEFT cell, since {r,c} names that cell. Both axes
    // must use it: measuring the row from the full-height centre reported a
    // 1x2 desk one row low, so a stationary click looked like a drag downwards
    // and double-click-to-delete could never fire.
    const grid = el.getBoundingClientRect();
    const box = deskEl.getBoundingClientRect();
    const leftCentre = box.left + CELL / 2 - grid.left;
    const topCentre  = box.top  + CELL / 2 - grid.top;
    const c = Math.round((leftCentre - CELL / 2) / (CELL + GAP));
    const r = Math.round((topCentre  - CELL / 2) / (CELL + GAP));

    deskEl.classList.remove("dragging");
    deskEl.style.transform = "";

    // A press that didn't move is a selection, not a drag. Toggle in place —
    // re-rendering here would destroy the node between the two clicks of a
    // double-click, and dblclick would never fire.
    if (r === moved.r && c === moved.c) {
      const wasSelected = selectedDeskId === moved.id;
      el.querySelectorAll(".desk.sel").forEach((n) => n.classList.remove("sel"));
      selectedDeskId = wasSelected ? null : moved.id;
      if (selectedDeskId) deskEl.classList.add("sel");
      onSelect?.(selectedDeskId);
      return;
    }

    if (fits(r, c, moved.w, moved.h, moved.id)) {
      moved.r = r; moved.c = c;
      emit();
    } else {
      // Same-footprint desks trade places; anything else would need cells that
      // may not be free, so it simply snaps back.
      const target = deskAt(r, c);
      if (target && target.id !== moved.id && target.w === moved.w && target.h === moved.h) {
        [target.r, target.c, moved.r, moved.c] = [moved.r, moved.c, target.r, target.c];
        emit();
      }
    }
    render();
  }

  el.addEventListener("pointerup", endDrag);
  el.addEventListener("pointercancel", endDrag);

  render();

  return {
    get layout() { return { ...layout, gridRows, gridCols, boardEdge, desks }; },
    get deskCount() { return desks.length; },
    get seatCount() { return totalSeats(desks); },
    get selectedDeskId() { return selectedDeskId; },
    get teacherDeskId() { return desks.find(isTeacherDesk)?.id ?? null; },

    // One per layout: designating a new teacher desk releases the old one back
    // to being an ordinary desk, rather than refusing and making the user go
    // and find it first. Calling it on the teacher desk itself reverts it.
    //
    // Converting a desk DESTROYS its seats. Any student sitting there is
    // orphaned exactly as if the desk had been deleted — createSeatingView
    // prunes them back into Unseated and says so. That is the existing
    // contract for a layout change, not a new one.
    toggleTeacherDesk(deskId) {
      const target = desks.find((d) => d.id === deskId);
      if (!target) return;
      const wasTeacher = isTeacherDesk(target);
      for (const d of desks) delete d.kind;
      if (!wasTeacher) target.kind = TEACHER;
      render(); emit();
    },

    removeDesk,

    setTool(next) { tool = next; },

    setBoardEdge(edge) { boardEdge = edge; emit(); },

    // Rotate the selected desk, or every desk when nothing is selected — an
    // angled ROW is the common case, and rotating 30 desks one at a time isn't.
    rotate(delta) {
      const targets = selectedDeskId ? desks.filter((d) => d.id === selectedDeskId) : desks;
      for (const d of targets) d.rot = (((d.rot ?? 0) + delta) % 360 + 360) % 360;
      render(); emit();
    },

    resetRotation() {
      const targets = selectedDeskId ? desks.filter((d) => d.id === selectedDeskId) : desks;
      for (const d of targets) d.rot = 0;
      render(); emit();
    },

    resize(rows, cols) {
      gridRows = rows; gridCols = cols;
      desks = desks.filter((d) => d.r + d.h - 1 < rows && d.c + d.w - 1 < cols);
      selectedDeskId = null;
      render(); emit();
    },

    clear() { desks = []; selectedDeskId = null; render(); emit(); },
  };
}
