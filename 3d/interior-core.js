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
 */
export function wallSegments(interior) {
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
  for (const seg of interior.perimeter) {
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
  if (cells[id] === SOLID && !solidOk) return false;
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

/**
 * Shortest walk along the grid between two world points, honouring walls and the steps the
 * outline cuts (stepBlocked).
 * @param {object} [opts]
 * @param {Array}  [opts.rings]  the floor's shapes (footprints, then connectors). With them the
 *   two ends join the grid where a walker can really go (anchorCell); without, at the nearest cell.
 * @returns {{pts: Array<[number, number]>, length: number} | null}
 */
export function routeIndoor(interior, from, to, { rings = null } = {}) {
  const { frame, cells } = interior;
  const a = anchorCell(interior, rings, from);
  const b = anchorCell(interior, rings, to);
  if (!a || !b) return null;
  const n = frame.cols * frame.rows;
  const start = idx(frame, a.i, a.j);
  const goal = idx(frame, b.i, b.j);
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  dist[start] = 0;
  // Plain BFS-with-heap over uniform costs (a tiny Dijkstra keeps it exact when
  // turn costs are added later); A* isn't needed at these sizes.
  const heap = [[0, start]];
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
  while (heap.length) {
    const [d, id] = pop();
    if (d > dist[id]) continue;
    if (id === goal) break;
    const i = id % frame.cols;
    const j = (id - i) / frame.cols;
    for (const [di, dj] of DIRS) {
      const ni = i + di;
      const nj = j + dj;
      if (!inGrid(frame, ni, nj)) continue;
      const nid = idx(frame, ni, nj);
      if (cells[nid] === OUTSIDE || cells[nid] === SOLID || stepBlocked(interior, i, j, di, dj)) continue;
      const nd = d + 1;
      if (nd < dist[nid]) {
        dist[nid] = nd;
        prev[nid] = id;
        push([nd, nid]);
      }
    }
  }
  if (dist[goal] === Infinity) return null;
  const chain = [];
  for (let id = goal; id !== -1; id = prev[id]) chain.push(id);
  chain.reverse();
  let centres = chain.map((id) => cellCenter(frame, id % frame.cols, Math.floor(id / frame.cols)));
  // Don't send the walker back to the middle of the cell they are standing in
  // (or on to the middle of the goal's cell past the goal): two route cells are
  // adjacent with no wall between them, so their union is a convex rectangle
  // and the straight step from an endpoint inside one to the centre of the
  // other stays clear of every wall.
  if (chain.length >= 2 && rings) {
    // With the floor's shapes the claim is checked, not assumed: the outline is not on the grid.
    if (lineClear(interior, rings, centres[1][0], centres[1][1], from.x, from.z, { looseB: true })) centres = centres.slice(1);
    const e = centres[centres.length - 2];
    if (e && lineClear(interior, rings, e[0], e[1], to.x, to.z, { looseB: true })) centres = centres.slice(0, -1);
  } else if (chain.length >= 2) {
    const c0 = cellOf(frame, from.x, from.z);
    const cn = cellOf(frame, to.x, to.z);
    if (c0.i === a.i && c0.j === a.j && !stepBlocked(interior, a.i, a.j, (chain[1] % frame.cols) - a.i, Math.floor(chain[1] / frame.cols) - a.j)) centres = centres.slice(1);
    if (centres.length >= 2 && cn.i === b.i && cn.j === b.j) centres = centres.slice(0, -1);
  }
  const pts = simplify([[from.x, from.z], ...centres, [to.x, to.z]]);
  let length = 0;
  for (let k = 1; k < pts.length; k++) length += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
  return { pts, length };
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
