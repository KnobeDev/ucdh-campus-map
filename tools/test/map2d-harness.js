// Shared by the 2D map's unit tests (not a test itself): the app's plain-script parts
// (data.jsx, edit-store.jsx, route-pins.jsx, routing.jsx: none holds JSX) run in a vm with the
// site's data file loaded the way app.jsx's boot loads it, and measures of a route line.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..", "..");
const SiteData = require(path.join(ROOT, "site-data.js"));
const MapMode = require(path.join(ROOT, "map-mode.js"));

/**
 * The site build's 2D app, as far as routing goes. Returns its `window`.
 * @param {object} [opts]
 * @param {object} [opts.doc] a published-edits document, combined in as app.jsx's boot does
 * @param {string} [opts.today] the campus day the map believes it is (YYYY-MM-DD)
 */
function loadSiteMap({ doc = null, today = null } = {}) {
  const mem = new Map();
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const win = { console, setTimeout, clearTimeout, navigator: { userAgent: "node" } };
  win.window = win;
  win.globalThis = win;
  win.React = { useState: (v) => [v, () => {}], useEffect: () => {}, useRef: () => ({ current: null }), useMemo: (f) => f(), useCallback: (f) => f, createElement: () => null, Fragment: "f" };
  win.MapMode = { current: { site: true, editor: false, storedEdits: false, drawnBasemap: true, floorPlans: false }, storage: () => storage, campusToday: today ? () => today : MapMode.campusToday };
  win.document = { addEventListener() {}, documentElement: { setAttribute() {} } };
  win.addEventListener = () => {};
  win.dispatchEvent = () => {};
  win.CustomEvent = function CustomEvent() {};
  const ctx = vm.createContext(win);
  for (const f of ["data.jsx", "edit-store.jsx", "route-pins.jsx", "routing.jsx"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f });
  }
  // edit-overlay.jsx holds JSX, so only its plain shape helpers (buildingPath, buildingCentroid,
  // buildingBBox) are run: the ones routing.jsx and the sidebar call.
  const overlay = fs.readFileSync(path.join(ROOT, "edit-overlay.jsx"), "utf8");
  const from = overlay.indexOf("// ---- Building shape helpers ----");
  const to = overlay.indexOf("window.EditOverlay = EditOverlay;");
  if (from < 0 || to < from) throw new Error("edit-overlay.jsx: the shape helpers were not found");
  vm.runInContext(overlay.slice(from, to), ctx, { filename: "edit-overlay.jsx (shape helpers)" });

  // map.jsx keeps its label rules in a part with no JSX, between two marker lines.
  const map = fs.readFileSync(path.join(ROOT, "map.jsx"), "utf8");
  const labelsFrom = map.indexOf("// ---- Map labels");
  const labelsTo = map.indexOf("// ---- end of map labels ----");
  if (labelsFrom >= 0 && labelsTo > labelsFrom) vm.runInContext(map.slice(labelsFrom, labelsTo), ctx, { filename: "map.jsx (map labels)" });

  const released = JSON.parse(fs.readFileSync(path.join(ROOT, "3d", "campus-data.site.json"), "utf8"));
  const CampusEdits = require(path.join(ROOT, "campus-edits.js"));
  win.CampusEdits = CampusEdits;
  const combined = SiteData.withEdits(released, doc ? { status: "ok", doc } : { status: "off", doc: null }, CampusEdits, today ? `${today}T12:00` : undefined);
  const data = combined.data;
  win.CAMPUS_EVENTS = combined.events;
  const get = (name) => vm.runInContext(name, ctx);
  const built = SiteData.siteEdits(data, {
    buildings: get("BASE_BUILDINGS"), nodes: get("BASE_NODES"), edges: get("BASE_EDGES"), shuttle: get("BASE_SHUTTLE"), frame: get("MAP_IMG"),
  });
  win.editStore.loadSite(built.edits);
  if (!SiteData.applied(built, win.BUILDINGS)) throw new Error("the map's records did not take the site data");
  // as app.jsx's boot does
  win.BUS_STOPS = built.busStops;
  win.MAP_SCALE = built.scale;
  if (built.contextRings) win.CONTEXT_RINGS = built.contextRings;
  return { win, data, built };
}

/** Is [x, y] inside the ring (a list of [x, y])? */
function inRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

/** A solid to measure against: { code, rings } with its bounding box worked out once. */
function solid(code, rings) {
  const xs = rings.flat().map((p) => p[0]);
  const ys = rings.flat().map((p) => p[1]);
  return { code, rings, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
}

/** How far a line ({x, y} points, frame units) runs inside each solid: { code: length }. */
function lengthInside(points, solids, skip = new Set()) {
  const out = {};
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const c = points[i];
    const d = Math.hypot(c.x - a.x, c.y - a.y);
    const n = Math.max(1, Math.ceil(d * 2));
    for (let q = 0; q < n; q++) {
      const p = [a.x + ((c.x - a.x) * (q + 0.5)) / n, a.y + ((c.y - a.y) * (q + 0.5)) / n];
      for (const s of solids) {
        if (skip.has(s.code)) continue;
        if (p[0] < s.box[0] || p[0] > s.box[2] || p[1] < s.box[1] || p[1] > s.box[3]) continue;
        if (s.rings.some((r) => inRing(p, r))) out[s.code] = (out[s.code] || 0) + d / n;
      }
    }
  }
  return out;
}

/** The rings of a 2D building record. */
const ringsOf = (b) => (b.parts && b.parts.length ? b.parts : b.points ? [b.points] : []);

/** The signed turn at each inner point of a line, in degrees (right is positive on the map). */
function turnsOf(points) {
  const out = [];
  for (let i = 1; i + 1 < points.length; i++) {
    const a = Math.atan2(points[i].y - points[i - 1].y, points[i].x - points[i - 1].x);
    const b = Math.atan2(points[i + 1].y - points[i].y, points[i + 1].x - points[i].x);
    let t = ((b - a) * 180) / Math.PI;
    while (t > 180) t -= 360;
    while (t < -180) t += 360;
    out.push(t);
  }
  return out;
}

module.exports = { ROOT, loadSiteMap, inRing, solid, lengthInside, ringsOf, turnsOf };
