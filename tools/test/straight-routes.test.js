// Straighter routes: straight runs with clean turns, not zigzags. Measured over the data the
// site ships (3d/campus-data.site.json), against the same search with straightening off
// (`straighten: false`), which is the line the map drew before.
//
//   turn      a change of direction of more than 30 degrees at a point of the line
//   longer    by more than 3 percent
//   through   outdoors: a point of the line more than OBSTACLE_GRACE metres inside a building
//             that is not the one the route starts in or goes to (the line ends AT its building); indoors: a wall crossed, a
//             point off the floor, or a point the walker's own collision refuses
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { shapesOf, indoorFaults, turnsOver, lengthOf } = require("./route-checks");

const url = (f) => pathToFileURL(path.join(__dirname, "..", "..", "3d", f)).href;
const DATA = path.join(__dirname, "..", "..", "3d", "campus-data.site.json");
const TODAY = "2026-12-15"; // the construction zones of the day the routes were measured
const load = async () => ({
  rc: await import(url("route-core.js")),
  core: await import(url("interior-core.js")),
  poly: await import(url("polyline-core.js")),
  data: JSON.parse(fs.readFileSync(DATA, "utf8")),
});

// --- polyline helpers ---------------------------------------------------------------

test("polyline: the point a distance along a line, and the nearest point on it", async () => {
  const { poly } = await load();
  const L = [[0, 0], [10, 0], [10, 10]];
  assert.deepStrictEqual(poly.pointAlong(L, 4), { x: 4, z: 0, seg: 0, end: false });
  assert.deepStrictEqual(poly.pointAlong(L, 15), { x: 10, z: 5, seg: 1, end: false });
  assert.deepStrictEqual(poly.pointAlong(L, 99), { x: 10, z: 10, seg: 1, end: true });
  const near = poly.nearestOnLine(L, 12, 4);
  assert.deepStrictEqual([near.x, near.z, near.seg], [10, 4, 1]);
  assert.strictEqual(near.along, 14);
  assert.strictEqual(poly.lineLength(L), 20);
  assert.strictEqual(poly.pointAlong([], 3), null);
  assert.strictEqual(poly.pointAlong([[1, 2]], 3).end, true);
});

// --- outdoors -------------------------------------------------------------------------

/** The fixed sample: 40 origin-destination pairs of campus buildings, by code. */
function samplePairs(data) {
  const bs = data.buildings.filter((b) => b.center && b.renderedBy !== "hospital").sort((a, c) => a.code.localeCompare(c.code));
  const pairs = [];
  for (let i = 0; i < 40; i++) {
    const a = bs[(i * 3) % bs.length];
    const b = bs[(i * 7 + 11) % bs.length];
    if (a !== b) pairs.push([a, b]);
  }
  return pairs;
}

/** Points of a line that are deep inside a building other than the ones holding its two ends. */
function pointsThroughBuildings(rc, obstacles, pts, code = null) {
  const holds = (ring, p) => rc.depthInRing(ring, p[0], p[1]) > 0;
  const own = new Set(obstacles.filter((ring, i) => holds(ring, pts[0]) || holds(ring, pts[pts.length - 1]) || (code && obstacles.owners[i] === code)));
  let n = 0;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1]; const b = pts[k];
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5));
    for (let q = 0; q <= steps; q++) {
      const x = a[0] + ((b[0] - a[0]) * q) / steps; const z = a[1] + ((b[1] - a[1]) * q) / steps;
      if (obstacles.some((ring) => !own.has(ring) && rc.depthInRing(ring, x, z) > rc.OBSTACLE_GRACE)) n++;
    }
  }
  return n;
}

/** How deep (metres) a line goes into any building other than the ones holding its two ends. */
function deepestInto(rc, obstacles, pts, code = null) {
  const holds = (ring, p) => rc.depthInRing(ring, p[0], p[1]) > 0;
  const own = new Set(obstacles.filter((ring, i) => holds(ring, pts[0]) || holds(ring, pts[pts.length - 1]) || (code && obstacles.owners && obstacles.owners[i] === code)));
  let deepest = 0;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1]; const b = pts[k];
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.1));
    for (let q = 0; q <= steps; q++) {
      const x = a[0] + ((b[0] - a[0]) * q) / steps; const z = a[1] + ((b[1] - a[1]) * q) / steps;
      for (const ring of obstacles) if (!own.has(ring)) deepest = Math.max(deepest, rc.depthInRing(ring, x, z));
    }
  }
  return deepest;
}

test("outdoors: the walker's solid shapes are what routes keep out of", async () => {
  const { rc, data } = await load();
  const rings = rc.obstacleRings(data.buildings, data.context);
  const solidContext = data.context.filter((c) => c.height > 0).length;
  assert.ok(rings.length > solidContext, "campus buildings are obstacles too");
  for (const ring of rings) assert.ok(ring.length >= 3);
  // A square: its middle is 5 m deep, a point outside is not inside at all.
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.strictEqual(rc.depthInRing(sq, 5, 5), 5);
  assert.strictEqual(rc.depthInRing(sq, 1, 5), 1);
  assert.strictEqual(rc.depthInRing(sq, -1, 5), 0);
});

test("outdoors: no walkway that runs through a building is part of the network", async () => {
  const { rc, data } = await load();
  const obstacles = rc.obstacleRings(data.buildings, data.context);
  const plain = rc.buildRouteGraph(data.paths, { construction: data.construction, today: TODAY });
  const graph = rc.buildRouteGraph(data.paths, { construction: data.construction, today: TODAY, obstacles });
  // Measured 2026-12-16: 12 stretches run through a building (a car park's drives, two
  // passages under buildings, a hotel's covered drive); 2 that clip one are walked round its wall.
  assert.ok(graph.throughBuildings > 0 && graph.walkedRound > 0, "the data has walkways through buildings: none was found");
  assert.strictEqual(plain.throughBuildings, 0);
  assert.strictEqual(graph.segs.filter((s) => s.inside).length, graph.throughBuildings);
  for (const s of graph.segs) {
    const a = graph.nodes[s.a]; const b = graph.nodes[s.b];
    const deep = obstacles.some((ring) => {
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5));
      for (let q = 0; q <= n; q++) if (rc.depthInRing(ring, a[0] + ((b[0] - a[0]) * q) / n, a[1] + ((b[1] - a[1]) * q) / n) > rc.OBSTACLE_GRACE) return true;
      return false;
    });
    // every stretch that runs through a building says so, and no other does
    assert.strictEqual(!!s.inside, deep, `a stretch of ${s.name || s.kind} at ${a}`);
  }
});

test("outdoors: a walkway through a building serves only a route to or from that building", async () => {
  const { rc } = await load();
  // Two streets joined by a short passage under a building and by a longer walk round it.
  const hall = [[10, -4], [30, -4], [30, 12], [10, 12]];
  const paths = [
    { kind: "foot", name: "West", pts: [[0, -20], [0, 0], [0, 30]] },
    { kind: "foot", name: "East", pts: [[40, -20], [40, 0], [40, 30]] },
    { kind: "foot", name: "Passage", pts: [[0, 0], [20, 0], [40, 0]] },
    { kind: "foot", name: "Round", pts: [[0, 30], [40, 30]] },
  ];
  const rings = [hall];
  rings.owners = ["HALL"];
  const graph = rc.buildRouteGraph(paths, { obstacles: rings });
  assert.strictEqual(graph.throughBuildings, 2);
  const past = rc.route(graph, { x: 0, z: -20 }, { x: 40, z: -20 });
  assert.ok(past.ok);
  assert.strictEqual(pointsThroughBuildings(rc, rings, past.pts), 0, "the way round, not the passage");
  assert.ok(past.length > 130);
  const into = rc.route(graph, { x: 0, z: -20 }, { x: 20, z: 4, code: "HALL" });
  assert.ok(into.ok && into.length < 50, "a route TO the building may use the walkway inside it");
  // Starting out is never from inside a building: `outside` joins the network outside it.
  const out = rc.snapToGraph(graph, 20, 4, { outside: true });
  assert.ok(rc.depthInRing(hall, out.x, out.z) <= rc.OBSTACLE_GRACE);
});

test("outdoors: an end whose nearest walkway is a stray piece joins the main network, but never across a fence", async () => {
  const { rc } = await load();
  const paths = [
    { kind: "foot", name: "Main", pts: [[0, 0], [100, 0], [100, 100]] },
    { kind: "foot", name: "Stray", pts: [[40, 20], [60, 20]] }, // joined to nothing
  ];
  const open = rc.route(rc.buildRouteGraph(paths, { obstacles: [[[500, 500], [510, 500], [510, 510]]] }), { x: 0, z: 0 }, { x: 50, z: 24 });
  assert.ok(open.ok, "joined to the main walk");
  // A fenced strip between the main walk and the stray piece: every straight line to the main walk crosses it.
  const fence = [{ ring: [[-50, 10], [150, 10], [150, 15], [-50, 15]], endDate: "2099-01-01" }];
  const far = [{ kind: "foot", name: "Main", pts: [[0, 0], [100, 0]] }, { kind: "foot", name: "Stray", pts: [[40, 34], [60, 34]] }];
  const fenced = rc.route(rc.buildRouteGraph(far, { construction: fence, today: TODAY, obstacles: [[[500, 500], [510, 500], [510, 510]]] }), { x: 0, z: 0 }, { x: 50, z: 30 });
  assert.strictEqual(fenced.ok, false, "the only straight lines to the main walk cross the fenced site");
});

test("outdoors: over 30+ fixed routes — fewer turns in total, none more than 3% longer, none through a building", async () => {
  const { rc, data } = await load();
  const obstacles = rc.obstacleRings(data.buildings, data.context);
  const graph = rc.buildRouteGraph(data.paths, { construction: data.construction, today: TODAY, obstacles });
  let routes = 0; let turnsBefore = 0; let turnsAfter = 0; let lenBefore = 0; let lenAfter = 0;
  const longer = []; const through = [];
  for (const [a, b] of samplePairs(data)) {
    // As Guide me does it: start on the walkway nearest the chosen start, go to the building.
    const snap = rc.snapToGraph(graph, a.center.x, a.center.z, { outside: true });
    const from = { x: snap.x, z: snap.z };
    const to = { x: b.center.x, z: b.center.z, code: b.code }; // a building destination names its building
    const before = rc.route(graph, from, to, { straighten: false });
    const after = rc.route(graph, from, to);
    assert.strictEqual(after.ok, before.ok, `${a.code} to ${b.code}`);
    if (!after.ok) continue; // behind an active construction site on the measured day
    routes++;
    turnsBefore += turnsOver(before.pts); turnsAfter += turnsOver(after.pts);
    lenBefore += lengthOf(before.pts); lenAfter += lengthOf(after.pts);
    assert.ok(Math.abs(after.length - lengthOf(after.pts)) < 1e-6, "length is the drawn line's length");
    if (lengthOf(after.pts) > lengthOf(before.pts) * 1.03) longer.push(`${a.code} to ${b.code}: ${lengthOf(before.pts).toFixed(0)} m became ${lengthOf(after.pts).toFixed(0)} m`);
    if (pointsThroughBuildings(rc, obstacles, after.pts, b.code)) through.push(`${a.code} to ${b.code}`);
    assert.deepStrictEqual(after.pts[0], [from.x, from.z]);
    assert.deepStrictEqual(after.pts[after.pts.length - 1], [to.x, to.z]);
    assert.ok(after.legs.length > 0 && rc.describeLegs(after.legs).length > 0, "the steps list is still there");
  }
  assert.ok(routes >= 30, `only ${routes} routes were measured`);
  assert.deepStrictEqual(through, [], "routes through a building");
  assert.deepStrictEqual(longer, [], "routes more than 3% longer");
  assert.ok(turnsAfter < turnsBefore, `turns over 30 degrees: ${turnsBefore} before, ${turnsAfter} after`);
  // Measured 2026-12-16: 365 before, 338 after. Most turns on this campus are real corners of the
  // walkway network; what goes is the jog at a kerb ramp and the weave between parallel walks.
  assert.ok(turnsAfter <= turnsBefore * 0.95, `turns over 30 degrees: ${turnsBefore} before, ${turnsAfter} after — less than a twentieth fewer`);
  assert.ok(lenAfter <= lenBefore * 1.005, `total length: ${lenBefore.toFixed(0)} m before, ${lenAfter.toFixed(0)} m after`);
});

test("outdoors: a kink of under a metre is walked straight; a real corner stays a corner", async () => {
  const { rc } = await load();
  // A footway east with a 0.6 m sideways jog, then a right-angle corner south.
  const paths = [{ kind: "foot", name: "Walk", pts: [[0, 0], [20, 0], [22, 0.6], [24, 0], [60, 0], [60, 40]] }];
  const graph = rc.buildRouteGraph(paths, {});
  const before = rc.route(graph, { x: 0, z: 0 }, { x: 60, z: 40 }, { straighten: false });
  const after = rc.route(graph, { x: 0, z: 0 }, { x: 60, z: 40 });
  assert.ok(before.pts.length > after.pts.length);
  assert.strictEqual(turnsOver(after.pts), 1, "one clean turn at the corner");
  const corner = after.pts.find((p) => Math.hypot(p[0] - 60, p[1]) < 1e-6);
  assert.ok(corner, "the corner itself is still on the line");
  assert.ok(lengthOf(after.pts) <= lengthOf(before.pts));
  for (const p of after.pts) assert.ok(Math.abs(p[1]) <= rc.SIDE_TOLERANCE + 1e-9 || Math.abs(p[0] - 60) < 1e-9, "the line stays on the walkway");
});

test("outdoors: a straightened line never cuts a corner through a building or a fenced site", async () => {
  const { rc } = await load();
  // A walk round two sides of a block; the straight line between its ends would cross the block.
  const paths = [{ kind: "foot", name: null, pts: [[0, 0], [1, 0.4], [2, 0], [3, 0.4], [4, 0], [4, 1], [4.4, 2], [4, 3], [4, 30]] }];
  const block = [[0.5, 0.9], [3.5, 0.9], [3.5, 30], [0.5, 30]];
  const open = rc.route(rc.buildRouteGraph(paths, {}), { x: 0, z: 0 }, { x: 4, z: 30 });
  const walled = rc.route(rc.buildRouteGraph(paths, { obstacles: [block] }), { x: 0, z: 0 }, { x: 4, z: 30 });
  assert.ok(open.ok && walled.ok);
  assert.strictEqual(pointsThroughBuildings(rc, [block], walled.pts), 0);
  const fenced = rc.route(rc.buildRouteGraph(paths, { construction: [{ ring: block, endDate: "2099-01-01" }], today: TODAY }), { x: 0, z: 0 }, { x: 4, z: 30 });
  assert.ok(fenced.ok);
  for (let k = 1; k < fenced.pts.length; k++) {
    const a = fenced.pts[k - 1]; const b = fenced.pts[k];
    for (let q = 0; q <= 40; q++) assert.strictEqual(rc.depthInRing(block, a[0] + ((b[0] - a[0]) * q) / 40, a[1] + ((b[1] - a[1]) * q) / 40), 0, "the line enters the fenced site");
  }
});

test("outdoors: pulling a line straight takes it no further into a building than a walker can go", async () => {
  const { rc, data } = await load();
  assert.ok(rc.STRAIGHT_GRACE <= 0.3, "a straightened stretch keeps to within 0.3 m of a building's outline");
  // A walk that bows 0.9 m out round the end of a block; the straight line would run 0.6 m inside it.
  const paths = [{ kind: "foot", name: null, pts: [[0, 0], [5, 0.9], [10, 0]] }];
  const block = [[3, -5], [7, -5], [7, 0.6], [3, 0.6]];
  const bowed = rc.route(rc.buildRouteGraph(paths, { obstacles: [block] }), { x: 0, z: 0 }, { x: 10, z: 0 });
  assert.ok(bowed.ok);
  assert.ok(deepestInto(rc, [block], bowed.pts) <= rc.STRAIGHT_GRACE + 1e-9, `the line runs ${deepestInto(rc, [block], bowed.pts).toFixed(2)} m inside the block`);
  // On the campus: no straightened route goes deeper into a building than its mapped walk did,
  // beyond that 0.3 m.
  const obstacles = rc.obstacleRings(data.buildings, data.context);
  const graph = rc.buildRouteGraph(data.paths, { construction: data.construction, today: TODAY, obstacles });
  const deeper = [];
  for (const [a, b] of samplePairs(data)) {
    const snap = rc.snapToGraph(graph, a.center.x, a.center.z, { outside: true });
    const from = { x: snap.x, z: snap.z };
    const to = { x: b.center.x, z: b.center.z, code: b.code };
    const before = rc.route(graph, from, to, { straighten: false });
    const after = rc.route(graph, from, to);
    if (!after.ok) continue;
    const was = deepestInto(rc, obstacles, before.pts, b.code);
    const is = deepestInto(rc, obstacles, after.pts, b.code);
    if (is > Math.max(was, rc.STRAIGHT_GRACE) + 0.05) deeper.push(`${a.code} to ${b.code}: ${was.toFixed(2)} m became ${is.toFixed(2)} m`);
  }
  assert.deepStrictEqual(deeper, []);
});

test("outdoors: a turn costs a few metres, so a route does not weave between two parallel walks", async () => {
  const { rc } = await load();
  // Two parallel walks 2 m apart, joined every 10 m; the far one is the tiniest bit shorter per block.
  const paths = [
    { kind: "foot", name: "A", pts: [[0, 0], [10, 0], [20, 0], [30, 0], [40, 0]] },
    { kind: "foot", name: "B", pts: [[0, 2], [10, 2], [20, 2], [30, 2], [40, 2]] },
    ...[0, 10, 20, 30, 40].map((x) => ({ kind: "foot", name: null, pts: [[x, 0], [x, 2]] })),
  ];
  const graph = rc.buildRouteGraph(paths, {});
  const r = rc.route(graph, { x: 0, z: 0 }, { x: 40, z: 0 });
  assert.strictEqual(turnsOver(r.pts), 0, "straight along A");
  assert.ok(Math.abs(r.length - 40) < 1e-6);
});

// --- indoors ----------------------------------------------------------------------------

/** Where a walker steps out of each lift, on every floor, with every room of that floor. */
function* liftToRoom(core, hospital) {
  for (const f of hospital.floors) {
    const shapes = shapesOf(f);
    const rooms = f.nodes.filter((n) => n.kind === "room");
    for (const e of f.nodes.filter((n) => n.kind === "elevator")) {
      const land = core.exitSpot(f.interior, shapes, e.x, e.z);
      for (const r of rooms) yield { f, shapes, e, land, r };
    }
  }
}

test("indoors: every lift-to-room route — fewer turns in total, none more than 3% longer, none through a wall or off the floor", async () => {
  const { core, data } = await load();
  let routes = 0; let turnsBefore = 0; let turnsAfter = 0; let lenBefore = 0; let lenAfter = 0;
  const longer = []; const bad = [];
  for (const { f, shapes, e, land, r } of liftToRoom(core, data.hospital)) {
    const before = core.routeIndoor(f.interior, land, r, { rings: shapes, straighten: false });
    const after = core.routeIndoor(f.interior, land, r, { rings: shapes });
    assert.ok(before && after, `${f.id}: no route from ${e.id} to ${r.label}`);
    routes++;
    turnsBefore += turnsOver(before.pts); turnsAfter += turnsOver(after.pts);
    lenBefore += before.length; lenAfter += after.length;
    assert.ok(Math.abs(after.length - lengthOf(after.pts)) < 1e-6);
    if (after.length > before.length * 1.03) longer.push(`${f.id}: ${e.id} to ${r.label}: ${before.length.toFixed(1)} m became ${after.length.toFixed(1)} m`);
    const x = indoorFaults(core, f, after.pts);
    if (x.off || x.wallCrossings || x.blocked) bad.push(`${f.id}: ${e.id} to ${r.label}: ${JSON.stringify(x)}`);
  }
  assert.ok(routes > 400, `only ${routes} routes were measured`);
  assert.deepStrictEqual(bad, [], "routes through a wall, off the floor, or where the walker is stopped");
  assert.deepStrictEqual(longer, [], "routes more than 3% longer");
  assert.ok(turnsAfter < turnsBefore, `turns over 30 degrees: ${turnsBefore} before, ${turnsAfter} after`);
  // Measured 2026-12-16: 2597 before, 1657 after (5.96 a route down to 3.80).
  assert.ok(turnsAfter <= turnsBefore * 0.7, `turns over 30 degrees: ${turnsBefore} before, ${turnsAfter} after — less than 30% fewer`);
  assert.ok(lenAfter < lenBefore, `total length: ${lenBefore.toFixed(0)} m before, ${lenAfter.toFixed(0)} m after`);
});

test("indoors: across an open hall the route is one straight line; round a wall it turns once, clear of the wall's end", async () => {
  const { core } = await load();
  const { planFloor } = require("../lib/interior");
  const ring = [[0, 0], [60, 0], [60, 30], [0, 30]];
  // No rooms: the whole floor is open, so the walk from one corner to the other is one line.
  const hall = { id: "H", rings: [ring], links: [], nodes: [{ id: "e", kind: "elevator", x: 30.5, z: 15.5 }], stairs: null, entrances: [] };
  const plan = planFloor(hall);
  const direct = core.routeIndoor(plan, { x: 5, z: 5 }, { x: 54, z: 12 }, { rings: hall.rings });
  assert.strictEqual(direct.pts.length, 2, "one straight line");
  assert.ok(Math.abs(direct.length - Math.hypot(49, 7)) < 1e-6);
  const stairs = core.routeIndoor(plan, { x: 5, z: 5 }, { x: 54, z: 12 }, { rings: hall.rings, straighten: false });
  assert.ok(turnsOver(stairs.pts) >= 1, "the grid's own line has corners");
  assert.ok(direct.length < stairs.length);
  // A line that would pass through the lift core goes round it.
  const past = core.routeIndoor(plan, { x: 20, z: 15.5 }, { x: 41, z: 15.5 }, { rings: hall.rings });
  assert.ok(past.pts.length > 2, "straight through the lift core");
  assert.deepStrictEqual(indoorFaults(core, { ...hall, interior: plan }, past.pts), { off: 0, wallCrossings: 0, blocked: 0 });
});

test("indoors: lineClear keeps a line on the floor, off the walls and out of the cores", async () => {
  const { core } = await load();
  const { planFloor } = require("../lib/interior");
  const ring = [[0, 0], [60, 0], [60, 30], [0, 30]];
  const floor = { id: "H", rings: [ring], links: [], nodes: [{ id: "e", kind: "elevator", x: 30.5, z: 15.5 }], stairs: null, entrances: [] };
  const plan = planFloor(floor);
  const rings = floor.rings;
  assert.ok(core.lineClear(plan, rings, 5, 5, 20, 25), "open floor");
  assert.ok(!core.lineClear(plan, rings, 5, 5, 70, 5), "through the outline");
  assert.ok(!core.lineClear(plan, rings, 5, 0.3, 40, 0.3), "inside the wall's margin");
  assert.ok(core.lineClear(plan, rings, 5, 0.7, 40, 0.7), "just clear of it");
  assert.ok(!core.lineClear(plan, rings, 20, 15.5, 41, 15.5), "through the lift core");
  assert.ok(core.lineClear(plan, rings, 20, 15.5, 30.5, 15.5, { looseB: true }), "to the lift itself, when the lift is where the route ends");
  assert.ok(core.lineClear(plan, rings, 5, 0.3, 20, 10, { looseA: true }), "from where the walker stands, close to a wall");
  assert.ok(!core.lineClear(plan, rings, 5, 0.3, 5, -3, { looseA: true }), "but never through it");
});
