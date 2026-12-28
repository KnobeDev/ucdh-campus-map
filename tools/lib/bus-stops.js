// The campus's bus stops, from OpenStreetMap (ucdh-data/osm-sac.json), in place of stops
// placed by hand (owner, 2026-12-27).
//
// A stop is one of the campus's when it stands within NEAR_CAMPUS_M of the outline of one
// of the campus's own buildings (not a neighbour's the map also names: category
// "external", such as the state employment office on Broadway). In the 2026-09-09 extract
// that is 16 of the 38 stops, with a clear gap: the furthest of the 16 is 70 m from a
// building, the nearest of the rest 141 m. The others are along Broadway and Stockton
// Blvd, away from the campus: a walk from one would start with a long straight line to
// the first campus path. The 3D map still shows them as plain stops (3d/layers.js).
//
// data.jsx's BUS_STOPS holds the result (`node tools/list-bus-stops.js` prints its rows);
// tools/test/bus-stops.test.js fails when the two differ.
"use strict";

const { lonLatToEnu, enuToPx } = require("./georef");

const NEAR_CAMPUS_M = 100;

/** Distance from [x, z] to the segment a-b. */
function toSegment(x, z, a, b) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  const t = len2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / len2)) : 0;
  return Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz);
}

/** Distance in metres from [x, z] to the nearest outline of one of the campus's own buildings (inside counts by its wall). */
function toNearestOutline(x, z, buildings) {
  let best = Infinity;
  for (const b of buildings) {
    if (b.cat === "external") continue;
    for (const f of b.footprints || []) {
      const ring = f.ring;
      for (let i = 0; i < ring.length; i++) best = Math.min(best, toSegment(x, z, ring[i], ring[(i + 1) % ring.length]));
    }
  }
  return best;
}

/** The name a visitor reads: OpenStreetMap's name, its direction where it gives one, and the network. */
function stopName(tags) {
  const direction = /^(north|south|east|west)bound$/i.test(tags.description || "") ? `, ${tags.description.toLowerCase()}` : "";
  const network = tags.network ? ` (${tags.network})` : "";
  return `${tags.name}${direction}${network}`;
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * The campus's bus stops, ordered by OpenStreetMap id.
 * @param {{elements: object[]}} osmRaw the OpenStreetMap extract
 * @param {{footprints: {ring: number[][]}[]}[]} buildings the campus buildings, outlines in ENU metres
 * @returns {{id: string, osmId: number, name: string, x: number, y: number}[]} x, y in the 2D app's pixels
 */
function campusBusStops(osmRaw, buildings) {
  const out = [];
  for (const el of osmRaw.elements) {
    const tags = el.tags || {};
    if (el.type !== "node" || tags.highway !== "bus_stop" || !tags.name) continue;
    const [x, z] = lonLatToEnu(el.lon, el.lat);
    if (toNearestOutline(x, z, buildings) > NEAR_CAMPUS_M) continue;
    const [px, py] = enuToPx(x, z);
    out.push({ id: `bus_osm_${el.id}`, osmId: el.id, name: stopName(tags), x: round1(px), y: round1(py) });
  }
  return out.sort((a, b) => a.osmId - b.osmId);
}

module.exports = { campusBusStops, stopName, toNearestOutline, NEAR_CAMPUS_M };
