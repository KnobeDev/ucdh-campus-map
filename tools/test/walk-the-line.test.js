// Can a walker who follows the guiding sound get there? (tools/test/walk-sim.js: the walker,
// the page's own solve rule and collision, the data the site ships.)
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { campus, walkTo } = require("./walk-sim");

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
