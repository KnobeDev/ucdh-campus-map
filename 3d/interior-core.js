// The Medical Center's walkable model, shared by the data generator (which
// plans corridors and partitions with it), the node tests (which prove every
// room is reachable with it) and the browser (which collides and routes with
// it). No three.js here.
//
// A floor's interior is a grid of CELL-metre squares aligned with the building
// (the frame's u axis follows its longest wall). Each cell is outside, corridor,
// open, or owned by one room; walls sit on cell edges as two bits per cell
// (+u side, +v side). Perimeter walls are real ring edges, kept separately.
//
// Nothing in here is surveyed: the corridors and partitions are INFERRED from
// where the printed plan puts rooms and elevators. The README says so.

export const CELL = 3; // metres per grid cell — one cell is one corridor width, one door width
export const OUTSIDE = -1;
export const SOLID = -2; // an elevator shaft or stairwell: never walkable, never a room, corridors pass beside it
export const CORRIDOR = 0;
export const OPEN = 1; // floor area no room claimed: open to the corridor
export const ROOM0 = 2; // room k is stored as ROOM0 + k
export const WALL_U = 1; // bit: wall on the cell's +u edge
export const WALL_V = 2; // bit: wall on the cell's +v edge
export const WALL_T = 0.35; // wall thickness, metres (drawn and collided)
export const WALL_MARGIN = 0.45; // metres a walker keeps from a wall's centre line
// Two more bits per cell, for routing only (no wall is drawn for them): the straight step from
// this cell's centre to its +u / +v neighbour's is not one a walker can take, because the
// floor's outline cuts it or runs within STEP_CLEAR of it. The grid is aligned with one tower
// and the others stand at their own angles, so two cells whose centres are both on the floor
// can have a corner of the outline between them. The data generator sets these bits
// (tools/lib/interior.js); routes honour them, so no line is drawn through the outline.
export const BLOCK_U = 4;
export const BLOCK_V = 8;
export const STEP_CLEAR = 0.6; // metres a route line keeps from a wall: WALL_MARGIN and room to walk
const LINE_STEP = 0.25; // metres between the points checked along a line: thinner than any wall's margin band
const LOOSE_R = 1.2; // metres round a route's own end (the walker, a room's spot) where the line may run closer to a wall
const LOOSE_STEP = 0.05; // there the line is checked this finely, and only has to stay off the wall itself
const LOOSE_CLEAR = 0.05;
const SOLID_R = 2.2; // metres round an end that IS a lift or stair core where the line may enter its cell

/** Point in ring (ray casting), ring = [[x, z], ...]. */
export function inRing(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function centroidOf(ring) {
  let a = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, z1] = ring[i];
    const [x2, z2] = ring[(i + 1) % ring.length];
    const f = x1 * z2 - x2 * z1;
    a += f;
    cx += (x1 + x2) * f;
    cz += (z1 + z2) * f;
  }
  if (Math.abs(a) < 1e-9) return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  return [cx / (3 * a), cz / (3 * a)];
}

// --- frame ---------------------------------------------------------------------

/** Grid frame for a set of rings: u along the largest ring's longest edge. */
export function makeFrame(rings, cell = CELL, pad = 1) {
  let main = rings[0];
  let mainArea = 0;
  for (const r of rings) {
    const a = Math.abs(r.reduce((s, [x1, z1], i) => s + x1 * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * z1, 0)) / 2;
    if (a > mainArea) { mainArea = a; main = r; }
  }
  let best = 0;
  let ux = 1;
  let uz = 0;
  for (let i = 0; i < main.length; i++) {
    const [ax, az] = main[i];
    const [bx, bz] = main[(i + 1) % main.length];
    const l = Math.hypot(bx - ax, bz - az);
    if (l > best) { best = l; ux = (bx - ax) / l; uz = (bz - az) / l; }
  }
  // Frame u/v extents of every vertex.
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (const r of rings) {
    for (const [x, z] of r) {
      const u = x * ux + z * uz;
      const v = -x * uz + z * ux;
      if (u < minU) minU = u;
      if (v < minV) minV = v;
      if (u > maxU) maxU = u;
      if (v > maxV) maxV = v;
    }
  }
  minU -= pad * cell;
  minV -= pad * cell;
  const cols = Math.ceil((maxU - minU) / cell) + pad;
  const rows = Math.ceil((maxV - minV) / cell) + pad;
  // Origin: world point at (u = minU, v = minV).
  const ox = minU * ux - minV * uz;
  const oz = minU * uz + minV * ux;
  return { ox: r2(ox), oz: r2(oz), ux: r6(ux), uz: r6(uz), cell, cols, rows };
}

const r2 = (v) => Math.round(v * 100) / 100;
const r6 = (v) => Math.round(v * 1e6) / 1e6;

/** Fractional grid coordinates of a world point. */
export function toGrid(frame, x, z) {
  const dx = x - frame.ox;
  const dz = z - frame.oz;
  return { u: (dx * frame.ux + dz * frame.uz) / frame.cell, v: (-dx * frame.uz + dz * frame.ux) / frame.cell };
}

export function cellOf(frame, x, z) {
  const { u, v } = toGrid(frame, x, z);
  return { i: Math.floor(u), j: Math.floor(v) };
}

/** World point of grid coordinates (u, v) — cell (i, j)'s centre is (i + 0.5, j + 0.5). */
export function toWorld(frame, u, v) {
  const du = u * frame.cell;
  const dv = v * frame.cell;
  return [frame.ox + du * frame.ux - dv * frame.uz, frame.oz + du * frame.uz + dv * frame.ux];
}

export const cellCenter = (frame, i, j) => toWorld(frame, i + 0.5, j + 0.5);
export const idx = (frame, i, j) => j * frame.cols + i;
export const inGrid = (frame, i, j) => i >= 0 && j >= 0 && i < frame.cols && j < frame.rows;

/** Is there a wall between cell (i, j) and its neighbour in direction (di, dj)? */
export function wallBetween(interior, i, j, di, dj) {
  const { frame, walls } = interior;
  if (di === 1) return (walls[idx(frame, i, j)] & WALL_U) !== 0;
  if (di === -1) return inGrid(frame, i - 1, j) ? (walls[idx(frame, i - 1, j)] & WALL_U) !== 0 : false;
  if (dj === 1) return (walls[idx(frame, i, j)] & WALL_V) !== 0;
  return inGrid(frame, i, j - 1) ? (walls[idx(frame, i, j - 1)] & WALL_V) !== 0 : false;
}

/** May a route NOT step from cell (i, j) to its neighbour in direction (di, dj)? A wall, or a step the outline cuts. */
export function stepBlocked(interior, i, j, di, dj) {
  const { frame, walls } = interior;
  const u = WALL_U | BLOCK_U;
  const v = WALL_V | BLOCK_V;
  if (di === 1) return (walls[idx(frame, i, j)] & u) !== 0;
  if (di === -1) return inGrid(frame, i - 1, j) ? (walls[idx(frame, i - 1, j)] & u) !== 0 : false;
  if (dj === 1) return (walls[idx(frame, i, j)] & v) !== 0;
  return inGrid(frame, i, j - 1) ? (walls[idx(frame, i, j - 1)] & v) !== 0 : false;
}

// --- walls as world segments ---------------------------------------------------------

/**
 * Interior walls as world segments [x1, z1, x2, z2], collinear runs merged.
 * Perimeter walls are not included; they are `interior.perimeter`.
 *
 * A planned floor carries them as `interior.partitions`: the grid's runs cut to the floor's
 * own shapes and closed against the outer wall (tools/lib/interior.js), since the outline is
 * not on the grid. Without that list (an interior built by hand) they are the whole cell edges.
 */
export function wallSegments(interior) {
  if (interior.partitions) return interior.partitions;
  const { frame, walls } = interior;
  const out = [];
  // +u walls: vertical lines at u = i + 1, runs along v.
  for (let i = 0; i < frame.cols; i++) {
    let start = -1;
    for (let j = 0; j <= frame.rows; j++) {
      const on = j < frame.rows && (walls[idx(frame, i, j)] & WALL_U) !== 0;
      if (on && start < 0) start = j;
      if (!on && start >= 0) {
        out.push([...toWorld(frame, i + 1, start), ...toWorld(frame, i + 1, j)]);
        start = -1;
      }
    }
  }
  for (let j = 0; j < frame.rows; j++) {
    let start = -1;
    for (let i = 0; i <= frame.cols; i++) {
      const on = i < frame.cols && (walls[idx(frame, i, j)] & WALL_V) !== 0;
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        out.push([...toWorld(frame, start, j + 1), ...toWorld(frame, i, j + 1)]);
        start = -1;
      }
    }
  }
  return out.map((s) => s.map(r2));
}

function distToSeg(px, pz, x1, z1, x2, z2) {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / l2));
  return Math.hypot(x1 + t * dx - px, z1 + t * dz - pz);
}

/** Distance from a world point to the nearest grid wall around its cell. */
function nearestGridWall(interior, x, z) {
  const { frame } = interior;
  const { i: ci, j: cj } = cellOf(frame, x, z);
  let best = Infinity;
  for (let j = cj - 1; j <= cj + 1; j++) {
    for (let i = ci - 1; i <= ci + 1; i++) {
      if (!inGrid(frame, i, j)) continue;
      const w = interior.walls[idx(frame, i, j)];
      if (!w) continue;
      if (w & WALL_U) {
        const [ax, az] = toWorld(frame, i + 1, j);
        const [bx, bz] = toWorld(frame, i + 1, j + 1);
        best = Math.min(best, distToSeg(x, z, ax, az, bx, bz));
      }
      if (w & WALL_V) {
        const [ax, az] = toWorld(frame, i, j + 1);
        const [bx, bz] = toWorld(frame, i + 1, j + 1);
        best = Math.min(best, distToSeg(x, z, ax, az, bx, bz));
      }
    }
  }
  return best;
}

/**
 * Can a walker stand at (x, z)? Inside one of the floor's rings (footprints
 * and connectors) and clear of every wall by WALL_MARGIN. This is the one
 * predicate the browser collides with and the tests flood-fill with.
 */
export function walkable(interior, rings, x, z, margin = WALL_MARGIN) {
  if (!rings.some((r) => inRing(r, x, z))) return false;
  const c = cellOf(interior.frame, x, z);
  if (inGrid(interior.frame, c.i, c.j) && interior.cells[idx(interior.frame, c.i, c.j)] === SOLID) return false;
  if (nearestGridWall(interior, x, z) < margin) return false;
  for (const [x1, z1, x2, z2] of interior.perimeter) {
    if (distToSeg(x, z, x1, z1, x2, z2) < margin) return false;
  }
  // The pieces that close a partition against the outer wall: drawn, so solid.
  for (const [x1, z1, x2, z2] of interior.stubs || []) {
    if (distToSeg(x, z, x1, z1, x2, z2) < margin) return false;
  }
  return true;
}

// --- a line a walker can follow ------------------------------------------------------

// Per interior: which perimeter walls pass near each cell, and which cells an outline passes
// near (only there does a point have to be tested against the rings themselves).
const clearances = new WeakMap();
function clearanceOf(interior, rings) {
  const had = clearances.get(interior);
  if (had && had.rings === rings) return had;
  const { frame } = interior;
  const per = new Array(frame.cols * frame.rows);
  const edge = new Uint8Array(frame.cols * frame.rows);
  // Every half metre along a segment, its cell and the eight round it: any point within
  // STEP_CLEAR of the segment is then in a marked cell.
  const mark = (x1, z1, x2, z2, fn) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, z2 - z1) / 0.5));
    let last = -1;
    for (let s = 0; s <= steps; s++) {
      const { i, j } = cellOf(frame, x1 + ((x2 - x1) * s) / steps, z1 + ((z2 - z1) * s) / steps);
      const at = j * frame.cols + i;
      if (at === last) continue;
      last = at;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) if (inGrid(frame, i + di, j + dj)) fn(idx(frame, i + di, j + dj));
      }
    }
  };
  for (const seg of [...interior.perimeter, ...(interior.stubs || [])]) {
    mark(seg[0], seg[1], seg[2], seg[3], (id) => {
      const list = per[id] || (per[id] = []);
      if (list[list.length - 1] !== seg) list.push(seg);
    });
  }
  for (const ring of rings) {
    for (let k = 0; k < ring.length; k++) {
      const [ax, az] = ring[k];
      const [bx, bz] = ring[(k + 1) % ring.length];
      mark(ax, az, bx, bz, (id) => { edge[id] = 1; });
    }
  }
  const made = { rings, per, edge };
  clearances.set(interior, made);
  return made;
}

/** On the floor, out of every core (unless solidOk), and at least `need` metres from every wall. */
function pointClear(interior, cl, x, z, need, solidOk) {
  const { frame, cells } = interior;
  const { i, j } = cellOf(frame, x, z);
  if (!inGrid(frame, i, j)) return false;
  const id = idx(frame, i, j);
  if (cl.edge[id]) {
    if (!cl.rings.some((r) => inRing(r, x, z))) return false;
  } else if (cells[id] === OUTSIDE) return false;
  if (!solidOk) {
    if (cells[id] === SOLID) return false;
    // A core has no walls of its own: keep the same distance from its box as from a wall,
    // so a line cannot clip its corner between two of the points checked.
    const { u, v } = toGrid(frame, x, z);
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        if ((!di && !dj) || !inGrid(frame, i + di, j + dj) || cells[idx(frame, i + di, j + dj)] !== SOLID) continue;
        const du = di ? (di > 0 ? i + 1 - u : u - i) : 0;
        const dv = dj ? (dj > 0 ? j + 1 - v : v - j) : 0;
        if (Math.hypot(du, dv) * frame.cell < need) return false;
      }
    }
  }
  if (nearestGridWall(interior, x, z) < need) return false;
  const segs = cl.per[id];
  if (segs) {
    for (const [x1, z1, x2, z2] of segs) if (distToSeg(x, z, x1, z1, x2, z2) < need) return false;
  }
  return true;
}

/**
 * Can a walker follow the straight line from (ax, az) to (bx, bz)? Every point of it on the
 * floor's shapes, outside every lift and stair core, and `margin` metres clear of every wall,
 * which is more than the walker's own collision asks (WALL_MARGIN), so the line can be
 * walked, not just drawn. `rings` are the floor's shapes (footprints, then connectors), and
 * must be the same array from call to call for the same interior (what is near each cell is
 * worked out once for it).
 *
 * looseA / looseB: that end is a place the route is given, not one it chose (where the walker
 * stands, a room's spot, a lift): within LOOSE_R of it the line only has to stay off the walls
 * themselves, and an end that is a lift or stair core may be entered.
 */
export function lineClear(interior, rings, ax, az, bx, bz, { margin = STEP_CLEAR, looseA = false, looseB = false } = {}) {
  const cl = clearanceOf(interior, rings);
  const { frame, cells } = interior;
  const solidAt = (x, z) => { const c = cellOf(frame, x, z); return inGrid(frame, c.i, c.j) && cells[idx(frame, c.i, c.j)] === SOLID; };
  const solidA = looseA && solidAt(ax, az);
  const solidB = looseB && solidAt(bx, bz);
  const len = Math.hypot(bx - ax, bz - az);
  for (let t = 0; ;) {
    const loose = (looseA && t < LOOSE_R) || (looseB && len - t < LOOSE_R);
    const solidOk = (solidA && t < SOLID_R) || (solidB && len - t < SOLID_R);
    const k = len ? t / len : 0;
    if (!pointClear(interior, cl, ax + (bx - ax) * k, az + (bz - az) * k, loose ? LOOSE_CLEAR : margin, solidOk)) return false;
    if (t >= len) return true;
    t = Math.min(len, t + (loose ? LOOSE_STEP : LINE_STEP));
  }
}

// --- which way to face, stepping out of a lift --------------------------------------------

/** With this much open floor ahead, a walker stepping out of a lift keeps the heading they have (m). */
export const FACE_CLEAR_M = 6;
const FACE_LOOK_M = 30; // no run is measured further than this
const FACE_EVERY_M = 0.25; // metres between the points a run is measured at: thinner than a wall's margin band
const FACE_BETTER_M = 0.5; // a turn further from the heading must open this much more floor to be taken

/**
 * Metres of floor a walker at (x, z) could walk straight ahead on heading `yaw` (three.js yaw:
 * forward is (-sin yaw, -cos yaw)) before the walker's own collision stops them.
 */
export function clearRun(interior, rings, x, z, yaw, max = FACE_LOOK_M) {
  const dx = -Math.sin(yaw);
  const dz = -Math.cos(yaw);
  let run = 0;
  while (run + FACE_EVERY_M <= max && walkable(interior, rings, x + dx * (run + FACE_EVERY_M), z + dz * (run + FACE_EVERY_M))) run += FACE_EVERY_M;
  return run;
}

/**
 * The heading to step out of a lift with at (x, z): `preferYaw` (away from the lift) when
 * FACE_CLEAR_M of floor lies that way; if not, the one of the eight directions along and across
 * the floor's corridors with the longest clear run, the smaller turn from `preferYaw` on a tie.
 * A wall a metre ahead fills the whole view; a corridor says where one is.
 * `preferYaw` itself when the floor has no plan, or no direction is any better.
 */
export function openHeading(interior, rings, x, z, preferYaw) {
  if (!interior) return preferYaw;
  let best = { yaw: preferYaw, run: clearRun(interior, rings, x, z, preferYaw) };
  if (best.run >= FACE_CLEAR_M) return preferYaw;
  const { ux, uz } = interior.frame;
  const turns = [];
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    // the corridor grid's own axes and diagonals, in the world
    const dx = Math.cos(a) * ux - Math.sin(a) * uz;
    const dz = Math.cos(a) * uz + Math.sin(a) * ux;
    const yaw = Math.atan2(-dx, -dz);
    turns.push({ yaw, turn: Math.abs(Math.atan2(Math.sin(yaw - preferYaw), Math.cos(yaw - preferYaw))) });
  }
  turns.sort((p, q) => p.turn - q.turn); // the smaller turn first: a larger one must earn its keep
  for (const t of turns) {
    const run = clearRun(interior, rings, x, z, t.yaw);
    if (run > best.run + FACE_BETTER_M) best = { yaw: t.yaw, run };
  }
  return best.yaw;
}

/**
 * Where to stand after stepping out of an elevator or stairwell at (x, z): the nearest
 * corridor cell centre that is not the core's own cell and that the walker can stand on, so
 * the walker lands in the corridor, not in the box and not in a room across a wall.
 * @returns {{x: number, z: number} | null}  null when no corridor is within two cells
 */
export function exitSpot(interior, rings, x, z) {
  const { frame, cells } = interior;
  const { i: ci, j: cj } = cellOf(frame, x, z);
  let best = null;
  for (let r = 1; r <= 2 && !best; r++) {
    for (let j = cj - r; j <= cj + r; j++) {
      for (let i = ci - r; i <= ci + r; i++) {
        if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== r || !inGrid(frame, i, j)) continue;
        if (cells[idx(frame, i, j)] !== CORRIDOR) continue;
        const [px, pz] = cellCenter(frame, i, j);
        if (!walkable(interior, rings, px, pz)) continue;
        const d = Math.hypot(px - x, pz - z);
        if (!best || d < best.d) best = { x: px, z: pz, d };
      }
    }
  }
  return best ? { x: best.x, z: best.z } : null;
}

// --- routing -----------------------------------------------------------------

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// Per interior: the cells of the floor's one connected piece, as routes can step (stepBlocked).
// A cell the outline pinches off from its neighbours is still floor, but no route can leave
// it, so a route never joins the grid there.
const mains = new WeakMap();
function mainCells(interior) {
  const had = mains.get(interior);
  if (had) return had;
  const { frame, cells } = interior;
  const n = frame.cols * frame.rows;
  const piece = new Int32Array(n).fill(-1);
  let best = -1;
  let bestSize = 0;
  for (let s = 0, pieces = 0; s < n; s++) {
    if (piece[s] >= 0 || cells[s] === OUTSIDE || cells[s] === SOLID) continue;
    let size = 0;
    const stack = [s];
    piece[s] = pieces;
    while (stack.length) {
      const id = stack.pop();
      size++;
      const i = id % frame.cols;
      const j = (id - i) / frame.cols;
      for (const [di, dj] of DIRS) {
        if (!inGrid(frame, i + di, j + dj)) continue;
        const nid = idx(frame, i + di, j + dj);
        if (piece[nid] >= 0 || cells[nid] === OUTSIDE || cells[nid] === SOLID || stepBlocked(interior, i, j, di, dj)) continue;
        piece[nid] = pieces;
        stack.push(nid);
      }
    }
    if (size > bestSize) { bestSize = size; best = pieces; }
    pieces++;
  }
  const main = new Uint8Array(n);
  for (let id = 0; id < n; id++) if (piece[id] === best && best >= 0) main[id] = 1;
  mains.set(interior, main);
  return main;
}

/** The cells within two of a point's own that a route may join the grid at, nearest centre first. */
function joinCandidates(interior, p) {
  const { frame } = interior;
  const main = mainCells(interior);
  const c0 = cellOf(frame, p.x, p.z);
  const cands = [];
  for (let dj = -2; dj <= 2; dj++) {
    for (let di = -2; di <= 2; di++) {
      const i = c0.i + di;
      const j = c0.j + dj;
      if (!inGrid(frame, i, j) || !main[idx(frame, i, j)]) continue;
      const [cx, cz] = cellCenter(frame, i, j);
      cands.push({ i, j, cx, cz, d: Math.hypot(cx - p.x, cz - p.z) });
    }
  }
  return cands.sort((a, b) => a.d - b.d);
}

/**
 * The cell a route joins the grid at for an end point: the nearest cell (its own, or one
 * within two cells) of the floor's connected piece. With the floor's shapes, also one whose
 * centre the walker can stand at AND reach from the point in a straight line, so the first
 * and last steps of a route never go through a wall either.
 */
function anchorCell(interior, rings, p) {
  const cands = joinCandidates(interior, p);
  const clear = rings && cands.find((c) => lineClear(interior, rings, c.cx, c.cz, p.x, p.z, { looseB: true }));
  return clear || cands[0] || insideCellNear(interior, p.x, p.z);
}

/** Nearest inside cell to a world point (its own cell, else a neighbour). */
export function insideCellNear(interior, x, z) {
  const { frame, cells } = interior;
  const { i, j } = cellOf(frame, x, z);
  let best = null;
  for (let r = 0; r <= 2 && !best; r++) {
    for (let dj = -r; dj <= r; dj++) {
      for (let di = -r; di <= r; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        const ci = i + di;
        const cj = j + dj;
        if (!inGrid(frame, ci, cj) || cells[idx(frame, ci, cj)] === OUTSIDE || cells[idx(frame, ci, cj)] === SOLID) continue;
        const [cx, cz] = cellCenter(frame, ci, cj);
        const d = Math.hypot(cx - x, cz - z);
        if (!best || d < best.d) best = { i: ci, j: cj, d };
      }
    }
  }
  return best;
}

const TURN_TIE = 1e-4; // cells a turn costs the grid search: a tie-break, never a detour

/**
 * Shortest walk over the cells from `start` to `goal`, as a list of cell indices, honouring
 * walls and the steps the outline cuts (stepBlocked). With `turn` a state is (cell, the way
 * come in), so a change of direction can be charged; with 0 a state is a cell.
 */
function gridWalk(interior, start, goal, turn) {
  const { frame, cells } = interior;
  const n = frame.cols * frame.rows;
  const keyOf = (id, d) => (turn ? id * 5 + d + 1 : id);
  const dist = new Float64Array(turn ? n * 5 : n).fill(Infinity);
  const prev = new Int32Array(turn ? n * 5 : n).fill(-1);
  const first = keyOf(start, -1);
  dist[first] = 0;
  const heap = [[0, first, start, -1]];
  const push = (item) => {
    heap.push(item);
    let k = heap.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heap[p][0] <= heap[k][0]) break;
      [heap[p], heap[k]] = [heap[k], heap[p]];
      k = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1;
        const r = l + 1;
        let m = k;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k], heap[m]];
        k = m;
      }
    }
    return top;
  };
  let end = -1;
  while (heap.length) {
    const [d, key, id, came] = pop();
    if (d > dist[key]) continue;
    if (id === goal) { end = key; break; }
    const i = id % frame.cols;
    const j = (id - i) / frame.cols;
    for (let way = 0; way < DIRS.length; way++) {
      const [di, dj] = DIRS[way];
      const ni = i + di;
      const nj = j + dj;
      if (!inGrid(frame, ni, nj)) continue;
      const nid = idx(frame, ni, nj);
      if (cells[nid] === OUTSIDE || cells[nid] === SOLID || stepBlocked(interior, i, j, di, dj)) continue;
      const nd = d + 1 + (turn && came >= 0 && came !== way ? turn : 0);
      const nkey = keyOf(nid, way);
      if (nd < dist[nkey]) {
        dist[nkey] = nd;
        prev[nkey] = key;
        push([nd, nkey, nid, way]);
      }
    }
  }
  if (end < 0) return null;
  const chain = [];
  for (let key = end; key !== -1; key = prev[key]) chain.push(turn ? Math.floor(key / 5) : key);
  return chain.reverse();
}

/**
 * Shortest walk along the grid between two world points, honouring walls and the steps the
 * outline cuts (stepBlocked).
 * @param {object} [opts]
 * @param {Array}  [opts.rings]  the floor's shapes (footprints, then connectors). With them the
 *   two ends join the grid where a walker can really go (anchorCell); without, at the nearest cell.
 * @param {boolean} [opts.straighten]  default true (needs rings): the line is pulled straight
 *   wherever a walker can follow the straight line (pullStraight); false gives the grid's own
 *   line, cell centre to cell centre.
 * @returns {{pts: Array<[number, number]>, length: number} | null}
 */
export function routeIndoor(interior, from, to, { rings = null, straighten = true } = {}) {
  const { frame, cells } = interior;
  const a = anchorCell(interior, rings, from);
  const b = anchorCell(interior, rings, to);
  if (!a || !b) return null;
  const start = idx(frame, a.i, a.j);
  const goal = idx(frame, b.i, b.j);
  // Of the grid's many equally short walks, the one with the fewest turns: an L, not a staircase.
  // The cost of a turn is far too small to buy a single extra cell.
  const chain = gridWalk(interior, start, goal, rings && straighten ? TURN_TIE : 0);
  if (!chain) return null;
  let centres = chain.map((id) => cellCenter(frame, id % frame.cols, Math.floor(id / frame.cols)));
  let ids = chain;
  // Don't send the walker back to the middle of the cell they are standing in
  // (or on to the middle of the goal's cell past the goal): two route cells are
  // adjacent with no wall between them, so their union is a convex rectangle
  // and the straight step from an endpoint inside one to the centre of the
  // other stays clear of every wall.
  if (chain.length >= 2 && rings) {
    // With the floor's shapes the claim is checked, not assumed: the outline is not on the grid.
    if (lineClear(interior, rings, centres[1][0], centres[1][1], from.x, from.z, { looseB: true })) { centres = centres.slice(1); ids = ids.slice(1); }
    const e = centres[centres.length - 2];
    if (e && lineClear(interior, rings, e[0], e[1], to.x, to.z, { looseB: true })) { centres = centres.slice(0, -1); ids = ids.slice(0, -1); }
  } else if (chain.length >= 2) {
    const c0 = cellOf(frame, from.x, from.z);
    const cn = cellOf(frame, to.x, to.z);
    if (c0.i === a.i && c0.j === a.j && !stepBlocked(interior, a.i, a.j, (chain[1] % frame.cols) - a.i, Math.floor(chain[1] / frame.cols) - a.j)) centres = centres.slice(1);
    if (centres.length >= 2 && cn.i === b.i && cn.j === b.j) centres = centres.slice(0, -1);
  }
  const along = [[from.x, from.z], ...centres, [to.x, to.z]];
  const pts = simplify(rings && straighten ? pullStraight(interior, rings, along, [-1, ...ids, -1]) : along);
  let length = 0;
  for (let k = 1; k < pts.length; k++) length += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
  return { pts, length };
}

const PULL_PAST = 8; // points a pull looks past one it cannot see, for one it can (round a pillar's corner)
const TURN_DEG = 30; // a change of direction of more than this is a turn
const TURN_WORTH = 6; // metres of walking a turn is worth: the line takes a turn only to save more

/**
 * Pull a route line straight: of all the lines through some of its points, in order, in which
 * each stretch is one a walker can follow in a straight line (lineClear: on the floor, out of
 * the cores, clear of every wall), the one with the least length plus TURN_WORTH metres a turn.
 * A grid route across a hall is a staircase of right-angle turns; pulled, it is one line. A
 * one-cell sidestep in a corridor becomes a slant, not two square turns. Every stretch is a
 * shortcut between two points of the line, so the line never gets longer.
 */
function pullStraight(interior, rings, pts, cellIds) {
  const n = pts.length;
  if (n < 3) return pts;
  // Whether one cell's centre sees another's never changes for a floor, so it is worked out
  // once: a route is planned again every moment the walker moves, over mostly the same cells.
  const cl = clearanceOf(interior, rings);
  const seen = cl.seen || (cl.seen = new Map());
  const cellCount = interior.frame.cols * interior.frame.rows;
  const clear = (i, k) => {
    const a = cellIds[i];
    const b = cellIds[k];
    if (a < 0 || b < 0) return lineClear(interior, rings, pts[i][0], pts[i][1], pts[k][0], pts[k][1], { looseA: i === 0, looseB: k === n - 1 });
    const key = Math.min(a, b) * cellCount + Math.max(a, b);
    let is = seen.get(key);
    if (is === undefined) {
      is = lineClear(interior, rings, pts[i][0], pts[i][1], pts[k][0], pts[k][1]);
      seen.set(key, is);
    }
    return is;
  };
  // sees[i]: the points after i that i can go straight to (the next one always: it is the grid's own step).
  const sees = [];
  for (let i = 0; i < n - 1; i++) {
    const list = [i + 1];
    for (let k = i + 2, missed = 0; k < n && missed < PULL_PAST; k++) {
      if (clear(i, k)) { list.push(k); missed = 0; } else missed++;
    }
    sees.push(list);
  }
  const cosTurn = Math.cos((TURN_DEG * Math.PI) / 180);
  const len = (i, k) => Math.hypot(pts[k][0] - pts[i][0], pts[k][1] - pts[i][1]);
  // best[k]: for each point i that goes straight to k, the least cost of a line ending i -> k.
  const best = Array.from({ length: n }, () => new Map());
  for (const k of sees[0]) best[k].set(0, { cost: len(0, k), from: -1 });
  for (let i = 1; i < n - 1; i++) {
    if (!best[i].size) continue;
    for (const k of sees[i]) {
      const l = len(i, k);
      if (l < 1e-9) continue;
      const ux = (pts[k][0] - pts[i][0]) / l;
      const uz = (pts[k][1] - pts[i][1]) / l;
      let least = null;
      for (const [h, was] of best[i]) {
        const lh = len(h, i);
        const cos = lh < 1e-9 ? 1 : ((pts[i][0] - pts[h][0]) * ux + (pts[i][1] - pts[h][1]) * uz) / lh;
        const cost = was.cost + l + (cos < cosTurn ? TURN_WORTH : 0);
        if (!least || cost < least.cost) least = { cost, from: h };
      }
      const had = best[k].get(i);
      if (!had || least.cost < had.cost) best[k].set(i, least);
    }
  }
  let at = n - 1;
  let via = -1;
  for (const [i, was] of best[at]) if (via < 0 || was.cost < best[at].get(via).cost) via = i;
  if (via < 0) return pts;
  const out = [pts[at]];
  while (via >= 0) {
    out.push(pts[via]);
    const { from } = best[at].get(via);
    at = via;
    via = from;
  }
  return out.reverse();
}

/** Drop points that sit on the straight line between their neighbours. */
function simplify(pts) {
  const out = [pts[0]];
  for (let k = 1; k < pts.length - 1; k++) {
    const [ax, az] = out[out.length - 1];
    const [bx, bz] = pts[k];
    const [cx, cz] = pts[k + 1];
    const cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    const dot = (bx - ax) * (cx - bx) + (bz - az) * (cz - bz);
    if (Math.abs(cross) < 1e-6 && dot >= 0) continue;
    out.push(pts[k]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}
