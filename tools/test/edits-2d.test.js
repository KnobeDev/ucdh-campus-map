// The 2D map with published edits: combined into the site data before the map's records are
// made (site-data.js withEdits, as app.jsx's boot does), with the start-date rule deciding
// what routes go round and what is only listed.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const { ROOT, loadSiteMap, inRing } = require("./map2d-harness.js");
const E = require(path.join(ROOT, "campus-edits.js"));
const L = require(path.join(ROOT, "campus-edits-loader.js"));
const SiteData = require(path.join(ROOT, "site-data.js"));
const SITE = JSON.parse(fs.readFileSync(path.join(ROOT, "3d", "campus-data.site.json"), "utf8"));
const BOUNDS = L.boundsOf(SITE.meta.frame2d, 919, 792);
const r2 = (v) => Math.round(v * 100) / 100;
const read = (closures = [], events = []) => {
  const r = E.parse({ schema: 1, closures, events }, { bounds: BOUNDS });
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r.doc;
};
/** Does the drawn line pass through the ring (frame units) anywhere? Checked every half unit. */
function crosses(points, ring) {
  const pts = Array.from(points);
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.5));
    for (let k = 0; k <= steps; k++) if (inRing([a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps], ring)) return true;
  }
  return false;
}

test("the 2D map's date rule is the shared one, day for day", () => {
  const { win } = loadSiteMap();
  for (const z of [{ startDate: "2027-02-01", endDate: "2027-06-30" }, { startDate: null, endDate: "2027-06-30" }, { startDate: "2027-02-01", endDate: null }, {}, { endDate: "2030-12-31" }]) {
    for (const day of ["2026-12-31", "2027-01-31", "2027-02-01", "2027-06-30", "2027-07-01", "2031-01-01"]) {
      assert.strictEqual(win.zoneState(z, day), E.closureState(z, day), `${JSON.stringify(z)} on ${day}`);
    }
  }
});

test("with nothing published the 2D map is the release's: same closures, same records, no events", () => {
  const plain = SiteData.withEdits(SITE, { status: "off", doc: null }, E);
  assert.deepStrictEqual(plain.data.construction.map(({ source, ...z }) => z), SITE.construction);
  assert.deepStrictEqual(plain.data.points, SITE.points);
  assert.deepStrictEqual([plain.events, plain.skipped], [[], []]);
  assert.strictEqual(SiteData.withEdits(SITE, { status: "ok", doc: E.empty() }, null).data, SITE, "without the shared script: the data as it is");
  const { win } = loadSiteMap({ today: "2026-12-30" });
  assert.deepStrictEqual(Array.from(win.CONSTRUCTION_ZONES, (z) => z.id).sort(), SITE.construction.map((z) => z.id).sort(), "today's closures are all in force, as before");
  assert.strictEqual(win.UPCOMING_ZONES.length, 0);
  // the local editor works on every zone that has not ended, started or not
  const later = loadSiteMap({ doc: read([{ id: "cz_later", name: "Later", startDate: "2027-06-01", ring: [[100, 50], [140, 50], [140, 90], [100, 90]] }]), today: "2026-12-30" }).win;
  assert.ok(Array.from(later.EDITABLE_ZONES, (z) => z.id).includes("cz_later") && !Array.from(later.CONSTRUCTION_ZONES, (z) => z.id).includes("cz_later"));
  for (const f of ["edit-toolbar.jsx", "edit-overlay.jsx"]) assert.match(fs.readFileSync(path.join(ROOT, f), "utf8"), /window\.EDITABLE_ZONES/, f);
});

test("a published closure across a walk: the 2D route goes round it from its first day to its last, and not before or after", () => {
  const open = loadSiteMap({ today: "2027-03-01" });
  const before = open.win.buildRoute("B_P3", "B_L");
  assert.ok(before, "a route with no closure");
  // a closure 30 m square round the middle of that walk, given in metres as the editor gives it
  const pts = Array.from(before.points);
  const mid = pts[Math.floor(pts.length / 2)];
  const f = SITE.meta.frame2d;
  const mx = f.x0 + mid.x * f.metresPerUnit;
  const mz = f.z0 + mid.y * f.metresPerUnit;
  const ring = [[mx - 15, mz - 15], [mx + 15, mz - 15], [mx + 15, mz + 15], [mx - 15, mz + 15]].map((p) => p.map(r2));
  const doc = read([{ id: "cz_walk1", name: "Walk closed", notes: "Use the other side.", startDate: "2027-02-01", endDate: "2027-06-30", affects: ["L"], ring }]);
  const px = (win) => Array.from(win.CONSTRUCTION_ZONES.concat(win.UPCOMING_ZONES)).find((z) => z.id === "cz_walk1").points;

  for (const day of ["2027-02-01", "2027-03-01", "2027-06-30"]) {
    const { win } = loadSiteMap({ doc, today: day });
    const zone = Array.from(win.CONSTRUCTION_ZONES).find((z) => z.id === "cz_walk1");
    assert.ok(zone, `${day}: in force`);
    assert.strictEqual(zone.name, "Walk closed");
    assert.ok(crosses(before.points, px(win)), "the walk crossed that ground");
    const r = win.buildRoute("B_P3", "B_L");
    assert.ok(r, `${day}: there is still a way`);
    assert.ok(!crosses(r.points, px(win)), `${day}: the route still crosses the closure`);
  }
  {
    const { win } = loadSiteMap({ doc, today: "2027-01-31" });
    assert.ok(!Array.from(win.CONSTRUCTION_ZONES).some((z) => z.id === "cz_walk1"), "the day before: not in force");
    assert.deepStrictEqual(Array.from(win.UPCOMING_ZONES, (z) => z.id), ["cz_walk1"], "listed as still to start");
    const r = win.buildRoute("B_P3", "B_L");
    assert.ok(crosses(r.points, px(win)), "and it blocks nothing: the route is the one with no closure");
    assert.strictEqual(r.totalFt, before.totalFt);
  }
  {
    const { win } = loadSiteMap({ doc, today: "2027-07-01" });
    assert.ok(![...win.CONSTRUCTION_ZONES, ...win.UPCOMING_ZONES].some((z) => z.id === "cz_walk1"), "the day after: gone from both lists");
    assert.strictEqual(win.buildRoute("B_P3", "B_L").totalFt, before.totalFt);
  }
});

test("a route that starts or ends inside a closure says so, and one that only goes round it does not", () => {
  const f = SITE.meta.frame2d;
  const open = loadSiteMap({ today: "2027-03-01" }).win;
  assert.strictEqual(open.buildRoute("B_P3", "B_L").closedEnds.length, 0);
  const end = Array.from(open.buildRoute("B_P3", "B_L").points).at(-1).node;
  const at = [f.x0 + end.x * f.metresPerUnit, f.z0 + end.y * f.metresPerUnit];
  const round = [[-20, -20], [20, -20], [20, 20], [-20, 20]].map(([x, z]) => [r2(at[0] + x), r2(at[1] + z)]);
  const doc = read([{ id: "cz_round1", name: "Yard work", startDate: "2027-02-01", endDate: "2027-06-30", ring: round }]);
  const { win } = loadSiteMap({ doc, today: "2027-03-01" });
  const words = [`${end.building.name} is inside a closed area: Yard work.`];
  assert.deepStrictEqual(Array.from(win.buildRoute("B_P3", "B_L").closedEnds), words, "the destination");
  assert.deepStrictEqual(Array.from(win.buildRoute("B_L", "B_P3").closedEnds), words, "the start");
  assert.strictEqual(loadSiteMap({ doc, today: "2027-01-31" }).win.buildRoute("B_P3", "B_L").closedEnds.length, 0, "not before it starts");
});

test("a closure given in metres lands on the 2D map where the 3D map has it", () => {
  const ring = [[100, 50], [140, 50], [140, 90], [100, 90]];
  const { win } = loadSiteMap({ doc: read([{ id: "cz_place", name: "Placed", ring }]), today: "2027-03-01" });
  const zone = Array.from(win.CONSTRUCTION_ZONES).find((z) => z.id === "cz_place");
  const f = SITE.meta.frame2d;
  ring.forEach(([x, z], i) => {
    assert.ok(Math.abs(zone.points[i][0] - (x - f.x0) / f.metresPerUnit) <= 0.06, "x");
    assert.ok(Math.abs(zone.points[i][1] - (z - f.z0) / f.metresPerUnit) <= 0.06, "y");
  });
});

test("a shipped closure switched off stops blocking; one changed takes the new outline", () => {
  const plant = SITE.construction.find((z) => z.id === "cz_cp_2026");
  const replaces = { id: plant.id, shippedHash: E.shippedHash(plant) };
  let { win } = loadSiteMap({ doc: read([{ id: "cz_off11", replaces, removed: true }]), today: "2027-03-01" });
  assert.ok(!Array.from(win.CONSTRUCTION_ZONES).some((z) => z.id === plant.id));
  ({ win } = loadSiteMap({ doc: read([{ id: "cz_new11", name: "Plant yard", ring: [[100, 50], [140, 50], [140, 90], [100, 90]], endDate: "2030-12-31", endYearOnly: true, replaces }]), today: "2027-03-01" }));
  const z = Array.from(win.CONSTRUCTION_ZONES).find((x) => x.id === plant.id);
  assert.deepStrictEqual([z.name, z.points.length, z.endYearOnly], ["Plant yard", 4, true]);
});

test("events: each one still to end is on its place and in the Events list, soonest first", () => {
  const poi = SITE.points.pois[0];
  const events = [
    { id: "ev_late1", title: "Blood drive", note: "Bring ID", starts: "2027-03-20T10:00", ends: "2027-03-20T14:00", place: "S" },
    { id: "ev_fair1", title: "<b>Health fair</b>", note: "", starts: "2027-03-14T09:00", ends: "2027-03-14T15:00", place: poi.id },
    { id: "ev_gone1", title: "Old", note: "", starts: "2027-03-01T09:00", ends: "2027-03-01T10:00", place: poi.id },
    { id: "ev_lost1", title: "Nowhere", note: "", starts: "2027-04-01T09:00", ends: "2027-04-01T10:00", place: "no_such_place" },
  ];
  const out = SiteData.withEdits(SITE, { status: "ok", doc: read([], events) }, E, "2027-03-10T08:00");
  assert.deepStrictEqual(out.events.map((e) => [e.id, e.placeName, e.when]), [
    ["ev_fair1", poi.name, "14 March 2027, 9:00 am to 3:00 pm"],
    ["ev_late1", SITE.buildings.find((b) => b.code === "S").name, "20 March 2027, 10:00 am to 2:00 pm"],
    ["ev_lost1", null, "1 April 2027, 9:00 am to 10:00 am"],
  ]);
  assert.deepStrictEqual(out.data.points.pois.find((p) => p.id === poi.id).events, [{ title: "<b>Health fair</b>", when: "14 March 2027, 9:00 am to 3:00 pm", note: "" }]);
  assert.deepStrictEqual(SITE.points.pois[0].events || [], [], "the release's data is never modified");
  const { win } = loadSiteMap({ doc: read([], events), today: "2027-03-10" });
  assert.deepStrictEqual(Array.from(win.POIS).find((p) => p.id === poi.id).events.map((e) => e.title), ["<b>Health fair</b>"], "kept as text; React writes it as text");
  assert.strictEqual(win.CAMPUS_EVENTS.length, 3);
  assert.strictEqual(Array.from(win.BUILDINGS).length, loadSiteMap().win.BUILDINGS.length, "an event changes no record but its place's");
});

test("the 2D page: shared scripts first, edits combined before the records are made, names written as text", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const order = ["map-mode.js?v=", "campus-edits.js?v=", "campus-edits-loader.js?v=", "site-data.js?v=", "app.jsx?v="].map((s) => html.indexOf(s));
  assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), "in that order");
  const app = fs.readFileSync(path.join(ROOT, "app.jsx"), "utf8");
  assert.ok(app.indexOf("window.SiteData.withEdits(released, edits, E)") > 0);
  assert.ok(app.indexOf("window.SiteData.withEdits(released, edits, E)") < app.indexOf("window.SiteData.siteEdits(data"), "combined first");
  for (const f of ["app.jsx", "sidebar.jsx", "map.jsx"]) {
    assert.ok(!/dangerouslySetInnerHTML|innerHTML/.test(fs.readFileSync(path.join(ROOT, f), "utf8")), `${f}: no published text is ever parsed as markup`);
  }
  // an open map is offered a reload; nothing reloads or redraws by itself
  assert.match(app, /onClick=\{\(\) => window\.location\.reload\(\)\}>\{w\.reload\}/);
  assert.strictEqual((app.match(/location\.reload\(\)/g) || []).length, 2, "the two buttons a person presses, and nothing else");
});
