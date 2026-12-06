// What a desk is, and how many students it seats.
//
// A desk is { id, r, c, rot, w, h, kind? } — a footprint in CELLS. It normally
// seats w * h students, addressed `${deskId}#${i}` in reading order.
//
// `kind: "teacher"` marks the room's teacher desk: still furniture, still
// occupies its cells, but it offers NO seats. There is at most one per layout.
//
// Absence is the default on purpose — layouts saved before this existed have no
// `kind` at all, so always test for "teacher" rather than for "student".

export const TEACHER = "teacher";

export const isTeacherDesk = (d) => d?.kind === TEACHER;

// The single source of truth for "how many students sit here". Every count,
// every seat id and every fill operation goes through this, so a teacher desk
// can never acquire an occupant by some path that forgot about it.
export const seatCountOf = (d) => (isTeacherDesk(d) ? 0 : (d.w ?? 1) * (d.h ?? 1));

export const seatIdsOf = (d) =>
  Array.from({ length: seatCountOf(d) }, (_, i) => `${d.id}#${i}`);

export const totalSeats = (desks = []) =>
  desks.reduce((n, d) => n + seatCountOf(d), 0);

export function deskLabel(d) {
  if (isTeacherDesk(d)) return "Teacher desk";
  const seats = seatCountOf(d);
  return seats === 1 ? "Single desk"
       : seats === 2 ? "Double desk (seats two)"
       : `Table (seats ${seats})`;
}

// Identity of a layout: grid size, board side, which desks exist, where they
// sit, and their rotation. Used for change-detection (app.js: anything the
// seating chart renders must be in here — rotation was originally left out, so
// turning desks did not reach an already-open seating view) and to tell that a
// class "already has this layout" (copy-layout.js). Attribution is not in it.
export const layoutSig = (l) =>
  `${l.gridRows}x${l.gridCols}/${l.boardEdge ?? "top"}:` +
  l.desks.map((d) =>
    `${d.id}@${d.r},${d.c},${d.rot ?? 0},${d.w ?? 1}x${d.h ?? 1}${isTeacherDesk(d) ? ",T" : ""}`)
   .sort().join("|");

// ---- stored layouts are untrusted ----
//
// A layout is written by one teacher and drawn in every other staff member's
// browser, built into markup with template strings. Names go through esc();
// these fields are meant to be numbers and short ids, so they are FORCED to be
// that instead — on every read, on every save, and again where they are drawn.
// A rotation of `0deg" onmouseover="…` reached the page as a live attribute
// before this existed. Firestore rules must enforce the same shape; this is
// what makes a document that slipped past them harmless.
//
// Returns a new object; never mutates. A desk that cannot be addressed safely
// (bad or duplicate id) or does not fit the grid is dropped, exactly as a
// resize drops one — its students resurface as unseated.

const MAX_GRID = 25;                      // matches the Rows / Cols inputs
const MAX_FOOTPRINT = 4;                  // cells per side; today's largest is 2
const EDGES = ["top", "right", "bottom", "left"];
const DESK_ID = /^[A-Za-z0-9_-]{1,40}$/;  // no "#": that separates desk from seat

const int = (v, lo, hi, fallback) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

export function normaliseLayout(layout) {
  const gridRows = int(layout?.gridRows, 1, MAX_GRID, 15);
  const gridCols = int(layout?.gridCols, 1, MAX_GRID, 15);
  const seen = new Set();
  const desks = [];
  for (const d of Array.isArray(layout?.desks) ? layout.desks : []) {
    if (typeof d?.id !== "string" || !DESK_ID.test(d.id) || seen.has(d.id)) continue;
    const w = int(d.w, 1, MAX_FOOTPRINT, 1), h = int(d.h, 1, MAX_FOOTPRINT, 1);
    const r = int(d.r, 0, MAX_GRID - 1, -1), c = int(d.c, 0, MAX_GRID - 1, -1);
    if (r < 0 || c < 0 || r + h > gridRows || c + w > gridCols) continue;
    const rot = Number(d.rot);
    const desk = { id: d.id, r, c, rot: Number.isFinite(rot) ? ((rot % 360) + 360) % 360 : 0, w, h };
    if (isTeacherDesk(d)) desk.kind = TEACHER;
    seen.add(d.id);
    desks.push(desk);
  }
  const out = {
    gridRows, gridCols,
    boardEdge: EDGES.includes(layout?.boardEdge) ? layout.boardEdge : "top",
    desks,
  };
  // Attribution travels with the layout. Shown as text or escaped, never markup.
  if (layout?.lastEditedBy != null) out.lastEditedBy = layout.lastEditedBy;
  if (layout?.lastEditedAt != null) out.lastEditedAt = String(layout.lastEditedAt);
  if (layout?.copiedFrom != null) out.copiedFrom = String(layout.copiedFrom);
  return out;
}

// ---- a turned desk at the edge of the room ----
//
// A turned desk keeps its cells, but its corners swing out past them: a double
// at 45° is about half a cell taller than its row. In the seating chart the
// room is cropped to the furniture and the grid clips what spills out, so a
// turned desk in an outer row or column was cut by the room's edge, name and
// all. This says how far turned desks reach past each edge of the cropped
// room, in cells, so the grid can pad that edge by exactly that much — and by
// nothing at all when no desk at the edge is turned.
//
// `rowUnits` / `colUnits` are each track's size in cells (an empty aisle draws
// narrower than a cell), so a desk one aisle in from the edge is measured from
// where it really sits. A desk spans w cells and the w - 1 gaps between them;
// the cell part is exact, and the gap part is covered by the gap the grid
// already pads every edge with (beyond that one gap it is converted at
// `gapPerCell`, the gap over the smallest cell, so it never comes up short).
const round3 = (x) => (x < 1e-9 ? 0 : Math.ceil(x * 1000) / 1000);
const sum = (a, from, to) => a.slice(Math.max(0, from), Math.max(0, to)).reduce((n, x) => n + x, 0);

export function turnedDeskReach(desks, box, rowUnits, colUnits, { gapPerCell = 8 / 44 } = {}) {
  const reach = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const d of desks) {
    const w = d.w ?? 1, h = d.h ?? 1;
    const rad = ((Number(d.rot) || 0) * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    // half the growth of the turned footprint's bounding box, per axis
    const xCells = ((cos - 1) * w + sin * h) / 2, xGaps = ((cos - 1) * (w - 1) + sin * (h - 1)) / 2;
    const yCells = ((cos - 1) * h + sin * w) / 2, yGaps = ((cos - 1) * (h - 1) + sin * (w - 1)) / 2;
    if (xCells <= 1e-9 && yCells <= 1e-9) continue;              // not turned, or a square at 90°
    const r = d.r - box.r0, c = d.c - box.c0;
    const side = (cells, gaps, distCells, distTracks) =>
      cells - distCells + Math.max(0, gaps - distTracks - 1) * gapPerCell;
    reach.left   = Math.max(reach.left,   side(xCells, xGaps, sum(colUnits, 0, c), c));
    reach.right  = Math.max(reach.right,  side(xCells, xGaps, sum(colUnits, c + w, box.cols), box.cols - c - w));
    reach.top    = Math.max(reach.top,    side(yCells, yGaps, sum(rowUnits, 0, r), r));
    reach.bottom = Math.max(reach.bottom, side(yCells, yGaps, sum(rowUnits, r + h, box.rows), box.rows - r - h));
  }
  for (const k of Object.keys(reach)) reach[k] = round3(reach[k]);
  return reach;
}
