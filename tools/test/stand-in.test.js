// A goal no walker can reach: a point of interest inside a fenced construction site, or deep
// inside a building the map has no way into. The route is made to the nearest ground a walker
// can stand on, and the walker is told so (3d/route-core.js nearestStandPoint, 3d/wayfind-core.js
// standInWords; wayfind.js uses both). Over the data the site ships.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");
const { campus, walkTo, buildingTarget, inRing } = require("./walk-sim");

const WF = pathToFileURL(path.join(__dirname, "..", "..", "3d", "wayfind-core.js")).href;
const VALET = "poi_51fna"; // Main Hospital Valet: inside the California Tower site's fence
const LOCKER = "poi_5c1ek"; // Main Hospital Bike Locker: 22 m inside Parking 3's outline
const poiTarget = (p) => ({ kind: "building", name: p.name, x: p.x, z: p.z, radius: 6 });

/** Every outdoor place the "Guide me to" list offers (main.js), by its id in the list. */
function outdoorTargets(data) {
  const out = [];
  for (const b of data.buildings) if (b.renderedBy !== "hospital" && b.center) out.push([`b:${b.code}`, buildingTarget(b)]);
  for (const e of data.hospital.entrances) out.push([`e:${e.id}`, { kind: "building", name: e.label, x: e.x, z: e.z, radius: 6 }]);
  for (const s of data.points.shuttle) out.push([`s:${s.id}`, { kind: "building", name: s.name, x: s.x, z: s.z, radius: 6 }]);
  for (const s of data.points.busStops) out.push([`bus:${s.id}`, { kind: "building", name: s.name, x: s.x, z: s.z, radius: 6 }]);
  for (const p of data.points.pois) out.push([`p:${p.id}`, poiTarget(p)]);
  return out;
}

test("stand-in: a point inside a fenced site is stood in for by the nearest ground outside the fence", async () => {
  const { rc, wc, graph, data, zones, passable } = await campus();
  const valet = poiTarget(data.points.pois.find((p) => p.id === VALET));
  const s = rc.nearestStandPoint(graph, valet, Math.max(wc.ARRIVE_OUT, valet.radius));
  assert.ok(s, "the valet point is inside the fence: a stand-in is needed");
  assert.strictEqual(s.inside, "zone");
  assert.strictEqual(s.name, "California Tower Construction");
  assert.strictEqual(passable(s.x, s.z), true, "the stand-in is ground a walker can stand on");
  assert.ok(!zones.some((z) => inRing(s.x, s.z, z.ring)));
  assert.ok(s.short > 9 && s.short < 12, `it is ${s.short.toFixed(1)} m from the valet point (the point is 9.8 m inside the fence)`);
  assert.ok(Math.abs(Math.hypot(s.x - valet.x, s.z - valet.z) - s.short) < 1e-9);
});

test("stand-in: a point deep inside a building the route has no name for is stood in for outside its wall", async () => {
  const { rc, wc, graph, data, passable } = await campus();
  const locker = poiTarget(data.points.pois.find((p) => p.id === LOCKER));
  const s = rc.nearestStandPoint(graph, locker, Math.max(wc.ARRIVE_OUT, locker.radius));
  assert.ok(s, "the bike locker point is 22 m inside Parking 3");
  assert.strictEqual(s.inside, "building");
  assert.strictEqual(s.owner, "P3");
  assert.strictEqual(passable(s.x, s.z), true);
  assert.ok(s.short > 21 && s.short < 26, `${s.short.toFixed(1)} m`);
});

test("stand-in: none for a place a walker can reach: a building by its own name, a door, a stop on open ground", async () => {
  const { rc, wc, graph, data, door } = await campus();
  const r = (t) => rc.nearestStandPoint(graph, t, Math.max(wc.ARRIVE_OUT, t.radius || 0));
  assert.strictEqual(r(buildingTarget(data.buildings.find((b) => b.code === "P3"))), null, "Parking 3 itself: its centre is inside its own outline");
  assert.strictEqual(r({ kind: "building", name: door.label, x: door.x, z: door.z, radius: 6 }), null);
  assert.strictEqual(r(poiTarget(data.points.shuttle[0])), null);
  // just inside a wall, within the arrival distance of the ground outside it: reached as it is
  const p3 = data.buildings.find((b) => b.code === "P3").footprints[0].ring;
  const mid = [(p3[0][0] + p3[1][0]) / 2, (p3[0][1] + p3[1][1]) / 2];
  const c = data.buildings.find((b) => b.code === "P3").center;
  const l = Math.hypot(c.x - mid[0], c.z - mid[1]);
  assert.strictEqual(r({ kind: "building", name: "by the wall", x: mid[0] + ((c.x - mid[0]) / l) * 3, z: mid[1] + ((c.z - mid[1]) / l) * 3, radius: 6 }), null);
});

test("stand-in: of every outdoor place in the list, only the valet and the bike locker need one, and a walker reaches the ground it names", async () => {
  // A new place that needs one is a point to look at in the data, not a silent third.
  const { rc, wc, graph, data, passable } = await campus();
  const need = [];
  for (const [id, t] of outdoorTargets(data)) {
    const radius = Math.max(wc.ARRIVE_OUT, t.radius || 0);
    const s = rc.nearestStandPoint(graph, t, radius);
    if (!s) continue;
    need.push(id);
    assert.strictEqual(passable(s.x, s.z), true, `${id}: the stand-in is not ground a walker can stand on`);
  }
  assert.deepStrictEqual(need.sort(), [`p:${VALET}`, `p:${LOCKER}`].sort());
});

test("stand-in: the sound leads to the ground nearest the valet and the bike locker, and the line keeps out of the fence", async () => {
  const { rc, wc, graph, data, zones, spawn } = await campus();
  for (const id of [VALET, LOCKER]) {
    const t = poiTarget(data.points.pois.find((p) => p.id === id));
    const s = rc.nearestStandPoint(graph, t, Math.max(wc.ARRIVE_OUT, t.radius));
    const goal = { kind: "building", name: t.name, x: s.x, z: s.z };
    const line = rc.route(graph, spawn, goal);
    assert.ok(line.ok, line.reason);
    for (let k = 1; k < line.pts.length; k++) {
      for (let q = 0; q <= 40; q++) {
        const x = line.pts[k - 1][0] + ((line.pts[k][0] - line.pts[k - 1][0]) * q) / 40;
        const z = line.pts[k - 1][1] + ((line.pts[k][1] - line.pts[k - 1][1]) * q) / 40;
        assert.ok(!zones.some((zn) => inRing(x, z, zn.ring)), `${t.name}: the line enters a fenced site at ${x.toFixed(1)}, ${z.toFixed(1)}`);
      }
    }
    const r = await walkTo(spawn, goal, { seconds: 900 });
    assert.ok(r.ok, `${t.name}: ${r.why}: stopped at ${r.at.x.toFixed(1)}, ${r.at.z.toFixed(1)}, ${r.nearest.toFixed(1)} m short`);
  }
});

test("stand-in: the walker is told in plain words where the place is and how near the map can take them", async () => {
  const { standInWords } = await import(WF);
  const fence = standInWords("Main Hospital Valet", { inside: "zone", name: "California Tower Construction", short: 10.4 });
  assert.strictEqual(fence.opening, "Main Hospital Valet is inside a fenced construction site, California Tower Construction. I'll guide you to the nearest point outside the fence.");
  assert.strictEqual(fence.arrived(10.4), "This is as close as the map can take you to Main Hospital Valet. It is about 10 metres further on, inside the fenced construction site.");
  assert.strictEqual(fence.summary, "to the nearest point outside the fence");
  assert.strictEqual(fence.beacon, "Nearest point to Main Hospital Valet");
  const wall = standInWords("Main Hospital Bike Locker", { inside: "building", name: "Parking 3", short: 22.7 });
  assert.strictEqual(wall.opening, "Main Hospital Bike Locker is inside Parking 3, and the map has no way in. I'll guide you to the nearest point outside it.");
  assert.strictEqual(wall.arrived(23.2), "This is as close as the map can take you to Main Hospital Bike Locker. It is about 23 metres further on, inside Parking 3.");
  assert.strictEqual(wall.summary, "to the nearest point outside Parking 3");
  const unnamed = standInWords("A locker", { inside: "building", name: null, short: 12 });
  assert.strictEqual(unnamed.opening, "A locker is inside a building, and the map has no way in. I'll guide you to the nearest point outside it.");
  assert.strictEqual(unnamed.arrived(12), "This is as close as the map can take you to A locker. It is about 12 metres further on, inside the building.");
  assert.strictEqual(unnamed.summary, "to the nearest point outside the building");
  for (const w of [fence, wall, unnamed]) for (const s of [w.opening, w.arrived(9)]) assert.ok(!/official|preview|beta|test/i.test(s));
});
