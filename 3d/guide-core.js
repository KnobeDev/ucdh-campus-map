// The guiding sound's decisions, with no audio and no three.js, so they are tested in node
// exactly as they run in the page (guide-sound.js plays what this decides).
//
// While a route is active a short sound plays about once a second from a point 10 feet ahead
// along the route, so a walker who cannot see the gold line can walk toward it. A walker who
// backs away from where they face is not following it: the sound holds until they stop or
// walk on, and says so once each way. Spoken messages are never held by this.
//
// The frame is the map's: metres, +x east, +z south; a walker with heading `yaw` faces
// (-sin yaw, -cos yaw) (player.js; in VR the head's heading).
import { nearestOnLine, pointAlong } from "./polyline-core.js?v=1";

export const GUIDE_AHEAD_M = 3.048; // 10 feet
export const BEAT_S = 1; // seconds between sounds
const FIRST_BEAT_S = 0.25; // a new route's first sound comes this soon

// Walking backwards (movement is the change of position from one frame to the next):
export const BACK_SPEED = 0.3; // m/s: slower than this is not walking
export const BACK_COS = -0.5; // movement more than 120 degrees from the way faced
export const BACK_HOLD_S = 0.3; // ... for this long in a row, and the sound holds
export const FORWARD_COS = -0.25; // movement within about 105 degrees of the way faced,
export const STILL_SPEED = 0.1; // or slower than this (standing still),
export const FORWARD_HOLD_S = 0.4; // ... for this long in a row, and the sound is back
export const JUMP_SPEED = 15; // m/s: faster is a lift, a teleport or a VR hop, not a step; ignored

export const SAY_PAUSED = "Guiding sound paused while you walk backwards.";
export const SAY_BACK = "Guiding sound back on.";
/** A hold that starts within this many seconds of the last "back on" holds the sound and says
 *  nothing, going and coming: a walker shuffling back and forth is not read a sentence a second. */
export const REPEAT_AFTER_S = 10;

const EPS = 1e-9; // sums of frame times: 0.1 + 0.1 + 0.1 must count as 0.3

/**
 * Is the walker walking backwards? Fed the walker's place and heading once a frame.
 * Between the two limits (a slow step back, a movement 105 to 120 degrees off) nothing counts
 * either way, and whichever count was running starts again: "in a row" means unbroken.
 */
export function createBackwardsDetector() {
  let last = null; // where the walker was last frame
  let backwards = false;
  let backFor = 0; // seconds of walking backwards in a row, while not holding
  let clearFor = 0; // seconds of anything else in a row, while holding
  return {
    get backwards() { return backwards; },
    reset() { last = null; backwards = false; backFor = 0; clearFor = 0; },
    /** @returns {{backwards: boolean, changed: "started" | "ended" | null}} */
    step(x, z, yaw, dt) {
      const same = { backwards, changed: null };
      if (!(dt > 0) || !Number.isFinite(x) || !Number.isFinite(z)) return same;
      if (!last) { last = { x, z }; return same; }
      const dx = x - last.x;
      const dz = z - last.z;
      last = { x, z };
      const dist = Math.hypot(dx, dz);
      const speed = dist / dt;
      if (speed > JUMP_SPEED) return same; // not a step: neither counted nor a break in the row
      // cosine of the angle between the movement and the way faced
      const cos = dist > EPS ? (dx * -Math.sin(yaw) + dz * -Math.cos(yaw)) / dist : 1;
      if (!backwards) {
        backFor = speed > BACK_SPEED && cos < BACK_COS ? backFor + dt : 0;
        if (backFor < BACK_HOLD_S - EPS) return same;
        backwards = true;
        clearFor = 0;
        return { backwards, changed: "started" };
      }
      clearFor = cos > FORWARD_COS || speed < STILL_SPEED ? clearFor + dt : 0;
      if (clearFor < FORWARD_HOLD_S - EPS) return same;
      backwards = false;
      backFor = 0;
      return { backwards, changed: "ended" };
    },
  };
}

/**
 * Where the guiding sound plays: `ahead` metres further along the route than the point of it
 * nearest the walker; the route's end when less than that is left.
 * @param {Array<[number, number]>|null} pts  the drawn route, [[x, z], ...]
 * @returns {{x: number, z: number, end: boolean} | null}  null without a route
 */
export function guidePoint(pts, x, z, ahead = GUIDE_AHEAD_M) {
  if (!pts || pts.length < 2) return null;
  const here = nearestOnLine(pts, x, z);
  const at = pointAlong(pts, here.along + ahead);
  return { x: at.x, z: at.z, end: at.end };
}

const HEAD_PAST_M = 2; // a route point nearer than this says little of which way the route goes
const HEAD_LEAST_M = 0.3; // ... and nearer than this, nothing

/**
 * The heading (yaw) that faces a walker at (x, z) along the route: toward its first point more
 * than HEAD_PAST_M away, or its end if that is nearer. For a walker who has just been set down
 * at a chosen start: the gold line should be in front of them, not behind.
 * @returns {number | null}  null without a route, or when all of it is underfoot
 */
export function headingAlong(pts, x, z) {
  if (!pts || pts.length < 2) return null;
  const far = pts.find((p, i) => i > 0 && Math.hypot(p[0] - x, p[1] - z) > HEAD_PAST_M) || pts[pts.length - 1];
  const dx = far[0] - x;
  const dz = far[1] - z;
  return Math.hypot(dx, dz) < HEAD_LEAST_M ? null : Math.atan2(-dx, -dz);
}

/**
 * The guiding sound, frame by frame.
 *   pts      the active route's drawn line, or null when no route is active
 *   x, z     where the walker is;  yaw  the way they face (the head's, in VR)
 *   enabled  the walker's own switch;  paused  a dialog is up, or the walker is not walking
 * @returns {{play: {x, z, end} | null, say: string | null, backwards: boolean}}
 *   play: sound now, from there.  say: announce this once (only ever while a route is active).
 */
export function createGuide() {
  const detector = createBackwardsDetector();
  let beat = BEAT_S - FIRST_BEAT_S;
  let told = false; // this hold was announced, so its end is too
  let sinceBack = Infinity; // seconds since "back on" was last said
  const quiet = { play: null, say: null, backwards: false };
  return {
    get backwards() { return detector.backwards; },
    step({ pts, x, z, yaw, dt, enabled = true, paused = false }) {
      if (dt > 0) sinceBack += dt;
      if (!enabled || !pts || pts.length < 2) {
        // No route, or switched off: a hold in progress ends with it, unannounced.
        detector.reset();
        told = false;
        beat = BEAT_S - FIRST_BEAT_S;
        return quiet;
      }
      if (paused || !(dt > 0)) return { play: null, say: null, backwards: detector.backwards };
      const { backwards, changed } = detector.step(x, z, yaw, dt);
      if (changed === "started") {
        beat = 0;
        told = sinceBack >= REPEAT_AFTER_S - EPS;
        return { play: null, say: told ? SAY_PAUSED : null, backwards };
      }
      if (backwards) return { play: null, say: null, backwards };
      const say = changed === "ended" && told ? SAY_BACK : null;
      if (say) { told = false; sinceBack = 0; }
      if (changed === "ended") beat = BEAT_S - FIRST_BEAT_S;
      beat += dt;
      if (beat < BEAT_S - EPS) return { play: null, say, backwards };
      beat = 0;
      return { play: guidePoint(pts, x, z), say, backwards };
    },
  };
}
