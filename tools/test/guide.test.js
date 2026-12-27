// The guiding sound's decisions (3d/guide-core.js): where it plays (10 feet ahead along the
// route), how often (about once a second), and when it holds its tongue (while the walker
// walks backwards). No audio and no three.js here: the rule runs in node as it runs in the page.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "..", "3d", "guide-core.js")).href);

// The walker faces (-sin yaw, -cos yaw): yaw 0 looks north (-z). Walking "forward" is -z.
const FPS = 60;
const DT = 1 / FPS;

/** Walk a detector for `seconds` at `speed` m/s along heading `moveDeg` (0 = the way faced, 180 = straight back). */
function walk(detector, at, { seconds, speed, moveDeg = 0, yaw = 0, dt = DT }) {
  const events = [];
  const a = yaw + (moveDeg * Math.PI) / 180;
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    at.x += -Math.sin(a) * speed * dt;
    at.z += -Math.cos(a) * speed * dt;
    const r = detector.step(at.x, at.z, yaw, dt);
    if (r.changed) events.push({ changed: r.changed, t: +((i + 1) * dt).toFixed(3) });
  }
  return events;
}

test("guide: the thresholds are the ones agreed", async () => {
  const g = await load();
  assert.strictEqual(g.GUIDE_AHEAD_M, 3.048, "10 feet");
  assert.strictEqual(g.BEAT_S, 1);
  assert.strictEqual(g.BACK_SPEED, 0.3);
  assert.strictEqual(g.BACK_COS, -0.5, "more than 120 degrees from the way faced");
  assert.strictEqual(g.BACK_HOLD_S, 0.3);
  assert.strictEqual(g.FORWARD_COS, -0.25);
  assert.strictEqual(g.STILL_SPEED, 0.1);
  assert.strictEqual(g.FORWARD_HOLD_S, 0.4);
  assert.strictEqual(g.JUMP_SPEED, 15);
  assert.strictEqual(g.SAY_PAUSED, "Guiding sound paused while you walk backwards.");
  assert.strictEqual(g.SAY_BACK, "Guiding sound back on.");
});

test("guide: walking backwards starts after 0.3 s in a row, not before", async () => {
  const g = await load();
  const d = g.createBackwardsDetector();
  const at = { x: 0, z: 0 };
  d.step(at.x, at.z, 0, DT);
  assert.deepStrictEqual(walk(d, at, { seconds: 0.25, speed: 1.4, moveDeg: 180 }), [], "a quarter second is not enough");
  assert.strictEqual(d.backwards, false);
  const ev = walk(d, at, { seconds: 0.2, speed: 1.4, moveDeg: 180 });
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].changed, "started");
  assert.ok(Math.abs(0.25 + ev[0].t - 0.3) <= DT + 1e-9, `started ${0.25 + ev[0].t} s in`);
  assert.strictEqual(d.backwards, true);
});

test("guide: a step back that is broken off starts the count again", async () => {
  const g = await load();
  const d = g.createBackwardsDetector();
  const at = { x: 0, z: 0 };
  d.step(0, 0, 0, DT);
  for (let i = 0; i < 5; i++) {
    assert.deepStrictEqual(walk(d, at, { seconds: 0.2, speed: 1.4, moveDeg: 180 }), []);
    assert.deepStrictEqual(walk(d, at, { seconds: 0.05, speed: 1.4, moveDeg: 0 }), []);
  }
  assert.strictEqual(d.backwards, false, "one second of stepping back in all, never 0.3 s in a row");
});

test("guide: only faster than 0.3 m/s and more than 120 degrees from the way faced counts", async () => {
  const g = await load();
  const tryIt = (opts) => { const d = g.createBackwardsDetector(); const at = { x: 0, z: 0 }; d.step(0, 0, opts.yaw || 0, DT); walk(d, at, { seconds: 1, ...opts }); return d.backwards; };
  assert.strictEqual(tryIt({ speed: 1.4, moveDeg: 180 }), true, "straight back");
  assert.strictEqual(tryIt({ speed: 1.4, moveDeg: 125 }), true, "125 degrees");
  assert.strictEqual(tryIt({ speed: 1.4, moveDeg: -125 }), true, "125 degrees the other way");
  assert.strictEqual(tryIt({ speed: 1.4, moveDeg: 115 }), false, "115 degrees is a sidestep");
  assert.strictEqual(tryIt({ speed: 1.4, moveDeg: 90 }), false, "sideways");
  assert.strictEqual(tryIt({ speed: 1.4, moveDeg: 0 }), false, "forward");
  assert.strictEqual(tryIt({ speed: 0.29, moveDeg: 180 }), false, "a drift back slower than 0.3 m/s");
  assert.strictEqual(tryIt({ speed: 0.31, moveDeg: 180 }), true, "just faster");
  assert.strictEqual(tryIt({ speed: 1.4, moveDeg: 180, yaw: 2.2 }), true, "whichever way the walker faces");
  assert.strictEqual(tryIt({ speed: 1.4, moveDeg: 0, yaw: 2.2 }), false);
});

test("guide: it ends after 0.4 s in a row of walking forward, or of standing still", async () => {
  const g = await load();
  for (const [what, opts] of [["forward", { speed: 1.4, moveDeg: 0 }], ["a sidestep", { speed: 1.4, moveDeg: 100 }], ["standing still", { speed: 0 }], ["a creep under 0.1 m/s", { speed: 0.09, moveDeg: 180 }]]) {
    const d = g.createBackwardsDetector();
    const at = { x: 0, z: 0 };
    d.step(0, 0, 0, DT);
    walk(d, at, { seconds: 0.5, speed: 1.4, moveDeg: 180 });
    assert.strictEqual(d.backwards, true);
    assert.deepStrictEqual(walk(d, at, { seconds: 0.35, ...opts }), [], `${what}: 0.35 s is not enough`);
    assert.strictEqual(d.backwards, true);
    const ev = walk(d, at, { seconds: 0.2, ...opts });
    assert.deepStrictEqual(ev.map((e) => e.changed), ["ended"], what);
    assert.ok(Math.abs(0.35 + ev[0].t - 0.4) <= DT + 1e-9, `${what}: ended ${0.35 + ev[0].t} s in`);
    assert.strictEqual(d.backwards, false);
  }
});

test("guide: between the two limits nothing changes (no flicker at the edge)", async () => {
  const g = await load();
  const d = g.createBackwardsDetector();
  const at = { x: 0, z: 0 };
  d.step(0, 0, 0, DT);
  // 110 degrees: not backwards enough to start (cosine -0.34 is above -0.5) ...
  walk(d, at, { seconds: 2, speed: 1.4, moveDeg: 110 });
  assert.strictEqual(d.backwards, false);
  walk(d, at, { seconds: 0.5, speed: 1.4, moveDeg: 180 });
  assert.strictEqual(d.backwards, true);
  // ... and not forward enough to end (cosine -0.34 is below -0.25); nor is a slow step back (0.2 m/s).
  assert.deepStrictEqual(walk(d, at, { seconds: 2, speed: 1.4, moveDeg: 110 }), []);
  assert.deepStrictEqual(walk(d, at, { seconds: 2, speed: 0.2, moveDeg: 180 }), []);
  assert.strictEqual(d.backwards, true);
  // A moment forward that is broken off does not end it either.
  for (let i = 0; i < 5; i++) {
    walk(d, at, { seconds: 0.3, speed: 1.4, moveDeg: 0 });
    walk(d, at, { seconds: 0.05, speed: 1.4, moveDeg: 180 });
  }
  assert.strictEqual(d.backwards, true);
});

test("guide: a jump (a lift, a teleport, a VR hop) is ignored", async () => {
  const g = await load();
  const d = g.createBackwardsDetector();
  const at = { x: 0, z: 0 };
  d.step(0, 0, 0, DT);
  // Thrown 5 m straight back in one frame, again and again: 300 m/s is not walking.
  for (let i = 0; i < 60; i++) { at.z += 5; assert.strictEqual(d.step(at.x, at.z, 0, DT).changed, null); }
  assert.strictEqual(d.backwards, false);
  // A hop in the middle of a walk back neither counts nor breaks the row.
  walk(d, at, { seconds: 0.2, speed: 1.4, moveDeg: 180 });
  at.z -= 30; d.step(at.x, at.z, 0, DT);
  const ev = walk(d, at, { seconds: 0.15, speed: 1.4, moveDeg: 180 });
  assert.deepStrictEqual(ev.map((e) => e.changed), ["started"]);
  // And while walking backwards, a hop forward does not end it.
  at.z -= 30; d.step(at.x, at.z, 0, DT);
  assert.strictEqual(d.backwards, true);
  // A frame with no time in it is ignored too.
  assert.strictEqual(d.step(at.x + 9, at.z, 0, 0).changed, null);
});

test("guide: the same at 30 and at 90 frames a second", async () => {
  const g = await load();
  for (const fps of [30, 72, 90]) {
    const d = g.createBackwardsDetector();
    const at = { x: 0, z: 0 };
    d.step(0, 0, 0, 1 / fps);
    const ev = walk(d, at, { seconds: 1, speed: 1.4, moveDeg: 180, dt: 1 / fps });
    assert.deepStrictEqual(ev.map((e) => e.changed), ["started"]);
    assert.ok(Math.abs(ev[0].t - 0.3) <= 1 / fps + 1e-9, `${fps} fps: started at ${ev[0].t} s`);
  }
});

test("guide: the sound's place is 10 feet ahead along the route, round its corners, and at its end when less is left", async () => {
  const g = await load();
  const route = [[0, 0], [10, 0], [10, 10]];
  const near = (p, x, z) => assert.ok(Math.hypot(p.x - x, p.z - z) < 1e-9, `${p.x}, ${p.z} is not ${x}, ${z}`);
  near(g.guidePoint(route, 0, 0), 3.048, 0);
  near(g.guidePoint(route, 2, 0.6), 5.048, 0); // a little off the line: measured from the nearest point of it
  near(g.guidePoint(route, 9, 0), 10, 2.048); // round the corner, along the line, not through it
  near(g.guidePoint(route, 10, 5), 10, 8.048);
  const last = g.guidePoint(route, 10, 8.5);
  near(last, 10, 10);
  assert.strictEqual(last.end, true, "less than 10 feet left: at the route's end");
  assert.strictEqual(g.guidePoint(route, 0, 0).end, false);
  assert.strictEqual(g.guidePoint(null, 0, 0), null);
  assert.strictEqual(g.guidePoint([[1, 1]], 0, 0), null, "a single point is not a route");
});

/** Drive a guide for `seconds`; returns what it asked to be played and said. */
function run(guide, state, { seconds, speed = 0, moveDeg = 0, dt = DT, ...rest }) {
  const out = { plays: [], says: [] };
  const a = (state.yaw || 0) + (moveDeg * Math.PI) / 180;
  for (let i = 0, n = Math.round(seconds / dt); i < n; i++) {
    state.x += -Math.sin(a) * speed * dt;
    state.z += -Math.cos(a) * speed * dt;
    const r = guide.step({ pts: state.pts, x: state.x, z: state.z, yaw: state.yaw || 0, dt, enabled: true, paused: false, ...rest });
    if (r.play) out.plays.push({ ...r.play, t: (i + 1) * dt });
    if (r.say) out.says.push(r.say);
  }
  return out;
}
// A route north from the walker: the way faced at yaw 0.
const north = () => ({ x: 0, z: 0, yaw: 0, pts: [[0, 0], [0, -100]] });

test("guide: about once a second while a route is active, from 10 feet ahead of where the walker is now", async () => {
  const g = await load();
  const guide = g.createGuide();
  const s = north();
  const out = run(guide, s, { seconds: 5, speed: 1.4 });
  assert.ok(out.plays.length >= 5 && out.plays.length <= 6, `${out.plays.length} sounds in 5 seconds`);
  assert.ok(out.plays[0].t <= 0.5, "the first comes at once, not a second in");
  for (let i = 1; i < out.plays.length; i++) assert.ok(Math.abs(out.plays[i].t - out.plays[i - 1].t - 1) < 2 * DT, "a second apart");
  for (const p of out.plays) {
    const walkerZ = -1.4 * p.t;
    assert.ok(Math.abs(p.x) < 1e-9 && Math.abs(p.z - (walkerZ - 3.048)) < 1e-6, `at ${p.t.toFixed(2)} s the sound is at ${p.z}, the walker at ${walkerZ}`);
  }
  assert.deepStrictEqual(out.says, []);
});

test("guide: no route, the sound switched off, or a dialog up: nothing plays and nothing is said", async () => {
  const g = await load();
  const s = north();
  assert.deepStrictEqual(run(g.createGuide(), { ...s, pts: null }, { seconds: 3, speed: 1.4, moveDeg: 180 }), { plays: [], says: [] });
  assert.deepStrictEqual(run(g.createGuide(), { ...s }, { seconds: 3, speed: 1.4, moveDeg: 180, enabled: false }), { plays: [], says: [] });
  assert.deepStrictEqual(run(g.createGuide(), { ...s }, { seconds: 3, speed: 1.4, moveDeg: 180, paused: true }), { plays: [], says: [] });
});

test("guide: walking backwards holds the sound and says so once; walking on brings it back and says so once", async () => {
  const g = await load();
  const guide = g.createGuide();
  const s = north();
  run(guide, s, { seconds: 2, speed: 1.4 });
  const back = run(guide, s, { seconds: 4, speed: 1.4, moveDeg: 180 });
  assert.deepStrictEqual(back.says, [g.SAY_PAUSED], "said once, however long the walk back");
  assert.ok(back.plays.every((p) => p.t <= 0.3 + DT), `nothing plays once it holds: ${back.plays.map((p) => p.t.toFixed(2))}`);
  // Standing still for 0.4 s ends it.
  const still = run(guide, s, { seconds: 3, speed: 0 });
  assert.deepStrictEqual(still.says, [g.SAY_BACK]);
  assert.ok(still.plays.length >= 2 && still.plays[0].t >= 0.4, "the sound is back, after the 0.4 s");
  // And again, once the walker has walked on for a while: each hold is announced once.
  run(guide, s, { seconds: g.REPEAT_AFTER_S, speed: 1.4 });
  const again = run(guide, s, { seconds: 1, speed: 1.4, moveDeg: 180 });
  assert.deepStrictEqual(again.says, [g.SAY_PAUSED]);
  const on = run(guide, s, { seconds: 1, speed: 1.4 });
  assert.deepStrictEqual(on.says, [g.SAY_BACK]);
});

test("guide: shuffling back and forth does not fill the status line: a hold within 10 s of \"back on\" is silent both ways", async () => {
  const g = await load();
  assert.strictEqual(g.REPEAT_AFTER_S, 10);
  const guide = g.createGuide();
  const s = north();
  run(guide, s, { seconds: 2, speed: 1.4 });
  const says = [];
  let heldPlays = 0;
  // 8 seconds of one second back, one second on
  for (let i = 0; i < 4; i++) {
    const back = run(guide, s, { seconds: 1, speed: 1.4, moveDeg: 180 });
    heldPlays += back.plays.filter((p) => p.t > 0.3 + DT).length;
    says.push(...back.says, ...run(guide, s, { seconds: 1, speed: 1.4 }).says);
  }
  assert.deepStrictEqual(says, [g.SAY_PAUSED, g.SAY_BACK], "said for the first hold only");
  assert.strictEqual(heldPlays, 0, "the sound is still held every time, said or not");
  // ten seconds after that "back on", the next hold is spoken of again
  run(guide, s, { seconds: g.REPEAT_AFTER_S, speed: 1.4 });
  assert.deepStrictEqual(run(guide, s, { seconds: 1, speed: 1.4, moveDeg: 180 }).says, [g.SAY_PAUSED]);
  assert.deepStrictEqual(run(guide, s, { seconds: 1, speed: 1.4 }).says, [g.SAY_BACK]);
});

test("guide: the hold belongs to the route: when guiding stops mid-hold nothing more is said, and the next route starts clean", async () => {
  const g = await load();
  const guide = g.createGuide();
  const s = north();
  assert.deepStrictEqual(run(guide, s, { seconds: 1, speed: 1.4, moveDeg: 180 }).says, [g.SAY_PAUSED]);
  // guiding stops (arrived, or Stop guiding), the walker walks on
  assert.deepStrictEqual(run(guide, { ...s, pts: null }, { seconds: 2, speed: 1.4 }), { plays: [], says: [] });
  const next = run(guide, s, { seconds: 1.5, speed: 1.4 });
  assert.deepStrictEqual(next.says, [], 'no "back on" for a hold that ended with its route');
  assert.ok(next.plays.length >= 1);
  // switched off mid-hold, then on again: the same
  run(guide, s, { seconds: 1, speed: 1.4, moveDeg: 180 });
  assert.deepStrictEqual(run(guide, s, { seconds: 1, speed: 1.4, enabled: false }), { plays: [], says: [] });
  assert.deepStrictEqual(run(guide, s, { seconds: 1.5, speed: 1.4 }).says, []);
});

test("guide: a lift ride or a hop while guided neither holds the sound nor is spoken of", async () => {
  const g = await load();
  const guide = g.createGuide();
  const s = north();
  run(guide, s, { seconds: 1, speed: 1.4 });
  s.z += 40; // set down 40 m behind, in one frame
  const out = run(guide, s, { seconds: 2, speed: 1.4 });
  assert.deepStrictEqual(out.says, []);
  assert.ok(out.plays.length >= 2);
});

test("heading along a route: toward its first point more than a step or two away; none when the route is all underfoot", async () => {
  const g = await load();
  const close = (a, b) => assert.ok(Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 1e-9, `${a} is not ${b}`);
  // yaw: forward is (-sin yaw, -cos yaw): 0 faces north (-z), -90 degrees faces east (+x)
  close(g.headingAlong([[0, 0], [10, 0], [10, 10]], 0, 0), -Math.PI / 2);
  close(g.headingAlong([[0, 0], [0, 10]], 0, 0), Math.PI); // south
  close(g.headingAlong([[0, 0], [0, -10]], 0, 0), 0); // north
  // a first point right beside the walker (the join onto the walkway) says nothing of the way: the next one does
  close(g.headingAlong([[0, 0], [0.5, 0.5], [0.5, 30]], 0, 0), Math.atan2(-0.5, -30));
  // a short route: its end, if that is a step away at all
  close(g.headingAlong([[0, 0], [1, 0]], 0, 0), -Math.PI / 2);
  assert.strictEqual(g.headingAlong([[0, 0], [0.1, 0]], 0, 0), null);
  assert.strictEqual(g.headingAlong(null, 0, 0), null);
  assert.strictEqual(g.headingAlong([[3, 3]], 0, 0), null);
});
