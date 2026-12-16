// Can a walker be guided to a room on EVERY floor of the Medical Center? Over the real data
// the site ships (3d/campus-data.site.json): the destination list, the lift on Level 1, the
// floor picker, the landing on the arrival floor and the walk from there to the room.
//
// "The walker's collision" below is interior-core's walkable(): the one predicate the browser
// stops the walker with. A route line that fails it somewhere cannot be followed.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const url = (f) => pathToFileURL(path.join(__dirname, "..", "..", "3d", f)).href;
const DATA = path.join(__dirname, "..", "..", "3d", "campus-data.site.json");
const load = async () => ({
  core: await import(url("interior-core.js")),
  wf: await import(url("wayfind-core.js")),
  hospital: JSON.parse(fs.readFileSync(DATA, "utf8")).hospital,
});
const shapesOf = (f) => [...f.rings, ...(f.links || []).map((l) => l.ring)];
const FLOORS_WITH_ROOMS = ["LL", "1", "2", "3", "4", "5", "6", "7", "8", "10", "11", "12", "14"];
const STEP = 0.25; // metres between the points checked along a route line

/** Do segments a-b and c-d properly cross? */
function crosses(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(a, b, c); const d2 = o(a, b, d); const d3 = o(c, d, a); const d4 = o(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** What is wrong with a route line on a floor: counts of points off the floor, wall crossings, points the walker cannot stand on. */
function faults(core, f, pts) {
  const shapes = shapesOf(f);
  const walls = [...f.interior.perimeter, ...core.wallSegments(f.interior)];
  const out = { off: 0, wallCrossings: 0, blocked: 0 };
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1]; const b = pts[k];
    for (const w of walls) if (crosses(a, b, [w[0], w[1]], [w[2], w[3]])) out.wallCrossings++;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP));
    for (let q = 0; q <= n; q++) {
      const x = a[0] + ((b[0] - a[0]) * q) / n; const z = a[1] + ((b[1] - a[1]) * q) / n;
      if (!shapes.some((r) => core.inRing(r, x, z))) out.off++;
      else if (!core.walkable(f.interior, shapes, x, z)) out.blocked++;
    }
  }
  return out;
}

test("floors: every room on every floor is in the wayfinding list, once", async () => {
  const { wf, hospital } = await load();
  const list = wf.roomDestinations(hospital.floors, (id) => `Level ${id}`);
  const want = hospital.floors.flatMap((f) => f.nodes.filter((n) => n.kind === "room").map((n) => `r:${f.id}:${n.id}`));
  assert.deepStrictEqual(list.map((t) => t.id).sort(), [...want].sort());
  assert.strictEqual(new Set(list.map((t) => t.id)).size, list.length, "a room is listed twice");
  for (const id of FLOORS_WITH_ROOMS) {
    assert.ok(list.some((t) => t.floor === id), `no room of floor ${id} is in the list`);
  }
  for (const t of list) {
    assert.strictEqual(t.kind, "room");
    assert.ok(t.name && t.floorName && t.node && Number.isFinite(t.x) && Number.isFinite(t.z), `${t.id} is incomplete`);
  }
});

test("floors: no room stands in a lift shaft, in a stairwell or in a wall", async () => {
  const { core, hospital } = await load();
  for (const f of hospital.floors) {
    const { frame, cells } = f.interior;
    for (const n of f.nodes.filter((x) => x.kind === "room")) {
      const c = core.cellOf(frame, n.x, n.z);
      assert.notStrictEqual(cells[core.idx(frame, c.i, c.j)], core.SOLID, `${f.id}: ${n.label} stands in a lift or stair core`);
      assert.ok(core.walkable(f.interior, shapesOf(f), n.x, n.z), `${f.id}: ${n.label} stands in a wall's margin: the walker cannot reach the spot`);
    }
  }
});

test("floors: from every lift landing to every room the line stays on the floor, crosses no wall, and the walker's collision lets it through", async () => {
  const { core, hospital } = await load();
  let routes = 0;
  const bad = [];
  for (const f of hospital.floors) {
    const shapes = shapesOf(f);
    const rooms = f.nodes.filter((n) => n.kind === "room");
    for (const e of f.nodes.filter((n) => n.kind === "elevator")) {
      const land = core.exitSpot(f.interior, shapes, e.x, e.z);
      assert.ok(land, `${f.id}: no corridor to step out into beside ${e.id}`);
      assert.ok(core.walkable(f.interior, shapes, land.x, land.z), `${f.id}: the landing beside ${e.id} is not walkable`);
      for (const r of rooms) {
        routes++;
        const w = core.routeIndoor(f.interior, land, r, { rings: shapes });
        if (!w) { bad.push(`${f.id}: no route from ${e.id} to ${r.label}`); continue; }
        assert.deepStrictEqual(w.pts[0], [land.x, land.z]);
        assert.deepStrictEqual(w.pts[w.pts.length - 1], [r.x, r.z]);
        const x = faults(core, f, w.pts);
        if (x.off || x.wallCrossings || x.blocked) bad.push(`${f.id}: ${e.id} to ${r.label}: ${JSON.stringify(x)}`);
      }
    }
  }
  assert.ok(routes > 400, `only ${routes} lift-to-room routes were checked`);
  assert.deepStrictEqual(bad, [], `${bad.length} of ${routes} lift-to-room routes cannot be followed`);
});

test("floors: floors 2 and 3 are walked across their connector bands", async () => {
  const { core, hospital } = await load();
  for (const id of ["2", "3"]) {
    const f = hospital.floors.find((x) => x.id === id);
    const shapes = shapesOf(f);
    assert.strictEqual(f.links.length, f.rings.length - 1);
    const ringOf = (n) => f.rings.findIndex((r) => core.inRing(r, n.x, n.z));
    const rooms = f.nodes.filter((n) => n.kind === "room");
    let crossed = 0;
    for (const e of f.nodes.filter((n) => n.kind === "elevator")) {
      const land = core.exitSpot(f.interior, shapes, e.x, e.z);
      for (const r of rooms) {
        if (ringOf(e) < 0 || ringOf(r) < 0 || ringOf(e) === ringOf(r)) continue;
        const w = core.routeIndoor(f.interior, land, r, { rings: shapes });
        assert.ok(w, `${id}: ${r.label} cannot be reached from the other tower's lift ${e.id}`);
        const viaLink = w.pts.some((p, k) => k && f.links.some((l) => {
          const a = w.pts[k - 1];
          for (let q = 0; q <= 40; q++) if (core.inRing(l.ring, a[0] + ((p[0] - a[0]) * q) / 40, a[1] + ((p[1] - a[1]) * q) / 40)) return true;
          return false;
        }));
        assert.ok(viaLink, `${id}: the route from ${e.id} to ${r.label} changes tower without a connector`);
        crossed++;
      }
    }
    assert.ok(crossed > 0, `${id}: no route between two towers was checked`);
  }
});

test("floors: the walker's collision reaches every room and every tower from the main lift's landing, on every floor", async () => {
  const { core, hospital } = await load();
  const FILL = 0.25;
  for (const f of hospital.floors) {
    const shapes = shapesOf(f);
    const main = f.nodes.find((n) => n.id === `T_${f.id}_elev_main`);
    const s = core.exitSpot(f.interior, shapes, main.x, main.z);
    const key = (x, z) => `${Math.round((x - s.x) / FILL)},${Math.round((z - s.z) / FILL)}`;
    const seen = new Map([[key(s.x, s.z), [s.x, s.z]]]);
    const queue = [[s.x, s.z]];
    while (queue.length) {
      const [x, z] = queue.pop();
      for (const [dx, dz] of [[FILL, 0], [-FILL, 0], [0, FILL], [0, -FILL]]) {
        const k = key(x + dx, z + dz);
        if (seen.has(k) || !core.walkable(f.interior, shapes, x + dx, z + dz)) continue;
        seen.set(k, [x + dx, z + dz]);
        queue.push([x + dx, z + dz]);
      }
    }
    const reached = [...seen.values()];
    f.rings.forEach((ring, i) => assert.ok(reached.some(([x, z]) => core.inRing(ring, x, z)), `${f.id}: tower ${i} is walled off from the main lift`));
    for (const n of f.nodes.filter((x) => x.kind === "room")) {
      let d = Infinity;
      for (const [x, z] of reached) d = Math.min(d, Math.hypot(x - n.x, z - n.z));
      assert.ok(d <= 1, `${f.id}: the walker gets no nearer than ${d.toFixed(1)} m to ${n.label}`);
    }
  }
});

test("floors: from each Level 1 door the lift the route sends you to goes to the room's floor, and the picker offers that floor", async () => {
  const { core, wf, hospital } = await load();
  const one = hospital.floors.find((f) => f.id === "1");
  const shapes1 = shapesOf(one);
  const lifts = (f) => f.nodes.filter((n) => n.kind === "elevator");
  for (const door of hospital.entrances) {
    for (const f of hospital.floors) {
      if (f.id === "1" || !f.nodes.some((n) => n.kind === "room")) continue;
      // The leg on Level 1: to a lift that reaches the room's floor.
      const lift = wf.liftToward(lifts(one), hospital.banks, f.id, door.inside.x, door.inside.z);
      assert.ok(lift, `no lift on Level 1 goes to ${f.id}`);
      const reaches = wf.liftReaches(hospital.banks, lift.elevatorId, hospital.floors.map((x) => x.id));
      assert.ok(reaches.includes(f.id), `the lift the route uses from ${door.label} does not go to ${f.id}`);
      const walk = core.routeIndoor(one.interior, door.inside, lift, { rings: shapes1 });
      assert.ok(walk, `no walk from ${door.label} to the lift`);
      const x = faults(core, one, walk.pts.slice(0, -1)); // the last point is the lift itself, a solid core
      assert.deepStrictEqual(x, { off: 0, wallCrossings: 0, blocked: 0 }, `${door.label} to the lift for ${f.id}`);
      // The picker: the route's floor is offered, marked, and is not the floor you are on.
      const choices = wf.liftChoices(reaches, "1", f.id);
      const pick = choices.find((c) => c.id === f.id);
      assert.ok(pick && pick.preferred && !pick.current, `the picker does not offer ${f.id} as where the route continues`);
      assert.strictEqual(choices.filter((c) => c.preferred).length, 1);
      assert.strictEqual(choices.filter((c) => c.current).length, 1);
      // The ride: the same bank's lift on the arrival floor, and a corridor to step out into.
      const arrive = wf.liftToward(lifts(f), hospital.banks, f.id, lift.x, lift.z, lift.elevatorId);
      assert.ok(arrive, `${f.id}: no lift of the bank ${lift.elevatorId} to arrive at`);
      assert.ok(core.exitSpot(f.interior, shapesOf(f), arrive.x, arrive.z), `${f.id}: nowhere to step out of the lift`);
    }
  }
});

test("floors: a lift that does not go to the route's floor is not the one the route sends you to", async () => {
  const { wf } = await load();
  const banks = { A: { name: "North lifts", reaches: ["1", "2"] }, B: { name: "Tower lifts", reaches: ["1", "2", "8"] } };
  const lifts = [{ id: "a", kind: "elevator", elevatorId: "A", x: 1, z: 0 }, { id: "b", kind: "elevator", elevatorId: "B", x: 50, z: 0 }];
  assert.strictEqual(wf.liftToward(lifts, banks, "2", 0, 0).id, "a", "the nearest lift that reaches the floor");
  assert.strictEqual(wf.liftToward(lifts, banks, "8", 0, 0).id, "b", "the near lift stops at 2: the far one goes to 8");
  assert.strictEqual(wf.liftToward(lifts, banks, "14", 0, 0).id, "a", "no lift goes there: the nearest, and the picker says so");
  assert.strictEqual(wf.liftToward(lifts, banks, "2", 0, 0, "B").id, "b", "a named bank is kept");
  assert.deepStrictEqual(wf.liftReaches(banks, "A", ["LL", "1", "2", "8"]), ["1", "2"]);
  assert.deepStrictEqual(wf.liftReaches(banks, null, ["LL", "1"]), ["LL", "1"], "a lift with no bank is taken to reach every floor");
  const offered = wf.liftChoices(["1", "2"], "1", "8");
  assert.ok(!offered.some((c) => c.preferred), "a floor the lift does not reach is not offered");
  assert.match(wf.liftHint(["1", "2"], "1", "8", (id) => `Level ${id}`), /does not go to Level 8/);
  assert.match(wf.liftHint(["1", "2", "8"], "1", "8", (id) => `Level ${id}`), /continues on Level 8/);
  assert.strictEqual(wf.liftHint(["1", "2"], "1", null, (id) => `Level ${id}`), "Choose a floor.");
});
