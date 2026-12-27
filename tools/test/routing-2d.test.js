// The 2D map's walking routes (routing.jsx), on the site's data: the line drawn is one a
// visitor can walk. It never goes in one side of a building and out the other.
"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { loadSiteMap, solid, lengthInside, ringsOf, inRing } = require("./map2d-harness.js");

const { win } = loadSiteMap();
const B = win.BUILDINGS;
const FT = win.MAP_SCALE.ftPerPx;
/** Further than this inside a building is through it, not a brush with a corner. */
const THROUGH_FT = 15;

/** Every place a walk can start from, and every building it can end at. */
const STARTS = [
  ...B.map((b) => `B_${b.code}`),
  ...win.SHUTTLE_STOPS.map((s) => `S_${s.id}`),
  ...win.BUS_STOPS.map((s) => `BUS_${s.id}`),
  ...win.POIS.map((p) => `POI_${p.id}`),
];
/** The campus buildings a route goes round: all but markers, car parks and open grounds. */
const CAMPUS = B.filter((b) => !b.marker && b.cat !== "parking" && b.cat !== "amenity").map((b) => solid(b.code, ringsOf(b)));

/** Every route from every start to every building: [from, to, route]. Worked out once. */
let all = null;
function allRoutes() {
  if (all) return all;
  all = [];
  for (const from of STARTS) {
    for (const b of B) {
      const to = `B_${b.code}`;
      if (to !== from) all.push([from, to, win.buildRoute(from, to)]);
    }
  }
  return all;
}
/** The building centres a route passes on its way (its two ends aside), as "B_T B_U". */
const centresOnTheWay = (route) => Array.from(route.points).slice(1, -1).filter((p) => p.node && p.node.building).map((p) => p.id).join(" ");
const feetInside = (route, solids, skip) => Object.entries(lengthInside(Array.from(route.points), solids, skip))
  .map(([code, len]) => [code, Math.round(len * FT)]).filter(([, ft]) => ft > THROUGH_FT);

test("Building K to the California Tower goes round the Medical Center, not through it", () => {
  const r = win.buildRoute("B_K", "B_U");
  assert.ok(r, "a route is found");
  assert.strictEqual(centresOnTheWay(r), "", "no other building's centre is on the way");
  const medicalCenter = CAMPUS.filter((s) => s.code === "T");
  assert.deepStrictEqual(feetInside(r, medicalCenter, new Set()), []);
  assert.ok(r.totalFt > 1700 && r.totalFt < 2600, `the walk round is ${r.totalFt} ft (it was 1,661 ft straight through)`);
});

test("a building's centre, where its name, its pin and its routes go, is inside its own outline", () => {
  const off = Array.from(B).filter((b) => !b.marker).filter((b) => {
    const c = win.buildingCentroid(b);
    return !ringsOf(b).some((ring) => inRing([c.cx, c.cy], ring));
  });
  // The California Tower, Betty Irene Moore Hall and Aggie Square's Anova are L-shaped: the
  // average of their corners is outside them (for the California Tower, inside the Medical Center).
  assert.deepStrictEqual(off.map((b) => b.code), []);
  // A plain box keeps the centre it had.
  const box = win.buildingCentroid({ x: 10, y: 20, w: 40, h: 60 });
  assert.deepStrictEqual([box.cx, box.cy], [30, 50]);
  const square = win.buildingCentroid({ points: [[0, 0], [10, 0], [10, 10], [0, 10]] });
  assert.deepStrictEqual([square.cx, square.cy], [5, 5]);
});

test("no route uses a building's centre as a way through, and every place is still reached", () => {
  for (const [from, to, r] of allRoutes()) {
    assert.ok(r && r.totalFt > 0, `${from} to ${to}: no route`);
    assert.strictEqual(centresOnTheWay(r), "", `${from} to ${to} passes through a building's centre`);
  }
});

test("a route is worked out quickly enough to wait for", () => {
  win.buildRoute("B_T", "B_A"); // the first one builds the walking grid
  const started = Date.now();
  const n = 40;
  for (const b of B.slice(0, n)) win.buildRoute("B_P3", `B_${b.code}`);
  const each = (Date.now() - started) / n;
  assert.ok(each < 100, `${Math.round(each)} ms a route`);
});
