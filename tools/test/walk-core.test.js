// What a blocked walker does (3d/walk-core.js blockedStep, pure), and that the walker in the
// page does it (3d/player.js), on a made-up campus: a solid building 20 m square with its
// north-west corner at (0, 0), so its north wall runs along z = 0 from x = 0 to x = 20.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");

const D3 = (f) => pathToFileURL(path.join(__dirname, "..", "..", "3d", f)).href;
const inBlock = (x, z) => x >= 0 && x <= 20 && z >= 0 && z <= 20;
const clear = (x, z) => !inBlock(x, z);
const STEP = 3.2 / 60; // one frame of walking

test("blocked step: a walker who meets a wall at a slant slides along it, as before", async () => {
  const { blockedStep } = await import(D3("walk-core.js"));
  const to = blockedStep(10, -0.01, 10 + STEP * 0.7, -0.01 + STEP * 0.7, clear, { sidestep: true });
  assert.deepStrictEqual(to, { x: 10 + STEP * 0.7, z: -0.01, how: "slide" });
});

test("blocked step: square on to a long wall, far from its corners, the walker is held", async () => {
  const { blockedStep, SIDESTEP_REACH } = await import(D3("walk-core.js"));
  assert.ok(SIDESTEP_REACH <= 1.5, "arm's reach, not a walk along the wall");
  const to = blockedStep(10, -0.01, 10, -0.01 + STEP, clear, { sidestep: true });
  assert.deepStrictEqual(to, { x: 10, z: -0.01, how: "held" });
});

test("blocked step: square on to a wall within reach of its corner, the walker steps toward the corner and goes round", async () => {
  const { blockedStep } = await import(D3("walk-core.js"));
  // 0.16 m short of the west corner, the goal straight through the wall and a hair to the east
  let p = { x: 0.16, z: -0.01 };
  const goal = { x: 0.2, z: 6 };
  let sidesteps = 0;
  for (let n = 0; n < 600 && Math.hypot(goal.x - p.x, goal.z - p.z) > 6.01; n++) {
    const d = Math.hypot(goal.x - p.x, goal.z - p.z);
    const nx = p.x + ((goal.x - p.x) / d) * STEP;
    const nz = p.z + ((goal.z - p.z) / d) * STEP;
    if (clear(nx, nz)) { p = { x: nx, z: nz }; continue; }
    const to = blockedStep(p.x, p.z, nx, nz, clear, { sidestep: true });
    assert.ok(clear(to.x, to.z), `stepped into the wall at ${to.x}, ${to.z}`);
    if (to.how === "sidestep") {
      sidesteps++;
      assert.ok(Math.hypot(to.x - p.x, to.z - p.z) <= STEP + 1e-9, "a sidestep is no longer than the step meant");
      assert.ok(to.x < p.x, "the step is toward the corner within reach (west), not along the wall (east)");
    }
    p = { x: to.x, z: to.z };
    if (p.x < 0) break;
  }
  assert.ok(sidesteps > 0, "never stepped to the side");
  assert.ok(p.x < 0, `still held at the wall at x = ${p.x}`);
});

test("blocked step: no step to the side unless asked (indoors a gap beside a wall is a room's doorway)", async () => {
  const { blockedStep } = await import(D3("walk-core.js"));
  assert.strictEqual(blockedStep(0.16, -0.01, 0.16, -0.01 + STEP, clear).how, "held");
  assert.strictEqual(blockedStep(0.16, -0.01, 0.16, -0.01 + STEP, clear, { sidestep: false }).how, "held");
});

test("blocked step: nothing to the side is stepped into, and a step of no length goes nowhere", async () => {
  const { blockedStep } = await import(D3("walk-core.js"));
  // an inside corner: the wall ahead, another wall right beside the walker on the corner's side
  const nook = (x, z) => clear(x, z) && x > 0.1;
  const to = blockedStep(0.16, -0.01, 0.16, -0.01 + STEP, nook, { sidestep: true });
  assert.strictEqual(to.how, "held");
  assert.deepStrictEqual(blockedStep(5, -1, 5, -1, clear, { sidestep: true }), { x: 5, z: -1, how: "held" });
});

// --- the walker in the page ---------------------------------------------------------------

const stubTarget = () => ({ addEventListener() {}, removeEventListener() {} });
globalThis.window ??= stubTarget();
globalThis.document ??= { ...stubTarget(), activeElement: null, querySelector: () => null, hidden: false };

/** The same block as a building outdoors; indoors (Level 2) the same shape is a wall. The walker
 *  starts just north of the north wall, 0.16 m east of its west corner, facing south at it. */
async function makePlayer() {
  const THREE = await import(D3("lib/three.module.js"));
  const { createPlayer } = await import(D3("player.js"));
  const ring = [[0, 0], [20, 0], [20, 20], [0, 20]];
  const solid = { solid: true, bbox: [0, 0, 20, 20], ring, building: { code: "T" } };
  const index = { cells: new Map([["0,0", [solid]]]) };
  const hospital = {
    entranceNear: () => null,
    floor: () => ({ y: 0 }),
    walkable: (id, x, z) => clear(x, z),
    contains: () => true,
    setInside() {},
    elevatorNear: () => null,
    stairsNear: () => null,
    elevatorOn: () => ({ x: 0.16, z: -1.01 }),
    exitSpot: (id, x, z) => ({ x, z: z + 1 }),
  };
  const world = {
    camera: new THREE.PerspectiveCamera(70, 1.5, 0.3, 4000),
    scene: new THREE.Scene(),
    renderer: { domElement: { ...stubTarget(), setPointerCapture() {} } },
  };
  const player = createPlayer(world, index, hospital, { x: 0.16, z: -0.01, yaw: Math.PI }, () => null);
  const walls = [];
  player.onBlocked = () => walls.push(1);
  return { player, walls, hospital, world };
}

test("walker: pushing square on at a building's wall beside its corner, the walker rounds the corner and no wall is called out", async () => {
  const { player, walls } = await makePlayer();
  player.setMoveInput(0, -0.5); // the stick pushed forward: walking
  for (let n = 0; n < 120; n++) player.update(1 / 60);
  const { x, z } = player.object.position;
  assert.ok(x < 0 && z > 0.5, `after 2 s the walker is at ${x.toFixed(2)}, ${z.toFixed(2)}: not round the corner`);
  assert.strictEqual(walls.length, 0, "\"Wall\" was said to a walker on their way round");
});

test("walker: square on to the middle of the wall, the walker is held and told so", async () => {
  const { player, walls } = await makePlayer();
  player.teleport(10, -0.01);
  player.setMoveInput(0, -0.5);
  for (let n = 0; n < 30; n++) player.update(1 / 60);
  assert.deepStrictEqual([player.object.position.x, player.object.position.z], [10, -0.01]);
  assert.ok(walls.length > 0, "a held walker is told of the wall");
});

test("walker: indoors the same push holds the walker; nor does a pull from elsewhere step round outdoors", async () => {
  const { player } = await makePlayer();
  player.nudgeTo(0.16, 0.04); // a pull (not the walker's own step): slides only
  assert.deepStrictEqual([player.object.position.x, player.object.position.z], [0.16, -0.01]);
  player.goToFloor("2", "T-main"); // lands at (0.16, -0.01), indoors
  assert.strictEqual(player.state.floor, "2");
  player.object.rotation.y = Math.PI;
  player.setMoveInput(0, -0.5);
  const landed = [player.object.position.x, player.object.position.z];
  for (let n = 0; n < 60; n++) player.update(1 / 60);
  assert.deepStrictEqual([player.object.position.x, player.object.position.z], landed);
  assert.ok(Math.abs(landed[0] - 0.16) < 1e-9 && Math.abs(landed[1] + 0.01) < 1e-9, `landed at ${landed}`);
});

test("walker: stepping out of a lift the walker faces the way the floor is open, and away from the lift where the floor has nothing to say", async () => {
  const { player } = await makePlayer();
  player.goToFloor("2", "T-main"); // the made-up floor gives no heading: away from the lift (south, +z)
  assert.ok(Math.abs(Math.abs(player.object.rotation.y) - Math.PI) < 1e-9, `faces ${player.object.rotation.y}`);
  const asked = [];
  const { player: second, hospital } = await makePlayer();
  hospital.openHeading = (id, x, z, away) => { asked.push([id, x, z, away]); return 1.25; };
  second.goToFloor("2", "T-main");
  assert.strictEqual(second.object.rotation.y, 1.25);
  assert.strictEqual(asked.length, 1);
  assert.strictEqual(asked[0][0], "2");
  assert.ok(Math.abs(asked[0][1] - 0.16) < 1e-9 && Math.abs(asked[0][2] + 0.01) < 1e-9, "asked at the spot stepped out to");
  assert.ok(Math.abs(Math.abs(asked[0][3]) - Math.PI) < 1e-9, "with the heading away from the lift");
});

test("walker: facing a heading turns the walker and levels the look; in VR the wearer is not turned", async () => {
  const { player, world } = await makePlayer();
  const pitch = world.camera.parent; // the look's pitch carrier on the flat screen
  pitch.rotation.x = 0.6;
  player.face(-Math.PI / 2);
  assert.strictEqual(player.object.rotation.y, -Math.PI / 2);
  assert.strictEqual(pitch.rotation.x, 0);
  player.face(NaN);
  player.face(null);
  assert.strictEqual(player.object.rotation.y, -Math.PI / 2, "not a heading: no turn");
  player.setXr(true);
  player.face(1);
  assert.strictEqual(player.object.rotation.y, -Math.PI / 2, "a headset's wearer turns their own head");
});
