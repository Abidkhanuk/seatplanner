// Seat names that never clip.
//
// A seat is one cell of the chart, and the cell shrinks to fit the room on the
// screen, so a long name in a small seat can run out of room. The "name" here
// is the seat's short label (seat-labels.js: the first name, "Gabriel", with a
// surname initial only where a first name is shared), not the full name.
// Three exports:
//
//   seatNameProblems(root)  every taken seat whose name does not fit, and why
//   seatChipProblems(root)  every taken seat whose band chip is not wholly
//                           inside the seat as turned (see "the band chip")
//   fitSeatNames(root)      steps each seat down until its name fits
//
// Both use ONE test of "fits". The label's scrollHeight / scrollWidth is not it:
// the label is turned back upright inside a turned desk, so it measured 82 of 82
// on a seat whose name sat 9px below the edge of the room. Instead, every line
// of the name (Range.getClientRects() on .nm) must be
//
//   1. inside the seat as it is turned: each line box's corners, turned back by
//      the desk's angle about the seat's centre, inside the seat's own width x
//      height (the box the seat clips to). For a straight desk that is the
//      plain box test. Fails as "height" on a straight desk, "turned" on a
//      turned one.
//   2. at least 3px in from the seat's left and right edges, in the seat's own
//      axes ("side").
//   3. clear of the support band chip ("band").
//   4. inside the room ("room"): the .seatgrid, which is what clips and scrolls
//      the chart (.editor has overflow: auto; .plan and the page don't clip).
//      Its laid-out extent counts, not just the part scrolled into view — a
//      seat scrolled off a phone's screen is reachable, not cut — but a turned
//      desk's overhang beyond the grid's own padding does not: that is clipped.
//
// A seat showing a real photo on screen is drawn in seat look F (styles.css:
// a big round photo, the name on a dark label across its bottom). Two more
// tests apply to it only:
//
//   5. never a third line ("lines"): a third line hides the face.
//   6. on a desk turned 45 degrees, where the label is cut to the photo's
//      circle, every line inside that circle ("circle").
//
// Two ladders, per seat, each stopping at the first step that fits.
//
// A real photo on screen (seat look F). The aim is ONE line, since a second
// covers more of the face (owner, 15 Nov 2026):
//   reset -> --nm-scale down in steps of 0.05 to 0.75 (or the 7px floor) while
//   the name stays on one line -> data-lines="2" (two lines at that type; the
//   CSS makes the circle smaller to keep the label's cover in budget) -> type
//   down by 0.1 to the floor -> (on a desk turned 45 degrees only, where a
//   short name can stay on one line inside the label yet be too wide for the
//   circle: the text narrowed until it takes two lines, data-squeeze, from the
//   two-line type down to the floor; see squeezeToTwoLines) -> the name is cut
//   to fit and ends in "…". data-lines is removed again if the name ends on
//   one line. The fitter never sets data-fit on a photo seat.
//
// The placeholder (no photo), and every seat on paper, where pictures are not
// printed:
//   reset -> data-fit="1" (smaller picture) -> data-fit="2" (smallest picture)
//   -> --nm-scale down by 0.1 until the type is at its 7px floor
//   -> the name is cut to fit and ends in "…" (owner's ruling, 13 Nov 2026:
//      "Small picture, name shortened"). Every seat keeps a picture.
//
// The full name is always in the seat's title and on the student card. The
// label the seat was drawn with is kept in the name's data-full (set from the
// markup on the first fit), so every re-fit starts from the label again.
// Each seat keeps where it stopped: data-fit or data-lines, --nm-scale, and
// data-cut when its name was shortened. A seat that still doesn't fit after
// all of that keeps its whole label, is marked data-unfit, and stays in
// seatNameProblems; the fitter warns with the count, so it is never silent.
// Only seats with no name on screen are skipped (no line boxes: an out pupil's
// seat shows the timer, its name is print-only). On paper that name shows, so
// a print fit (html.printing, set by app.js before printing) fits it too.
// seating-view.js re-fits when a photo fails to load after the chart is drawn
// (it becomes the placeholder, so the seat changes ladder).

const INSET = 3;          // px clear of the seat's sides
const SLACK = 0.5;        // px: sub-pixel rounding, so text on the limit doesn't flicker
const FLOOR = 7;          // px: the smallest a name is ever drawn
const ELLIPSIS = "…";

const toRad = (deg) => (deg * Math.PI) / 180;

function angleOf(seat) {
  const group = seat.closest(".deskgroup");
  if (!group) return 0;
  const v = parseFloat(getComputedStyle(group).getPropertyValue("--rot"));
  return Number.isFinite(v) ? ((v % 360) + 360) % 360 : 0;
}

function lineBoxes(nm) {
  const range = nm.ownerDocument.createRange();
  range.selectNodeContents(nm);
  return [...range.getClientRects()].filter((b) => b.width > 0 && b.height > 0);
}

// The room in screen pixels: the grid's padding box, extended to its laid-out
// tracks when they are wider or taller than the box (the room scrolls). Never
// its scroll size, which includes a turned desk spilling out.
function roomOf(seat) {
  const grid = seat.closest(".seatgrid");
  if (!grid) return null;
  const r = grid.getBoundingClientRect();
  const cs = getComputedStyle(grid);
  const sumTracks = (list, gap) => {
    const t = list.split(" ").map(parseFloat).filter(Number.isFinite);
    return t.reduce((n, x) => n + x, 0) + Math.max(0, t.length - 1) * (parseFloat(gap) || 0);
  };
  const w = sumTracks(cs.gridTemplateColumns, cs.columnGap)
          + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const h = sumTracks(cs.gridTemplateRows, cs.rowGap)
          + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const left = r.left + grid.clientLeft - grid.scrollLeft;
  const top = r.top + grid.clientTop - grid.scrollTop;
  return { left, top, right: left + Math.max(grid.clientWidth, w), bottom: top + Math.max(grid.clientHeight, h) };
}

const visible = (el) => el && el.getClientRects().length > 0;

// ---- the photo look (seat look F) ----

// A seat that is showing a real photo draws it as a big circle with the name on
// a dark label across the bottom (styles.css, "seat look F"). Not on paper
// (the picture is not shown there) and not for a placeholder.
function photoLook(seat) {
  const a = seat.querySelector(".avatar");
  return !!a && !a.hasAttribute("data-placeholder") && visible(a);
}
const linesOf = (boxes) => new Set(boxes.map((b) => Math.round(b.top))).size;
const lineCount = (nm) => linesOf(lineBoxes(nm));

// Why this seat's name does not fit, or null if it does (or shows no name).
function problemOf(seat) {
  const nm = seat.querySelector(".nm");
  if (!nm) return null;
  const lines = lineBoxes(nm);
  if (lines.length === 0) return null;                  // not on screen (out of class, on screen)

  const room = roomOf(seat);
  const box = seat.getBoundingClientRect();             // turned: only its centre is the seat's
  const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
  // The box the seat clips to (overflow: hidden clips inside the border).
  const halfW = seat.clientWidth / 2, halfH = seat.clientHeight / 2;
  const deg = angleOf(seat), turned = deg !== 0;
  const cos = Math.cos(toRad(deg)), sin = Math.sin(toRad(deg));
  const band = [...seat.querySelectorAll(".band")].find(visible);
  const chip = band?.getBoundingClientRect();

  let edge = null, side = false, hitsBand = false, outOfRoom = false;
  for (const b of lines) {
    for (const [x, y] of [[b.left, b.top], [b.right, b.top], [b.left, b.bottom], [b.right, b.bottom]]) {
      if (room && (x < room.left - SLACK || x > room.right + SLACK || y < room.top - SLACK || y > room.bottom + SLACK)) {
        outOfRoom = true;
      }
      // turn the point back by the desk's angle, about the seat's centre
      const dx = x - cx, dy = y - cy;
      const u = dx * cos + dy * sin, v = -dx * sin + dy * cos;
      if (Math.abs(v) > halfH + SLACK || Math.abs(u) > halfW + SLACK) edge = turned ? "turned" : (Math.abs(v) > halfH + SLACK ? "height" : "side");
      else if (Math.abs(u) > halfW - INSET + SLACK) side = true;
    }
    if (chip && b.left < chip.right - SLACK && b.right > chip.left + SLACK
             && b.top < chip.bottom - SLACK && b.bottom > chip.top + SLACK) hitsBand = true;
  }
  // The photo look adds two: never a third line ("lines"), and on a desk turned
  // 45 degrees, where the label is cut to the photo's circle, every line inside
  // that circle ("circle"; the bottom fifth of a line box is below the letters).
  let look = null;
  if (photoLook(seat)) {
    if (linesOf(lines) > 2) look = "lines";
    else if (seat.closest(".deskgroup")?.hasAttribute("data-diag")) {
      const a = seat.querySelector(".avatar").getBoundingClientRect();
      const ax = a.left + a.width / 2, ay = a.top + a.height / 2, rad = a.width / 2 + SLACK;
      for (const b of lines) {
        const yb = b.bottom - b.height * 0.2;
        for (const [x, y] of [[b.left, b.top], [b.right, b.top], [b.left, yb], [b.right, yb]]) {
          if (Math.hypot(x - ax, y - ay) > rad) look = "circle";
        }
      }
    }
  }
  return outOfRoom ? "room" : edge ?? (side ? "side" : hitsBand ? "band" : look);
}

export function seatNameProblems(root = document) {
  const out = [];
  for (const seat of root.querySelectorAll(".seat.taken")) {
    const why = problemOf(seat);
    if (why) out.push({ seat, why });
  }
  return out;
}

// ---- the band chip ----

// The chip is a circle drawn upright (it lives in the counter-rotated label),
// so it is inside the seat when its centre, turned back by the desk's angle
// about the seat's centre, is at least its radius in from every side of the
// box the seat clips to. On a desk turned 45 degrees the label's top-right
// corner lies outside the seat (owner's ruling, 13 Nov 2026: the chip must
// stay inside a turned seat), so styles.css moves it there; this says whether
// it worked. Seats whose chip is not shown (none, or print-only on screen)
// are skipped.
function chipProblemOf(seat) {
  const band = [...seat.querySelectorAll(".band")].find(visible);
  if (!band) return null;
  const c = band.getBoundingClientRect();
  const box = seat.getBoundingClientRect();
  const dx = c.left + c.width / 2 - (box.left + box.width / 2);
  const dy = c.top + c.height / 2 - (box.top + box.height / 2);
  const deg = angleOf(seat), cos = Math.cos(toRad(deg)), sin = Math.sin(toRad(deg));
  const u = dx * cos + dy * sin, v = -dx * sin + dy * cos;
  const r = Math.max(c.width, c.height) / 2;
  const inside = Math.abs(u) + r <= seat.clientWidth / 2 + SLACK
              && Math.abs(v) + r <= seat.clientHeight / 2 + SLACK;
  return inside ? null : "chip";
}

// Every taken seat whose band chip is not wholly inside the seat as turned.
export function seatChipProblems(root = document) {
  const out = [];
  for (const seat of root.querySelectorAll(".seat.taken")) {
    const why = chipProblemOf(seat);
    if (why) out.push({ seat, why });
  }
  return out;
}

// ---- the fitter ----

const fits = (seat) => problemOf(seat) === null;
const fontPx = (nm) => parseFloat(getComputedStyle(nm).fontSize) || 0;

function reset(seat, nm) {
  delete seat.dataset.fit;
  delete seat.dataset.cut;
  delete seat.dataset.unfit;
  delete seat.dataset.lines;
  seat.style.removeProperty("--nm-scale");
  delete seat.dataset.squeeze;
  seat.style.removeProperty("--nm-squeeze");
  if (nm.dataset.full != null) nm.textContent = nm.dataset.full;
  else nm.dataset.full = nm.textContent;
}

// --nm-scale down by 0.1 from 1, stopping when it fits or the type has
// reached its floor (scaling further would change nothing).
function stepType(seat, nm) {
  for (let k = 9; k >= 1; k--) {
    if (fontPx(nm) <= FLOOR + 0.01) return false;
    seat.style.setProperty("--nm-scale", String(k / 10));
    if (fits(seat)) return true;
  }
  return false;
}

// The longest start of the name that fits with "…" after it, keeping at least
// its first letter. Searched from the longest down, not by halving: line
// wrapping makes "fits" non-monotonic in the length (one more letter can pull a
// word onto a shorter line), and halving then settled on a shorter cut than
// needed. A name is ~50 letters, and only the few seats that reach the cut get
// here. Cut by code point (Array.from), not UTF-16 unit, so a cut never splits
// a surrogate pair; it can still part a combining mark from its letter.
function cutToFit(seat, nm) {
  const letters = Array.from(nm.dataset.full);
  seat.dataset.cut = "";
  for (let n = letters.length - 1; n >= 1; n--) {        // the whole name already failed
    const start = letters.slice(0, n).join("").trimEnd();
    if (!start) continue;
    nm.textContent = start + ELLIPSIS;
    if (fits(seat)) return true;
  }
  // Nothing fits, not even the first letter and "…": put the whole label back
  // and leave the seat for seatNameProblems to report.
  delete seat.dataset.cut;
  nm.textContent = nm.dataset.full;
  seat.dataset.unfit = "";
  return false;
}

// The ladder for a seat whose name, reset, does not fit.
function stepDown(seat, nm) {
  seat.dataset.fit = "1";
  if (fits(seat)) return true;
  seat.dataset.fit = "2";
  if (fits(seat)) return true;
  if (stepType(seat, nm)) return true;
  return cutToFit(seat, nm);
}

// The ladder for a seat in the photo look. The name is on a label that covers
// the bottom of the photo, so the aim is ONE line: a second line covers more of
// the face (owner, 15 Nov 2026: "two lines cover too much of the student face").
//   one line at full size -> type down in steps of 0.05 to 0.75 (or the 7px
//   floor) to stay on one line -> two lines at that smaller type, the circle
//   made smaller by CSS (data-lines="2") -> type down to the floor -> cut to "…".
const ONE_LINE_SCALES = [0.95, 0.9, 0.85, 0.8, 0.75];
const settled = (seat, nm) => fits(seat) && (!photoLook(seat) || lineCount(nm) === 1);

function stepDownPhoto(seat, nm) {
  for (const k of ONE_LINE_SCALES) {
    if (fontPx(nm) <= FLOOR + 0.01) break;
    seat.style.setProperty("--nm-scale", String(k));
    if (settled(seat, nm)) return true;
  }
  seat.dataset.lines = "2";
  const twoFrom = parseFloat(seat.style.getPropertyValue("--nm-scale")) || 1;   // the type two lines start at
  const done = (ok) => { if (lineCount(nm) === 1) delete seat.dataset.lines; return ok; };
  if (fits(seat)) return done(true);
  const from = Math.round((parseFloat(seat.style.getPropertyValue("--nm-scale")) || 1) * 10) - 1;
  for (let k = Math.min(from, 7); k >= 1; k--) {
    if (fontPx(nm) <= FLOOR + 0.01) break;
    seat.style.setProperty("--nm-scale", String(k / 10));
    if (fits(seat)) return done(true);
  }
  if (seat.closest(".deskgroup[data-diag]") && squeezeToTwoLines(seat, nm, twoFrom, from)) return done(true);
  return done(cutToFit(seat, nm));
}

// On a desk turned 45 degrees the label is cut to the photo's circle, and a
// short name ("Noor M.") can be narrower than the label but wider than the
// circle where it sits. data-lines="2" then never made it wrap: it stayed on
// one line, failed, and was cut to "…" though two lines would have held it
// whole. Before cutting, this narrows the text (data-squeeze and
// --nm-squeeze, extra side padding; styles.css, the turned label only) a
// pixel at a time until the name takes two lines, and keeps narrowing (moving the break earlier) while
// it stays on two, from the type the two-line step started at down to the
// floor. The first that fits wins. If none does, everything goes back as it
// was and the name is cut as before. Only a seat that would be cut gets here.
function squeezeToTwoLines(seat, nm, twoFrom, from) {
  const scale = seat.style.getPropertyValue("--nm-scale");
  const scales = [twoFrom];
  for (let k = Math.min(from, 7); k >= 1; k--) scales.push(k / 10);
  for (const k of scales) {
    seat.style.setProperty("--nm-scale", String(k));
    if (fontPx(nm) < FLOOR - 0.01) break;
    delete seat.dataset.squeeze;
    seat.style.removeProperty("--nm-squeeze");
    if (lineCount(nm) !== 1) continue;           // already two lines here: tried, and it failed
    const most = nm.clientWidth / 2;
    for (let px = 1; px <= most; px++) {
      seat.dataset.squeeze = "";
      seat.style.setProperty("--nm-squeeze", `${px}px`);
      const n = lineCount(nm);
      if (n > 2) break;
      if (n === 2 && fits(seat)) return true;
    }
    if (fontPx(nm) <= FLOOR + 0.01) break;
  }
  delete seat.dataset.squeeze;
  seat.style.removeProperty("--nm-squeeze");
  if (scale) seat.style.setProperty("--nm-scale", scale); else seat.style.removeProperty("--nm-scale");
  return false;
}

// Fit every seat under root. Call it once the cell size is applied: it measures.
// All seats are reset first and measured together (one layout), so only the
// few that don't fit pay for the ladder.
export function fitSeatNames(root = document) {
  const seats = [];
  for (const seat of root.querySelectorAll(".seat.taken")) {
    const nm = seat.querySelector(".nm");
    if (!nm) continue;
    reset(seat, nm);
    seats.push([seat, nm]);
  }
  let unfit = 0;
  for (const [seat, nm] of seats.filter(([seat, nm]) => !settled(seat, nm))) {
    if (!(photoLook(seat) ? stepDownPhoto(seat, nm) : stepDown(seat, nm))) unfit++;
  }
  if (unfit) console.warn(`fitSeatNames: ${unfit} seat name(s) still do not fit`);
}
