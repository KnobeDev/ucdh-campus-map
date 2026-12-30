// Pedestrian routing over the OSM path network. Pure data, no three.js, so it
// runs in node for tests exactly as it runs in the browser.
//
// Graph nodes are path vertices keyed by rounded coordinates: OSM ways share
// their junction nodes, so two ways that meet produce the same key and join.
// Any point (the walker, a building) is snapped onto the nearest segment and
// attached as a temporary node for the query.
//
// Construction zones are cut exactly as the 2D router cuts them: a zone is
// in force from its startDate to its endDate, both included (campus-edits.js
// closureState: one rule for both maps), and any edge that touches a zone in
// force is removed.
import { campusToday } from "./caution-core.js?v=3";
import { drumRing } from "./design-core.js?v=4";
import { lineLength, pointAlong } from "./polyline-core.js?v=1";

// Walking cost per metre by surface. Footways are the heroes; a street with no
// sidewalk is a last resort, never a wall. Steps are excluded outright in
// step-free mode, the only kind that is.
const PENALTY = { foot: 1.0, steps: 1.0, cycle: 1.15, service: 1.35, street: 1.9 };
const GRID = 40; // metres, segment index cell

// Straight runs with clean turns, not zigzags (straightenLine and the turn cost in route):
/** How far inside a building's outline a line may run before it counts as going through it:
 *  OSM draws a walk along a wall to within a metre of the wall, either side. */
export const OBSTACLE_GRACE = 1;
/** ... and how far a stretch pulled straight may: the walker is stopped at the outline itself,
 *  so a new line keeps to what a shoulder brushes, however near the wall the mapped walk ran. */
export const STRAIGHT_GRACE = 0.3;
const ROUND_DEPTH = 3; // a walkway that clips a building by no more than this is walked round the wall
const ROUND_OUT = 0.4; // ... this far out from it
const CORNER_CUT = 0.1; // ... and round its corner, where the way round would cut one by more than this
const OWN_DEPTH = 0.5; // metres inside a building's outline a route's end must be to be "in" it
/** How far to the side of the mapped walkway the drawn line may run: half a wide footway. */
export const SIDE_TOLERANCE = 1.5;
const TURN_FREE_COS = Math.cos((30 * Math.PI) / 180); // a bend of up to 30 degrees costs nothing
// Metres of footway a right-angle turn is worth, dearest first: the first that keeps the route
// within MAX_EXTRA is used, so a route gives up as many turns as its length allows.
const TURN_COSTS = [32, 16, 8, 4];
const MAX_EXTRA = 1.02; // the calmer route is taken only if it is at most 2% longer (and 2% dearer)
const PROBE = 0.5; // metres between probes of a line against buildings and fenced sites
const JOIN_WITHIN = 6; // metres off the walkway within which the line joins it at a slant
const JOIN_AHEAD = 2.5; // ... this many times as far ahead as the walker is to the side
const JOIN_MAX = 12; // ... and never further ahead than this
const STAND_OUT = 0.6; // metres outside a fence or a wall the ground that stands in for a goal inside it is (nearestStandPoint)
const STAND_EVERY = 0.5; // ... looked for this often along the fence or wall
const STAND_MARGIN = 0.5; // ... when no ground is this much nearer the goal than the arrival distance
const STAND_TRIES = 40; // ... the nearest of this many that a walkway reaches
const SWITCH_WITHIN = 2.5; // metres further off than the nearest walkway another may be and still be joined (betterStart)
const SWITCH_SAVES = 10; // ... if the route from it is shorter by more than this
const SWITCH_TRIES = 3; // ... of this many at most

// Explicit 2 dp rounding so joining never depends on how upstream happened to
// round; OSM ways that share a junction node get the same key regardless.
const key = (x, z) => `${Math.round(x * 100)},${Math.round(z * 100)}`;

/**
 * A closure is in force from its first day to its last, on the campus's own calendar. No start
 * means already started; no end means until it is removed. One that has not started blocks
 * nothing. The same rule as campus-edits.js closureState (a test holds the two together).
 */
export function isZoneActive(zone, today = campusToday()) {
  return (!zone.endDate || zone.endDate >= today) && (!zone.startDate || zone.startDate <= today);
}

/** A closure that has not started yet: listed with the day it starts, and it blocks nothing. */
export function isZoneUpcoming(zone, today = campusToday()) {
  return !!zone.startDate && zone.startDate > today && (!zone.endDate || zone.endDate >= today);
}

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The shapes the walker cannot walk through, as rings: the same ones buildings.js makes solid
 * (a building with a height; a designed building's drawn parts and round towers; a building
 * another module draws; a neighbouring building with a height). Flat patches are not obstacles.
 */
export function obstacleRings(buildings = [], context = []) {
  const rings = [];
  const owners = []; // which building each ring is a part of: a route to a building owns all its parts
  const add = (ring, owner) => {
    if (!ring || ring.length < 3) return;
    rings.push(ring);
    owners.push(owner);
  };
  for (const b of buildings) {
    for (const f of b.footprints || []) {
      if (b.renderedBy) { add(f.ring, b.code); continue; }
      if (f.design && f.design.parts && f.design.parts.length) {
        const seen = new Set();
        for (const part of f.design.parts) {
          const k = JSON.stringify(part.ring);
          if (seen.has(k)) continue;
          seen.add(k);
          add(part.ring, b.code);
        }
        for (const feature of f.design.features || []) if (feature.kind === "drum") add(drumRing(feature), b.code);
        continue;
      }
      if (f.height > 0) add(f.ring, b.code);
    }
  }
  for (const c of context) if (c.height > 0) add(c.ring, `osm:${c.osmId}`);
  rings.owners = owners;
  return rings;
}

/** How deep inside a ring a point is: metres to the nearest edge, 0 when it is outside. */
export function depthInRing(ring, x, z) {
  if (!pointInRing(x, z, ring)) return 0;
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j];
    const dx = ring[i][0] - ax;
    const dz = ring[i][1] - az;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
  }
  return best;
}

/** Rings in a grid of GRID-metre cells, so a probe looks only at the buildings near it. */
function indexObstacles(rings) {
  const cells = new Map();
  rings.forEach((ring, i) => {
    let minx = Infinity; let minz = Infinity; let maxx = -Infinity; let maxz = -Infinity;
    for (const [x, z] of ring) { minx = Math.min(minx, x); minz = Math.min(minz, z); maxx = Math.max(maxx, x); maxz = Math.max(maxz, z); }
    for (let cx = Math.floor(minx / GRID); cx <= Math.floor(maxx / GRID); cx++) {
      for (let cz = Math.floor(minz / GRID); cz <= Math.floor(maxz / GRID); cz++) {
        const k = `${cx},${cz}`;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(i);
      }
    }
  });
  return { rings, cells, owners: rings.owners || null };
}

/**
 * A route's own buildings at one of its ends: the rings the point is inside of and, when the
 * end names a building (`code`, as a building destination does: its label point can sit just
 * outside its own outline), that building's.
 */
function ringsHolding(obstacles, x, z, code = null) {
  const own = new Set();
  if (!obstacles) return own;
  for (const i of obstacles.cells.get(`${Math.floor(x / GRID)},${Math.floor(z / GRID)}`) || []) {
    if (depthInRing(obstacles.rings[i], x, z) > OWN_DEPTH) own.add(i); // in it, not at its wall
  }
  if (code && obstacles.owners) obstacles.owners.forEach((name, i) => { if (name === code) own.add(i); });
  // Every part of the same building: a tower and the block beside it are one place to be going.
  if (own.size && obstacles.owners) {
    const names = new Set([...own].map((i) => obstacles.owners[i]));
    obstacles.owners.forEach((name, i) => { if (names.has(name)) own.add(i); });
  }
  return own;
}

/** Is the straight line a-b clear of buildings (but for `own`) and of active fenced sites? */
function lineIsClear(graph, ax, az, bx, bz, own = null, grace = OBSTACLE_GRACE) {
  const { obstacles, zones } = graph;
  if (!obstacles && !(zones && zones.length)) return true;
  // a closure is tested exactly, never by sampling: it may be narrower than any step
  if (zones) for (const zn of zones) if (segmentEntersRing(ax, az, bx, bz, zn.ring)) return false;
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / PROBE));
  for (let q = 0; q <= n; q++) {
    const x = ax + ((bx - ax) * q) / n;
    const z = az + ((bz - az) * q) / n;
    if (!obstacles) continue;
    for (const i of obstacles.cells.get(`${Math.floor(x / GRID)},${Math.floor(z / GRID)}`) || []) {
      if (own && own.has(i)) continue;
      if (depthInRing(obstacles.rings[i], x, z) > grace) return false;
    }
  }
  return true;
}

/** The rings (by number) a line runs through: deeper inside than OBSTACLE_GRACE somewhere. */
function ringsThrough(obstacles, ax, az, bx, bz) {
  const hit = new Set();
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / PROBE));
  for (let q = 0; q <= n; q++) {
    const x = ax + ((bx - ax) * q) / n;
    const z = az + ((bz - az) * q) / n;
    for (const i of obstacles.cells.get(`${Math.floor(x / GRID)},${Math.floor(z / GRID)}`) || []) {
      if (!hit.has(i) && depthInRing(obstacles.rings[i], x, z) > OBSTACLE_GRACE) hit.add(i);
    }
  }
  return [...hit];
}

/** The point of a ring's outline nearest to (x, z). */
function nearestOnRing(ring, x, z) {
  let best = null;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j];
    const dx = ring[i][0] - ax;
    const dz = ring[i][1] - az;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    const px = ax + dx * t;
    const pz = az + dz * t;
    const d = Math.hypot(px - x, pz - z);
    if (!best || d < best.d) best = { x: px, z: pz, d };
  }
  return best;
}

/**
 * Where the straight line a-b cuts through a corner of the ring: that corner, ROUND_OUT outside
 * it. null when the line stays out of the ring (to within CORNER_CUT).
 */
function cornerBetween(ring, a, b) {
  const n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.1));
  let deepest = null;
  for (let q = 1; q < n; q++) {
    const x = a[0] + ((b[0] - a[0]) * q) / n;
    const z = a[1] + ((b[1] - a[1]) * q) / n;
    const deep = depthInRing(ring, x, z);
    if (deep > CORNER_CUT && (!deepest || deep > deepest.deep)) deepest = { x, z, deep };
  }
  if (!deepest) return null;
  let corner = null;
  for (const [vx, vz] of ring) {
    const d = Math.hypot(vx - deepest.x, vz - deepest.z);
    if (!corner || d < corner.d) corner = { x: vx, z: vz, d };
  }
  if (corner.d < 1e-6) return null;
  return [corner.x + ((corner.x - deepest.x) / corner.d) * ROUND_OUT, corner.z + ((corner.z - deepest.z) / corner.d) * ROUND_OUT];
}

/**
 * A walkway mapped a little way inside a building (a passage through its corner, a drive along
 * its wall): the same walk taken round the outside of the wall, as points from a to b. null when
 * it runs too deep for that, or the way round is not clear.
 */
function walkRound(graph, ringNo, ax, az, bx, bz) {
  const ring = graph.obstacles.rings[ringNo];
  if (depthInRing(ring, ax, az) > OBSTACLE_GRACE || depthInRing(ring, bx, bz) > OBSTACLE_GRACE) return null;
  const len = Math.hypot(bx - ax, bz - az);
  const n = Math.max(2, Math.ceil(len / PROBE));
  const pts = [[ax, az]];
  for (let q = 1; q < n; q++) {
    const x = ax + ((bx - ax) * q) / n;
    const z = az + ((bz - az) * q) / n;
    const deep = depthInRing(ring, x, z);
    if (deep > ROUND_DEPTH) return null;
    // Outside the wall the walk stays where it is mapped: left out, the next stretch would run
    // straight from the last point pushed out to the far end, through the building's corner.
    if (deep <= 1e-6) { pts.push([x, z]); continue; }
    const at = nearestOnRing(ring, x, z);
    pts.push([at.x + ((at.x - x) / deep) * ROUND_OUT, at.z + ((at.z - z) / deep) * ROUND_OUT]);
  }
  pts.push([bx, bz]);
  // Two points pushed out from different walls have the building's corner between them: the
  // walk goes round the corner, not through it.
  for (let k = pts.length - 1; k > 0; k--) {
    const corner = cornerBetween(ring, pts[k - 1], pts[k]);
    if (corner) pts.splice(k, 0, corner);
  }
  for (let k = 1; k < pts.length; k++) if (!lineIsClear(graph, pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1])) return null;
  return lineLength(pts) <= len * 2 + 6 ? pts : null;
}

/** Do the segments a-b and c-d cross or touch? */
function segmentsMeet(ax, az, bx, bz, cx, cz, dx, dz) {
  const side = (px, pz, qx, qz, rx, rz) => (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const within = (px, pz, qx, qz, rx, rz) => Math.min(px, qx) <= rx && rx <= Math.max(px, qx) && Math.min(pz, qz) <= rz && rz <= Math.max(pz, qz);
  const d1 = side(cx, cz, dx, dz, ax, az);
  const d2 = side(cx, cz, dx, dz, bx, bz);
  const d3 = side(ax, az, bx, bz, cx, cz);
  const d4 = side(ax, az, bx, bz, dx, dz);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (d1 === 0 && within(cx, cz, dx, dz, ax, az)) || (d2 === 0 && within(cx, cz, dx, dz, bx, bz))
    || (d3 === 0 && within(ax, az, bx, bz, cx, cz)) || (d4 === 0 && within(ax, az, bx, bz, dx, dz));
}

/**
 * Does the straight line a-b enter the ring anywhere? Exact: an end inside it, or the line
 * meeting one of its sides. Sampling points along the line is not enough for a closure: one
 * narrower than the sampling step (a trench, a fence line) would be walked straight through.
 */
export function segmentEntersRing(ax, az, bx, bz, ring) {
  if (pointInRing(ax, az, ring) || pointInRing(bx, bz, ring)) return true;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    if (segmentsMeet(ax, az, bx, bz, ring[j][0], ring[j][1], ring[i][0], ring[i][1])) return true;
  }
  return false;
}

/** Whether an edge enters any of the zones in force, however narrow the zone. */
function edgeTouchesZone(ax, az, bx, bz, zones) {
  return zones.some((zn) => segmentEntersRing(ax, az, bx, bz, zn.ring));
}

/**
 * @param {Array} paths        campus-data paths ({kind, name, pts})
 * @param {object} [opts]
 * @param {Array}  [opts.construction]  zones ({ring, endDate, name})
 * @param {string} [opts.today]         YYYY-MM-DD, for tests
 * @param {Array}  [opts.obstacles]     rings the walker cannot walk through (obstacleRings).
 *   A stretch of walkway mapped a little inside one is taken round its wall (walkRound); one
 *   mapped through it is kept only for a route that starts or ends in that building (`inside`
 *   on the edge: the rings it runs through). Routes are drawn clear of every other building.
 */
export function buildRouteGraph(paths, { construction = [], today, obstacles = null } = {}) {
  const zones = construction.filter((z) => isZoneActive(z, today));
  const solids = obstacles && obstacles.length ? indexObstacles(obstacles) : null;
  let throughBuildings = 0;
  let walkedRound = 0;

  const nodes = []; // [x, z]
  const ids = new Map(); // key -> id
  const adj = []; // id -> [{to, w, len, kind, name}]
  const segs = []; // {a, b, kind, name} for snapping
  let cut = 0;

  const nodeId = (x, z) => {
    const k = key(x, z);
    let id = ids.get(k);
    if (id === undefined) {
      id = nodes.length;
      ids.set(k, id);
      nodes.push([x, z]);
      adj.push([]);
    }
    return id;
  };

  for (const p of paths) {
    const pen = PENALTY[p.kind];
    if (pen === undefined) continue;
    for (let i = 0; i + 1 < p.pts.length; i++) {
      const [ax, az] = p.pts[i];
      const [bx, bz] = p.pts[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.01) continue;
      if (edgeTouchesZone(ax, az, bx, bz, zones)) {
        cut++;
        continue;
      }
      // A walk OSM maps through a building (a passage under it, a drive inside a car park): the
      // walker is stopped at the wall. Round the wall if that is a step or two; if not, the
      // stretch serves only a route to or from that building.
      const through = solids ? ringsThrough(solids, ax, az, bx, bz) : [];
      const round = through.length === 1 ? walkRound({ obstacles: solids, zones }, through[0], ax, az, bx, bz) : null;
      const inside = through.length && !round ? through : null;
      if (round) walkedRound++;
      else if (inside) throughBuildings++;
      const line = round || [[ax, az], [bx, bz]];
      for (let k = 1; k < line.length; k++) {
        const stretch = Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]);
        if (stretch < 0.01) continue;
        const a = nodeId(line[k - 1][0], line[k - 1][1]);
        const b = nodeId(line[k][0], line[k][1]);
        const e = { len: stretch, w: stretch * pen, kind: p.kind, name: p.name || null, inside };
        adj[a].push({ to: b, ...e });
        adj[b].push({ to: a, ...e });
        segs.push({ a, b, kind: p.kind, name: p.name || null, inside });
      }
    }
  }

  // Segment grid for snapping.
  const grid = new Map();
  segs.forEach((s, i) => {
    const [ax, az] = nodes[s.a];
    const [bx, bz] = nodes[s.b];
    for (let cx = Math.floor(Math.min(ax, bx) / GRID); cx <= Math.floor(Math.max(ax, bx) / GRID); cx++) {
      for (let cz = Math.floor(Math.min(az, bz) / GRID); cz <= Math.floor(Math.max(az, bz) / GRID); cz++) {
        const k = `${cx},${cz}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
      }
    }
  });

  // The one connected piece most of the network is: where a route is joined when the walkway
  // nearest its end turns out to be a stray piece that leads nowhere.
  const piece = new Int32Array(nodes.length).fill(-1);
  let mainPiece = -1;
  let mainSize = 0;
  for (let n0 = 0, count = 0; n0 < nodes.length; n0++) {
    if (piece[n0] >= 0) continue;
    let size = 0;
    const stack = [n0];
    piece[n0] = count;
    while (stack.length) {
      const id = stack.pop();
      size++;
      for (const e of adj[id]) if (piece[e.to] < 0) { piece[e.to] = count; stack.push(e.to); }
    }
    if (size > mainSize) { mainSize = size; mainPiece = count; }
    count++;
  }
  for (const sg of segs) sg.main = piece[sg.a] === mainPiece;

  return { nodes, adj, segs, grid, zonesCut: cut, activeZones: zones.length, zones, obstacles: solids, throughBuildings, walkedRound };
}

/**
 * Nearest point on the network to (x, z). When the graph knows the buildings, the nearest one
 * that can be reached in a straight line without crossing ANOTHER building (the point's own
 * building does not count): the walkway behind the neighbour's wall is not the way out.
 */
export function snapToGraph(graph, x, z, opts = {}) {
  if (!graph.obstacles) return nearestOnGraph(graph, x, z, opts);
  // A walkway inside a building is joined only from inside that building; with `outside`, never.
  const own = ringsHolding(graph.obstacles, x, z, opts.code);
  const open = opts.outside ? new Set() : own;
  const near = nearestOnGraph(graph, x, z, { ...opts, open });
  if (!near) return near;
  // ... and not across a fenced site either.
  const clear = (s) => lineIsClear(graph, x, z, s.x, s.z, own);
  if (clear(near)) return near;
  const reach = Math.min(opts.maxRadius ?? 400, near.dist * 3 + GRID);
  const all = nearestOnGraph(graph, x, z, { ...opts, open, maxRadius: reach, every: true });
  // `strict`: only a walkway that can be reached that way will do (null when there is none).
  return all.sort((a, b) => a.dist - b.dist).find(clear) || (opts.strict ? null : near);
}

/**
 * A goal no walker can get to: a point inside a fenced site, or so deep inside a building the
 * goal does not name (a point of interest drawn inside a car park) that no ground a walker can
 * stand on is within the arrival distance. The nearest such ground then stands in for it.
 * @param {{x: number, z: number, code?: string}} goal  code: the building the goal IS, never in its way
 * @param {number} radius  how near the goal counts as arrived (m)
 * @returns {{x: number, z: number, short: number, inside: "zone" | "building", name: string | null, owner: string | null} | null}
 *   short: metres from that ground to the goal. name: the fenced site's. owner: the building's
 *   code (obstacleRings). null when the goal can be reached as it is.
 */
export function nearestStandPoint(graph, goal, radius) {
  const { obstacles, zones = [] } = graph;
  const solidsAt = (x, z) => (obstacles ? obstacles.cells.get(`${Math.floor(x / GRID)},${Math.floor(z / GRID)}`) || [] : []);
  const held = [];
  for (const zn of zones) if (pointInRing(goal.x, goal.z, zn.ring)) held.push({ ring: zn.ring, inside: "zone", name: zn.name || null, owner: null });
  for (const i of solidsAt(goal.x, goal.z)) {
    const owner = obstacles.owners ? obstacles.owners[i] : null;
    if (goal.code && owner === goal.code) continue;
    if (pointInRing(goal.x, goal.z, obstacles.rings[i])) held.push({ ring: obstacles.rings[i], inside: "building", name: null, owner });
  }
  if (!held.length) return null;
  const standable = (x, z) => !zones.some((zn) => pointInRing(x, z, zn.ring)) && !solidsAt(x, z).some((i) => pointInRing(x, z, obstacles.rings[i]));
  // Ground just outside what holds the goal, all the way round it, nearest the goal first.
  const spots = [];
  for (const h of held) {
    for (let i = 0, j = h.ring.length - 1; i < h.ring.length; j = i++) {
      const [ax, az] = h.ring[j];
      const dx = h.ring[i][0] - ax;
      const dz = h.ring[i][1] - az;
      const len = Math.hypot(dx, dz);
      if (len < 1e-6) continue;
      const n = Math.max(1, Math.ceil(len / STAND_EVERY));
      for (let q = 0; q <= n; q++) {
        for (const side of [1, -1]) {
          const x = ax + (dx * q) / n + ((dz / len) * side) * STAND_OUT;
          const z = az + (dz * q) / n - ((dx / len) * side) * STAND_OUT;
          if (standable(x, z)) spots.push({ x, z, short: Math.hypot(x - goal.x, z - goal.z), inside: h.inside, name: h.name, owner: h.owner });
        }
      }
    }
  }
  spots.sort((a, b) => a.short - b.short);
  if (!spots.length || spots[0].short <= radius - STAND_MARGIN) return null; // near enough as it is, or nowhere to stand
  // ... that a walkway reaches in a straight line, if any of the nearest does.
  return spots.slice(0, STAND_TRIES).find((s) => snapToGraph(graph, s.x, s.z, { strict: true })) || spots[0];
}

/** May a stretch that runs inside buildings be used by a route whose own buildings are `own`? */
const usable = (inside, own) => !inside || inside.every((i) => own.has(i));

/** Nearest point on the network to (x, z), searching outward ring by ring. `every`: all of
 *  them within maxRadius, one per segment. */
function nearestOnGraph(graph, x, z, { stepFree = false, maxRadius = 400, every = false, open = null, main = false } = {}) {
  const { nodes, segs, grid } = graph;
  const cx0 = Math.floor(x / GRID);
  const cz0 = Math.floor(z / GRID);
  let best = null;
  const all = [];
  for (let r = 0; r * GRID <= maxRadius; r++) {
    for (let cx = cx0 - r; cx <= cx0 + r; cx++) {
      for (let cz = cz0 - r; cz <= cz0 + r; cz++) {
        if (Math.max(Math.abs(cx - cx0), Math.abs(cz - cz0)) !== r) continue;
        for (const si of grid.get(`${cx},${cz}`) || []) {
          const s = segs[si];
          if (stepFree && s.kind === "steps") continue;
          if (open && !usable(s.inside, open)) continue;
          if (main && !s.main) continue;
          const [ax, az] = nodes[s.a];
          const [bx, bz] = nodes[s.b];
          const dx = bx - ax;
          const dz = bz - az;
          const l2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
          const px = ax + t * dx;
          const pz = az + t * dz;
          const d = Math.hypot(px - x, pz - z);
          if (every && d <= maxRadius) all.push({ seg: si, t, x: px, z: pz, dist: d });
          if (!best || d < best.dist) best = { seg: si, t, x: px, z: pz, dist: d };
        }
      }
    }
    // Once a hit exists, one more ring guarantees nothing closer hides in a neighbour cell.
    if (!every && best && r * GRID > best.dist) break;
  }
  return every ? all : best;
}

// A tiny binary heap for Dijkstra.
class Heap {
  constructor() { this.a = []; }
  push(item) {
    const a = this.a;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].d <= a[i].d) break;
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
        if (l < a.length && a[l].d < a[m].d) m = l;
        if (r < a.length && a[r].d < a[m].d) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() { return this.a.length; }
}

/** What a change of direction costs the search: nothing up to 30 degrees, then by the angle. */
function turnCost(perRightAngle, dir, ux, uz) {
  if (!dir) return 0;
  const cos = dir[0] * ux + dir[1] * uz;
  if (cos >= TURN_FREE_COS) return 0;
  return (perRightAngle * Math.acos(Math.max(-1, cos))) / (Math.PI / 2);
}

/**
 * The drawn line, straightened: where the walker stands a little off the walkway the line joins
 * it at a slant, not square on; and a point is dropped when the line past it stays within
 * SIDE_TOLERANCE of every point dropped, clear of buildings and of fenced sites. Dropping a
 * point never makes a line longer.
 */
function straightenLine(graph, pts, ownFrom, ownTo) {
  let line = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-6);
  if (line.length < 3) return line;
  // The slanted join: only with a walkway to join (more than the two end hops).
  const off = Math.hypot(line[1][0] - line[0][0], line[1][1] - line[0][1]);
  if (line.length > 3 && off > 0.05 && off <= JOIN_WITHIN) {
    const walk = line.slice(1, -1);
    const at = pointAlong(walk, Math.min(JOIN_AHEAD * off, JOIN_MAX));
    if (at && lineIsClear(graph, line[0][0], line[0][1], at.x, at.z, ownFrom, STRAIGHT_GRACE)) {
      line = [line[0], [at.x, at.z], ...walk.slice(at.end ? walk.length : at.seg + 1), line[line.length - 1]];
    }
  }
  const out = [line[0]];
  const last = line.length - 1;
  const both = new Set([...ownFrom, ...ownTo]);
  let i = 0;
  while (i < line.length - 1) {
    let j = i + 1;
    for (let k = i + 2; k < line.length; k++) {
      const [ax, az] = line[i];
      const [bx, bz] = line[k];
      const dx = bx - ax;
      const dz = bz - az;
      const l2 = dx * dx + dz * dz;
      if (l2 < 1e-9) break; // the line comes back on itself: nothing to straighten across
      let within = true;
      for (let m = i + 1; m < k && within; m++) {
        const t = Math.max(0, Math.min(1, ((line[m][0] - ax) * dx + (line[m][1] - az) * dz) / l2));
        within = Math.hypot(ax + dx * t - line[m][0], az + dz * t - line[m][1]) <= SIDE_TOLERANCE;
      }
      // A route's own building is entered where the route starts or ends, nowhere else: the
      // walker is stopped at its wall like any other, so no stretch between cuts its corner.
      const own = i === 0 ? (k === last ? both : ownFrom) : k === last ? ownTo : null;
      if (!within || !lineIsClear(graph, ax, az, bx, bz, own, STRAIGHT_GRACE)) break;
      j = k;
    }
    out.push(line[j]);
    i = j;
  }
  return out;
}

/**
 * Shortest walking route between two arbitrary points.
 * @param {object} [opts]
 * @param {boolean} [opts.stepFree]    leave steps out
 * @param {boolean} [opts.straighten]  default true: prefer the route with fewer turns when it is
 *   no more than 2% longer, and straighten the drawn line (straightenLine). false gives the plain
 *   shortest route along the mapped points.
 * @returns {{ok: boolean, pts: Array<[number, number]>, length: number, legs: Array, reason?: string}}
 *   length: the drawn line's length. legs: consecutive stretches sharing a way name/kind, for
 *   spoken directions.
 */
export function route(graph, from, to, opts = {}) {
  const { stepFree = false } = opts;
  const { segs } = graph;
  // Join the network where a straight line reaches it without crossing another building or a
  // fenced site. If that walkway is a stray piece that leads nowhere, join the main network
  // instead, where a straight line reaches it the same way; if none does, there is no route.
  const ownFrom = ringsHolding(graph.obstacles, from.x, from.z, from.code);
  const ownTo = ringsHolding(graph.obstacles, to.x, to.z, to.code);
  const own = new Set([...ownFrom, ...ownTo]);
  own.from = ownFrom;
  own.to = ownTo;
  const sFrom = snapToGraph(graph, from.x, from.z, { stepFree, code: from.code });
  const sTo = snapToGraph(graph, to.x, to.z, { stepFree, code: to.code });
  if (!sFrom || !sTo) return { ok: false, reason: "no path network nearby", pts: [], length: 0, legs: [] };
  const first = routeBetween(graph, from, to, betterStart(graph, from, to, sFrom, sTo, own, opts), sTo, own, opts);
  if (first.ok || (segs[sFrom.seg].main && segs[sTo.seg].main)) return first;
  const mFrom = segs[sFrom.seg].main ? sFrom : snapToGraph(graph, from.x, from.z, { stepFree, code: from.code, main: true, strict: true });
  const mTo = segs[sTo.seg].main ? sTo : snapToGraph(graph, to.x, to.z, { stepFree, code: to.code, main: true, strict: true });
  const second = mFrom && mTo ? routeBetween(graph, from, to, mFrom, mTo, own, opts) : first;
  return second.ok ? second : first;
}

/**
 * Where the route joins the network at its start. The nearest walkway, unless another within a
 * step or two leads there by a route shorter by more than SWITCH_SAVES: a walker following a
 * line pulled straight passes close by walkways that are not theirs (one that crosses without
 * joining, one that runs alongside), and the nearest of those can lead the long way round.
 */
function betterStart(graph, from, to, sFrom, sTo, own, { stepFree = false, straighten = true } = {}) {
  if (!straighten) return sFrom;
  const { segs } = graph;
  const mine = segs[sFrom.seg];
  const open = own.from || new Set();
  const others = nearestOnGraph(graph, from.x, from.z, { stepFree, open, maxRadius: sFrom.dist + SWITCH_WITHIN, every: true })
    .filter((s) => {
      const sg = segs[s.seg];
      if (s.seg === sFrom.seg || sg.a === mine.a || sg.a === mine.b || sg.b === mine.a || sg.b === mine.b) return false; // the same walk
      return lineIsClear(graph, from.x, from.z, s.x, s.z, open);
    })
    .sort((a, b) => a.dist - b.dist)
    .slice(0, SWITCH_TRIES);
  if (!others.length) return sFrom;
  const plain = (s) => routeBetween(graph, from, to, s, sTo, own, { stepFree, straighten: false });
  const base = plain(sFrom);
  let best = sFrom;
  let bestLength = base.ok ? base.length : Infinity;
  for (const s of others) {
    const r = plain(s);
    if (r.ok && r.length + SWITCH_SAVES < bestLength) { best = s; bestLength = r.length; }
  }
  return best;
}

/** route(), between two points already joined to the network at sFrom and sTo. */
function routeBetween(graph, from, to, sFrom, sTo, own, { stepFree = false, straighten = true } = {}) {
  const { nodes, adj, segs } = graph;

  // Temporary nodes for the two snap points, attached to their segment ends.
  const N = nodes.length;
  const S = N;
  const E = N + 1;
  const extra = new Map();
  const attach = (id, snap) => {
    const s = segs[snap.seg];
    const pen = PENALTY[s.kind];
    const list = [];
    for (const end of [s.a, s.b]) {
      const [ex, ez] = nodes[end];
      const len = Math.hypot(ex - snap.x, ez - snap.z);
      list.push({ to: end, len, w: len * pen, kind: s.kind, name: s.name, inside: s.inside });
      (extra.get(end) || extra.set(end, []).get(end)).push({ to: id, len, w: len * pen, kind: s.kind, name: s.name, inside: s.inside });
    }
    extra.set(id, list);
  };
  attach(S, sFrom);
  attach(E, sTo);
  // Same segment: a direct hop is always allowed.
  if (sFrom.seg === sTo.seg) {
    const s = segs[sFrom.seg];
    const len = Math.hypot(sTo.x - sFrom.x, sTo.z - sFrom.z);
    extra.get(S).push({ to: E, len, w: len * PENALTY[s.kind], kind: s.kind, name: s.name, inside: s.inside });
  }
  const edgesOf = (id) => {
    const base = id < N ? adj[id] : [];
    const more = extra.get(id) || [];
    return more.length ? base.concat(more) : base;
  };
  const pos = (id) => (id === S ? [sFrom.x, sFrom.z] : id === E ? [sTo.x, sTo.z] : nodes[id]);

  /**
   * Dijkstra. With `turns` (metres a right-angle turn costs) a state is (point, the point come
   * from), so each change of direction can be charged; with 0 a state is a point: the plain
   * shortest route.
   * @returns {{ids: number[], edges: object[], length: number} | null}
   */
  const search = (turns) => {
    const M = N + 3;
    const keyOf = (id, cameFrom) => (turns ? id * M + cameFrom + 1 : id);
    const start = keyOf(S, -1);
    const dist = new Map([[start, 0]]);
    const prev = new Map(); // state -> { state, id, e }
    const heap = new Heap();
    heap.push({ k: start, id: S, d: 0, dir: null });
    let goal = null;
    while (heap.size) {
      const top = heap.pop();
      if (top.d > (dist.get(top.k) ?? Infinity)) continue;
      if (top.id === E) { goal = top.k; break; }
      const [px, pz] = pos(top.id);
      for (const e of edgesOf(top.id)) {
        if (stepFree && e.kind === "steps") continue;
        if (!usable(e.inside, own)) continue;
        const [qx, qz] = pos(e.to);
        const len = Math.hypot(qx - px, qz - pz);
        const dir = len > 1e-6 ? [(qx - px) / len, (qz - pz) / len] : top.dir; // a hop of no length keeps the heading
        const nd = top.d + e.w + (turns && len > 1e-6 ? turnCost(turns, top.dir, dir[0], dir[1]) : 0);
        const k = keyOf(e.to, top.id);
        if (nd < (dist.get(k) ?? Infinity)) {
          dist.set(k, nd);
          prev.set(k, { k: top.k, id: top.id, e });
          heap.push({ k, id: e.to, d: nd, dir });
        }
      }
    }
    if (goal === null) return null;
    const ids = [E];
    const edges = [];
    for (let k = goal; prev.has(k); k = prev.get(k).k) {
      ids.push(prev.get(k).id);
      edges.push(prev.get(k).e);
    }
    ids.reverse();
    edges.reverse();
    return { ids, edges, length: edges.reduce((sum, e) => sum + e.len, 0), cost: edges.reduce((sum, e) => sum + e.w, 0) };
  };

  const shortest = search(0);
  if (!shortest) return { ok: false, reason: "no connected path", pts: [], length: 0, legs: [] };
  let found = shortest;
  if (straighten) {
    for (const perRightAngle of TURN_COSTS) {
      const calm = search(perRightAngle);
      // ... in metres, and in what the surfaces cost: fewer turns never buys a walk in the street.
      if (calm && calm.length <= shortest.length * MAX_EXTRA && calm.cost <= shortest.cost * MAX_EXTRA) { found = calm; break; }
    }
  }
  const mapped = [[from.x, from.z], ...found.ids.map(pos), [to.x, to.z]];
  let pts = straighten ? straightenLine(graph, mapped, own.from, own.to) : mapped;
  // Past the last walkway point, with the goal in plain view: the line goes straight to it. Kept
  // through that point it would turn the walker back to the walkway they have just left.
  const direct = straighten && pts.length > 2 && Math.hypot(to.x - from.x, to.z - from.z) <= sTo.dist + SIDE_TOLERANCE
    && lineIsClear(graph, from.x, from.z, to.x, to.z, own, STRAIGHT_GRACE);
  if (direct) pts = [[from.x, from.z], [to.x, to.z]];
  const legs = [];
  for (const e of direct ? [] : found.edges) { // no walkway is followed on a direct line
    const last = legs[legs.length - 1];
    if (last && last.name === e.name && last.kind === e.kind) last.length += e.len;
    else legs.push({ name: e.name, kind: e.kind, length: e.len });
  }
  return { ok: true, pts, length: lineLength(pts), legs, snapFrom: sFrom.dist, snapTo: sTo.dist };
}

/** Human directions from the legs — one line per named stretch, short ones merged. */
export function describeLegs(legs) {
  const out = [];
  for (const l of legs) {
    if (l.length < 12 && out.length) {
      out[out.length - 1].length += l.length;
      continue;
    }
    out.push({ ...l });
  }
  const KIND = { foot: "the walkway", steps: "the steps", cycle: "the bike path", service: "the service drive", street: "the street" };
  return out.map((l) => `${l.name ? `Follow ${l.name}` : `Follow ${KIND[l.kind] || "the path"}`} for ${Math.round(l.length)} m`);
}
