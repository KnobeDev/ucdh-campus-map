// The overhead ("helicopter") camera itself (3d/overhead.js), in node: the real module on the
// real three.js, with a made-up canvas that hands it key, wheel and pointer events, over the
// site's own world box. tools/test/overhead.test.js covers its pure maths (overhead-core.js).
//
// The owner, 2026-12-29: "Fix the overhead movements. The camera should be focused on the
// overhead, not on the ground. I seem to go in circles when turning side to side."
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const D3 = (f) => pathToFileURL(path.join(__dirname, "..", "..", "3d", f)).href;
const BOX = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "3d", "campus-data.site.json"), "utf8")).meta.world;
const TURN_KEYS = ["ArrowLeft", "ArrowRight", "q", "e"];
const TILT_KEYS = ["ArrowUp", "ArrowDown", "PageUp", "PageDown"];

async function make() {
  const THREE = await import(D3("lib/three.module.js"));
  const { createOverheadCamera } = await import(D3("overhead.js"));
  const on = {};
  const canvas = { clientHeight: 760, addEventListener: (t, f) => { on[t] = f; }, removeEventListener() {}, setPointerCapture() {} };
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1100 / 760, 0.3, 4000);
  scene.add(camera);
  const world = { camera, scene, renderer: { xr: {} }, box: BOX, center: { x: (BOX.minX + BOX.maxX) / 2, z: (BOX.minZ + BOX.maxZ) / 2 } };
  const o = createOverheadCamera(world, canvas);
  const ev = (e) => ({ preventDefault() {}, ...e });
  const api = {
    o, camera,
    at: () => [camera.position.x, camera.position.y, camera.position.z],
    tap(key) { on.keydown(ev({ key })); on.keyup(ev({ key })); },
    hold(key, seconds) { on.keydown(ev({ key })); for (let t = 0; t < seconds; t += 1 / 60) o.update(1 / 60); on.keyup(ev({ key })); o.update(1 / 60); },
    wheel(deltaY) { on.wheel(ev({ deltaY })); o.update(0); },
    drag(dx, dy, shiftKey = false) {
      on.pointerdown(ev({ button: 0, pointerId: 1, clientX: 500, clientY: 400, shiftKey }));
      for (let i = 1; i <= 8; i++) on.pointermove(ev({ pointerId: 1, clientX: 500 + (dx * i) / 8, clientY: 400 + (dy * i) / 8 }));
      on.pointerup(ev({ pointerId: 1 }));
      o.update(0);
    },
    /** As main.js opens the view over a walker at (x, z). */
    open(x = 0, z = 0) { o.setPitch(Math.PI / 4); o.lookAt(x, z, 260); },
  };
  api.open();
  return api;
}
const outside = (p, h = 0) => Math.max(BOX.minX - p[0], p[0] - BOX.maxX, BOX.minZ - p[2], p[2] - BOX.maxZ, 0) - 1.5 * h;
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

test("helicopter: a full turn, by every control that turns, leaves the camera exactly where it is", async () => {
  const c = await make();
  const start = c.at();
  assert.ok(Math.abs(start[1] - 260 * Math.SQRT1_2) < 1e-9 && Math.abs(start[2] - 260 * Math.SQRT1_2) < 1e-9, `opens 260 m off at 45: ${start}`);
  for (const key of TURN_KEYS) {
    const yaw0 = c.o.yaw;
    for (let i = 0; i < 35; i++) { c.tap(key); assert.deepStrictEqual(c.at(), start, `${key}, tap ${i + 1}`); }
    assert.ok(Math.abs(Math.abs(c.o.yaw - yaw0) - 35 * 0.18) < 1e-9 && 35 * 0.18 > 2 * Math.PI, `${key}: all the way round`);
    c.hold(key, 2);
    assert.deepStrictEqual(c.at(), start, `${key} held`);
  }
  for (const action of ["ccw", "cw"]) {
    for (let i = 0; i < 35; i++) assert.strictEqual(c.o.nudge(action), true);
    assert.deepStrictEqual(c.at(), start, `the Turn button (${action}), all the way round`);
  }
  const yaw0 = c.o.yaw;
  for (let i = 0; i < 5; i++) c.drag(300, 0, true); // 1500 px: more than a full turn
  assert.ok(Math.abs(c.o.yaw - yaw0) > 2 * Math.PI);
  assert.deepStrictEqual(c.at(), start, "Shift+drag, all the way round");
  c.drag(-900, 0, true);
  assert.deepStrictEqual(c.at(), start, "and back the other way");
});

test("helicopter: tilting, by every control that tilts, leaves the camera exactly where it is", async () => {
  const THREE0 = await import(D3("lib/three.module.js"));
  const c = await make();
  const start = c.at();
  for (const key of TILT_KEYS) {
    const p0 = c.o.pitch;
    for (let i = 0; i < 12; i++) { c.tap(key); assert.deepStrictEqual(c.at(), start, `${key}, tap ${i + 1}`); }
    assert.notStrictEqual(c.o.pitch, p0, `${key} tilted it`);
    c.hold(key, 2);
    assert.deepStrictEqual(c.at(), start, `${key} held to the end of the scale`);
  }
  for (const action of ["tiltUp", "tiltDown", "tiltDown", "tiltUp"]) { c.o.nudge(action); assert.deepStrictEqual(c.at(), start, `the Tilt button (${action})`); }
  c.drag(0, 400, true); c.drag(0, -700, true); c.drag(120, 90, true);
  assert.deepStrictEqual(c.at(), start, "Shift+drag up and down");
  // up looks up, toward the horizon; down looks down, at the ground: keys, buttons and a drag alike
  for (const [up, down] of [[() => c.tap("ArrowUp"), () => c.tap("ArrowDown")], [() => c.tap("PageUp"), () => c.tap("PageDown")],
    [() => c.o.nudge("tiltUp"), () => c.o.nudge("tiltDown")], [() => c.drag(0, -40, true), () => c.drag(0, 40, true)]]) {
    c.o.setPitch(Math.PI / 4);
    const level = () => -c.camera.getWorldDirection(new THREE0.Vector3()).y; // 0 level, 1 straight down
    const l0 = level();
    up();
    assert.ok(level() < l0 - 0.05, "up looks nearer the horizon");
    down(); down();
    assert.ok(level() > l0 + 0.05, "down looks nearer the ground");
  }
  c.o.setPitch(0.3);
  assert.deepStrictEqual(c.at(), start, "setPitch");
  // and the camera looks along its heading and tilt
  const THREE = await import(D3("lib/three.module.js"));
  const f = c.camera.getWorldDirection(new THREE.Vector3());
  assert.ok(Math.abs(f.y + Math.sin(c.o.pitch)) < 1e-9 && Math.abs(Math.atan2(-f.x, -f.z) - Math.atan2(Math.sin(c.o.yaw), Math.cos(c.o.yaw))) < 1e-9, `${f.x} ${f.y} ${f.z}`);
});

// The owner, 2026-12-29: W A S D follow the camera, for a tap and for a held key alike.
test("helicopter: W A S D move forward, left, back and right on screen, facing north, east, south and west", async () => {
  const E = [1, 0], W = [-1, 0], N = [0, -1], S = [0, 1]; // +x east, +z south
  const facing = [
    ["north", 0, { w: N, s: S, d: E, a: W }],
    ["east", -Math.PI / 2, { w: E, s: W, d: S, a: N }],
    ["south", Math.PI, { w: S, s: N, d: W, a: E }],
    ["west", Math.PI / 2, { w: W, s: E, d: N, a: S }],
  ];
  for (const [name, yaw, want] of facing) {
    const c = await make();
    c.drag(-yaw / 0.005, 0, true); // Shift+drag turns 0.005 rad a pixel, where the camera is
    assert.ok(Math.abs(c.o.yaw - yaw) < 1e-9, `facing ${name}: ${c.o.yaw}`);
    for (const [key, [ux, uz]] of Object.entries(want)) {
      for (const k of [key, key.toUpperCase()]) {
        let a = c.at();
        c.tap(k);
        let b = c.at();
        assert.ok(Math.abs(b[0] - a[0] - 15.6 * ux) < 1e-6 && Math.abs(b[2] - a[2] - 15.6 * uz) < 1e-6 && b[1] === a[1], `facing ${name}, ${k} tapped: ${a} -> ${b}`);
        a = c.at();
        c.hold(k, 0.5);
        b = c.at();
        const along = (b[0] - a[0]) * ux + (b[2] - a[2]) * uz, across = (b[0] - a[0]) * uz - (b[2] - a[2]) * ux;
        assert.ok(along > 20 && Math.abs(across) < 1e-6 && b[1] === a[1], `facing ${name}, ${k} held: ${along} along, ${across} across`);
      }
      assert.ok(Math.abs(c.o.yaw - yaw) < 1e-9, "a move keeps the heading");
      c.open(); c.drag(-(yaw - c.o.yaw) / 0.005, 0, true); // back to the middle, clear of the edges
    }
  }
  // and at a heading between: W goes where the camera looks, D to its right
  const c = await make();
  c.drag(-2.2 / 0.005, 0, true);
  const THREE = await import(D3("lib/three.module.js"));
  const look = c.camera.getWorldDirection(new THREE.Vector3());
  const g = Math.hypot(look.x, look.z);
  let a = c.at(); c.tap("w"); let b = c.at();
  assert.ok(Math.abs(b[0] - a[0] - (15.6 * look.x) / g) < 1e-6 && Math.abs(b[2] - a[2] - (15.6 * look.z) / g) < 1e-6, "W: the way the camera looks");
  a = c.at(); c.tap("d"); b = c.at();
  assert.ok(Math.abs(b[0] - a[0] - (15.6 * -look.z) / g) < 1e-6 && Math.abs(b[2] - a[2] - (15.6 * look.x) / g) < 1e-6, "D: to its right");
});

test("helicopter: moving and zooming still move it; a zoom keeps the spot looked at and can be undone", async () => {
  const c = await make();
  let a = c.at();
  c.tap("w");
  assert.ok(Math.abs(c.at()[2] - a[2] + 15.6) < 1e-9 && c.at()[0] === a[0] && c.at()[1] === a[1], "W, facing north: 6% of 260 m north");
  c.o.setPitch(0.15);
  a = c.at();
  c.tap("d");
  assert.ok(Math.abs(c.at()[0] - a[0] - 15.6) < 1e-9, "D is no faster for looking at the horizon");
  c.open(40, -60);
  a = c.at();
  c.tap("+");
  assert.ok(Math.abs(c.o.distance - 208) < 1e-9 && Math.abs(c.o.focus.x - 40) < 1e-9 && Math.abs(c.o.focus.z + 60) < 1e-9, "+ comes closer to the spot");
  c.tap("-");
  assert.ok(c.at().every((v, i) => Math.abs(v - a[i]) < 1e-9), "- undoes it");
  c.wheel(120);
  assert.ok(c.at()[1] > a[1] && Math.abs(c.o.focus.x - 40) < 1e-9, "the wheel zooms out from the spot");
  c.drag(-100, 0);
  assert.ok(c.o.focus.x > 41, "a drag to the left takes the view east");
  // the zoom's range is the camera's height, whatever the tilt
  for (const pitch of [0.15, 0.5, Math.PI / 4, 1.56]) {
    c.open(); c.o.setPitch(pitch);
    for (let i = 0; i < 40; i++) c.tap("-");
    assert.ok(Math.abs(c.at()[1] - 2500 * Math.SQRT1_2) < 1e-6, `as far out at tilt ${pitch}: ${c.at()[1]}`);
    const top = c.at();
    c.tap("-");
    assert.deepStrictEqual(c.at(), top, "and no further");
    for (let i = 0; i < 60; i++) c.tap("+");
    assert.ok(Math.abs(c.at()[1] - 25 * Math.SQRT1_2) < 1e-6, `as close at tilt ${pitch}: ${c.at()[1]}`);
  }
});

test("helicopter: every edge of the campus can be brought to the middle of the view, and the spot looked at is held there", async () => {
  for (const [key, axis, edge] of [["w", "z", BOX.minZ], ["s", "z", BOX.maxZ], ["a", "x", BOX.minX], ["d", "x", BOX.maxX]]) {
    for (const turns of [0, 9, 17, 26]) {
      const c = await make();
      for (let i = 0; i < turns; i++) c.tap("q");
      c.hold(key, 40);
      const f = c.o.focus;
      const inside = f.x >= BOX.minX - 1e-6 && f.x <= BOX.maxX + 1e-6 && f.z >= BOX.minZ - 1e-6 && f.z <= BOX.maxZ + 1e-6;
      const toEdge = Math.min(f.x - BOX.minX, BOX.maxX - f.x, f.z - BOX.minZ, BOX.maxZ - f.z);
      assert.ok(inside && Math.abs(toEdge) < 1e-6, `${key} after ${turns} turns: the spot is held at an edge: ${f.x}, ${f.z}`);
      // facing north the keys are the compass: each edge by its own key
      if (turns === 0) assert.ok(Math.abs(f[axis] - edge) < 1e-6, `${key}, facing north: the spot is at its edge: ${f[axis]} of ${edge}`);
    }
  }
});

// Found in review, 2026-12-29: zooming while tilted toward the horizon, with a turn between,
// walked the camera out of the campus without limit (10 km in three rounds).
test("helicopter: no run of turns, tilts, zooms, moves and looks carries the camera off the campus", async () => {
  const c = await make();
  for (let i = 0; i < 30; i++) c.tap("-");
  for (let i = 0; i < 10; i++) c.tap("ArrowUp");
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < 40; i++) c.tap("+");
    for (let i = 0; i < 17; i++) c.tap("q");
    for (let i = 0; i < 40; i++) c.tap("-");
    for (let i = 0; i < 17; i++) c.tap("q");
    assert.ok(outside(c.at(), c.at()[1]) <= 1e-6, `round ${round}: ${c.at()}`);
  }
  const keys = [...TURN_KEYS, ...TILT_KEYS, "w", "a", "s", "d", "+", "-"];
  for (const seed of [1, 7, 42]) {
    const r = rng(seed);
    const k = await make();
    for (let i = 0; i < 20000; i++) {
      const n = r();
      const before = k.at();
      if (n < 0.7) k.tap(keys[Math.floor(r() * keys.length)]);
      else if (n < 0.8) k.hold(keys[Math.floor(r() * keys.length)], r());
      else if (n < 0.87) k.drag((r() - 0.5) * 600, (r() - 0.5) * 600, r() < 0.5);
      else if (n < 0.93) k.wheel(r() < 0.5 ? 120 : -120);
      else if (n < 0.97) k.o.lookAt((r() - 0.5) * 2400, (r() - 0.5) * 2000);
      else k.open((r() - 0.5) * 1700, (r() - 0.5) * 1500);
      const p = k.at();
      assert.ok(p.every(Number.isFinite), `seed ${seed}, step ${i}: ${p}`);
      assert.ok(p[1] >= 25 * Math.SQRT1_2 - 1e-9 && p[1] <= 2500 * Math.SQRT1_2 + 1e-9, `seed ${seed}, step ${i}: height ${p[1]}`);
      assert.ok(outside(p, p[1]) <= 1e-6, `seed ${seed}, step ${i}: ${p} is more than 1.5 heights outside the campus (from ${before})`);
    }
  }
});

test("helicopter: looking at a spot (the inset map's click) keeps the height and has the spot in view at any tilt", async () => {
  const THREE = await import(D3("lib/three.module.js"));
  for (const pitch of [0.15, 0.4, Math.PI / 4, 1.2, 1.56]) {
    const c = await make();
    c.o.setPitch(pitch);
    for (let i = 0; i < 7; i++) c.tap("q");
    const h = c.at()[1];
    c.o.lookAt(300, -200);
    assert.strictEqual(c.at()[1], h, "from the same height");
    c.camera.updateMatrixWorld(true);
    const v = new THREE.Vector3(300, 0, -200).project(c.camera);
    assert.ok(Math.abs(v.x) < 1e-6 && Math.abs(v.y) < 0.75 && v.z < 1, `tilt ${pitch}: the spot is on screen, on the middle line: ${v.x}, ${v.y}`);
    if (pitch >= 0.6) assert.ok(Math.abs(v.y) < 1e-6, "in the middle of the view");
  }
});
