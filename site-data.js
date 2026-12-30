// The site build's map data: every position from 3d/campus-data.site.json, the file the 3D map
// reads (OpenStreetMap geometry joined to the curated building list by tools/gen-3d-data.js),
// and none from the official printed map or from outlines traced over it.
//
// The 2D app keeps all its data as base records (data.jsx) plus one "edits" document
// (edit-store.jsx): building shapes, the walking graph, stops, places, entrances, closures.
// Locally that document is the editor's saved file, drawn in the editor over the picture. On
// the site it is built here instead, from the data file:
//
//   - a building with an OpenStreetMap outline is drawn by it: `points` is its largest ring
//     (what the router and the label use) and `parts` every ring (what is drawn and clicked);
//   - a building OpenStreetMap lacks is a `marker` at its place. The site's data file has
//     already had every outline traced over the official map taken out (tools/site-data.js);
//     the same test is kept here, so a full data file handed to this by mistake draws none;
//   - a base building the data file no longer has is removed, and so is a hotspot the
//     editor never named ("New hotspot"): the 3D map treats those as bare ground, not places;
//   - the walking graph, shuttle and bus stops, places, entrances and closures are the data
//     file's, so the 2D and 3D maps agree to the metre.
//
// Positions are put in the 2D app's 919x792 drawing area by the frame the site's data file
// carries (meta.frame2d, made by tools/lib/site-campus-data.js): plain north-up, one scale,
// fitted to the campus. It owes nothing to the official picture or its calibration.
// A classic script.
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module && module.exports) { module.exports = api; return; } // node tests
  root.SiteData = api;
})(typeof window !== "undefined" ? window : this, function () {
  "use strict";

  // The site's copy of the campus data: the 3D map's file with every outline traced over the
  // official map already taken out (tools/site-data.js). The 3D map reads the same file.
  var DATA_URL = "3d/campus-data.site.json";
  var FT_PER_M = 3.28084;
  var MARKER_BOX = 14;          // frame units: the hit box of a building shown as a marker

  var isNum = function (v) { return typeof v === "number" && isFinite(v); };
  var round1 = function (n) { return Math.round(n * 10) / 10; };

  /** The data file's 2D frame as functions.
   *  @param frame {w, h, metresPerUnit, x0, z0}: px = (x - x0) / metresPerUnit, py = (z - z0) / metresPerUnit
   *  @returns {{toPx: (x: number, z: number) => [number, number], metresPerPx: number, ftPerPx: number, w: number, h: number}} */
  function projector(frame) {
    var ok = frame && isNum(frame.w) && isNum(frame.h) && isNum(frame.metresPerUnit) && isNum(frame.x0) && isNum(frame.z0)
      && frame.w > 0 && frame.h > 0 && frame.metresPerUnit > 0;
    if (!ok) throw new Error("the data file's frame for the 2D map is missing or malformed");
    var s = frame.metresPerUnit, x0 = frame.x0, z0 = frame.z0;
    return {
      toPx: function (x, z) { return [(x - x0) / s, (z - z0) / s]; }, // north-up: east is right, south is down
      metresPerPx: s,
      ftPerPx: s * FT_PER_M,
      w: frame.w,
      h: frame.h,
    };
  }

  function ringArea(ring) {
    var sum = 0;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    return Math.abs(sum) / 2;
  }

  function bbox(rings) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    rings.forEach(function (ring) {
      ring.forEach(function (p) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      });
    });
    return { x: minX, y: minY, w: round1(maxX - minX), h: round1(maxY - minY) };
  }

  /** One building's shape for the site map: its OpenStreetMap rings, or a marker. */
  function buildingShape(b, at) {
    var rings = (b.footprints || [])
      .filter(function (f) { return f.geomSource === "osm" && Array.isArray(f.ring) && f.ring.length >= 3; })
      .map(function (f) { return f.ring.map(function (p) { return at(p[0], p[1]); }); });
    if (rings.length === 0) {
      var c = at(b.center.x, b.center.z);
      return {
        marker: true, points: null,
        x: round1(c[0] - MARKER_BOX / 2), y: round1(c[1] - MARKER_BOX / 2), w: MARKER_BOX, h: MARKER_BOX,
      };
    }
    var main = rings.reduce(function (best, r) { return ringArea(r) > ringArea(best) ? r : best; });
    var box = bbox(rings);
    return { marker: false, points: main, parts: rings, x: box.x, y: box.y, w: box.w, h: box.h };
  }

  /** Whether a building can be put on the map: an OpenStreetMap ring, or a centre for a marker. */
  function placeable(b) {
    if (!b || typeof b.code !== "string") return false;
    var hasRing = (b.footprints || []).some(function (f) { return f.geomSource === "osm" && Array.isArray(f.ring) && f.ring.length >= 3; });
    return hasRing || (!!b.center && isNum(b.center.x) && isNum(b.center.z));
  }

  function buildingRecord(b, at) {
    var record = Object.assign({ name: b.name, label: b.label, cat: b.cat }, buildingShape(b, at));
    if (typeof b.type === "string") record.type = b.type;
    // Raised off the ground: a building, or a parking structure, which a walk goes round
    // (routing.jsx). A car park with a flat outline is a surface lot, and is walked across.
    if ((b.footprints || []).some(function (f) { return f.geomSource === "osm" && f.height > 0; })) record.solid = true;
    return record;
  }

  /** The editor names a freshly drawn hotspot "New hotspot" until someone names it
   *  (tools/lib/construction-cover.js treats it the same way): not a place to list. */
  function isPlaceholder(b) {
    return /^new hotspot$/i.test(String((b && b.name) || "").trim());
  }

  var edgeKey = function (a, b) { return a < b ? a + "__" + b : b + "__" + a; };

  /** Records keyed by id become overrides of the base ones, additions, and removals of the rest. */
  function keyed(baseList, records) {
    var overrides = {}, added = {};
    var baseIds = new Set(baseList.map(function (r) { return r.id; }));
    records.forEach(function (r) { (baseIds.has(r.id) ? overrides : added)[r.id] = r; });
    baseList.forEach(function (r) { if (!overrides[r.id]) overrides[r.id] = { _deleted: true }; });
    return { overrides: overrides, added: added };
  }

  /**
   * The site map's edits document, from the data file.
   * @param data the parsed 3d/campus-data.site.json
   * @param base the app's base records: { buildings, nodes, edges, shuttle } as data.jsx defines them,
   *             and optionally `frame` ({ w, h }: the map's drawing area, which the data's frame must match)
   * @returns {{ edits: object, busStops: object[], scale: { metresPerPx: number, ftPerPx: number }, contextRings: number[][][], skipped: string[] }}
   */
  function siteEdits(data, base) {
    if (!data || !data.meta) throw new Error("the data file has no frame for the 2D map");
    var p = projector(data.meta.frame2d);
    // The frame is made for the app's own drawing area: anything else would draw off it.
    if (base.frame && (base.frame.w !== p.w || base.frame.h !== p.h)) {
      throw new Error("the data file's frame is " + p.w + "x" + p.h + ", the map draws " + base.frame.w + "x" + base.frame.h);
    }
    if (!Array.isArray(data.buildings)) throw new Error("the data file has no buildings");
    var at = function (x, z) { var q = p.toPx(x, z); return [round1(q[0]), round1(q[1])]; };
    var point = function (rec) { var q = at(rec.x, rec.z); return { x: q[0], y: q[1] }; };
    /** A record with its ENU position replaced by its place in the frame. */
    var placed = function (rec) {
      var out = Object.assign({}, rec, point(rec));
      delete out.z;
      return out;
    };
    var points = data.points || {};
    var graph = data.graph || { nodes: {}, edges: [] };

    // Buildings: overrides of the base list, additions, and tombstones.
    var buildings = {}, addedBuildings = {};
    var baseCodes = new Set(base.buildings.map(function (b) { return b.code; }));
    var skipped = [];
    data.buildings.forEach(function (b) {
      if (isPlaceholder(b)) return; // left out; a base record of it is removed below
      if (!placeable(b)) { skipped.push(String(b && b.code)); return; } // nowhere to put it: left out, and said so
      var record = buildingRecord(b, at);
      if (baseCodes.has(b.code)) buildings[b.code] = record;
      else addedBuildings[b.code] = Object.assign({ code: b.code }, record);
    });
    base.buildings.forEach(function (b) { if (!buildings[b.code]) buildings[b.code] = { _deleted: true }; });

    // The walking graph: every node at the data file's place, exactly the data file's edges.
    var nodes = {}, addedNodes = {};
    Object.keys(graph.nodes).forEach(function (id) {
      var n = graph.nodes[id];
      var q = point(n);
      if (base.nodes[id]) nodes[id] = q;
      else addedNodes[id] = Object.assign({ label: n.label || id }, q);
    });
    var missing = Object.keys(base.nodes).filter(function (id) { return !graph.nodes[id]; });
    if (missing.length) {
      // A base node cannot be removed by an edit, and left alone it would sit where the
      // official map had it. Stop rather than draw a graph that is half one map, half another.
      throw new Error("the data file's graph lacks the base node " + missing.join(", ") + "; regenerate the campus data (tools/gen-3d-data.js, then tools/site-data.js)");
    }
    // An edge naming a node the graph lacks could not be drawn or walked: left out.
    var edgesIn = graph.edges.filter(function (e) { return graph.nodes[e.a] && graph.nodes[e.b]; });
    graph = { nodes: graph.nodes, edges: edgesIn };
    var want = new Set(graph.edges.map(function (e) { return edgeKey(e.a, e.b); }));
    var have = new Set(base.edges.map(function (e) { return edgeKey(e[0], e[1]); }));
    var removedEdges = base.edges.filter(function (e) { return !want.has(edgeKey(e[0], e[1])); }).map(function (e) { return [e[0], e[1]]; });
    var addedEdges = graph.edges.filter(function (e) { return !have.has(edgeKey(e.a, e.b)); }).map(function (e) { return [e.a, e.b]; });

    var shuttle = keyed(base.shuttle, (points.shuttle || []).map(placed));
    var byId = function (list) {
      var out = {};
      (list || []).forEach(function (rec) { out[rec.id] = placed(rec); });
      return out;
    };
    var constructionZones = {};
    (data.construction || []).forEach(function (z) {
      constructionZones[z.id] = {
        id: z.id, name: z.name, startDate: z.startDate || null, endDate: z.endDate || null, endYearOnly: !!z.endYearOnly,
        affects: z.affects || [], notes: z.notes || "",
        points: z.ring.map(function (q) { return at(q[0], q[1]); }),
      };
    });

    // The neighbourhood's buildings (drawn by drawn-basemap.js, not places to list): the router
    // goes round them too. Only the ones that touch the drawing area.
    var contextRings = (data.context || [])
      .filter(function (c) { return c && Array.isArray(c.ring) && c.ring.length >= 3; })
      .map(function (c) { return c.ring.map(function (q) { return at(q[0], q[1]); }); })
      .filter(function (ring) { return ring.some(function (q) { return q[0] >= 0 && q[0] <= p.w && q[1] >= 0 && q[1] <= p.h; }); });

    return {
      edits: {
        buildings: buildings, addedBuildings: addedBuildings,
        nodes: nodes, addedNodes: addedNodes, addedEdges: addedEdges, removedEdges: removedEdges,
        edgeMeta: {}, // the drawn map shows the real streets and paths; no typed lines over them
        shuttle: shuttle.overrides, addedShuttle: shuttle.added,
        entrances: byId(points.entrances), crosswalks: byId(points.crosswalks), pois: byId(points.pois),
        constructionZones: constructionZones,
        floorplan: {}, // the floor-plan panel is drawn over the official floor diagram: not on the site
      },
      busStops: (points.busStops || []).map(function (s) { var q = point(s); return { id: s.id, name: s.name, x: q.x, y: q.y }; }),
      scale: { metresPerPx: p.metresPerPx, ftPerPx: p.ftPerPx },
      contextRings: contextRings, // [[x, y], ...] per neighbouring building, in the frame
      skipped: skipped, // codes of buildings the data file gave no place for
    };
  }

  /**
   * Whether the map's records are the ones `built` asked for. The edit store swallows its
   * storage errors by design, so app.jsx asks this before it draws: a site map that did not
   * take its data would otherwise show the base records, placed on the official map.
   * @param buildings window.BUILDINGS after editStore.loadSite(built.edits)
   */
  function applied(built, buildings) {
    var want = Object.keys(built.edits.buildings).filter(function (c) { return !built.edits.buildings[c]._deleted; })
      .concat(Object.keys(built.edits.addedBuildings)).sort();
    if (!Array.isArray(buildings) || buildings.length !== want.length) return false;
    var have = buildings.map(function (b) { return b.code; }).sort();
    return have.every(function (code, i) { return code === want[i]; })
      && buildings.every(function (b) { return typeof b.marker === "boolean"; }); // only a site record has one
  }

  /**
   * The data file with the published edits combined in (campus-edits.js), before siteEdits()
   * turns it into the map's records: the closures an admin added or changed join the release's
   * own, and every event that has not ended is put on its place of interest.
   * @param {object} data the parsed data file
   * @param {object|null} result what CampusEditsLoader.load answered (used when its status is "ok")
   * @param {object} E the CampusEdits reader; without it the data is returned as it is
   * @param {string} [now] the campus minute, for tests
   * @returns {{ data: object, events: Array, skipped: Array }} events: the ones to list, soonest
   *   first, each { id, title, note, when, place, placeName, starts, ends }; `data` is a copy
   */
  function withEdits(data, result, E, now) {
    if (!E) return { data: data, events: [], skipped: [] };
    var combined = E.combine(data.construction, result && result.status === "ok" ? result.doc : null);
    var at = now || E.campusNow();
    var pois = (data.points && data.points.pois) || [];
    var placeName = function (id) {
      var poi = pois.find(function (p) { return p.id === id; });
      if (poi) return poi.name || null;
      var b = (data.buildings || []).find(function (x) { return x.code === id; });
      return b ? b.name : null;
    };
    var events = combined.events
      .filter(function (e) { return E.eventState(e, at) !== "ended"; })
      .sort(function (a, b) { return a.starts < b.starts ? -1 : a.starts > b.starts ? 1 : a.id < b.id ? -1 : 1; })
      .map(function (e) {
        return { id: e.id, title: e.title, note: e.note || "", when: E.eventTimesText(e), place: e.place, placeName: placeName(e.place), starts: e.starts, ends: e.ends };
      });
    var points = Object.assign({}, data.points, {
      pois: pois.map(function (p) {
        var here = events.filter(function (e) { return e.place === p.id; }).map(function (e) { return { title: e.title, when: e.when, note: e.note }; });
        return here.length ? Object.assign({}, p, { events: (p.events || []).concat(here) }) : p;
      }),
    });
    return { data: Object.assign({}, data, { construction: combined.closures, points: points }), events: events, skipped: combined.skipped };
  }

  var LOAD_WITHIN_MS = 30000;

  /** Fetch and parse the data file. Rejects with a plain reason when it cannot be read,
   *  and after half a minute when it never arrives. */
  function load(fetchImpl) {
    var init = { cache: "no-cache" }; // the 3D map reads this file fresh on every load, and the two must agree
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") init.signal = AbortSignal.timeout(LOAD_WITHIN_MS);
    return (fetchImpl || fetch)(DATA_URL, init).then(function (r) {
      if (!r.ok) throw new Error(DATA_URL + ": HTTP " + r.status);
      return r.json();
    });
  }

  return { projector: projector, siteEdits: siteEdits, withEdits: withEdits, applied: applied, isPlaceholder: isPlaceholder, load: load, DATA_URL: DATA_URL };
});
