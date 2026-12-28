// The bus stops both maps list are OpenStreetMap's, not placed by hand (owner, 2026-12-27).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const { campusBusStops, stopName, toNearestOutline, NEAR_CAMPUS_M } = require("../lib/bus-stops");
const { loadCurated } = require("../lib/curated");
const { lonLatToEnu } = require("../lib/georef");

const ROOT = path.join(__dirname, "..", "..");
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8"));
const OSM = read("ucdh-data/osm-sac.json");
const DATA = read("3d/campus-data.json");
const SITE = read("3d/campus-data.site.json");
const OSM_STOPS = new Map(OSM.elements.filter((e) => e.type === "node" && e.tags && e.tags.highway === "bus_stop").map((e) => [e.id, e]));

test("bus stops: data.jsx lists exactly the OpenStreetMap stops that stand by the campus", () => {
  // (through JSON: the rows come from another realm, where a plain object has another prototype)
  const listed = JSON.parse(JSON.stringify(loadCurated().win.BUS_STOPS));
  assert.deepStrictEqual(listed, campusBusStops(OSM, DATA.buildings), "run `node tools/list-bus-stops.js` and paste its rows into data.jsx");
  assert.strictEqual(listed.length, 16);
});

test("bus stops: none is placed by hand, and each stands where OpenStreetMap has it", () => {
  assert.strictEqual(DATA.points.busStops.length, 16);
  for (const s of DATA.points.busStops) {
    const m = /^bus_osm_(\d+)$/.exec(s.id);
    assert.ok(m, `${s.id} is an OpenStreetMap stop`);
    const el = OSM_STOPS.get(Number(m[1]));
    assert.ok(el, `${s.id} is in the extract`);
    const [x, z] = lonLatToEnu(el.lon, el.lat);
    // data.jsx keeps a tenth of a map pixel: about 0.2 m
    assert.ok(Math.hypot(s.x - x, s.z - z) < 0.5, `${s.id} is ${Math.hypot(s.x - x, s.z - z).toFixed(2)} m from OpenStreetMap's position`);
    assert.strictEqual(s.name, stopName(el.tags));
    assert.ok(s.name.startsWith(el.tags.name), "OpenStreetMap's own name leads");
  }
  assert.deepStrictEqual(SITE.points.busStops, DATA.points.busStops, "the site's data lists the same stops");
});

test("bus stops: the names tell the stops apart, and a stop on each side of a street says which way it runs", () => {
  const names = DATA.points.busStops.map((s) => s.name);
  assert.strictEqual(new Set(names).size, names.length, "no two stops share a name");
  assert.ok(names.includes("Stockton + X St Medcenter, northbound (SacRT)"));
  assert.ok(names.includes("Stockton + X St Medcenter, southbound (SacRT)"));
  assert.ok(names.includes("Y St & 45th St (Causeway Connection)"));
  assert.strictEqual(stopName({ name: "A + B" }), "A + B");
  assert.strictEqual(stopName({ name: "A + B", description: "Near the gate", network: "SacRT" }), "A + B (SacRT)", "only a direction is added");
});

test("bus stops: the campus's are those within 100 m of one of its own buildings; the rest stay off the lists", () => {
  assert.strictEqual(NEAR_CAMPUS_M, 100);
  const listed = new Set(DATA.points.busStops.map((s) => s.id));
  const distances = [...OSM_STOPS.values()].map((el) => {
    const [x, z] = lonLatToEnu(el.lon, el.lat);
    return { id: `bus_osm_${el.id}`, d: toNearestOutline(x, z, DATA.buildings) };
  });
  for (const { id, d } of distances) assert.strictEqual(listed.has(id), d <= NEAR_CAMPUS_M, `${id} at ${d.toFixed(0)} m`);
  // the line is not a close call: nothing stands between 75 m and 135 m
  assert.deepStrictEqual(distances.filter(({ d }) => d > 75 && d < 135), []);
  // the 3D map still shows the others as plain stops: every stop in its world is in the data
  const inWorld = new Set(DATA.osmBusStops.map((s) => `bus_osm_${s.osmId}`));
  for (const id of listed) assert.ok(inWorld.has(id), `${id} is among the 3D map's OpenStreetMap stops, so it is drawn once`);
  assert.ok(DATA.osmBusStops.length > listed.size);
});
