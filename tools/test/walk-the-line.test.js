// Can a walker who follows the guiding sound get there? (tools/test/walk-sim.js: the walker,
// the page's own solve rule and collision, the data the site ships.)
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { campus, walkTo, buildingTarget } = require("./walk-sim");

const near = (v) => v.toFixed(1);

test("walk the line: from where the map starts, the sound leads to the Medical Center's Main Entrance", async () => {
  const { door, spawn } = await campus();
  const r = await walkTo(spawn, { kind: "building", name: door.label, x: door.x, z: door.z, radius: 6 });
  assert.ok(r.ok, `${r.why}: stopped at ${near(r.at.x)}, ${near(r.at.z)}, never nearer than ${near(r.nearest)} m`);
  assert.ok(r.t < 60, `it took ${near(r.t)} s to walk 28 m`);
});

test("walk the line: on the last stretch across open ground the line never turns the walker back", async () => {
  const { rc, graph, door } = await campus();
  // Along the straight line from the last walkway point to the door, a few steps at a time.
  const snap = rc.snapToGraph(graph, door.x, door.z, {});
  const hop = Math.hypot(door.x - snap.x, door.z - snap.z);
  assert.ok(hop > 20, `the Main Entrance is ${near(hop)} m off the walkways: this test wants an open last stretch`);
  for (let along = 2; along < hop - 1; along += 2) {
    const from = { x: snap.x + ((door.x - snap.x) * along) / hop, z: snap.z + ((door.z - snap.z) * along) / hop };
    const r = rc.route(graph, from, { x: door.x, z: door.z });
    assert.ok(r.ok, r.reason);
    assert.ok(r.length <= hop - along + 0.5, `${along} m along the last stretch the line is ${near(r.length)} m long for ${near(hop - along)} m to go`);
  }
});

test("walk the line: a start beside the goal with a building between them is still taken round by the walkways", async () => {
  // The direct line is only for a goal in plain view: across a building the route keeps to the network.
  const { rc, graph, data } = await campus();
  const b = data.buildings.find((x) => x.code === "L");
  const xs = b.footprints.flatMap((f) => f.ring.map((q) => q[0]));
  const zs = b.footprints.flatMap((f) => f.ring.map((q) => q[1]));
  const west = { x: Math.min(...xs) - 4, z: (Math.min(...zs) + Math.max(...zs)) / 2 };
  const east = { x: Math.max(...xs) + 4, z: west.z };
  const r = rc.route(graph, west, east);
  assert.ok(r.ok, r.reason);
  assert.ok(r.pts.length > 2, "a two-point line through the building");
});

test("walk the line: a direct last stretch names no walkway to follow", async () => {
  const { rc, graph, door } = await campus();
  const snap = rc.snapToGraph(graph, door.x, door.z, {});
  const hop = Math.hypot(door.x - snap.x, door.z - snap.z);
  const from = { x: snap.x + ((door.x - snap.x) * 10) / hop, z: snap.z + ((door.z - snap.z) * 10) / hop };
  const r = rc.route(graph, from, { x: door.x, z: door.z });
  assert.strictEqual(r.pts.length, 2);
  assert.deepStrictEqual(rc.describeLegs(r.legs), []);
});

test("walk the line: the sound leads past the Eye Institute's corner to the east of the campus", async () => {
  const { data, spawn } = await campus();
  for (const code of ["CP", "EI"]) {
    const b = data.buildings.find((x) => x.code === code);
    assert.ok(b, `no building ${code}`);
    const r = await walkTo(spawn, buildingTarget(b), { seconds: 900 });
    assert.ok(r.ok, `${b.name}: ${r.why}: stopped at ${near(r.at.x)}, ${near(r.at.z)}, ${near(r.nearest)} m short, held for ${r.blocked} frames`);
  }
});

/** The deepest a line runs inside a building's outline (m), over its stretches from..to. */
function deepestIn(rc, rings, code, pts, from = 0, to = pts.length - 1) {
  let worst = 0;
  for (let k = from + 1; k <= to; k++) {
    const n = Math.max(1, Math.ceil(Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]) / 0.05));
    for (let q = 0; q <= n; q++) {
      const x = pts[k - 1][0] + ((pts[k][0] - pts[k - 1][0]) * q) / n;
      const z = pts[k - 1][1] + ((pts[k][1] - pts[k - 1][1]) * q) / n;
      rings.forEach((ring, i) => { if (rings.owners[i] === code) worst = Math.max(worst, rc.depthInRing(ring, x, z)); });
    }
  }
  return worst;
}

test("walk the line: the walkway taken round the Eye Institute's wall goes round its corner, not through it", async () => {
  const { rc, graph, rings } = await campus();
  // West of the corner to east of it, along the mapped points.
  const r = rc.route(graph, { x: 325, z: -78.5 }, { x: 343, z: -50 }, { straighten: false });
  assert.ok(r.ok, r.reason);
  const deep = deepestIn(rc, rings, "EI", r.pts);
  assert.ok(deep <= 0.15, `the line runs ${deep.toFixed(2)} m inside the Eye Institute's outline, where the walker is stopped`);
});

test("walk the line: a route to a building enters it on its last stretch only", async () => {
  const { rc, graph, rings, data } = await campus();
  const b = data.buildings.find((x) => x.code === "EI");
  // From the walk along its north wall: the way in is round the corner and along the east side.
  const r = rc.route(graph, { x: 336.25, z: -76.9 }, buildingTarget(b));
  assert.ok(r.ok, r.reason);
  assert.ok(r.pts.length > 2);
  const deep = deepestIn(rc, rings, "EI", r.pts, 0, r.pts.length - 2);
  assert.ok(deep <= rc.STRAIGHT_GRACE + 0.01, `before its last stretch the line cuts ${deep.toFixed(2)} m into the Eye Institute`);
});

test("walk the line: a walker within a step or two of two walkways is routed along the one that leads on, not the nearer one that leads away", async () => {
  const { rc, graph, data, spawn } = await campus();
  const t = buildingTarget(data.buildings.find((x) => x.code === "J"));
  // On the line to the Imaging Research Center, where another walkway passes nearer than the one followed.
  const before = rc.route(graph, { x: 118.6, z: -246.6 }, t);
  const after = rc.route(graph, { x: 120.7, z: -245.9 }, t);
  assert.ok(before.ok && after.ok);
  assert.ok(before.length < 80, `${near(before.length)} m`);
  assert.ok(after.length <= before.length, `two metres further on the route is ${near(after.length)} m, up from ${near(before.length)} m`);
  const r = await walkTo(spawn, t, { seconds: 900 });
  assert.ok(r.ok, `${r.why}: stopped at ${near(r.at.x)}, ${near(r.at.z)}, ${near(r.nearest)} m short`);
});
