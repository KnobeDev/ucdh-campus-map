// The campus data a site release ships: 3d/campus-data.json without anything that depends on
// the official printed map.
//
// The full file (tools/gen-3d-data.js) joins OpenStreetMap geometry to the curated building
// list. It also carries what the editor made by working over the official picture: outlines
// traced over it where OpenStreetMap has none (footprint.geomSource "traced"), every
// building's place in that picture's own pixels (pxCenter), and the picture's calibration
// (meta.georef.cx / cy: its pixels to Web Mercator, with the fit's error). None of that
// belongs in a public build (owner, 2026-11-17: open data). So for the site:
//
//   - a building keeps only its OpenStreetMap footprints;
//   - a building left with none is a `marker`: both maps show a named marker at its centre;
//   - pxCenter and the join diagnostics (`match`) are dropped;
//   - a hotspot the editor never named ("New hotspot") is dropped: it is not a place;
//   - the picture's calibration is dropped. The 2D map gets a frame of its own instead
//     (meta.frame2d): plain north-up, one scale, fitted to the campus, owing nothing to the
//     picture. Only the 3D scene's origin (meta.georef.enuOrigin) is kept, for "Open in Maps";
//   - a place's saved share link (pois[].mapsLink) is dropped: both maps build a maps link
//     from the place's name instead;
//   - a Medical Center entrance (points.entrances, what the 2D map draws) is put where the
//     3D map has that door (hospital.entrances: the editor's place moved into the wall the
//     walker meets), so the 2D map does not draw a door metres inside the building.
//
// Everything else (streets, paths, lawns, stops, the walking graph, closures, the Medical
// Center's floors, whose shapes are OpenStreetMap's) is passed through unchanged. Pure: the
// input is never modified.
"use strict";

const { contains, area, cleanRing, roundRing } = require("./geom");

/** Metres kept clear round a building when its own outline stands in for a closure's. */
const CLOSURE_MARGIN = 6;

// The 2D app's drawing area (data.jsx MAP_IMG) and the clear margin kept inside it.
const FRAME_W = 919;
const FRAME_H = 792;
const FRAME_PAD = 40;

/** The editor names a freshly drawn hotspot "New hotspot" until someone names it. */
const isPlaceholder = (b) => /^new hotspot$/i.test(String((b && b.name) || "").trim());

function siteBuilding(b) {
  const { pxCenter, match, footprints, ...rest } = b;
  const osm = (footprints || []).filter((f) => f.geomSource === "osm");
  return { ...rest, marker: osm.length === 0, footprints: osm };
}

const round = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;

/**
 * The 2D map's frame: where an [x east, z south] position in metres goes in the 919x792
 * drawing area. px = (x - x0) / metresPerUnit, py = (z - z0) / metresPerUnit. Fitted so that
 * every campus building, shuttle stop, place, entrance, closure and graph node is inside the margin.
 */
function frameFor(buildings, data) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  const see = (x, z) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };
  for (const b of buildings) {
    for (const f of b.footprints) for (const [x, z] of f.ring) see(x, z);
    if (b.center) see(b.center.x, b.center.z);
  }
  const points = data.points || {};
  // Not the bus stops: they are OpenStreetMap's, on the streets round the campus, and a stop
  // a few metres beyond the last building would move the whole map (and with it the grid the
  // walking routes are worked out on). They are drawn where they fall; the margin holds them
  // (tools/test/site-data.test.js: every place is inside the drawing area, clear of its edge).
  for (const list of [points.shuttle, points.pois, points.entrances, points.crosswalks]) {
    for (const p of list || []) see(p.x, p.z);
  }
  for (const n of Object.values((data.graph && data.graph.nodes) || {})) see(n.x, n.z);
  for (const zone of data.construction || []) for (const [x, z] of zone.ring) see(x, z);
  if (!Number.isFinite(minX)) throw new Error("the campus data has nothing to fit a frame to");

  const metresPerUnit = round(Math.max((maxX - minX) / (FRAME_W - 2 * FRAME_PAD), (maxZ - minZ) / (FRAME_H - 2 * FRAME_PAD)), 4);
  return {
    w: FRAME_W,
    h: FRAME_H,
    metresPerUnit,
    x0: round((minX + maxX) / 2 - (FRAME_W / 2) * metresPerUnit, 2),
    z0: round((minZ + maxZ) / 2 - (FRAME_H / 2) * metresPerUnit, 2),
  };
}

/** The convex hull of points [[x, z], ...], counter-clockwise, without repeats. */
function hull(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half([...pts].reverse())];
}

/** One outline round every ring, `margin` metres clear of them: the hull of each corner pushed out eight ways. */
function outlineAround(rings, margin) {
  const pushed = [];
  for (const ring of rings) for (const [x, z] of ring) {
    for (let i = 0; i < 8; i++) pushed.push([x + margin * Math.cos((i * Math.PI) / 4), z + margin * Math.sin((i * Math.PI) / 4)]);
  }
  return roundRing(cleanRing(hull(pushed)));
}

const isOpenData = (zone) => /^osm:/.test(String(zone.ringSource || ""));

/**
 * A closure's outline from open data only: the smallest OpenStreetMap site area holding one
 * of the buildings it affects, or else those buildings' OpenStreetMap outlines with a margin
 * (`ringSource` says which); `coversHeight` is cleared, having been worked out against the
 * drawn outline. A closure with neither throws, naming it.
 *
 * NOT YET USED by siteCampusData (2026-12-30). The one closure it would change, the Central
 * Utility Plant's, was drawn over the official picture round the service yard west of the
 * plant. OpenStreetMap's site area there is the plant itself: only 19% of the drawn area is
 * inside it, the plant becomes a place inside the fence, and the one walkway the drawn
 * outline closes would open again. Which of those is true on the ground is the owner's to say.
 * @param {object} zone a closure of the full data
 * @param {Array} buildings the full data's buildings (centres, and footprints with their source)
 * @param {Array} areas the OpenStreetMap areas (data.areas)
 * @returns {object} the zone, copied where changed
 */
function openDataZone(zone, buildings, areas) {
  if (isOpenData(zone)) return zone;
  const affected = buildings.filter((b) => (zone.affects || []).includes(b.code));
  const centres = affected.filter((b) => b.center).map((b) => [b.center.x, b.center.z]);
  const sites = (areas || [])
    .filter((a) => a.osmId != null && a.ring && a.ring.length >= 3 && centres.some((c) => contains(a.ring, c)))
    .sort((a, b) => area(a.ring) - area(b.ring));
  if (sites.length) return { ...zone, ring: sites[0].ring, ringSource: `osm:${sites[0].osmId}`, coversHeight: 0 };
  const outlines = affected.flatMap((b) => (b.footprints || []).filter((f) => f.geomSource === "osm" && f.osmId != null));
  if (outlines.length) {
    return {
      ...zone,
      ring: outlineAround(outlines.map((f) => f.ring), CLOSURE_MARGIN),
      ringSource: `osm:${outlines.map((f) => f.osmId).join("+")};margin=${CLOSURE_MARGIN}`,
      coversHeight: 0,
    };
  }
  throw new Error(`closure ${zone.id} (${zone.name}) has no open-data outline: OpenStreetMap has no site area or building outline for ${(zone.affects || []).join(", ") || "anything it affects"}. Its drawn outline cannot ship; give it a building OpenStreetMap has, or leave it out.`);
}

/**
 * @param {object} data the parsed 3d/campus-data.json
 * @returns {object} the site's copy
 */
function siteCampusData(data) {
  const buildings = data.buildings.filter((b) => !isPlaceholder(b)).map(siteBuilding);
  const { georef, ...meta } = data.meta;
  const doors = new Map(((data.hospital && data.hospital.entrances) || []).map((e) => [e.id, e]));
  const inTheWall = (e) => (doors.has(e.id) ? { ...e, x: doors.get(e.id).x, z: doors.get(e.id).z } : e);
  const points = data.points
    ? {
        ...data.points,
        pois: (data.points.pois || []).map(({ mapsLink, ...poi }) => poi),
        ...(data.points.entrances ? { entrances: data.points.entrances.map(inTheWall) } : {}),
      }
    : data.points;
  return {
    ...data,
    meta: {
      ...meta,
      georef: { enuOrigin: georef.enuOrigin },
      frame2d: frameFor(buildings, { ...data, points }),
      site: true,
      counts: {
        ...(data.meta.counts || {}),
        buildings: buildings.length,
        footprints: buildings.reduce((n, b) => n + b.footprints.length, 0),
      },
    },
    buildings,
    points,
  };
}

/** The exact text of 3d/campus-data.site.json for `data`: compact, one trailing newline. */
const render = (data) => `${JSON.stringify(siteCampusData(data))}\n`;

module.exports = { siteCampusData, render, isPlaceholder, openDataZone, CLOSURE_MARGIN, FRAME_W, FRAME_H, FRAME_PAD };
