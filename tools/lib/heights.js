// Building heights, with the provenance of every number carried alongside it.
//
// OSM tags building:levels on only 4 buildings in the whole campus bbox, so most
// heights here are estimates. That is fine as long as we never pretend otherwise:
// every building carries a heightSource, the info card shows it, and nothing in
// the app may present an estimate as a survey.
//
//   floorplan     — derived from the traced Medical Center floor plan in this repo
//   OpenStreetMap — the building:levels or height tag on the OSM way
//   published     — a public source states the storey count (cited beside each entry below)
//   estimated     — a category default, or a considered guess recorded below
"use strict";

// Metres per storey, by curated category. Hospital and lab floors run tall
// because of the interstitial service space above the ceiling.
const FLOOR_H = {
  hospital: 4.2,
  clinic: 4.0,
  research: 4.0,
  education: 3.8,
  admin: 3.6,
  amenity: 3.6,
  parking: 3.0,
  external: 3.4,
  _default: 3.6,
};

// Storey counts we can actually defend, keyed by the OSM footprint name.
//
// The three tower entries come from this repo's own Medical Center floor plan
// (default-edits.json floorplan.T): floors LL and 1-8 are shared by East Wing,
// University Tower and Davis Tower; 10, 11, 12 and 14 are Davis-Tower-only. So
// the plan shows no floor 9 or 13 for Davis Tower, so 12 storeys are drawn for it (its
// top floor is numbered 14; floors the plan leaves out may still exist), and the other
// two stand 8. Everything else in this table is an honest guess.
const BY_OSM_NAME = {
  "UC Davis Davis Tower": { floors: 12, source: "floorplan" },
  "UC Davis University Tower": { floors: 8, source: "floorplan" },
  "UC Davis East Wing": { floors: 8, source: "floorplan" },
  "Parking Structure 1": { floors: 5, source: "estimated" },
  "Parking Structure 2": { floors: 5, source: "estimated" },
  "Parking Structure 3": { floors: 6, source: "estimated" }, // six open decks under the roof deck (tools/lib/designs.js)
  "Parking Structure 4": { floors: 5, source: "published" }, // UC Davis Health PS4 addendum 2020: "five-floor parking structure (inclusive of roof level parking)"
  "Parking Structure 5": { floors: 5, source: "estimated" },
  "Aggie Square Garage": { floors: 6, source: "estimated" },
};

// Storey counts by curated building code, when the OSM name doesn't carry one.
const BY_CODE = {
  // A starting guess only: tools/gen-3d-data.js replaces it per footprint from the floor plan
  // (tools/lib/floorplan.js topFloorOver): the towers and the Pavilion get the plan's top
  // floor (source "floorplan"); the outline outside them, where the plan shows only the
  // ground floor, gets no storey count (source "not mapped").
  T: { floors: 8, source: "estimated" },
  VC: { floors: 0, source: "curated" }, // Vanderhoef Commons is an outdoor fitness field: flat, never a box

  // Published storey counts, researched 2026-11-21 (each source states the count):
  PS: { floors: 4, source: "published" }, // architect FCA: "a four-story Patient Support Services Building" (fca-arch.com/education/ucd-medical-center)
  W: { floors: 6, source: "published" }, // architect AC Martin "6-story facility"; UC Davis CEQA findings "six-story building"
  M: { floors: 3, source: "published" }, // UC Davis Health: Cancer Center North lists a 3rd floor (Suite 3100); SmithGroup "three stories"
  L: { floors: 3, source: "published" }, // UC Davis Health: Cancer Center South 1st-3rd floors plus a ground (radiation oncology) level
  A: { floors: 4, source: "published" }, // UC Davis Health facilities: "the four-story ... 48X complex"
  EI: { floors: 4, source: "published" }, // UC Davis Health facilities: Tschannen Eye Institute "a new four-story ... structure"
  G: { floors: 4, source: "published" }, // builder Kitchell: "four-story telemedicine facility" (Center for Health and Technology)
  E: { floors: 4, source: "published" }, // UC Davis news 2004: "four-story, 120,000-square-foot building"; structural engineer CYS
  BB: { floors: 2, source: "published" }, // UC Regents item May 2020 and the 2020 LRDP: "two-story" rehabilitation hospital
  AA: { floors: 1, source: "published" }, // CEQA notice 2005: "single-story modular building" (12,000 GSF; the OSM footprint is 12,390 sq ft)
  Hp: { floors: 4, source: "published" }, // hotel listings: Hotel Med Park, "Floors: 4"
  CM: { floors: 4, source: "published" }, // hotel listings: Courtyard Sacramento Midtown, "Floors: 4"
  // Estimated from a published floor area over the OSM footprint (no storey count found):
  J: { floors: 1, source: "estimated" }, // UC Davis IRC: "a 13,000 sq. ft. building"; the footprint is about 14,900 sq ft
  V: { floors: 6, source: "estimated" }, // property record: 66,372 sq ft; the footprint is about 11,300 sq ft
};

// Fallback storeys by curated category.
const BY_CATEGORY = {
  hospital: 4,
  clinic: 3,
  research: 3,
  education: 3,
  admin: 2,
  amenity: 1,
  parking: 4,
  external: 2,
};

// Fallback storeys for unclaimed OSM footprints — the surrounding neighbourhood.
const BY_OSM_TAG = {
  house: 1,
  detached: 1,
  residential: 2,
  apartments: 2, // the owner, 2026-12-16, of the one block in reach (way 791538110): back to two storeys
  garage: 1,
  garages: 1,
  shed: 1,
  hut: 1,
  roof: 1,
  commercial: 2,
  retail: 1,
  office: 3,
  school: 2,
  hospital: 4,
  parking: 4,
  construction: 4,
  yes: 2,
};

// A surrounding house this large is drawn two storeys (the owner, 2026-12-16: houses one storey,
// "but two for the 33 houses of 150 m² or more"). No storey count is mapped for any of them, so
// either height is an estimate.
const BIG_HOUSE_M2 = 150;
const HOUSE_TAGS = new Set(["house", "detached"]);

const floorHeight = (cat) => FLOOR_H[cat] || FLOOR_H._default;

/**
 * Resolve one building's height.
 * @param {object} opts
 * @param {string|null} opts.osmName  name on the matched OSM footprint
 * @param {number|null} opts.levels   OSM building:levels
 * @param {number|null} opts.heightTag OSM height tag, metres
 * @param {string|null} opts.code     curated building code
 * @param {string|null} opts.cat      curated category
 * @param {string|null} opts.osmTag   the OSM building=* value
 * @param {boolean} [opts.context]    an unclaimed footprint of the neighbourhood: what OSM calls
 *   it (a house, a shed) says more about its height than the one category all of them share
 * @param {number|null} [opts.area]   the footprint's area in m², for a neighbourhood house
 */
function resolveHeight({ osmName, levels, heightTag, code, cat, osmTag, context = false, area = null } = {}) {
  const h = floorHeight(cat);

  if (Number.isFinite(heightTag) && heightTag > 2) {
    return { floors: Math.max(1, Math.round(heightTag / h)), height: heightTag, heightSource: "OpenStreetMap" };
  }
  if (Number.isFinite(levels) && levels >= 1) {
    return { floors: levels, height: +(levels * h).toFixed(2), heightSource: "OpenStreetMap" };
  }
  const byName = osmName && BY_OSM_NAME[osmName];
  if (byName) {
    return { floors: byName.floors, height: +(byName.floors * h).toFixed(2), heightSource: byName.source };
  }
  const byCode = code && BY_CODE[code];
  if (byCode) {
    return { floors: byCode.floors, height: +(byCode.floors * h).toFixed(2), heightSource: byCode.source };
  }
  // Every neighbour is passed as "external" (2 storeys), which used to win before the table
  // above was ever read: each house, garage and shed stood 6.8 m tall.
  const bigHouse = context && HOUSE_TAGS.has(osmTag) && Number.isFinite(area) && area >= BIG_HOUSE_M2;
  const floors = bigHouse ? 2 : (context && BY_OSM_TAG[osmTag]) || (cat && BY_CATEGORY[cat]) || BY_OSM_TAG[osmTag] || 2;
  return { floors, height: +(floors * h).toFixed(2), heightSource: "estimated" };
}

module.exports = { resolveHeight, floorHeight, FLOOR_H, BIG_HOUSE_M2 };
