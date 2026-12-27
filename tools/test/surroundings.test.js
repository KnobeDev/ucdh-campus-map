// The surrounding buildings (data.context: OpenStreetMap footprints no campus building claims,
// drawn unnamed) checked against the source data, so a building is drawn once, where it
// stands, as a building, and at a likely height.
//
//   run:  node --test tools/test/surroundings.test.js
//
// Review of 2026-12-16 (278 surrounding buildings): none is a duplicate of another, a parcel,
// a non-building way or inside a construction site. Two were campus-listed buildings drawn a
// second time (the Language Academy, the Employment Development office), and every house,
// garage, shed and hut stood two storeys tall.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const geom = require("../lib/geom");
const { matchBuildings } = require("../lib/match");
const { resolveHeight } = require("../lib/heights");

const ROOT = path.join(__dirname, "..", "..");
const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8"));
const FULL = read("3d/campus-data.json");
const SITE = read("3d/campus-data.site.json");
const DECISIONS = read("ucdh-data/join-decisions.json");
const OSM_TAGS = new Map(read("ucdh-data/osm-sac.json").elements.filter((e) => e.type === "way").map((e) => [e.id, e.tags || {}]));

/** Area two outlines share, in square metres (a 0.5 m grid over where their boxes meet). */
function shared(a, b) {
  const A = geom.bbox(a);
  const B = geom.bbox(b);
  const x0 = Math.max(A.minX, B.minX), x1 = Math.min(A.maxX, B.maxX);
  const z0 = Math.max(A.minZ, B.minZ), z1 = Math.min(A.maxZ, B.maxZ);
  if (x0 >= x1 || z0 >= z1) return 0;
  const step = 0.5;
  let n = 0;
  for (let x = x0 + step / 2; x < x1; x += step) for (let z = z0 + step / 2; z < z1; z += step) if (geom.contains(a, [x, z]) && geom.contains(b, [x, z])) n++;
  return n * step * step;
}
const crossesItself = (r) => {
  const side = (p, q, s) => Math.sign((q[0] - p[0]) * (s[1] - p[1]) - (q[1] - p[1]) * (s[0] - p[0]));
  const n = r.length;
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    const [a, b, c, d] = [r[i], r[(i + 1) % n], r[j], r[(j + 1) % n]];
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
  }
  return false;
};

// ---- the join: a footprint a person has said is a listed building ---------------------------

const square = (x, z, s) => [[x, z], [x + s, z], [x + s, z + s], [x, z + s]];
const curated = (code, name, ring) => ({ code, name, label: name, cat: "external", ring, center: geom.centroid(ring), area: geom.area(ring) });
const osmBuilding = (osmId, ring, name = null) => ({ osmId, name, building: "yes", levels: null, ring, center: geom.centroid(ring), area: geom.area(ring) });

test("join: a decided footprint is the building's, though the name and the overlap alone were too weak", () => {
  // The schematic box is 45 m north of the real, unnamed building and only clips its edge.
  const cur = [curated("EDD", "Employment Office", square(0, 0, 50))];
  const osm = { buildings: [osmBuilding(11, square(0, 45, 60)), osmBuilding(12, square(200, 0, 20))], areas: [] };
  const before = matchBuildings(cur, osm);
  assert.strictEqual(before.results[0].status, "unmatched", "left to itself the join is not convinced");
  assert.ok(before.unclaimed.some((b) => b.osmId === 11), "so the real building is drawn again as a neighbour");

  const after = matchBuildings(cur, osm, { pins: { EDD: 11 } });
  const r = after.results[0];
  assert.strictEqual(r.status, "matched");
  assert.strictEqual(r.evidence, "decision");
  assert.strictEqual(r.match.osmId, 11);
  assert.match(r.reason, /join-decisions/);
  assert.deepStrictEqual(after.unclaimed.map((b) => b.osmId), [12], "and it is no longer a neighbour");
});

test("join: a decision wins a footprint another building would have taken, and names a way that exists", () => {
  const cur = [curated("A", "Alpha Hall", square(0, 0, 40)), curated("B", "Beta Hall", square(100, 0, 40))];
  const osm = { buildings: [osmBuilding(1, square(2, 2, 40)), osmBuilding(2, square(100, 0, 40))], areas: [] };
  const r = matchBuildings(cur, osm, { pins: { B: 1 } });
  assert.strictEqual(r.results.find((x) => x.code === "B").match.osmId, 1);
  assert.notStrictEqual((r.results.find((x) => x.code === "A").match || {}).osmId, 1, "one footprint, one building");
  assert.throws(() => matchBuildings(cur, osm, { pins: { B: 999 } }), /B.*999.*not .*building/i, "a decision about a way the extract no longer has is an error, not a silent skip");
  assert.throws(() => matchBuildings(cur, osm, { pins: { ZZ: 1 } }), /ZZ/, "and so is one about a building that is not listed");
});

test("join decisions: each decided footprint says which way, why, when and who decided", () => {
  const pins = DECISIONS.footprints || {};
  assert.deepStrictEqual(Object.keys(pins).sort(), ["LA", "SED"]);
  for (const [code, d] of Object.entries(pins)) {
    assert.ok(Number.isInteger(d.osmId), code);
    assert.ok(OSM_TAGS.get(d.osmId) && OSM_TAGS.get(d.osmId).building, `${code}: way ${d.osmId} is a building in the extract`);
    assert.ok(d.evidence && d.evidence.length > 60, `${code}: the evidence`);
    assert.match(d.decided, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(d.decidedBy && d.decidedBy.length > 5, `${code}: who decided`);
    // the owner looked at each outline against its references on 2026-12-16 and said yes
    assert.match(d.confirmed || "", /^\d{4}-\d{2}-\d{2}$/, `${code}: when the owner confirmed it`);
    assert.doesNotMatch(d.decidedBy, /not yet confirmed/, code);
  }
});

// ---- the generated data ------------------------------------------------------------------------

for (const [file, data] of [["campus-data.json", FULL], ["campus-data.site.json", SITE]]) {
  test(`${file}: the Language Academy and the Employment Development office stand once, on OpenStreetMap's outline`, () => {
    for (const [code, osmId] of [["LA", 791935709], ["SED", 907974975]]) {
      const b = data.buildings.find((x) => x.code === code);
      assert.deepStrictEqual(b.footprints.map((f) => [f.osmId, f.geomSource]), [[osmId, "osm"]], code);
      assert.notStrictEqual(b.marker, true, `${code} is not a signpost`);
      assert.ok(b.footprints[0].height > 0);
      assert.ok(geom.contains(b.footprints[0].ring, [b.center.x, b.center.z]), `${code}: its name and its Guide me target are on the building, not where the schematic box was`);
      assert.ok(!data.context.some((c) => c.osmId === osmId), `${code}: not drawn again as a neighbour`);
    }
  });

  test(`${file}: every building with an OpenStreetMap outline has its name and its Guide me target on that outline`, () => {
    // The schematic box of the Rehabilitation Hospital and of the Broadway Building stood 47 m
    // and 56 m from the building (the Broadway Building's across Broadway), and the Center for
    // Health and Technology's stood in the Education Building next door.
    const off = [];
    for (const b of data.buildings) {
      const osm = b.footprints.filter((f) => f.geomSource === "osm");
      if (osm.length && !osm.some((f) => geom.contains(f.ring, [b.center.x, b.center.z]))) off.push(b.code);
    }
    assert.deepStrictEqual(off, []);
    const g = data.buildings.find((b) => b.code === "G");
    const e = data.buildings.find((b) => b.code === "E");
    assert.ok(!e.footprints.some((f) => geom.contains(f.ring, [g.center.x, g.center.z])), "the Center for Health and Technology's centre is in the Education Building");
  });

  test(`${file}: no surrounding building stands in a campus building`, () => {
    const hits = [];
    for (const b of data.buildings) for (const f of b.footprints) {
      if (!(f.height > 0)) continue; // a lawn or a surface car park is ground, not a building
      for (const c of data.context) {
        const m2 = shared(f.ring, c.ring);
        if (m2 > 1) hits.push(`${c.osmId} in ${b.code} (${f.geomSource}): ${m2.toFixed(0)} m2`);
      }
    }
    assert.deepStrictEqual(hits, []);
  });
}

test("the surrounding buildings: each a building, once, with a plain outline, and none on a building site", () => {
  const ctx = FULL.context;
  assert.ok(ctx.length > 200, `${ctx.length} surrounding buildings`);
  assert.strictEqual(new Set(ctx.map((c) => c.osmId)).size, ctx.length, "no way twice");
  const faults = [];
  for (const c of ctx) {
    const tags = OSM_TAGS.get(c.osmId);
    if (!tags || !tags.building) faults.push(`${c.osmId}: not a building in the extract`);
    else if (/^(no|construction|ruins|collapsed|proposed|demolished)$/.test(tags.building)) faults.push(`${c.osmId}: building=${tags.building}`);
    else if (Object.keys(tags).some((k) => /^(demolished|razed|removed|destroyed|proposed|planned):/.test(k))) faults.push(`${c.osmId}: tagged as gone or not yet built`);
    if (geom.area(c.ring) < 8) faults.push(`${c.osmId}: ${geom.area(c.ring).toFixed(1)} m2 is not a building`);
    if (crossesItself(c.ring)) faults.push(`${c.osmId}: its outline crosses itself`);
    for (const z of FULL.construction) if (shared(c.ring, z.ring) > 1) faults.push(`${c.osmId}: inside the site "${z.name}"`);
  }
  for (let i = 0; i < ctx.length; i++) for (let j = i + 1; j < ctx.length; j++) {
    if (shared(ctx[i].ring, ctx[j].ring) > 1) faults.push(`${ctx[i].osmId} and ${ctx[j].osmId} overlap`);
  }
  assert.deepStrictEqual(faults, []);
});

// ---- heights -----------------------------------------------------------------------------------

// The owner, 2026-12-16, on the approval page ("Map wall and building approvals"): houses stay
// one storey, "but two for the 33 houses of 150 m² or more"; the apartment block the same change
// had raised to three storeys goes "back to 2 storeys".
test("heights: a surrounding garage, shed, hut or small house is one storey; a house of 150 m² or more is two", () => {
  for (const tag of ["house", "garage", "shed", "hut"]) {
    assert.deepStrictEqual(resolveHeight({ osmTag: tag, cat: "external", context: true, area: 120 }), { floors: 1, height: 3.4, heightSource: "estimated" }, tag);
  }
  assert.deepStrictEqual(resolveHeight({ osmTag: "house", cat: "external", context: true, area: 150 }), { floors: 2, height: 6.8, heightSource: "estimated" });
  assert.strictEqual(resolveHeight({ osmTag: "house", cat: "external", context: true, area: 149.9 }).floors, 1);
  assert.strictEqual(resolveHeight({ osmTag: "house", cat: "external", context: true }).floors, 1, "a house of unknown size is one storey");
  // only a house: a big garage or shed is still one storey
  for (const tag of ["garage", "shed", "hut"]) assert.strictEqual(resolveHeight({ osmTag: tag, cat: "external", context: true, area: 400 }).floors, 1, tag);
  assert.strictEqual(resolveHeight({ osmTag: "yes", cat: "external", context: true }).floors, 2);
  assert.strictEqual(resolveHeight({ osmTag: "school", cat: "external", context: true }).floors, 2);
  assert.strictEqual(resolveHeight({ osmTag: "apartments", cat: "external", context: true }).floors, 2);
  assert.strictEqual(resolveHeight({ osmTag: "never-heard-of-it", cat: "external", context: true }).floors, 2);
  // what OpenStreetMap states still comes first
  assert.strictEqual(resolveHeight({ osmTag: "house", cat: "external", context: true, levels: 1, area: 300 }).floors, 1);
  assert.strictEqual(resolveHeight({ osmTag: "house", cat: "external", context: true, levels: 2 }).floors, 2);
  // a campus-listed building is not a neighbour: its category decides, as before
  assert.strictEqual(resolveHeight({ osmTag: "house", cat: "external" }).floors, 2);
  assert.strictEqual(resolveHeight({ osmTag: "house", cat: "clinic" }).floors, 3);
});

test("the surrounding buildings: garages, sheds, huts and houses under 150 m² stand one storey, larger houses two", () => {
  const low = FULL.context.filter((c) => ["house", "garage", "shed", "hut"].includes(c.osmTag));
  assert.ok(low.length > 100, `${low.length} houses, garages, sheds and huts`);
  let big = 0;
  for (const c of low) {
    if (c.heightSource !== "estimated") continue;
    const two = c.osmTag === "house" && geom.area(c.ring) >= 150;
    if (two) big++;
    assert.strictEqual(c.floors, two ? 2 : 1, `${c.osmId} (${c.osmTag}, ${Math.round(geom.area(c.ring))} m²) is ${c.floors} storeys`);
  }
  assert.ok(big >= 30 && big <= 45, `${big} houses of 150 m² or more`);
  const block = FULL.context.find((c) => c.osmId === 791538110);
  assert.ok(block && block.osmTag === "apartments", "the apartment block north-west of the campus");
  assert.strictEqual(block.floors, 2);
  assert.deepStrictEqual(SITE.context, FULL.context, "the site's copy is the same list");
});
