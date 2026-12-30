// The overhead ("helicopter") camera's decisions, kept pure (no three.js, no DOM) so node
// can test them: tools/test/overhead.test.js. 3d/overhead.js does the input and the camera.

// Below this the view is nearly level and one pixel of drag would cover a runaway stretch of ground.
const MIN_FORESHORTEN = 0.3;

/**
 * What a pointer drag does: pan the map, as a drag does on the 2D map (and as a finger can,
 * with no Shift key to hold), or with Shift held, look around: turn and tilt the camera where
 * it is.
 * @param {{ shiftKey: boolean }} e  the pointer event
 * @returns {"pan" | "look"}
 */
export const dragAction = (e) => (e.shiftKey ? "look" : "pan");

/**
 * A drag of (dx, dy) screen pixels as a pan in the camera's ground frame, so the ground under
 * the pointer follows the pointer: metres per pixel at the spot the camera looks at, with the
 * up/down direction stretched by the tilt (a tilted view shows more ground per pixel).
 * @returns {[number, number]} [right, away] in metres, for the camera's own right and away
 */
export function dragToPan({ dx, dy, dist, fovDeg, viewHeight, pitch }) {
  const mpp = (2 * dist * Math.tan((fovDeg * Math.PI) / 360)) / Math.max(viewHeight, 1);
  const fore = Math.max(Math.sin(pitch), MIN_FORESHORTEN);
  return [-dx * mpp, (dy * mpp) / fore];
}

/**
 * The camera's right and away, in metres, as a move in the world (x east, z south). The camera
 * sits at heading `yaw` from its spot, so at yaw 0 it looks north and "away" is -z.
 * @returns {[number, number]} [dx, dz]
 */
export function panToWorld(yaw, right, away) {
  const s = Math.sin(yaw);
  const c = Math.cos(yaw);
  return [right * c - away * s, -right * s - away * c];
}

/**
 * A spot to look at, held inside the world's box (data.meta.world: the 3D world, not the 2D map's frame).
 * A value that isn't a finite number keeps the previous one, so one bad input can't lose the view.
 * @param {{ minX: number, maxX: number, minZ: number, maxZ: number }} box
 * @param {[number, number]} prev  the spot before this move
 * @returns {[number, number]}
 */
export function clampToBox(x, z, box, prev) {
  const fx = Number.isFinite(x) ? x : prev[0];
  const fz = Number.isFinite(z) ? z : prev[1];
  return [Math.min(Math.max(fx, box.minX), box.maxX), Math.min(Math.max(fz, box.minZ), box.maxZ)];
}

// The overhead view's keys. W A S D move the camera the way it faces: W forward, S back, A to
// the screen's left and D to its right, at any heading (the owner, 2026-12-29; before that they
// moved by compass, so facing south they ran backwards on screen); the arrows tilt it (up looks up toward the horizon, down looks
// down at the ground: the owner, 2026-12-29) and turn it (left, right);
// Q E turn, PgUp PgDn tilt and + − zoom as before. A key with Ctrl, Alt or Meta held is the
// browser's or the system's (Ctrl+W closes the tab), never a move.
const KEY_ACTIONS = {
  w: "forward", W: "forward", KeyW: "forward",
  s: "back", S: "back", KeyS: "back",
  a: "left", A: "left", KeyA: "left",
  d: "right", D: "right", KeyD: "right",
  ArrowUp: "tiltUp", ArrowDown: "tiltDown", ArrowLeft: "ccw", ArrowRight: "cw",
  PageUp: "tiltUp", PageDown: "tiltDown",
  q: "ccw", Q: "ccw", KeyQ: "ccw", e: "cw", E: "cw", KeyE: "cw",
  "+": "in", "=": "in", Equal: "in", NumpadAdd: "in",
  "-": "out", _: "out", Minus: "out", NumpadSubtract: "out",
};

/**
 * One key event as one action name, by e.key or else e.code (some keyboards and automation
 * send only one of them), or null when the key does nothing here.
 * @param {{key?: string, code?: string, ctrlKey?: boolean, altKey?: boolean, metaKey?: boolean}} e
 */
export function keyAction(e) {
  if (e.ctrlKey || e.altKey || e.metaKey) return null;
  return (Object.hasOwn(KEY_ACTIONS, e.key) && KEY_ACTIONS[e.key]) || (Object.hasOwn(KEY_ACTIONS, e.code) && KEY_ACTIONS[e.code]) || null;
}

/** The four moves, in the order a held key is applied. */
export const MOVE_ACTIONS = ["forward", "back", "right", "left"];

/**
 * A move of `step` metres by a camera at heading `yaw`, as a move on the ground (+x east,
 * +z south): forward is the way it faces, right is the screen's right. Null for any other action.
 * @returns {[number, number] | null} [dx, dz]
 */
export function moveStep(action, yaw, step) {
  if (action === "forward") return panToWorld(yaw, 0, step);
  if (action === "back") return panToWorld(yaw, 0, -step);
  if (action === "right") return panToWorld(yaw, step, 0);
  if (action === "left") return panToWorld(yaw, -step, 0);
  return null;
}

// ---- the camera's place and what it looks at (owner, 2026-12-29) ------------------------
// The overhead camera is a helicopter: it has a place of its own (x east, y up, z south), a
// heading (yaw) and a tilt (pitch, radians below level). Turning and tilting change only the
// way it looks, never where it is. The spot it looks at is where its line of sight meets the
// ground (y = 0): worked out from the camera, not the other way round.

/** The way the camera looks, as a unit vector [x, y, z]: north (-z) and down at yaw 0. */
export function lookDir(yaw, pitch) {
  const cp = Math.cos(pitch);
  return [-cp * Math.sin(yaw), -Math.sin(pitch), -cp * Math.cos(yaw)];
}

/**
 * The spot on the ground the camera looks at, and how far along its line of sight that is.
 * @param {{ x: number, y: number, z: number }} cam  the camera's place; y above the ground
 * @returns {{ x: number, z: number, dist: number }}
 */
export function sightSpot(cam, yaw, pitch) {
  const dist = cam.y / Math.sin(pitch);
  const d = lookDir(yaw, pitch);
  return { x: cam.x + d[0] * dist, z: cam.z + d[2] * dist, dist };
}

/** Where the camera stands to look at the ground spot (x, z) from `dist` metres, facing as given. */
export function cameraFor(x, z, yaw, pitch, dist) {
  const d = lookDir(yaw, pitch);
  return { x: x - d[0] * dist, y: -d[1] * dist, z: z - d[2] * dist };
}

/** How far ahead of the camera, in heights, the point held on the campus may be (holdPoint). */
export const HOLD_AHEAD = 1.5;

/**
 * The point on the ground that is held on the campus as the camera moves: the spot it looks at,
 * or, when that is far off (a view tilted toward the horizon), the point HOLD_AHEAD heights
 * ahead of it, which is still on screen. So at the usual tilts every edge of the campus can be
 * brought to the middle of the view, as before, and a level look cannot hold the camera back.
 * @param {{ x: number, y: number, z: number }} cam
 * @returns {{ x: number, z: number, ahead: number }} `ahead`: metres along the ground from the camera
 */
export function holdPoint(cam, yaw, pitch) {
  const ahead = Math.min(cam.y / Math.tan(pitch), HOLD_AHEAD * cam.y);
  return { x: cam.x - Math.sin(yaw) * ahead, z: cam.z - Math.cos(yaw) * ahead, ahead };
}

/**
 * A point on the ground after a move to (x, z), held over the world's box. Inside, it stays
 * inside. From outside (a turn at the edge can swing the held point out), it may come in or
 * slide along, never go further out: so no move ever makes the view jump. A value that isn't
 * a finite number keeps the previous one.
 * @param {{ minX: number, maxX: number, minZ: number, maxZ: number }} box
 * @param {[number, number]} prev  where it was
 * @returns {[number, number]}
 */
export function holdOverBox(x, z, box, prev) {
  const fx = Number.isFinite(x) ? x : prev[0];
  const fz = Number.isFinite(z) ? z : prev[1];
  return [
    Math.min(Math.max(fx, Math.min(box.minX, prev[0])), Math.max(box.maxX, prev[0])),
    Math.min(Math.max(fz, Math.min(box.minZ, prev[1])), Math.max(box.maxZ, prev[1])),
  ];
}

/**
 * The camera's place on the ground, held no further outside the world's box than HOLD_AHEAD of
 * its own heights: the furthest it ever needs to stand to have an edge of the campus in the
 * middle of its view. Moves keep to this by holding holdPoint(); a zoom changes the height, and
 * a turn can leave the held point outside, so a zoom holds the camera itself, and nothing a
 * visitor does can carry it off for good.
 * @returns {[number, number]}
 */
export function holdCamera(x, z, height, box) {
  const m = HOLD_AHEAD * height;
  return [Math.min(Math.max(x, box.minX - m), box.maxX + m), Math.min(Math.max(z, box.minZ - m), box.maxZ + m)];
}

/** The shallowest slope a zoom travels along (radians below level): tilted further toward the
 *  horizon than this, one step would carry the camera hundreds of metres over the ground. */
export const ZOOM_PITCH_MIN = 0.5;

/**
 * A length (the camera's height) after a zoom by `factor`, held in [min, max]. From outside
 * that range a zoom may bring it back, never take it further.
 */
export function zoomDist(dist, factor, min, max) {
  const next = dist * factor;
  if (!Number.isFinite(next) || next <= 0) return dist;
  return factor >= 1 ? Math.max(dist, Math.min(next, max)) : Math.min(dist, Math.max(next, min));
}

// ---- the heading strip and the pitch scale (owner, 2026-11-21) -------------------------
// The camera faces (-sin yaw, -cos yaw) in (x east, z south): north at yaw 0. Its look-down
// angle is the internal pitch, so the pitch as shown is 90 minus it: 0 straight down at the map,
// 90 level with the horizon, 45 halfway, which is where the view opens.

const DEG = 180 / Math.PI;
/** The tilt's range, in radians above the ground: shown as about 81 down to just above 0. Never
 *  exactly straight down (pi/2), where the camera's lookAt has no "up" to work with. */
export const TILT_MIN = 0.15;
export const TILT_MAX = 1.56;
/** The heading, in degrees clockwise from north, [0, 360): the way the camera faces. */
export const headingDeg = (yaw) => (((-yaw * DEG) % 360) + 360) % 360;
/** The pitch as shown: 0 looking straight down, 90 level. */
export const displayPitch = (pitch) => 90 - pitch * DEG;
/** The internal pitch for a shown one. */
export const pitchForDisplay = (deg) => (90 - deg) / DEG;
/** Where the overhead view opens: shown pitch 45. */
export const OPEN_PITCH = pitchForDisplay(45);
/** How much ground a move covers, by the camera's height alone: the sight distance it would
 *  have at the opening tilt. Looking toward the horizon must not make the helicopter faster. */
export const moveSpan = (height) => height / Math.sin(OPEN_PITCH);

const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const POINT_NAMES = { N: "north", NE: "north-east", E: "east", SE: "south-east", S: "south", SW: "south-west", W: "west", NW: "north-west" };
/** The nearest of the eight compass points to a heading in degrees. */
export const compassPoint = (deg) => POINTS[((Math.round(deg / 45) % 8) + 8) % 8];

/** The compass point's name for a heading in degrees: "north", "north-east", ... */
export const compassName = (deg) => POINT_NAMES[compassPoint(deg)];

/** What the gauges show, in whole degrees (a heading of 359.7 shows as 0, never 360). */
export function gaugeReadout(yaw, pitch) {
  const heading = Math.round(headingDeg(yaw)) % 360;
  return { heading, point: compassPoint(heading), pitch: Math.round(displayPitch(pitch)) };
}

/** "1 degree", "45 degrees": a count of degrees in words that read right. */
export const degreesWord = (n) => `${n} degree${n === 1 ? "" : "s"}`;

/** The same in one sentence, for the H key and the page's text copy. */
export function gaugeText(yaw, pitch) {
  const r = gaugeReadout(yaw, pitch);
  const how = r.pitch <= 0 ? "looking straight down"
    : r.pitch >= 90 ? "level with the horizon"
    : r.pitch === 45 ? "halfway between straight down and level"
    : r.pitch < 45 ? "toward straight down" : "toward the horizon";
  return `Facing ${POINT_NAMES[r.point]}, heading ${degreesWord(r.heading)}. Pitch ${degreesWord(r.pitch)}, ${how}.`;
}

/** A heading tick's label: N E S W at the quarters, the number every 30, else none. */
export function tickLabel(deg) {
  if (deg % 90 === 0) return POINTS[(deg / 45) % 8];
  return deg % 30 === 0 ? String(deg) : null;
}

/**
 * The heading strip's ticks within `halfSpan` degrees either side of `heading`, left to right.
 * @returns {{ deg: number, offset: number, label: string | null }[]} offset in degrees from the middle
 */
export function headingTicks(heading, halfSpan, step) {
  const out = [];
  for (let k = Math.ceil((heading - halfSpan) / step) * step; k <= heading + halfSpan; k += step) {
    const deg = ((k % 360) + 360) % 360;
    out.push({ deg, offset: k - heading, label: tickLabel(deg) });
  }
  return out;
}

/** The pitch scale's ticks, 0 (straight down, top) to 90 (level, bottom). */
export function pitchTicks(step) {
  const out = [];
  for (let deg = 0; deg <= 90; deg += step) out.push({ deg, frac: deg / 90, label: String(deg) });
  return out;
}

// The free stretches of [lo, hi] once each [a, b] is taken out.
function freeSpans(lo, hi, taken) {
  let spans = [[lo, hi]];
  for (const [a, b] of taken) {
    spans = spans.flatMap(([s, e]) => (b <= s || a >= e ? [[s, e]] : [[s, Math.min(a, e)], [Math.max(b, s), e]]).filter(([x, y]) => y > x));
  }
  return spans;
}
// A length of `want` (at least `min`) inside the spans, as near `mid` as they allow, or null.
function fit(spans, want, min, mid) {
  const ok = spans.filter(([s, e]) => e - s >= min);
  if (!ok.length) return null;
  const best = ok.find(([s, e]) => e - s >= want && s <= mid && mid <= e) || ok.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
  const len = Math.min(want, best[1] - best[0]);
  return { start: Math.min(Math.max(mid - len / 2, best[0]), best[1] - len), len };
}
const overlaps = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;

/**
 * Where the heading strip (along the top, centred) and the pitch scale (against the right side,
 * else the left) go, clear of every obstacle (the panel, the inset map, the code chip) by `gap`.
 * The strip drops below an obstacle only when the top is full, and never past mid-screen; a gauge
 * with no room is left out (null), never drawn over the menu.
 * @param {{ vw: number, vh: number, gap: number, obstacles: {left: number, top: number, right: number, bottom: number}[],
 *   strip: { w: number, h: number, minW: number }, scale: { w: number, h: number, minH: number } }} o
 * @returns {{ strip: {left: number, top: number, width: number} | null, scale: {left: number, top: number, height: number} | null }}
 */
export function placeGauges({ vw, vh, gap, obstacles, strip, scale }) {
  let s = null;
  const rows = [gap, ...obstacles.map((o) => o.bottom + gap)].filter((y) => y <= vh / 2 && y + strip.h <= vh - gap).sort((a, b) => a - b);
  for (const y of rows) {
    const taken = obstacles.filter((o) => overlaps(y - gap, y + strip.h + gap, o.top, o.bottom)).map((o) => [o.left - gap, o.right + gap]);
    const f = fit(freeSpans(gap, vw - gap, taken), strip.w, strip.minW, vw / 2);
    if (f) { s = { left: f.start, top: y, width: f.len }; break; }
  }
  const blocks = s ? [...obstacles, { left: s.left, top: s.top, right: s.left + s.width, bottom: s.top + strip.h }] : obstacles;
  // Against the right side, else the left; only when both are full, beside an obstacle instead.
  const column = (lefts) => {
    let best = null;
    for (const left of lefts) {
      if (left < gap || left + scale.w > vw - gap) continue;
      const taken = blocks.filter((o) => overlaps(left - gap, left + scale.w + gap, o.left, o.right)).map((o) => [o.top - gap, o.bottom + gap]);
      const f = fit(freeSpans(gap, vh - gap, taken), scale.h, scale.minH, vh / 2);
      if (f && (!best || f.len > best.height)) best = { left, top: f.start, height: f.len };
    }
    return best;
  };
  const beside = obstacles.flatMap((o) => [o.left - gap - scale.w, o.right + gap])
    .sort((a, b) => Math.min(a, vw - a - scale.w) - Math.min(b, vw - b - scale.w) || b - a); // nearest a side first
  return { strip: s, scale: column([vw - gap - scale.w, gap]) || column(beside) };
}
