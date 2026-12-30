// Overhead camera for the scene shell: a helicopter. It has a place of its own over the campus,
// a heading and a tilt; turning and tilting change only the way it looks, never where it is
// (the owner, 2026-12-29: it used to orbit a spot on the ground, so a turn swung the camera
// round in a circle). Driven by keyboard first (W A S D move it forward, left, back, right, the way it faces; the
// arrows tilt and turn it; Q/E turn, PgUp/PgDn tilt, +/- zoom along its line of sight) and by
// pointer drag / wheel second: a drag pans the map as it does on the 2D map (mouse, pen or
// finger), Shift+drag looks around; the Zoom, Turn and Tilt buttons (index.html, main.js) do
// one key tap's worth each, through nudge(). On a touch screen the joystick
// (touch-controls.js) moves it too, through setMoveInput: up is the way the camera
// faces. The first-person player (player.js) is the other view.
//
// Everything responds on key-down/pointer-move only while the input is held —
// nothing fires on pointer-down alone (SC 2.5.2 pointer cancellation) and there
// is no motion unless the user is actively driving it.
import * as THREE from "./lib/three.module.js";
import { dragAction, dragToPan, panToWorld, clampToBox, holdOverBox, keyAction, moveStep, MOVE_ACTIONS, lookDir, sightSpot, cameraFor, holdPoint, holdCamera, zoomDist, moveSpan, ZOOM_PITCH_MIN, TILT_MIN, TILT_MAX, OPEN_PITCH } from "./overhead-core.js?v=7";
import { clampStick, stickPan } from "./joystick-core.js?v=1";

const PAN_SPEED = 220; // metres per second at 1× zoom, scaled by the camera's height (moveSpan)
const ROT_SPEED = 1.4; // radians per second
const ZOOM_RATE = 1.25; // per key press / wheel notch
// The zoom's range, as the sight distance at the opening tilt. It is the camera's height that
// is held (MIN_HEIGHT to MAX_HEIGHT), so tilting never changes how far the zoom can go.
const MIN_DIST = 25;
const MAX_DIST = 2500;
const MIN_HEIGHT = MIN_DIST * Math.sin(OPEN_PITCH);
const MAX_HEIGHT = MAX_DIST * Math.sin(OPEN_PITCH);
const OPEN_DIST = 900;
const DRAG_REACH = 3; // a drag follows the ground up to this many heights away, no further
// What the on-screen buttons may ask for (main.js): the moves a finger has no other way to make.
const BUTTON_ACTIONS = ["in", "out", "ccw", "cw", "tiltUp", "tiltDown"];

export function createOverheadCamera(world, canvas) {
  const cam = world.camera;
  let yaw = 0; // radians around +y: the camera faces north at 0
  let pitch = OPEN_PITCH; // radians below level: shown as 45, halfway between straight down and level
  // Where the camera is: x east, y above the ground, z south. Turning and tilting leave it alone.
  const at = cameraFor(world.center.x, world.center.z, yaw, pitch, OPEN_DIST);
  // The spot on the ground it looks at, kept in step with the camera by sync(): for the inset
  // map, VR's starting place and the tests. Never set from outside.
  const focus = new THREE.Vector3(world.center.x, 0, world.center.z);
  let dist = OPEN_DIST; // metres from the camera to that spot
  const keys = new Set();
  let dragging = false;
  let dragId = null; // the one pointer driving the drag: a second finger doesn't fight it
  let dragMode = "pan"; // chosen when the drag starts (Shift or not) and kept until it ends
  let last = null;
  let enabled = true; // false while the first-person walker owns the camera
  let stick = { x: 0, z: 0 }; // the touch joystick: x right, z down the screen; (0, 0) at rest

  // After any change to the camera's place, heading or tilt: the spot it now looks at.
  function sync() {
    const spot = sightSpot(at, yaw, pitch);
    focus.set(spot.x, 0, spot.z);
    dist = spot.dist;
  }

  function apply() {
    // In VR the camera rides a flying rig (vr.js) and the headset sets its pose: a pose
    // put on it here would only mislead whatever reads the camera before the draw (the signs).
    if (world.renderer.xr?.isPresenting && cam.parent !== world.scene) return;
    const d = lookDir(yaw, pitch);
    cam.position.set(at.x, at.y, at.z);
    cam.lookAt(at.x + d[0], at.y + d[1], at.z + d[2]);
  }

  // Stand the camera at `to`, with the point held on the campus (holdPoint) kept over the
  // world's box (data.meta.world): it may not go further out than it was at `from`.
  function standAt(to) {
    const was = holdPoint(at, yaw, pitch);
    const now = holdPoint(to, yaw, pitch);
    const [hx, hz] = holdOverBox(now.x, now.z, world.box, [was.x, was.z]);
    at.x = to.x + (hx - now.x);
    at.y = to.y;
    at.z = to.z + (hz - now.z);
    sync();
  }

  // Move the camera by (dx, dz) on the ground, held over the campus.
  const move = (dx, dz) => standAt({ x: at.x + dx, y: at.y, z: at.z + dz });

  function pan(dx, dz) {
    // Move in the camera's ground-plane frame so "up" always means "away".
    const [wx, wz] = panToWorld(yaw, dx, dz);
    move(wx, wz);
  }

  // Zoom along the line of sight: lower and nearer to the spot looked at, or higher and further
  // from it, so the spot stays. Tilted toward the horizon the line of sight is nearly level, so
  // there the camera travels along a steeper line (ZOOM_PITCH_MIN) and the far spot moves.
  // The camera itself is kept near the campus for its new height (holdCamera): a move holds
  // the point ahead of it, which a turn at the edge can leave outside.
  // False when it is already as close or as far as it goes.
  function zoom(factor) {
    const height = zoomDist(at.y, factor, MIN_HEIGHT, MAX_HEIGHT);
    if (height === at.y) return false;
    const d = lookDir(yaw, Math.max(pitch, ZOOM_PITCH_MIN));
    const along = (at.y - height) / -d[1]; // metres forward along that line: negative backs away
    [at.x, at.z] = holdCamera(at.x + d[0] * along, at.z + d[2] * along, height, world.box);
    at.y = height;
    sync();
    return true;
  }

  const turn = (d) => { yaw += d; sync(); };

  // One key event as one action (overhead-core.js keyAction): W A S D move forward, left,
  // back, right, the way the camera faces; the arrows tilt (up, down) and turn (left, right); Q E, PgUp PgDn, + − too.
  // Everything a drag does is reachable by keyboard (SC 2.1.1).
  const actionOf = keyAction;
  const tilt = (d) => { pitch = Math.min(Math.max(pitch + d, TILT_MIN), TILT_MAX); sync(); };

  // A single key press must do something visible on its own — a screen-reader
  // user taps keys, they don't hold them. So every key-down applies one discrete
  // nudge immediately; holding the key then continues smoothly via update().
  const NUDGE_PAN = 0.06; // fraction of the move span (the sight distance at the opening tilt) per tap
  const NUDGE_ROT = 0.18; // radians per tap
  function nudge(action) {
    const step = moveSpan(at.y) * NUDGE_PAN;
    const by = moveStep(action, yaw, step);
    if (by) move(by[0], by[1]);
    else if (action === "ccw") turn(NUDGE_ROT);
    else if (action === "cw") turn(-NUDGE_ROT);
    else if (action === "in") zoom(1 / ZOOM_RATE);
    else if (action === "out") zoom(ZOOM_RATE);
    else if (action === "tiltUp") tilt(-NUDGE_ROT); // up looks up, toward the horizon (pitch is radians below level)
    else if (action === "tiltDown") tilt(NUDGE_ROT);
    apply(); // a tap shows at once, not a frame later
  }

  function press(e) {
    if (!enabled) return;
    const action = actionOf(e);
    if (!action) return;
    e.preventDefault();
    if (e.repeat) return; // OS auto-repeat: update() already handles the hold
    nudge(action);
    keys.add(action);
  }

  function onPointerDown(e) {
    if (!enabled || e.button !== 0) return;
    if (dragging) return; // a second finger while one drags
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      return; // no capture, no drag: a half-started drag must never block the next one
    }
    dragging = true;
    dragId = e.pointerId;
    dragMode = dragAction(e); // letting go of Shift mid-drag must not switch a turn into a pan
    last = [e.clientX, e.clientY];
  }
  function onPointerMove(e) {
    if (!dragging || !last || e.pointerId !== dragId) return;
    const dx = e.clientX - last[0];
    const dy = e.clientY - last[1];
    last = [e.clientX, e.clientY];
    if (dragMode === "pan") {
      // Grab the ground: the spot under the pointer follows it.
      // (toward the horizon the spot is very far off: no drag throws the camera across the campus)
      const [right, away] = dragToPan({ dx, dy, dist: Math.min(dist, DRAG_REACH * at.y), fovDeg: cam.fov, viewHeight: canvas.clientHeight, pitch });
      pan(right, away);
    } else {
      // Look around from where the camera is: right turns it right, down tilts it down.
      turn(-dx * 0.005);
      tilt(dy * 0.005);
    }
  }
  const endDrag = (e) => {
    if (e && e.pointerId !== dragId) return;
    dragging = false;
    dragId = null;
    last = null;
  };
  function onWheel(e) {
    if (!enabled) return;
    e.preventDefault();
    zoom(e.deltaY > 0 ? ZOOM_RATE : 1 / ZOOM_RATE);
  }

  // On key-up, clear what this physical key armed. Read the key without its modifiers: one
  // released with Ctrl or Alt now held must still stop the move it started.
  const release = (e) => {
    const action = actionOf({ key: e.key, code: e.code });
    if (action) keys.delete(action);
  };
  const listeners = [
    ["keydown", press],
    ["keyup", release],
    ["blur", () => keys.clear()],
    ["pointerdown", onPointerDown],
    ["pointermove", onPointerMove],
    ["pointerup", endDrag],
    ["pointercancel", endDrag],
    ["lostpointercapture", endDrag], // a lost drag must never leave the next one ignored
    ["wheel", onWheel, { passive: false }],
  ];
  for (const [type, fn, opts] of listeners) canvas.addEventListener(type, fn, opts);

  apply();
  return {
    focus,
    /** Take or release the camera. Taking it re-parents the camera to the scene. */
    setEnabled(on) {
      enabled = on;
      keys.clear();
      stick = { x: 0, z: 0 };
      endDrag();
      if (on) {
        if (cam.parent !== world.scene) world.scene.add(cam);
        apply();
      }
    },
    update(dt) {
      if (!enabled) return;
      if (keys.size) {
        const step = PAN_SPEED * dt * (moveSpan(at.y) / 900);
        for (const a of MOVE_ACTIONS) {
          if (!keys.has(a)) continue;
          const [dx, dz] = moveStep(a, yaw, step);
          move(dx, dz);
        }
        if (keys.has("ccw")) turn(ROT_SPEED * dt);
        if (keys.has("cw")) turn(-ROT_SPEED * dt);
        if (keys.has("in")) zoom(1 - 0.9 * dt);
        if (keys.has("out")) zoom(1 + 0.9 * dt);
        if (keys.has("tiltUp")) tilt(-ROT_SPEED * dt);
        if (keys.has("tiltDown")) tilt(ROT_SPEED * dt);
      }
      if (stick.x || stick.z) {
        // the keys' speed at a full push, scaled by the camera's height as theirs is
        const [dx, dz] = stickPan(yaw, stick.x, stick.z, PAN_SPEED * dt * (moveSpan(at.y) / 900));
        move(dx, dz);
      }
      apply();
    },
    /** The touch joystick: x right, z down the screen, length <= 1; (0, 0) stops. Up moves the
     *  map the way the camera faces, analog, held on the campus as the keys and a drag are.
     *  Ignored while the walker has the camera. */
    setMoveInput(x, z) {
      stick = enabled ? clampStick(x, z) : { x: 0, z: 0 };
    },
    /** Detach every listener — Phase 3 swaps in the first-person controller. */
    dispose() {
      for (const [type, fn, opts] of listeners) canvas.removeEventListener(type, fn, opts);
      keys.clear();
    },
    /** One step of zoom, turn or tilt, exactly as one tap of its key: the Zoom, Turn and Tilt
     *  buttons, for a finger or any pointer, which has no keys, wheel or Shift+drag. False when
     *  nothing was done (the walker has the camera, or the action is not one of those). */
    nudge(action) {
      if (!enabled || !BUTTON_ACTIONS.includes(action)) return false;
      nudge(action);
      return true;
    },
    /** Metres from the camera to the spot on the ground it looks at. */
    get distance() { return dist; },
    /** Where the camera is: x east, y above the ground, z south (a copy). */
    get position() { return { x: at.x, y: at.y, z: at.z }; },
    /** The heading and tilt, for the gauges (overhead-core.js headingDeg, displayPitch). */
    get yaw() { return yaw; },
    get pitch() { return pitch; },
    /** Set the tilt (radians below level, held in range), where the camera is: the view opens
     *  at OPEN_PITCH. Set it before lookAt() when both are wanted, or the spot moves off. */
    setPitch(p) {
      if (!Number.isFinite(p)) return;
      tilt(p - pitch);
      apply();
    },
    /** Go and look at a spot on the ground (held on the campus), facing and tilted as now. From
     *  `d` metres along the line of sight when given (within the zoom's range of heights); else
     *  from the height it is at, with the spot no further ahead than stays on screen. */
    lookAt(x, z, d) {
      const [sx, sz] = clampToBox(x, z, world.box, [focus.x, focus.z]);
      if (Number.isFinite(d) && d > 0) {
        const height = Math.min(Math.max(d * Math.sin(pitch), MIN_HEIGHT), MAX_HEIGHT);
        const to = cameraFor(sx, sz, yaw, pitch, height / Math.sin(pitch));
        [at.x, at.z] = holdCamera(to.x, to.z, height, world.box); // (tilted toward the horizon, d is a long way back)
        at.y = height;
      } else {
        const { ahead } = holdPoint(at, yaw, pitch);
        at.x = sx + Math.sin(yaw) * ahead;
        at.z = sz + Math.cos(yaw) * ahead;
      }
      sync();
      apply();
    },
  };
}
