// The 2D map's walking routes (routing.jsx), on the site's data: the line drawn is one a
// visitor can walk. It never goes in one side of a building and out the other.
"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { loadSiteMap, solid, lengthInside, ringsOf, inRing, turnsOf } = require("./map2d-harness.js");

const { win, built } = loadSiteMap();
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

test("a route goes round a parking structure and round a neighbour's building; a flat car park is open ground", () => {
  const parking = Array.from(B).filter((b) => b.cat === "parking" && !b.marker);
  const structures = parking.filter((b) => b.solid).map((b) => solid(b.code, ringsOf(b)));
  const flat = parking.filter((b) => !b.solid).map((b) => solid(b.code, ringsOf(b)));
  assert.deepStrictEqual(structures.map((s) => s.code).sort(), ["P1", "P2", "P3", "P4", "P5", "P6"], "the six raised car parks");
  assert.deepStrictEqual(flat.map((s) => s.code), ["P7"], "and the one surface lot");
  const neighbours = (built.contextRings || []).map((ring, i) => solid(`neighbour ${i}`, [ring]));
  assert.ok(neighbours.length > 100, `the neighbourhood's buildings reach the router (${neighbours.length})`);

  let acrossTheLot = 0;
  for (const [from, to, r] of allRoutes()) {
    const ends = new Set([from.slice(2), to.slice(2)]); // a walk may start or end inside its own car park
    assert.deepStrictEqual(feetInside(r, structures, ends), [], `${from} to ${to} goes through a parking structure`);
    assert.deepStrictEqual(feetInside(r, CAMPUS, ends), [], `${from} to ${to} goes through a building`);
    assert.deepStrictEqual(feetInside(r, neighbours, new Set()), [], `${from} to ${to} goes through a neighbour's building`);
    if (feetInside(r, flat, ends).length) acrossTheLot++;
  }
  assert.ok(acrossTheLot > 0, "some walks still cross Parking 7's surface lot");
});

test("a walk is still the length of a walk with the car parks and the neighbours in the way", () => {
  const centre = (code) => win.buildingCentroid(B.find((b) => b.code === code));
  const ratios = allRoutes().filter(([from]) => from.startsWith("B_")).map(([from, to, r]) => {
    const a = centre(from.slice(2)), b = centre(to.slice(2));
    return { pair: `${from} to ${to}`, ratio: r.totalFt / Math.max(1, Math.hypot(a.cx - b.cx, a.cy - b.cy) * FT), ft: r.totalFt };
  });
  const sorted = ratios.map((r) => r.ratio).sort((p, q) => p - q);
  const median = sorted[Math.floor(sorted.length / 2)];
  assert.ok(median < 1.3, `the typical walk is near the straight line (median ${median.toFixed(2)})`);
  // The walks that go furthest round are the ones to a building on the far side of a long block.
  const far = ratios.filter((r) => r.ratio > 2.5 && r.ft > 600);
  assert.ok(far.length <= ratios.length * 0.02, `${far.length} of ${ratios.length} go far round, e.g. ${far.slice(0, 5).map((r) => `${r.pair} x${r.ratio.toFixed(1)}`).join(", ")}`);
  for (const r of ratios) assert.ok(r.ft < 12000, `${r.pair}: ${r.ft} ft`);
});

test("step by step: a turn is said where the walker turns, never for a slight bend, and the distances add up", () => {
  const TURN = 30; // degrees: less than this is straight on
  let doublingBack = 0;
  for (const [from, to, r] of allRoutes()) {
    const points = Array.from(r.points);
    const steps = Array.from(r.steps);
    const turns = turnsOf(points);
    assert.match(steps[0].text, /^Start at /, `${from} to ${to}`);
    assert.match(steps[steps.length - 1].text, /^Arrive at /, `${from} to ${to}`);
    const said = steps.slice(1, -1);
    const real = turns.filter((t) => Math.abs(t) >= TURN);
    assert.strictEqual(said.length, real.length, `${from} to ${to}: ${said.length} turns said for bends of ${turns.map(Math.round).join(", ")} degrees`);
    said.forEach((step, i) => assert.strictEqual(step.text, real[i] > 0 ? "Turn right" : "Turn left", `${from} to ${to}, step ${i + 2}`));
    // Each step carries the distance walked after it, so together they are the whole walk.
    const line = points.reduce((n, p, i) => (i ? n + Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) : 0), 0);
    const told = steps.reduce((n, step) => n + (step.dist || 0), 0);
    assert.ok(Math.abs(told - line) <= steps.length, `${from} to ${to}: the steps add up to ${Math.round(told)}, the line is ${Math.round(line)}`);
    assert.ok(Math.abs(r.totalFt - line * FT) <= 3, `${from} to ${to}: the total is the length of the line drawn`);
    if (turns.some((t) => Math.abs(t) > 150)) doublingBack++;
  }
  assert.strictEqual(doublingBack, 0, "no route turns back on itself");
});

test("step by step: Parking 3 to the MIND Institute is a handful of turns, not twenty", () => {
  const r = win.buildRoute("B_P3", "B_V2");
  assert.ok(r.steps.length >= 3 && r.steps.length <= 10, `${r.steps.length} steps: ${Array.from(r.steps).map((s) => s.text).join(" | ")}`);
});

test("a route is worked out quickly enough to wait for", () => {
  win.buildRoute("B_T", "B_A"); // the first one builds the walking grid
  const started = Date.now();
  const n = 40;
  for (const b of B.slice(0, n)) win.buildRoute("B_P3", `B_${b.code}`);
  const each = (Date.now() - started) / n;
  assert.ok(each < 100, `${Math.round(each)} ms a route`);
});

test("bus stops: a walk starts by the stop and under its name, and no other walk is drawn through a stop", () => {
  assert.strictEqual(win.BUS_STOPS.length, 16);
  for (const s of win.BUS_STOPS) {
    const r = win.buildRoute(`BUS_${s.id}`, "B_T");
    assert.ok(r, `${s.name}: a route to the Medical Center`);
    const first = Array.from(r.points)[0];
    const offFt = Math.hypot(first.x - s.x, first.y - s.y) * FT;
    // at the kerb by a building the stop is inside the building's margin: the start is the nearest clear ground
    assert.ok(offFt <= 40, `${s.name}: the walk starts ${Math.round(offFt)} ft from the stop`);
    assert.strictEqual(r.steps[0].text, `Start at ${s.name}`);
  }
  for (const [from, to, r] of allRoutes()) {
    const through = Array.from(r.points).slice(1).filter((p) => p.node && p.node.bus);
    assert.deepStrictEqual(through.map((p) => p.id), [], `${from} to ${to}`);
  }
  // a walk can end at a stop too (Swap from and to puts one in To), under its name
  for (const s of win.BUS_STOPS) {
    const back = win.buildRoute("B_T", `BUS_${s.id}`);
    assert.ok(back, `the Medical Center to ${s.name}`);
    const steps = Array.from(back.steps);
    assert.strictEqual(steps[steps.length - 1].text, `Arrive at ${s.name}`);
    const there = win.buildRoute(`BUS_${s.id}`, "B_T");
    // (the line is straightened from its start, so the two ways differ a little, as between two buildings)
    assert.ok(Math.abs(back.totalFt - there.totalFt) <= there.totalFt * 0.05, `${s.name}: ${back.totalFt} ft back, ${there.totalFt} ft there`);
  }
  assert.ok(win.buildRoute(`BUS_${win.BUS_STOPS[0].id}`, `BUS_${win.BUS_STOPS[5].id}`), "stop to stop");
  // and a point of interest is named too, not "Start at Start"
  const poi = win.POIS.find((p) => p.name);
  assert.strictEqual(win.buildRoute(`POI_${poi.id}`, "B_T").steps[0].text, `Start at ${poi.name}`);
});
