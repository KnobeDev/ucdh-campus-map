// What a walker does when the step they meant is blocked, with no three.js and no DOM, so it
// is tested in node exactly as it runs in the page (player.js tryMove).
//
// First the slide: the part of the step along x, or else the part along z, so a walker who
// meets a wall at a slant keeps moving along it. A walker who meets it square on, or nearly,
// has little or no such part. If the wall ends within arm's reach to one side (a building's
// corner, the end of a fence), they step that way and go round it, as a person feeling along
// a wall does. A walker following the guiding sound needs that: the sound plays from 10 feet
// along the route, and past a corner that is a point straight through the corner.

/** How far to the side a blocked walker feels for the end of what is in the way (m). */
export const SIDESTEP_REACH = 1;
const FEEL_EVERY = 0.1; // metres between the points felt
const FEEL_AHEAD = 0.3; // how far ahead must be free for a side to be the way round
const FEEL_BACK = 0.05; // a hand's width back from a wall the walker is touching
const SLID_ENOUGH = 0.5; // a slide of less than this much of the step is a step more into the wall than along it

/**
 * The place a walker at (x, z) ends up when the step to (nx, nz) is blocked.
 * @param {(x: number, z: number) => boolean} isClear  can the walker stand there?
 * @param {object} [opts]
 * @param {boolean} [opts.sidestep]  feel for a way round to the side (outdoors only: indoors a
 *   gap beside a wall is a doorway into a room, not the way on)
 * @returns {{x: number, z: number, how: "slide" | "sidestep" | "held"}}
 */
export function blockedStep(x, z, nx, nz, isClear, { sidestep = false } = {}) {
  const step = Math.hypot(nx - x, nz - z);
  let at = { x, z, how: "held" };
  if (isClear(nx, z)) at = { x: nx, z, how: "slide" };
  else if (isClear(x, nz)) at = { x, z: nz, how: "slide" };
  const slid = Math.hypot(at.x - x, at.z - z);
  if (!(slid > 0)) at.how = "held"; // the step had no part along that axis
  if (!(step > 0) || slid >= step * SLID_ENOUGH || !sidestep) return at;
  const ux = (nx - x) / step;
  const uz = (nz - z) / step;
  // Feel outward on both sides at once; the first side where the step ahead is free wins. A wall
  // is seldom square to the step, so a walker touching one feels along it from where they stand
  // and, if that is in the wall, from a hand's width back.
  for (const back of [0, Math.min(step, FEEL_BACK)]) {
    const open = [true, true];
    for (let s = FEEL_EVERY; s <= SIDESTEP_REACH + 1e-9; s += FEEL_EVERY) {
      for (const k of [0, 1]) {
        if (!open[k]) continue;
        const px = (k ? uz : -uz) * s - ux * back;
        const pz = (k ? -ux : ux) * s - uz * back;
        if (!isClear(x + px, z + pz)) { open[k] = false; continue; } // something stands to that side
        const ahead = back + Math.max(step, FEEL_AHEAD); // past the face of the wall, not just up to it
        if (!isClear(x + px + ux * ahead, z + pz + uz * ahead)) continue;
        const go = Math.min(step, s) / s;
        const to = { x: x + (k ? uz : -uz) * s * go - ux * back, z: z + (k ? -ux : ux) * s * go - uz * back, how: "sidestep" };
        if (isClear(to.x, to.z)) return to;
        open[k] = false;
      }
      if (!open[0] && !open[1]) break;
    }
  }
  return at;
}
