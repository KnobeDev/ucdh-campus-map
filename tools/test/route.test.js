// Tests for the pedestrian router (3d/route-core.js, a pure ES module).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const geom = require("../lib/geom");

const DATA = path.join(__dirname, "..", "..", "3d", "campus-data.json");
const CORE = pathToFileURL(path.join(__dirname, "..", "..", "3d", "route-core.js")).href;

const load = async () => ({ core: await import(CORE), data: JSON.parse(fs.readFileSync(DATA, "utf8")) });
const building = (data, code) => data.buildings.find((b) => b.code === code);
/** Metres from a point to the nearest edge of an outline. */
const distToRing = (ring, x, z) => Math.min(...ring.map(([ax, az], i) => {
  const [bx, bz] = ring[(i + 1) % ring.length];
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(ax + dx * t - x, az + dz * t - z);
}));

test("route: the graph joins OSM ways at shared junction nodes", async () => {
  const { core, data } = await load();
  const g = core.buildRouteGraph(data.paths, { construction: [], today: "2026-09-09" });
  assert.ok(g.nodes.length > 2500, `only ${g.nodes.length} nodes`);
  // Junctions exist: some nodes have three or more edges.
  const junctions = g.adj.filter((a) => a.length >= 3).length;
  assert.ok(junctions > 100, `only ${junctions} junction nodes — ways aren't joining`);
});

test("route: P3 to Cancer Center South is walkable and plausibly long", async () => {
  const { core, data } = await load();
  const g = core.buildRouteGraph(data.paths, { construction: data.construction, today: "2026-09-09" });
  const from = building(data, "P3").center;
  const to = building(data, "L").center;
  const r = core.route(g, from, to);
  assert.ok(r.ok, r.reason);
  const crow = Math.hypot(to.x - from.x, to.z - from.z);
  assert.ok(r.length >= crow, "a walking route can't be shorter than the crow flies");
  assert.ok(r.length < crow * 2.5, `route is ${r.length.toFixed(0)} m for ${crow.toFixed(0)} m as the crow flies`);
  assert.ok(r.pts.length > 5);
  assert.ok(core.describeLegs(r.legs).length >= 1);
});

test("route: step-free mode never uses steps", async () => {
  const { core, data } = await load();
  const g = core.buildRouteGraph(data.paths, { construction: [], today: "2026-09-09" });
  const stepSeg = g.segs.find((s) => s.kind === "steps");
  if (!stepSeg) return; // nothing to test against in this extract
  const a = g.nodes[stepSeg.a];
  const b = g.nodes[stepSeg.b];
  const r = core.route(g, { x: a[0], z: a[1] }, { x: b[0], z: b[1] }, { stepFree: true });
  if (r.ok) assert.ok(r.legs.every((l) => l.kind !== "steps"), "step-free route walked up steps");
});

test("route: an active construction zone cuts the edges under it; an expired one does not", async () => {
  const { core, data } = await load();
  const seg = data.paths.find((p) => p.kind === "foot" && p.pts.length >= 2);
  const [[ax, az], [bx, bz]] = seg.pts;
  const mx = (ax + bx) / 2;
  const mz = (az + bz) / 2;
  const ring = [[mx - 5, mz - 5], [mx + 5, mz - 5], [mx + 5, mz + 5], [mx - 5, mz + 5]];
  const active = core.buildRouteGraph(data.paths, { construction: [{ ring, endDate: "2026-12-31" }], today: "2026-09-09" });
  const expired = core.buildRouteGraph(data.paths, { construction: [{ ring, endDate: "2026-01-01" }], today: "2026-09-09" });
  assert.ok(active.zonesCut >= 1, "the active zone cut nothing");
  assert.strictEqual(expired.zonesCut, 0);
  assert.strictEqual(active.activeZones, 1);
  assert.strictEqual(expired.activeZones, 0);
});

test("route: the 2D expiry rule — a zone is active until its endDate has passed", async () => {
  const { core } = await load();
  assert.ok(core.isZoneActive({ endDate: "2026-09-09" }, "2026-09-09"));
  assert.ok(!core.isZoneActive({ endDate: "2026-09-08" }, "2026-09-09"));
  assert.ok(core.isZoneActive({ endDate: null }, "2026-09-09"));
});

test("route: with no day given, a zone lasts to the end of its last day on the campus's own calendar", async (t) => {
  const { core, data } = await load();
  const zone = { endDate: "2026-12-31" };
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-01T00:30:00Z") }); // 4:30 pm on 31 December in Sacramento
  assert.ok(core.isZoneActive(zone), "the zone ended at 4 pm on its last day");
  const [x, z] = data.paths.find((p) => p.kind === "foot").pts[0];
  const ring = [[x - 5, z - 5], [x + 5, z - 5], [x + 5, z + 5], [x - 5, z + 5]];
  assert.strictEqual(core.buildRouteGraph(data.paths, { construction: [{ ring, ...zone }] }).activeZones, 1);
  t.mock.timers.setTime(new Date("2027-01-01T08:00:00Z").getTime()); // midnight in Sacramento
  assert.ok(!core.isZoneActive(zone), "the zone outlived its last day");
});

test("route: a route to the Rehabilitation Hospital, the Broadway Building or the Center for Health and Technology ends at the building", async () => {
  const { core, data } = await load();
  const g = core.buildRouteGraph(data.paths, { construction: data.construction, today: "2026-12-26", obstacles: core.obstacleRings(data.buildings, data.context) });
  for (const code of ["BB", "F", "G"]) {
    const b = building(data, code);
    const r = core.route(g, { x: -320, z: -288 }, { ...b.center, code });
    assert.ok(r.ok, `${code}: ${r.reason}`);
    const [x, z] = r.pts[r.pts.length - 1];
    // inside the outline, or (a goal deep inside is stood in for by the ground at its wall) a step outside it
    const off = Math.min(...b.footprints.map((f) => (geom.contains(f.ring, [x, z]) ? 0 : distToRing(f.ring, x, z))));
    assert.ok(off < 2, `${code}: the route ends ${off.toFixed(1)} m off the building's outline`);
  }
});

test("route: the Central Utility Plant site is fenced through 2030, so routes go round it until the year is out", async () => {
  const { core } = await load();
  const site = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "3d", "campus-data.site.json"), "utf8"));
  const zone = site.construction.find((z) => z.id === "cz_cp_2026");
  assert.ok(zone, "the site data lost the Central Utility Plant closure");
  // The owner (2026-12-27): construction until 2030; only the year is known, so the day is a stand-in.
  assert.strictEqual(zone.endDate, "2030-12-31");
  assert.strictEqual(zone.endYearOnly, true, "visitors would read 31 December 2030, a day nobody has given");
  assert.ok(core.isZoneActive(zone, "2027-01-01"));
  assert.ok(core.isZoneActive(zone, "2030-12-31"));
  assert.ok(!core.isZoneActive(zone, "2031-01-01"));
  const withIt = core.buildRouteGraph(site.paths, { construction: [zone], today: "2030-12-31" });
  assert.strictEqual(withIt.activeZones, 1);
  assert.ok(withIt.zonesCut >= 1, "the fenced site cut no walkway, so routes would run through it");
});
