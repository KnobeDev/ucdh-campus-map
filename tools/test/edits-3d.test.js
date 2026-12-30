// 3d/edits.js and the 3D router with published edits: the closures an admin publishes on the
// site are combined into the map's data before anything is built, and the start-date rule
// decides what is fenced and what routes avoid.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");
const E = require(path.join(ROOT, "campus-edits.js"));
const L = require(path.join(ROOT, "campus-edits-loader.js"));
globalThis.CampusEdits = E; // what index.html's two classic scripts leave on the page
globalThis.CampusEditsLoader = L;
const SITE = JSON.parse(fs.readFileSync(path.join(ROOT, "3d", "campus-data.site.json"), "utf8"));
const mod = (name) => import(pathToFileURL(path.join(ROOT, "3d", name)).href);

const HASH = "c".repeat(64);
const CONFIG = { mode: "site", editsUrl: "/health-campus/api/edits" };
const answer = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) });
const building = (code) => SITE.buildings.find((b) => b.code === code);
const r2 = (v) => Math.round(v * 100) / 100;

/** A closure across the walk between two buildings: a box round the middle of the route with no closure there. */
async function closureAcross(core, fromCode, toCode) {
  const open = core.buildRouteGraph(SITE.paths, { construction: [], obstacles: core.obstacleRings(SITE.buildings, SITE.context), today: "2027-03-01" });
  const from = building(fromCode).center;
  const to = building(toCode).center;
  const before = core.route(open, from, to);
  assert.ok(before.ok, before.reason);
  const mid = before.pts[Math.floor(before.pts.length / 2)];
  const ring = [[mid[0] - 9, mid[1] - 9], [mid[0] + 9, mid[1] - 9], [mid[0] + 9, mid[1] + 9], [mid[0] - 9, mid[1] + 9]].map((p) => p.map(r2));
  return { from, to, before, mid, ring };
}
const inRing = (ring, p) => E.contains(ring, p);
/** Does the drawn line pass through the ring anywhere? Checked every half metre, not only at its corners. */
function crosses(pts, ring) {
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.5));
    for (let k = 0; k <= steps; k++) if (inRing(ring, [ax + ((bx - ax) * k) / steps, az + ((bz - az) * k) / steps])) return true;
  }
  return false;
}
const doc = (closures = [], events = []) => ({ schema: 1, closures, events });

test("the 3D router's date rule is the shared one, day for day", async () => {
  const core = await mod("route-core.js");
  const zones = [
    { startDate: "2027-02-01", endDate: "2027-06-30" }, { startDate: null, endDate: "2027-06-30" }, { startDate: "2027-02-01", endDate: null },
    {}, { startDate: "2027-02-01", endDate: "2027-02-01" }, { endDate: "2030-12-31", endYearOnly: true },
  ];
  for (const z of zones) {
    for (const day of ["2026-12-31", "2027-01-31", "2027-02-01", "2027-02-02", "2027-06-30", "2027-07-01", "2030-12-31", "2031-01-01"]) {
      const state = E.closureState(z, day);
      assert.strictEqual(core.isZoneActive(z, day), state === "active", `${JSON.stringify(z)} on ${day}`);
      assert.strictEqual(core.isZoneUpcoming(z, day), state === "upcoming", `${JSON.stringify(z)} on ${day}`);
    }
  }
});

test("today's routes do not change: both shipped closures started in 2026", async () => {
  const core = await mod("route-core.js");
  for (const z of SITE.construction) assert.ok(core.isZoneActive(z, "2026-12-30"), z.id);
  const g = core.buildRouteGraph(SITE.paths, { construction: SITE.construction, today: "2026-12-30" });
  assert.strictEqual(g.activeZones, SITE.construction.length);
});

test("with nothing published the map's data is the release's, with the same building sites", async () => {
  const edits = await mod("edits.js");
  for (const result of [{ status: "off", doc: null }, { status: "none", doc: null }, { status: "failed", doc: null }, { status: "ok", doc: E.empty() }, undefined]) {
    const data = edits.withEdits(SITE, result, SITE.meta.generated.slice(0, 10));
    assert.deepStrictEqual(data.construction.map(({ source, ...z }) => z), SITE.construction);
    assert.deepStrictEqual(data.buildings, SITE.buildings);
    assert.deepStrictEqual(data.events, []);
    assert.strictEqual(data.paths, SITE.paths, "everything else is passed through");
  }
});

test("a published closure across a walk: the route goes round it, from its first day to its last", async () => {
  const core = await mod("route-core.js");
  const edits = await mod("edits.js");
  const { from, to, before, ring } = await closureAcross(core, "P3", "L");
  assert.ok(crosses(before.pts, ring), "the walk crosses that ground with no closure");
  const bounds = L.boundsOf(SITE.meta.frame2d, 919, 792);
  const read = E.parse(doc([{ id: "cz_walk1", name: "Walk closed", startDate: "2027-02-01", endDate: "2027-06-30", ring }]), { bounds });
  assert.ok(read.ok, JSON.stringify(read.errors));
  const data = edits.withEdits(SITE, { status: "ok", doc: read.doc }, "2027-03-01");
  assert.strictEqual(data.construction.at(-1).source, "edit");
  const obstacles = core.obstacleRings(data.buildings, data.context);
  const routeOn = (day) => core.route(core.buildRouteGraph(data.paths, { construction: data.construction, obstacles, today: day }), from, to);

  for (const day of ["2027-02-01", "2027-03-01", "2027-06-30"]) {
    const r = routeOn(day);
    assert.ok(r.ok, `${day}: ${r.reason}`);
    assert.ok(!crosses(r.pts, ring), `${day}: the route still crosses the closure`);
    assert.notDeepStrictEqual(r.pts, before.pts, `${day}: it is another way`);
  }
  // not started yet, or over: it blocks nothing and the route is the one with no closure
  for (const day of ["2027-01-31", "2027-07-01"]) {
    const r = routeOn(day);
    assert.ok(r.ok && crosses(r.pts, ring), `${day}: the closure blocked a route outside its dates`);
    assert.ok(Math.abs(r.length - before.length) < 0.5, day);
  }
});

test("a closure narrower than any sampling step still cuts the walk it lies across", async () => {
  const core = await mod("route-core.js");
  // a trench 1 m wide and 26 m long, straight across a 30 m walk
  const trench = [[14.2, -13], [15.2, -13], [15.2, 13], [14.2, 13]];
  assert.strictEqual(E.parse({ schema: 1, closures: [{ id: "cz_trench", name: "Trench", ring: trench }], events: [] }).ok, true);
  const walk = [{ kind: "foot", name: null, pts: [[0, 0], [30, 0]] }];
  const cut = core.buildRouteGraph(walk, { construction: [{ id: "cz_trench", ring: trench }], today: "2027-03-01" });
  assert.strictEqual(cut.zonesCut, 1, "the walk is cut, though no 3 m step lands inside the trench");
  assert.strictEqual(core.buildRouteGraph(walk, { construction: [], today: "2027-03-01" }).zonesCut, 0);
  // exact at the edges: a line that only passes beside the trench is not cut, one touching its corner is
  assert.strictEqual(core.segmentEntersRing(0, 14, 30, 14, trench), false, "a metre past its end");
  assert.strictEqual(core.segmentEntersRing(0, 13, 30, 13, trench), true, "along its end wall");
  assert.strictEqual(core.segmentEntersRing(14.5, -5, 14.9, 5, trench), true, "wholly inside");
  assert.strictEqual(core.segmentEntersRing(0, 0, 14, 0, trench), false, "stops short");
  // and on the real campus: a 1 m trench across the middle of a real route is gone round
  const { from, to, before, mid } = await closureAcross(core, "P3", "L");
  const i = Math.floor(before.pts.length / 2);
  const a = before.pts[i - 1], b = before.pts[i];
  const along = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const ux = (b[0] - a[0]) / along, uz = (b[1] - a[1]) / along;
  const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const ring = [[-0.5, -20], [0.5, -20], [0.5, 20], [-0.5, 20]].map(([s, t]) => [r2(m[0] + ux * s - uz * t), r2(m[1] + uz * s + ux * t)]);
  const shut = core.buildRouteGraph(SITE.paths, { construction: [{ id: "cz_thin", ring }], obstacles: core.obstacleRings(SITE.buildings, SITE.context), today: "2027-03-01" });
  const after = core.route(shut, from, to);
  assert.ok(mid && after.ok, after.reason);
  for (let k = 0; k + 1 < after.pts.length; k++) {
    assert.strictEqual(core.segmentEntersRing(after.pts[k][0], after.pts[k][1], after.pts[k + 1][0], after.pts[k + 1][1], ring), false, `leg ${k} crosses the trench`);
  }
});

test("a closure still to start is listed as upcoming and never fenced", async () => {
  const core = await mod("route-core.js");
  const z = { id: "cz_soon1", name: "Soon", startDate: "2027-02-01", endDate: "2027-06-30", ring: [[0, 0], [20, 0], [20, 20], [0, 20]] };
  assert.deepStrictEqual([core.isZoneActive(z, "2027-01-15"), core.isZoneUpcoming(z, "2027-01-15")], [false, true]);
  assert.deepStrictEqual([core.isZoneActive(z, "2027-07-15"), core.isZoneUpcoming(z, "2027-07-15")], [false, false], "ended: neither");
  assert.strictEqual(E.datesText(z, "2027-01-15"), "Starts on 1 February 2027, until 30 June 2027");
  // layers.js keeps the two lists apart by exactly these two tests
  const src = fs.readFileSync(path.join(ROOT, "3d", "layers.js"), "utf8");
  assert.match(src, /const active = zones\.filter\(\(z\) => z\.ring\.length >= 3 && isZoneActive\(z, today\)\);/);
  assert.match(src, /const upcoming = zones\.filter\(\(z\) => z\.ring\.length >= 3 && isZoneUpcoming\(z, today\)\);/);
  assert.match(src, /for \(const z of active\) \{\s*fences\.push/, "only closures in force are fenced");
});

test("loadEdits: no address asks nothing; a good answer is read; a bad one never stops the map", async () => {
  const edits = await mod("edits.js");
  let asked = 0;
  const count = (fn) => async (...a) => { asked++; return fn(...a); };
  assert.strictEqual((await edits.loadEdits({ mode: "site", editsUrl: null }, SITE, { fetchImpl: count(() => answer(200, {})) })).status, "off");
  assert.strictEqual((await edits.loadEdits({ mode: "local" }, SITE, { fetchImpl: count(() => answer(200, {})) })).status, "off");
  assert.strictEqual(asked, 0);
  const good = await edits.loadEdits(CONFIG, SITE, { fetchImpl: count(() => answer(200, { version: 2, hash: HASH, doc: E.empty() })) });
  assert.deepStrictEqual([good.status, good.version], ["ok", 2]);
  assert.strictEqual((await edits.loadEdits(CONFIG, SITE, { fetchImpl: async () => answer(404, {}) })).status, "none");
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.strictEqual((await edits.loadEdits(CONFIG, SITE, { fetchImpl: async () => answer(503, {}) })).status, "failed");
    // a corner outside what the 2D map can draw is refused here too
    const far = doc([{ id: "cz_far11", name: "Far", ring: [[5000, 0], [5020, 0], [5020, 20], [5000, 20]] }]);
    assert.strictEqual((await edits.loadEdits(CONFIG, SITE, { fetchImpl: async () => answer(200, { version: 1, hash: HASH, doc: far }) })).status, "failed");
    // the shared scripts did not load: the release's data, and it says so
    globalThis.CampusEditsLoader = undefined;
    assert.strictEqual((await edits.loadEdits(CONFIG, SITE, { fetchImpl: count(() => answer(200, {})) })).status, "failed");
    globalThis.CampusEdits = undefined;
    const data = edits.withEdits(SITE, { status: "ok", doc: E.empty() });
    assert.deepStrictEqual([data.construction, data.buildings, data.events], [SITE.construction, SITE.buildings, []]);
    assert.strictEqual(edits.showing({ status: "off" }, SITE), null);
    assert.strictEqual(edits.watchEdits(CONFIG, SITE, null, () => {}), null);
    assert.deepStrictEqual(edits.eventsToList([{ id: "ev_x" }]), []);
  } finally {
    console.warn = warn;
    globalThis.CampusEdits = E;
    globalThis.CampusEditsLoader = L;
  }
});

test("an open map is told when the site has a newer version, and when it cannot tell it says nothing", async () => {
  const edits = await mod("edits.js");
  const ONE = { schema: 1, closures: [], events: [{ id: "ev_abc12", title: "Health fair", starts: "2027-03-14T09:00", ends: "2027-03-14T15:00", place: "S" }] };
  const first = { status: "ok", version: 1, hash: HASH, doc: E.parse(ONE).doc };
  const was = edits.showing(first, edits.withEdits(SITE, first, "2027-03-01"), "2027-03-01");
  assert.match(was, /^v1:c+\|/);
  let body = { version: 1, hash: HASH, doc: ONE };
  let status = 200;
  let told = 0;
  const doc0 = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  const warn = console.warn;
  console.warn = () => {};
  try {
    const w = edits.watchEdits(CONFIG, SITE, edits.showing(first, edits.withEdits(SITE, first)), () => { told++; }, { fetchImpl: async () => answer(status, body), doc: doc0, everyMs: 60000 });
    assert.strictEqual(await w.checkNow(), false, "the same version: nothing said");
    status = 503;
    assert.strictEqual(await w.checkNow(), false, "the site cannot be reached: nothing said");
    status = 200;
    body = { version: 2, hash: "d".repeat(64), doc: E.empty() };
    assert.strictEqual(await w.checkNow(), true, "version 2 withdrew the event");
    assert.strictEqual(told, 1);
    assert.strictEqual(await w.checkNow(), false, "told once");
    w.stop();
  } finally { console.warn = warn; }
  assert.strictEqual(edits.watchEdits({ mode: "site", editsUrl: null }, SITE, was, () => {}), null, "no address: nothing to watch");
});

test("events: listed in time order until they end, each with its place and times as text", async () => {
  const edits = await mod("edits.js");
  const poi = SITE.points.pois[0];
  const events = [
    { id: "ev_late1", title: "Blood drive", note: "Bring ID", starts: "2027-03-20T10:00", ends: "2027-03-20T14:00", place: "S" },
    { id: "ev_fair1", title: "Health fair", note: "Free screenings.", starts: "2027-03-14T09:00", ends: "2027-03-14T15:00", place: poi.id },
    { id: "ev_gone1", title: "Old", note: "", starts: "2027-03-01T09:00", ends: "2027-03-01T10:00", place: "nowhere" },
  ];
  assert.deepStrictEqual(edits.eventsToList(events, "2027-03-14T10:00").map((e) => e.id), ["ev_fair1", "ev_late1"]);
  assert.deepStrictEqual(edits.eventsToList(events, "2027-03-14T15:00").map((e) => e.id), ["ev_late1"], "gone at its end minute");
  assert.deepStrictEqual(edits.eventsToList(events, "2027-02-01T00:00").map((e) => e.id), ["ev_gone1", "ev_fair1", "ev_late1"]);
  assert.deepStrictEqual(edits.eventsToList(undefined), []);
  assert.strictEqual(edits.eventText(events[1], SITE), `Health fair, at ${poi.name}: 14 March 2027, 9:00 am to 3:00 pm. Free screenings.`);
  assert.strictEqual(edits.eventText(events[0], SITE), `Blood drive, at ${building("S").name}: 20 March 2027, 10:00 am to 2:00 pm. Bring ID.`);
  assert.strictEqual(edits.eventText(events[2], SITE), "Old: 1 March 2027, 9:00 am to 10:00 am.", "a place the map does not have is left out, not guessed");
  assert.deepStrictEqual(edits.eventPlace(events[0], SITE), { kind: "building", name: building("S").name, code: "S", x: building("S").center.x, z: building("S").center.z });
  assert.strictEqual(edits.eventPlace(events[2], SITE), null);
});

test("the 3D page loads the shared scripts before its own module, and writes names as text", () => {
  const html = fs.readFileSync(path.join(ROOT, "3d", "index.html"), "utf8");
  const order = ["../campus-edits.js?v=", "../campus-edits-loader.js?v=", 'type="module" src="main.js?v='].map((s) => html.indexOf(s));
  assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], "campus-edits.js, its loader, then main.js");
  const main = fs.readFileSync(path.join(ROOT, "3d", "main.js"), "utf8");
  assert.match(main, /const released = await res\.json\(\);\s*const edits = await loadEdits\(config, released\);\s*const data = withEdits\(released, edits\);/);
  assert.ok(main.indexOf("withEdits(released, edits)") < main.indexOf("buildBuildings(world"), "combined before anything is built");
  const editsSrc = fs.readFileSync(path.join(ROOT, "3d", "edits.js"), "utf8");
  for (const src of [main, editsSrc]) assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(src), "no published text is ever parsed as markup");
  for (const id of ["map-changed", "map-changed-text", "map-changed-reload", "map-changed-later", "upcoming-list", "upcoming-items", "events", "event-items", "info-events"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
});
