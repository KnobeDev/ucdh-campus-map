// One solid drawn once, and a stop outside it.
//
// OpenStreetMap sometimes maps a building twice: a small way wholly inside a larger one that
// the join also gave to the same building (Ronald McDonald House: a 114 m2 way inside the
// 7,512 m2 one, both two storeys). Extruded, the two are coincident roofs. And a stop the
// editor placed by eye can land a few metres inside a solid outline, where its post cannot
// be seen or walked to.
"use strict";

const { contains, round } = require("./geom");
const { snapToRing } = require("./floorplan");

const ON_EDGE = 0.05; // metres: a corner this near the other outline's edge counts as inside it
const STOP_CLEAR = 1; // metres outside the wall a stop moved out of a building is put

const within = (ring, [x, z]) => contains(ring, [x, z]) || snapToRing(ring, x, z).distance <= ON_EDGE;
/** Whether every corner of outline `a` is inside outline `b`. */
const nestedIn = (a, b) => a.ring.every((p) => within(b.ring, p));

/**
 * A building's outlines without any unnamed one that lies wholly inside another of them and
 * is no taller than it. A tower on its podium is taller than the podium and stays; so does
 * an outline OpenStreetMap names (the Medical Center's East Wing, inside its podium: a part
 * in its own right, whose height comes later from the floor plan); of two equal outlines the
 * first stays. Pure: returns a new list of the same records.
 */
function dropNestedShells(footprints) {
  return footprints.filter((f, i) => !footprints.some((h, j) => {
    if (i === j || f.osmName || !(f.height <= h.height) || !nestedIn(f, h)) return false;
    const twin = h.height <= f.height && nestedIn(h, f);
    return !twin || j < i;
  }));
}

/**
 * Stops with any that stands inside a building's solid outline moved STOP_CLEAR metres
 * outside its nearest wall, as an entrance is moved onto the wall (lib/floorplan.js). A stop
 * on open ground, a lawn or a surface car park is returned as it is; so is one whose place
 * outside the wall would be inside another building. Pure.
 */
function clearOfSolids(stops, buildings) {
  const solids = buildings.flatMap((b) => b.footprints.filter((f) => f.height > 0).map((f) => f.ring));
  const inSolid = (x, z) => solids.find((ring) => contains(ring, [x, z]));
  return stops.map((s) => {
    const ring = inSolid(s.x, s.z);
    if (!ring) return s;
    const { point: [px, pz], distance } = snapToRing(ring, s.x, s.z);
    if (!(distance > 0)) return s;
    const x = round(px + ((px - s.x) / distance) * STOP_CLEAR);
    const z = round(pz + ((pz - s.z) / distance) * STOP_CLEAR);
    return inSolid(x, z) ? s : { ...s, x, z };
  });
}

module.exports = { dropNestedShells, clearOfSolids, STOP_CLEAR, ON_EDGE };
