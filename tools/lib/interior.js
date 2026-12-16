// Connectors between a floor's footprints, and an inferred interior.
//
// CONNECTORS (linkRings). A tier with several OSM rings — the three towers,
// plus the Pavilion on 2–3 — is one building in reality: the printed plan
// draws each floor as a single connected band. The plan is oblique and not to
// scale, so it decides only the TOPOLOGY (which ring joins which: nearest
// neighbours, a chain); the GEOMETRY of each connector comes from the rings
// themselves — a corridor-width band between the two facing edges, inset a
// little into each ring so the pieces overlap into one solid mass.
//
// INTERIOR (planFloor). Nobody has traced the corridors, so they are inferred
// on a building-aligned grid: a corridor spine from the main elevator to every
// elevator, stairwell, entrance and connector, a spur to each room's door,
// rooms as the cells nearest their node (a grid Voronoi), a partition wall
// wherever two rooms meet and between a room and the corridor except at its
// door. The grid model itself lives in 3d/interior-core.js, so the browser
// walks and routes on exactly what is planned here.
"use strict";

const core = require("../../3d/interior-core.js");
const { centroid, contains } = require("./geom");

const LINK_WIDTH = 9; // metres — the connector's width across the gap
const LINK_OVERLAP = 2; // metres each connector reaches into the rings it joins
const ENTRANCE_GAP = 2.5; // metres of perimeter wall cleared either side of a door: a 5 m opening, so a slightly off-centre approach still goes through
const LOBBY_R = 8; // metres: open floor around each entrance, so a door never opens into a closet
const PERIMETER_STEP = 0.5; // metres between perimeter samples
const PERIMETER_MEET = 0.3; // metres: an outer wall that ends this near another's line ends on it
const PARTITION_REACH = 3.2; // metres (a cell and a little): how far a partition's loose end is carried on to the outer wall
const PARTITION_MIN = 0.05; // metres: a shorter piece of wall is not drawn
const PARTITION_GAP = 2 * core.WALL_MARGIN; // metres: a gap beside the outer wall that no walker fits through
const TURN_COST = 2; // corridors prefer straight runs and L-turns to staircases
const NODE_CELL_COST = 8; // a corridor avoids running over another room's node
const NODE_CLEARANCE = core.WALL_MARGIN + 0.2; // no wall this close to a room, elevator, stairs or door point

// --- segments ------------------------------------------------------------------

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const len = (v) => Math.hypot(v[0], v[1]);
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

function closestOnSeg(p, a, b) {
  const d = sub(b, a);
  const l2 = d[0] * d[0] + d[1] * d[1] || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2));
  return { t, p: lerp(a, b, t) };
}

/** Closest points between two segments (endpoint-to-segment suffices for planar rings that don't cross). */
function segSegClosest(a1, a2, b1, b2) {
  let best = null;
  const consider = (pa, pb) => {
    const d = len(sub(pa, pb));
    if (!best || d < best.d) best = { d, pa, pb };
  };
  for (const p of [b1, b2]) consider(closestOnSeg(p, a1, a2).p, p);
  for (const p of [a1, a2]) consider(p, closestOnSeg(p, b1, b2).p);
  return best;
}

const edgesOf = (ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]]);

/** How far along the ray p + t·d (d a unit vector) it crosses the segment a-b; null if it does not. */
function rayHit(p, d, a, b) {
  const e = sub(b, a);
  const den = d[0] * e[1] - d[1] * e[0];
  if (Math.abs(den) < 1e-12) return null;
  const w = sub(a, p);
  const u = (w[0] * d[1] - w[1] * d[0]) / den;
  return u >= -1e-9 && u <= 1 + 1e-9 ? (w[0] * e[1] - w[1] * e[0]) / den : null;
}

/**
 * The closest pair of edges between two rings. Several pairs tie at a shared
 * corner, so ties go to the pair that FACES across the gap — edges most
 * perpendicular to the gap vector — or, for touching rings, the most parallel.
 */
function facingEdges(A, B) {
  let best = null;
  for (const [a1, a2] of edgesOf(A)) {
    const da = sub(a2, a1);
    const la = len(da);
    if (la < 0.05) continue;
    for (const [b1, b2] of edgesOf(B)) {
      const db = sub(b2, b1);
      const lb = len(db);
      if (lb < 0.05) continue;
      const c = segSegClosest(a1, a2, b1, b2);
      const parallel = Math.abs((da[0] * db[0] + da[1] * db[1]) / (la * lb));
      let score = parallel;
      if (c.d > 0.3) {
        const g = sub(c.pb, c.pa);
        const along = (e, l) => Math.abs((e[0] * g[0] + e[1] * g[1]) / (l * c.d));
        score = 2 - along(da, la) - along(db, lb); // higher = both edges square to the gap
      }
      if (!best || c.d < best.d - 0.05 || (Math.abs(c.d - best.d) <= 0.05 && score > best.score)) {
        best = { d: c.d, pa: c.pa, pb: c.pb, a1, a2, b1, b2, score };
      }
    }
  }
  return best;
}

/** Inward unit normal of edge a1→a2 for its ring — probed by containment, since a concave ring's centroid can sit on the wrong side. */
function inwardNormal(a1, a2, ring) {
  const d = sub(a2, a1);
  const l = len(d) || 1;
  const n = [-d[1] / l, d[0] / l];
  const mid = lerp(a1, a2, 0.5);
  return contains(ring, [mid[0] + n[0] * 0.5, mid[1] + n[1] * 0.5]) ? n : [-n[0], -n[1]];
}

/**
 * A band of `width` between the facing edges of rings A and B, reaching
 * `overlap` into each. With `within` (the podium envelope) the band slides
 * along the facing edges to the position nearest the middle that lies inside it.
 */
function bridge(A, B, width, overlap, within) {
  const f = facingEdges(A, B);
  const da = sub(f.a2, f.a1);
  const la = len(da);
  const ua = [da[0] / la, da[1] / la];
  // Where along A's edge does B face it? The middle of the overlap of B's
  // edge projected onto A's; failing any overlap (a corner facing an edge),
  // the closest point itself.
  const proj = (p) => (p[0] - f.a1[0]) * ua[0] + (p[1] - f.a1[1]) * ua[1];
  const lo = Math.max(0, Math.min(proj(f.b1), proj(f.b2)));
  const hi = Math.min(la, Math.max(proj(f.b1), proj(f.b2)));
  const mid = hi > lo ? (lo + hi) / 2 : proj(f.pa);
  const candidates = [mid];
  for (let k = 1.5; hi > lo && k <= (hi - lo) / 2; k += 1.5) candidates.push(mid + k, mid - k);
  let ring = null;
  for (const tA of candidates) {
    ring = bandAt(f, A, B, tA, width, overlap);
    if (!within || ring.every((p) => contains(within, p))) break;
  }
  return { ring, gap: f.d };
}

function bandAt(f, A, B, tA, width, overlap) {
  const da = sub(f.a2, f.a1);
  const la = len(da);
  const pA = lerp(f.a1, f.a2, tA / la);
  const cB = closestOnSeg(pA, f.b1, f.b2);
  const db = sub(f.b2, f.b1);
  const lb = len(db);
  const tB = cB.t * lb;
  // `width` metres of the edge around t; at a corner the span slides along the
  // edge rather than shrinking, so the band never narrows below a corridor.
  const span = (p1, p2, l, t) => {
    let t0 = Math.max(0, t - width / 2);
    let t1 = Math.min(l, t0 + width);
    t0 = Math.max(0, t1 - width);
    return [lerp(p1, p2, t0 / l), lerp(p1, p2, t1 / l)];
  };
  const [a1, a2] = span(f.a1, f.a2, la, tA);
  let [b1, b2] = span(f.b1, f.b2, lb, tB);
  // a1→a2→b2→b1 is a simple quad only if the b side runs the other way.
  const dot = (b2[0] - b1[0]) * (a2[0] - a1[0]) + (b2[1] - b1[1]) * (a2[1] - a1[1]);
  if (dot < 0) [b1, b2] = [b2, b1];
  const na = inwardNormal(f.a1, f.a2, A);
  const nb = inwardNormal(f.b1, f.b2, B);
  const push = (p, n) => [round(p[0] + n[0] * overlap), round(p[1] + n[1] * overlap)];
  return [push(a1, na), push(a2, na), push(b2, nb), push(b1, nb)];
}

/**
 * Connector rings joining every footprint of a floor into one piece: a
 * minimum spanning tree over ring-to-ring gaps (nearest neighbours), one
 * band per tree edge.
 * @param {Array} [opts.within]  a polygon every connector must stay inside (the podium envelope)
 * @returns {Array<{ring, between: [i, j], gap}>}
 */
function linkRings(rings, { width = LINK_WIDTH, overlap = LINK_OVERLAP, within = null } = {}) {
  if (rings.length < 2) return [];
  const pairs = [];
  for (let i = 0; i < rings.length; i++) {
    for (let j = i + 1; j < rings.length; j++) pairs.push({ i, j, d: facingEdges(rings[i], rings[j]).d });
  }
  pairs.sort((p, q) => p.d - q.d);
  const parent = rings.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const links = [];
  for (const p of pairs) {
    if (find(p.i) === find(p.j)) continue;
    parent[find(p.i)] = find(p.j);
    const b = bridge(rings[p.i], rings[p.j], width, overlap, within);
    links.push({ ring: b.ring, between: [p.i, p.j], gap: round(b.gap, 1) });
  }
  return links;
}

// --- the interior plan ----------------------------------------------------------------

class Heap {
  constructor() { this.a = []; }
  push(d, v) {
    const a = this.a;
    a.push([d, v]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() { return this.a.length; }
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * Cheapest 4-connected path from `start` to any cell satisfying `isTarget`,
 * with a turn penalty so corridors run straight. Returns cell ids, start first.
 */
function corridorPath(grid, start, isTarget, costOf) {
  const { frame, canStep } = grid;
  const n = frame.cols * frame.rows;
  const dist = new Float64Array(n * 4).fill(Infinity);
  const prev = new Int32Array(n * 4).fill(-1);
  const heap = new Heap();
  for (let d = 0; d < 4; d++) { dist[start * 4 + d] = 0; heap.push(0, start * 4 + d); }
  let end = -1;
  while (heap.size) {
    const [d, s] = heap.pop();
    if (d > dist[s]) continue;
    const id = s >> 2;
    const dir = s & 3;
    if (isTarget(id)) { end = s; break; }
    const i = id % frame.cols;
    const j = (id - i) / frame.cols;
    for (let nd = 0; nd < 4; nd++) {
      const ni = i + DIRS[nd][0];
      const nj = j + DIRS[nd][1];
      if (!core.inGrid(frame, ni, nj)) continue;
      const nid = nj * frame.cols + ni;
      if (!canStep(id, nid)) continue;
      const ns = nid * 4 + nd;
      const c = d + costOf(nid) + (nd === dir ? 0 : TURN_COST);
      if (c < dist[ns]) { dist[ns] = c; prev[ns] = s; heap.push(c, ns); }
    }
  }
  if (end < 0) return null;
  const path = [];
  for (let s = end; s !== -1; s = prev[s]) {
    const id = s >> 2;
    if (path[path.length - 1] !== id) path.push(id);
  }
  return path.reverse();
}

/**
 * Grid Voronoi: each unclaimed cell goes to the room whose node is nearest by
 * walking. Distance flows THROUGH corridor cells (a department has rooms on
 * both sides of its corridor) but corridor cells are never claimed.
 */
function assignRooms(grid, cells, roomCells) {
  const { frame, canStep } = grid;
  const n = cells.length;
  const dist = new Float64Array(n).fill(Infinity);
  const owner = new Int16Array(n).fill(-1);
  const heap = new Heap();
  roomCells.forEach((id, k) => {
    if (id < 0) return;
    dist[id] = 0;
    owner[id] = k;
    heap.push(0, id);
  });
  while (heap.size) {
    const [d, id] = heap.pop();
    if (d > dist[id]) continue;
    const i = id % frame.cols;
    const j = (id - i) / frame.cols;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = i + di;
        const nj = j + dj;
        if (!core.inGrid(frame, ni, nj)) continue;
        const nid = nj * frame.cols + ni;
        if (cells[nid] > core.OPEN || !canStep(id, nid) || (di && dj && !(canStep(id, id + di) && canStep(id, id + dj * frame.cols)))) continue;
        const c = d + Math.hypot(di, dj);
        if (c < dist[nid]) { dist[nid] = c; owner[nid] = owner[id]; heap.push(c, nid); }
      }
    }
  }
  for (let id = 0; id < n; id++) if (cells[id] === core.OPEN && owner[id] >= 0) cells[id] = core.ROOM0 + owner[id];
}

/** Connected pieces (4-neighbour) of one room's cells: each gets its own door. */
function pieces(frame, cells, value) {
  const seen = new Uint8Array(cells.length);
  const out = [];
  for (let s = 0; s < cells.length; s++) {
    if (cells[s] !== value || seen[s]) continue;
    const piece = [];
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const id = stack.pop();
      piece.push(id);
      const i = id % frame.cols;
      const j = (id - i) / frame.cols;
      for (const [di, dj] of DIRS) {
        const ni = i + di;
        const nj = j + dj;
        if (!core.inGrid(frame, ni, nj)) continue;
        const nid = nj * frame.cols + ni;
        if (cells[nid] === value && !seen[nid]) { seen[nid] = 1; stack.push(nid); }
      }
    }
    out.push(piece);
  }
  return out;
}

/** Perimeter walls: ring edges sampled, minus stretches inside another ring or link, minus door gaps. */
function perimeterWalls(rings, links, entrances) {
  const all = [...rings, ...links.map((l) => l.ring)];
  const out = [];
  const nearEdge = (p, ring, tol) => edgesOf(ring).some(([a, b]) => len(sub(closestOnSeg(p, a, b).p, p)) < tol);
  all.forEach((ring, k) => {
    for (const [a, b] of edgesOf(ring)) {
      const l = len(sub(b, a));
      if (l < 0.05) continue;
      // Every edge, however short, and every sample INCLUDING the far vertex: a
      // run that stopped one sample short left a slit of daylight at each corner.
      const steps = Math.max(1, Math.ceil(l / PERIMETER_STEP));
      let run = null;
      const flush = () => { if (run && len(sub(run[1], run[0])) >= 0.1) out.push([...run[0], ...run[1]].map((v) => round(v))); run = null; };
      // Dropped where another shape covers it. On a SHARED line the earlier
      // ring keeps the wall and the later one yields it: contains() is
      // undefined on a boundary, so testing it alone dropped both.
      const keepAt = (p) => !all.some((o, m) => m !== k && (m < k ? nearEdge(p, o, 0.1) || contains(o, p) : contains(o, p) && !nearEdge(p, o, 0.1)))
        && !entrances.some((e) => { const d = e.door || e; return Math.hypot(d.x - p[0], d.z - p[1]) < ENTRANCE_GAP; });
      // Where keep flips between two samples, the wall must end (or start) at the
      // crossing itself, not at the last sample: a run stopping half a step short
      // of the ring it meets left a slit of daylight at every connector mouth.
      const crossing = (inP, outP) => {
        let lo = inP; let hi = outP;
        for (let i = 0; i < 6; i++) { const mid = lerp(lo, hi, 0.5); if (keepAt(mid)) lo = mid; else hi = mid; }
        return lo;
      };
      let prev = null; let prevKeep = false;
      for (let s = 0; s <= steps; s++) {
        const p = lerp(a, b, Math.min(1, s / steps));
        const keep = keepAt(p);
        if (keep && !run) run = [prev && !prevKeep ? crossing(p, prev) : p, p];
        if (keep) run[1] = p;
        if (!keep && run) { run[1] = crossing(prev, p); flush(); }
        prev = p; prevKeep = keep;
      }
      flush();
    }
  });
  return weldEnds(out);
}

/**
 * Outer walls that end near another end ON it. Where two shapes meet, the rule above yields a
 * wall once it is within 10 cm of the other shape: it stopped 10 to 15 cm short of the wall it
 * joins, or ran 10 cm past the corner. Each loose end is moved along its own line, by
 * PERIMETER_MEET at most, to where it crosses the other wall (or, failing that, the other
 * wall's line that much past its end, so two walls that both stop short meet at their
 * corner). Two outlines that leave a shared corner a few degrees apart cross nowhere near:
 * there the later wall begins beside the earlier one, and a short piece closes the two.
 */
function weldEnds(walls) {
  const ends = (w) => [[w[0], w[1]], [w[2], w[3]]];
  const welded = walls.map((w) => w.slice());
  const caps = [];
  walls.forEach((w, k) => {
    const [a, b] = ends(w);
    const l = len(sub(b, a));
    ends(w).forEach((e, which) => {
      const out = which ? [(b[0] - a[0]) / l, (b[1] - a[1]) / l] : [(a[0] - b[0]) / l, (a[1] - b[1]) / l];
      let near = { dist: Infinity, p: null };
      let best = null; // { t: how far to move, past: how far beyond the other wall's own ends the meeting point is }
      walls.forEach((o, m) => {
        if (m === k) return;
        const [p, q] = ends(o);
        const c = closestOnSeg(e, p, q).p;
        if (len(sub(c, e)) < near.dist) near = { dist: len(sub(c, e)), p: c };
        const lo = len(sub(q, p));
        const u = [(q[0] - p[0]) / lo, (q[1] - p[1]) / lo];
        const t = rayHit(e, out, sub(p, [u[0] * PERIMETER_MEET, u[1] * PERIMETER_MEET]), [q[0] + u[0] * PERIMETER_MEET, q[1] + u[1] * PERIMETER_MEET]);
        if (t === null || Math.abs(t) > PERIMETER_MEET || t <= 0.1 - l) return;
        const x = [e[0] + out[0] * t, e[1] + out[1] * t];
        const past = len(sub(closestOnSeg(x, p, q).p, x)) > 0.02 ? 1 : 0;
        if (!best || past < best.past || (past === best.past && Math.abs(t) < Math.abs(best.t))) best = { t, past };
      });
      if (near.dist < 0.005) return; // it meets one already
      if (best) {
        welded[k][which * 2] = round(e[0] + out[0] * best.t);
        welded[k][which * 2 + 1] = round(e[1] + out[1] * best.t);
      } else if (near.dist <= PERIMETER_MEET) {
        caps.push([...e, ...near.p].map((v) => round(v)));
      }
    });
  });
  return [...welded, ...caps];
}

/**
 * The partitions as they are drawn. The grid's walls are whole cell edges, and the outline is
 * not on the grid: a wall between two cells on the floor can run on through the outer wall
 * (it stood up to 1.5 m outside the building), and a wall that ends at a cell whose centre is
 * off the floor stops short of the outer wall, leaving a gap into the room behind it. So each
 * run of wall is cut to the floor's shapes, and a loose end beside a cell that is off the
 * floor is carried on along its own line to the outer wall it was heading for.
 * @returns {{partitions: number[][], stubs: number[][]}} [x1, z1, x2, z2] each; `stubs` are the
 *   carried-on pieces alone: no cell edge stands for them, so the walker and the routes are
 *   given them as walls of their own.
 */
function partitionWalls({ frame, cells, walls }, shapes, perimeter, nearNode) {
  const onFloor = (p) => shapes.some((r) => contains(r, p));
  const outline = shapes.flatMap(edgesOf);
  const inside = (i, j) => core.inGrid(frame, i, j) && cells[j * frame.cols + i] !== core.OUTSIDE;
  // Runs of wall along the grid's lines, and whether each end is loose: not both cells
  // beside the next edge along the line are on the floor.
  const runs = [];
  for (let i = 0; i < frame.cols; i++) {
    let start = -1;
    for (let j = 0; j <= frame.rows; j++) {
      const on = j < frame.rows && (walls[j * frame.cols + i] & core.WALL_U) !== 0;
      if (on && start < 0) start = j;
      if (!on && start >= 0) {
        runs.push({ a: core.toWorld(frame, i + 1, start), b: core.toWorld(frame, i + 1, j),
          looseA: !(inside(i, start - 1) && inside(i + 1, start - 1)), looseB: !(inside(i, j) && inside(i + 1, j)) });
        start = -1;
      }
    }
  }
  for (let j = 0; j < frame.rows; j++) {
    let start = -1;
    for (let i = 0; i <= frame.cols; i++) {
      const on = i < frame.cols && (walls[j * frame.cols + i] & core.WALL_V) !== 0;
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        runs.push({ a: core.toWorld(frame, start, j + 1), b: core.toWorld(frame, i, j + 1),
          looseA: !(inside(start - 1, j) && inside(start - 1, j + 1)), looseB: !(inside(i, j) && inside(i, j + 1)) });
        start = -1;
      }
    }
  }
  const met = (p, own) => runs.some((r) => r !== own && len(sub(closestOnSeg(p, r.a, r.b).p, p)) < 0.02)
    || perimeter.some(([x1, z1, x2, z2]) => len(sub(closestOnSeg(p, [x1, z1], [x2, z2]).p, p)) < 0.02);
  // From a loose end, along the wall's own line: the outer wall it reaches first, if the way
  // there is floor and passes no room, lift, stair or door point.
  const reach = (p, d, own) => {
    if (met(p, own)) return 0;
    let best = null;
    for (const [x1, z1, x2, z2] of perimeter) {
      const t = rayHit(p, d, [x1, z1], [x2, z2]);
      if (t !== null && t > 0 && t <= PARTITION_REACH && (best === null || t < best)) best = t;
    }
    if (best === null) return 0;
    const end = [p[0] + d[0] * best, p[1] + d[1] * best];
    if (!onFloor(lerp(p, end, 0.5)) || nearNode(p, end)) return 0;
    return best;
  };
  const toOuter = (p) => perimeter.reduce((best, [x1, z1, x2, z2]) => {
    const c = closestOnSeg(p, [x1, z1], [x2, z2]).p;
    const dist = len(sub(c, p));
    return dist < best.dist ? { dist, p: c } : best;
  }, { dist: Infinity, p: null });
  const partitions = [];
  const stubs = [];
  const seg = (p, q) => [...p, ...q].map((v) => round(v));
  // A loose end that reaches no outer wall along its own line (it runs beside one, or ends
  // at a pocket of the outline) but has one within a gap no walker fits through: closed
  // straight across to it.
  const closeAcross = (p, own) => {
    if (met(p, own)) return;
    const near = toOuter(p);
    if (near.dist < 0.02 || near.dist >= PARTITION_GAP || !onFloor(lerp(p, near.p, 0.5)) || nearNode(p, near.p)) return;
    partitions.push(seg(p, near.p));
    stubs.push(seg(p, near.p));
  };
  for (const run of runs) {
    const L = len(sub(run.b, run.a));
    const d = [(run.b[0] - run.a[0]) / L, (run.b[1] - run.a[1]) / L];
    const at = (t) => [run.a[0] + d[0] * t, run.a[1] + d[1] * t];
    const ts = [0, L];
    for (const [p, q] of outline) { const t = rayHit(run.a, d, p, q); if (t !== null && t > 1e-6 && t < L - 1e-6) ts.push(t); }
    ts.sort((x, y) => x - y);
    const kept = []; // stretches of the run that are on the floor
    for (let k = 0; k + 1 < ts.length; k++) {
      if (ts[k + 1] - ts[k] < 1e-6 || !onFloor(at((ts[k] + ts[k + 1]) / 2))) continue;
      if (kept.length && Math.abs(kept[kept.length - 1][1] - ts[k]) < 1e-6) kept[kept.length - 1][1] = ts[k + 1];
      else kept.push([ts[k], ts[k + 1]]);
    }
    for (const [t0, t1] of kept) {
      const before = t0 === 0 && run.looseA ? reach(run.a, [-d[0], -d[1]], run) : 0;
      const after = t1 === L && run.looseB ? reach(run.b, d, run) : 0;
      if (t1 + after - (t0 - before) < PARTITION_MIN) continue;
      // a piece that lies within the outer wall's own thickness from end to end draws nothing
      if ([t0, (t0 + t1) / 2, t1].every((t) => toOuter(at(t)).dist < core.WALL_T / 2)) continue;
      partitions.push(seg(at(t0 - before), at(t1 + after)));
      if (before > 0) stubs.push(seg(at(-before), run.a));
      if (after > 0) stubs.push(seg(run.b, at(L + after)));
      if (t0 === 0 && run.looseA && !before) closeAcross(run.a, run);
      if (t1 === L && run.looseB && !after) closeAcross(run.b, run);
    }
  }
  return { partitions, stubs };
}

/**
 * Plan a floor's interior.
 * @param {object} floor  { id, rings, links, nodes, stairs, entrances: [{x, z}] (points just inside the doors) }
 * @returns {object} interior: { frame, cells, walls, perimeter, partitions, stubs, rooms, doors, corridorCells }
 */
function planFloor(floor) {
  const rings = [...floor.rings, ...floor.links.map((l) => l.ring)];
  const frame = core.makeFrame(rings);
  const n = frame.cols * frame.rows;
  const cells = new Int16Array(n).fill(core.OUTSIDE);
  const zone = new Int16Array(n).fill(-1); // ring index, or -(link index + 1)
  for (let j = 0; j < frame.rows; j++) {
    for (let i = 0; i < frame.cols; i++) {
      const id = j * frame.cols + i;
      const [x, z] = core.cellCenter(frame, i, j);
      const li = floor.links.findIndex((l) => contains(l.ring, [x, z]));
      if (li >= 0) { zone[id] = -(li + 1); cells[id] = core.CORRIDOR; continue; }
      const ri = floor.rings.findIndex((r) => contains(r, [x, z]));
      if (ri >= 0) { zone[id] = ri; cells[id] = core.OPEN; }
    }
  }
  const isLink = (id) => zone[id] < 0 && cells[id] !== core.OUTSIDE;
  // The outline is not on the grid: the towers stand at their own angles, so a corner of it
  // can lie between two cells whose centres are both on the floor. A cell is `open` when a
  // walker can stand at its centre, STEP_CLEAR from the outline; a step is cut when the
  // straight line between two centres leaves the floor or comes that near the outline.
  // Corridors, rooms' doors and the browser's routes all keep to steps that are not cut.
  const perimeter = perimeterWalls(floor.rings, floor.links, floor.entrances || []);
  const probe = { frame, cells, walls: new Uint8Array(n), perimeter };
  const open = new Uint8Array(n);
  const cutU = new Uint8Array(n); // the step to the +u neighbour
  const cutV = new Uint8Array(n); // the step to the +v neighbour
  const centre = (id) => core.cellCenter(frame, id % frame.cols, Math.floor(id / frame.cols));
  for (let id = 0; id < n; id++) {
    if (cells[id] === core.OUTSIDE) continue;
    const [x, z] = centre(id);
    open[id] = core.lineClear(probe, rings, x, z, x, z) ? 1 : 0;
  }
  const cut = (a, b) => !(open[a] && open[b] && core.lineClear(probe, rings, ...centre(a), ...centre(b)));
  for (let j = 0; j < frame.rows; j++) {
    for (let i = 0; i < frame.cols; i++) {
      const id = j * frame.cols + i;
      if (cells[id] === core.OUTSIDE) continue;
      if (i + 1 < frame.cols && cells[id + 1] !== core.OUTSIDE && cut(id, id + 1)) cutU[id] = 1;
      if (j + 1 < frame.rows && cells[id + frame.cols] !== core.OUTSIDE && cut(id, id + frame.cols)) cutV[id] = 1;
    }
  }
  const stepOpen = (a, b) => {
    if (b === a + 1) return !cutU[a];
    if (b === a - 1) return !cutU[b];
    if (b === a + frame.cols) return !cutV[a];
    if (b === a - frame.cols) return !cutV[b];
    return true; // a diagonal (room assignment only): its two straight steps are asked separately
  };
  const canStep = (a, b) => cells[b] !== core.OUTSIDE && cells[b] !== core.SOLID && (zone[a] === zone[b] || isLink(a) || isLink(b)) && stepOpen(a, b);
  const grid = { frame, zone, canStep };
  // A node's cell: the nearest cell a walker can stand in the middle of (its own, or one
  // within two cells) — for a node hugging the wall, never a cell the outline pinches off.
  const cellAt = (p) => {
    const c0 = core.cellOf(frame, p.x, p.z);
    const own = core.inGrid(frame, c0.i, c0.j) ? c0.j * frame.cols + c0.i : -1;
    if (own >= 0 && open[own] && cells[own] !== core.SOLID) return own;
    let best = null;
    for (let dj = -2; dj <= 2; dj++) {
      for (let di = -2; di <= 2; di++) {
        const i = c0.i + di;
        const j = c0.j + dj;
        if (!core.inGrid(frame, i, j)) continue;
        const id = j * frame.cols + i;
        if (!open[id] || cells[id] === core.SOLID) continue;
        const [x, z] = core.cellCenter(frame, i, j);
        const d = Math.hypot(x - p.x, z - p.z);
        if (!best || d < best.d) best = { id, d };
      }
    }
    if (best) return best.id;
    const c = core.insideCellNear({ frame, cells }, p.x, p.z);
    return c ? c.j * frame.cols + c.i : -1;
  };

  // Hubs, nearest first from the main elevator, each joined to what is reached so far.
  const elevators = floor.nodes.filter((nd) => nd.kind === "elevator");
  const main = elevators.find((nd) => nd.id === `T_${floor.id}_elev_main`) || elevators[0] || floor.nodes[0];
  const dMain = (p) => Math.hypot(p.x - main.x, p.z - main.z);
  const hubs = [
    ...elevators,
    ...(floor.stairs ? [floor.stairs] : []),
    ...(floor.entrances || []),
    ...floor.links.map((l) => { const [x, z] = centroid(l.ring); return { x, z, link: l }; }),
  ].sort((a, b) => dMain(a) - dMain(b));
  const reached = new Uint8Array(n);
  // Shafts and stairwells are solid cells; a corridor reaches a NEIGHBOUR of
  // one, never runs through it. (They used to sit in the middle of the hallway.)
  const coreCells = [...elevators, ...(floor.stairs ? [floor.stairs] : [])].map(cellAt).filter((c) => c >= 0);
  for (const c of coreCells) cells[c] = core.SOLID;
  const sides = (c) => { const i = c % frame.cols; const j = (c - i) / frame.cols; return [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]].filter(([a, b]) => core.inGrid(frame, a, b)).map(([a, b]) => b * frame.cols + a).filter((id) => cells[id] !== core.OUTSIDE && cells[id] !== core.SOLID); };
  // A room whose spot from the printed plan lands in a lift or stair core, or in the outline's
  // wall, is moved to the middle of its own cell beside it: a walker has to be able to stand
  // on the spot the route ends at. (The plan is oblique and not to scale; the spots are
  // approximate by construction. Each move is reported.)
  const moved = [];
  const rooms = floor.nodes.filter((nd) => nd.kind === "room").map((r) => {
    if (core.lineClear(probe, rings, r.x, r.z, r.x, r.z, { margin: NODE_CLEARANCE })) return r;
    const c = cellAt(r);
    if (c < 0) return r;
    const [x, z] = centre(c);
    moved.push({ id: r.id, x: round(x), z: round(z), from: { x: r.x, z: r.z } });
    return { ...r, x: round(x), z: round(z) };
  });
  const roomCells = rooms.map(cellAt);
  const nodeCost = (id) => (roomCells.includes(id) ? NODE_CELL_COST : 1);
  const claim = (path, skipLast) => {
    for (const id of skipLast ? path.slice(0, -1) : path) { cells[id] = core.CORRIDOR; reached[id] = 1; }
  };
  const seedCore = cellAt(main);
  const seed = seedCore >= 0 && cells[seedCore] === core.SOLID ? (sides(seedCore)[0] ?? -1) : seedCore;
  if (seed >= 0) { cells[seed] = core.CORRIDOR; reached[seed] = 1; }
  const unreachable = [];
  for (const h of hubs) {
    const c0 = cellAt(h);
    if (c0 < 0) { unreachable.push(h.id || "hub"); continue; }
    // A solid hub (shaft, stairwell) is reached at whichever side is nearest the corridor so far.
    const c = cells[c0] === core.SOLID ? (sides(c0).find((s) => reached[s]) ?? sides(c0)[0] ?? -1) : c0;
    if (c < 0) { unreachable.push(h.id || "hub"); continue; }
    if (!reached[c]) {
      const path = corridorPath(grid, c, (id) => reached[id] === 1, nodeCost);
      if (!path) { unreachable.push(h.id || (h.link ? "link" : "stairs")); continue; }
      claim(path, false);
    }
    // The rest of the connector is reached with it: every cell of the band that can be
    // stepped to from here. (A corner cell the band's own edge cuts off is not: a corridor
    // joined to it would lead nowhere.)
    if (h.link) {
      const z = -(floor.links.indexOf(h.link) + 1);
      const stack = [c];
      while (stack.length) {
        const id = stack.pop();
        const i = id % frame.cols;
        const j = (id - i) / frame.cols;
        for (const [di, dj] of DIRS) {
          if (!core.inGrid(frame, i + di, j + dj)) continue;
          const nid = (j + dj) * frame.cols + i + di;
          if (zone[nid] !== z || reached[nid] || !canStep(id, nid)) continue;
          reached[nid] = 1;
          stack.push(nid);
        }
      }
    }
  }
  // A spur to each room's doorstep; the node's own cell stays room.
  rooms.map((r, k) => ({ r, k })).sort((a, b) => dMain(a.r) - dMain(b.r)).forEach(({ r, k }) => {
    const c = roomCells[k];
    if (c < 0) { unreachable.push(r.id); return; }
    if (reached[c]) return;
    const path = corridorPath(grid, c, (id) => reached[id] === 1, nodeCost);
    if (!path) { unreachable.push(r.id); return; }
    claim(path, false);
    cells[c] = core.OPEN; // the doorstep is corridor; the node itself is the room
  });

  // A lobby at each door: everything within LOBBY_R is open floor, never a
  // room, so no partition can box the entrance in (it happened: a 2 m slot).
  for (const e of floor.entrances || []) {
    for (let id = 0; id < n; id++) {
      if (cells[id] === core.OUTSIDE || cells[id] === core.SOLID) continue;
      // A room whose node falls in the lobby (an information desk) is open-plan: labelled, not walled.
      const [x, z] = core.cellCenter(frame, id % frame.cols, Math.floor(id / frame.cols));
      if (Math.hypot(x - e.x, z - e.z) < LOBBY_R) { cells[id] = core.CORRIDOR; reached[id] = 1; }
    }
  }

  assignRooms(grid, cells, roomCells);

  // Doors: for each connected piece of each room, the piece's boundary with
  // the corridor (or open floor) nearest the room's node.
  const doorKeys = new Set();
  const doors = [];
  rooms.forEach((r, k) => {
    for (const piece of pieces(frame, cells, core.ROOM0 + k)) {
      let best = null;
      for (const id of piece) {
        const i = id % frame.cols;
        const j = (id - i) / frame.cols;
        for (const [di, dj] of DIRS) {
          const ni = i + di;
          const nj = j + dj;
          if (!core.inGrid(frame, ni, nj)) continue;
          const nid = nj * frame.cols + ni;
          if (cells[nid] !== core.CORRIDOR && cells[nid] !== core.OPEN) continue;
          if (zone[nid] !== zone[id] && !isLink(nid)) continue;
          if (!stepOpen(id, nid)) continue; // a door must be a step a walker can take
          const [cx, cz] = core.cellCenter(frame, i, j);
          const d = Math.hypot(cx - r.x, cz - r.z) + (cells[nid] === core.OPEN ? 1 : 0);
          if (!best || d < best.d) best = { d, i, j, di, dj };
        }
      }
      if (!best) continue;
      const { i, j, di, dj } = best;
      doorKeys.add(di === 1 ? `${i},${j},u` : di === -1 ? `${i - 1},${j},u` : dj === 1 ? `${i},${j},v` : `${i},${j - 1},v`);
      const [ax, az] = di ? core.toWorld(frame, i + (di === 1 ? 1 : 0), j + 0.5) : core.toWorld(frame, i + 0.5, j + (dj === 1 ? 1 : 0));
      doors.push({ room: r.id, x: round(ax), z: round(az) });
    }
  });

  // Walls on cell edges. A node that happens to sit on a cell edge must not end
  // up inside a wall: any edge within clearance of a node stays open.
  const walls = new Uint8Array(n);
  const points = [...floor.nodes.filter((nd) => nd.kind !== "room"), ...rooms, ...(floor.stairs ? [floor.stairs] : []), ...(floor.entrances || [])];
  const nearNode = (p1, p2) => points.some((p) => len(sub(closestOnSeg([p.x, p.z], p1, p2).p, [p.x, p.z])) < NODE_CLEARANCE);
  const solid = (a, b) => {
    if (cells[a] === core.OUTSIDE || cells[b] === core.OUTSIDE) return false;
    if (zone[a] !== zone[b] && !isLink(a) && !isLink(b)) return true; // two rings meeting outside a connector: the perimeter
    if (cells[a] === cells[b]) return false;
    if (cells[a] === core.SOLID || cells[b] === core.SOLID) return cells[a] >= core.ROOM0 || cells[b] >= core.ROOM0; // a core shows its box, not a wall, except toward a room
    if (cells[a] <= core.OPEN && cells[b] <= core.OPEN) return false; // corridor and open space flow together
    return true;
  };
  for (let j = 0; j < frame.rows; j++) {
    for (let i = 0; i < frame.cols; i++) {
      const id = j * frame.cols + i;
      if (i + 1 < frame.cols && solid(id, id + 1) && !doorKeys.has(`${i},${j},u`)
          && !nearNode(core.toWorld(frame, i + 1, j), core.toWorld(frame, i + 1, j + 1))) walls[id] |= core.WALL_U;
      if (j + 1 < frame.rows && solid(id, id + frame.cols) && !doorKeys.has(`${i},${j},v`)
          && !nearNode(core.toWorld(frame, i, j + 1), core.toWorld(frame, i + 1, j + 1))) walls[id] |= core.WALL_V;
      if (cutU[id]) walls[id] |= core.BLOCK_U;
      if (cutV[id]) walls[id] |= core.BLOCK_V;
    }
  }

  const drawn = partitionWalls({ frame, cells, walls }, rings, perimeter, nearNode);

  return {
    frame,
    cells: Array.from(cells),
    walls: Array.from(walls),
    perimeter,
    partitions: drawn.partitions,
    stubs: drawn.stubs,
    rooms: rooms.map((r) => r.id),
    moved,
    doors,
    corridorCells: cells.reduce((s, c) => s + (c === core.CORRIDOR ? 1 : 0), 0),
    cores: coreCells.map((c) => { const i = c % frame.cols; const j = (c - i) / frame.cols; const [x, z] = core.cellCenter(frame, i, j); return { x: round(x), z: round(z) }; }),
    unreachable,
    provenance: "corridors and partitions inferred from room positions on a building-aligned grid — not surveyed",
  };
}

const round = (v, dp = 2) => Math.round(v * 10 ** dp) / 10 ** dp;

module.exports = { linkRings, planFloor, facingEdges, LINK_WIDTH, LINK_OVERLAP, LOBBY_R };
