// The Medical Center's walls, audited over the real data: every wall the 3D map draws on a
// floor (the outer walls, interior.perimeter, and the partitions, wallSegments(interior)),
// checked against every other and against the floor's own shapes. 2 cm matters here: a wall
// that pokes through another, stops just short of it, or lies doubled on it is seen.
//
//   run:  node --test tools/test/walls.test.js
//
// The building's real odd angles stay: its towers stand at their own angles on the podium,
// and the partitions are inferred on a grid aligned to each floor. What this checks is that
// the two meet cleanly. Audit of 2026-12-16, before the fixes, by this test's own count: 500
// faults on the 13 floors together (1719 walls):
//   132 crossings: 130 partitions ran on through the outer wall (108 m of interior wall stood
//       outside the building) and the podium's outline crossed itself on two floors,
//   234 near misses: partition ends up to 0.9 m short of the wall they should meet, and
//       outer-wall ends 10 to 15 cm short of the next outer wall (Levels 2 to 8),
//   4 doubled: 6.9 m of the podium's outer wall lay doubled 27 cm apart beside the Main
//       Entrance canopy (lower level and Level 1); a partition hugged a connector's wall
//       (Levels 2 and 3).
// After them: none. Not counted as a fault, and left: 37 partition ends that stand 0.9 to
// 1.5 m from the nearest wall, an opening wide enough to walk through.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");
const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8"));
const FULL = read("3d/campus-data.json");
const SITE = read("3d/campus-data.site.json");
const loadCore = () => import(pathToFileURL(path.join(ROOT, "3d", "interior-core.js")).href);

const TOUCH = 0.02; // metres: nearer than this, two walls meet
const GAP = 0.9; // metres: a gap a walker cannot pass (twice the walker's wall margin) but the eye can see

const inRing = (r, x, z) => {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]; const [xj, zj] = r[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
};
const len = ([x1, z1, x2, z2]) => Math.hypot(x2 - x1, z2 - z1);
const distToWall = (px, pz, [x1, z1, x2, z2]) => {
  const dx = x2 - x1; const dz = z2 - z1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x1 + t * dx - px, z1 + t * dz - pz);
};
/** Where two walls cross, and how far that is past the nearest end of each; null if they do not. */
function crossing(a, b) {
  const r = [a[2] - a[0], a[3] - a[1]]; const s = [b[2] - b[0], b[3] - b[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-9) return null;
  const t = ((b[0] - a[0]) * s[1] - (b[1] - a[1]) * s[0]) / den;
  const u = ((b[0] - a[0]) * r[1] - (b[1] - a[1]) * r[0]) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: a[0] + t * r[0], z: a[1] + t * r[1], pastA: Math.min(t, 1 - t) * len(a), pastB: Math.min(u, 1 - u) * len(b) };
}
/** Two walls within 5 degrees of parallel: how far apart, and the length they run side by side. */
function sideBySide(a, b) {
  const la = len(a) || 1; const lb = len(b) || 1;
  const da = [(a[2] - a[0]) / la, (a[3] - a[1]) / la];
  const cos = Math.abs((da[0] * (b[2] - b[0]) + da[1] * (b[3] - b[1])) / lb);
  if (cos < Math.cos((5 * Math.PI) / 180)) return null;
  const along = (x, z) => (x - a[0]) * da[0] + (z - a[1]) * da[1];
  const off = (x, z) => Math.abs((x - a[0]) * -da[1] + (z - a[1]) * da[0]);
  const t1 = along(b[0], b[1]); const t2 = along(b[2], b[3]);
  return { shared: Math.min(la, Math.max(t1, t2)) - Math.max(0, Math.min(t1, t2)), apart: Math.max(off(b[0], b[1]), off(b[2], b[3])) };
}
const at = (x, z) => `${x.toFixed(2)}, ${z.toFixed(2)}`;

/** Every fault on one floor, by kind. */
function audit(core, f) {
  const outer = f.interior.perimeter;
  const inner = core.wallSegments(f.interior);
  const shapes = [...f.rings, ...(f.links || []).map((l) => l.ring)];
  const onFloor = (x, z) => shapes.some((r) => inRing(r, x, z));
  const walls = [...outer.map((s) => ({ s, outer: true })), ...inner.map((s) => ({ s, outer: false }))];
  const found = { crossing: [], outside: [], doubled: [], nearMiss: [], short: [] };

  for (let i = 0; i < walls.length; i++) {
    for (let j = i + 1; j < walls.length; j++) {
      const a = walls[i]; const b = walls[j];
      const side = sideBySide(a.s, b.s);
      if (side && side.apart <= TOUCH && side.shared > 0.05) found.doubled.push(`the same wall twice for ${side.shared.toFixed(2)} m at ${at(a.s[0], a.s[1])}`);
      else if (side && side.apart <= 0.6 && side.shared > 0.5) found.doubled.push(`two walls ${side.apart.toFixed(2)} m apart, side by side for ${side.shared.toFixed(2)} m, at ${at(b.s[0], b.s[1])}`);
      if (!a.outer && !b.outer) continue; // two partitions crossing is a corner four rooms share
      const c = crossing(a.s, b.s);
      if (c && c.pastA > TOUCH && c.pastB > TOUCH) found.crossing.push(`${a.outer && b.outer ? "two outer walls cross" : `a partition goes ${c.pastB.toFixed(2)} m through the outer wall`} at ${at(c.x, c.z)}`);
    }
  }
  for (const { s, outer: isOuter } of walls) {
    if (len(s) < 0.05) found.short.push(`a wall ${len(s).toFixed(2)} m long at ${at(s[0], s[1])}: too short to be drawn`);
    if (!isOuter) {
      // a partition is inside the building: every 5 cm of it on the floor, or on the outer wall itself
      const n = Math.max(1, Math.round(len(s) / 0.05));
      let off = 0;
      for (let k = 0; k <= n; k++) {
        const x = s[0] + ((s[2] - s[0]) * k) / n; const z = s[1] + ((s[3] - s[1]) * k) / n;
        if (!onFloor(x, z) && !shapes.some((r) => r.some((p, i) => distToWall(x, z, [...p, ...r[(i + 1) % r.length]]) <= TOUCH))) off += len(s) / n;
      }
      if (off > TOUCH) found.outside.push(`${off.toFixed(2)} m of the partition from ${at(s[0], s[1])} stands outside the floor`);
    }
    // each end meets another wall, or stands clear of every other wall by more than a gap
    for (const [x, z] of [[s[0], s[1]], [s[2], s[3]]]) {
      let near = Infinity;
      for (const o of walls) if (o.s !== s && (isOuter ? o.outer : true)) near = Math.min(near, distToWall(x, z, o.s));
      if (near > TOUCH && near < GAP) found.nearMiss.push(`${isOuter ? "an outer wall" : "a partition"} ends ${near.toFixed(2)} m short of the next wall at ${at(x, z)}`);
    }
  }
  return found;
}

test("walls: on every floor no wall crosses, doubles, pokes outside or stops just short of another", async () => {
  const core = await loadCore();
  const table = [];
  const faults = [];
  let walls = 0;
  for (const f of FULL.hospital.floors) {
    assert.ok(f.interior, `Level ${f.id} has an interior`);
    const found = audit(core, f);
    const outer = f.interior.perimeter.length; const inner = core.wallSegments(f.interior).length;
    walls += outer + inner;
    table.push(`Level ${f.id}: ${outer} outer walls, ${inner} partitions; ${Object.entries(found).map(([k, v]) => `${k} ${v.length}`).join(", ")}`);
    for (const [kind, list] of Object.entries(found)) for (const what of list) faults.push(`Level ${f.id} ${kind}: ${what}`);
  }
  assert.ok(walls > 1500, `${walls} walls audited`);
  assert.deepStrictEqual(faults.slice(0, 40), [], `${faults.length} faults\n${table.join("\n")}`);
});

test("walls: the podium's outline does not cross itself or double back beside the Main Entrance canopy", () => {
  for (const id of ["LL", "1"]) {
    const [ring] = FULL.hospital.floors.find((f) => f.id === id).rings;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[(i + ring.length - 1) % ring.length]; const p = ring[i]; const b = ring[(i + 1) % ring.length];
      const u = [a[0] - p[0], a[1] - p[1]]; const v = [b[0] - p[0], b[1] - p[1]];
      const turn = (Math.acos((u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v))) * 180) / Math.PI;
      assert.ok(turn > 10, `Level ${id}: the outline doubles back on itself at ${p} (${turn.toFixed(1)} degrees)`);
      for (let j = i + 2; j < ring.length; j++) {
        if (i === 0 && j === ring.length - 1) continue;
        const c = crossing([...ring[i], ...ring[(i + 1) % ring.length]], [...ring[j], ...ring[(j + 1) % ring.length]]);
        assert.ok(!c || (c.pastA <= TOUCH || c.pastB <= TOUCH), `Level ${id}: outline edges ${i} and ${j} cross at ${c && at(c.x, c.z)}`);
      }
    }
  }
  // the canopy is still an awning, and still stands off the floor
  const [awning] = FULL.hospital.awnings;
  assert.strictEqual(awning.label, "Main Entrance canopy");
  assert.ok(awning.ring.length >= 10);
});

test("walls: what is drawn is what is walked into: a wall closed against the outer wall stops the walker too", async () => {
  const core = await loadCore();
  let closers = 0;
  for (const f of FULL.hospital.floors) {
    const shapes = [...f.rings, ...(f.links || []).map((l) => l.ring)];
    const drawn = core.wallSegments(f.interior);
    for (const s of f.interior.stubs || []) {
      closers++;
      assert.ok(drawn.some((w) => distToWall(s[0], s[1], w) <= TOUCH && distToWall(s[2], s[3], w) <= TOUCH), `Level ${f.id}: the closing piece at ${at(s[0], s[1])} is part of a drawn partition`);
      const mx = (s[0] + s[2]) / 2; const mz = (s[1] + s[3]) / 2;
      assert.strictEqual(core.walkable(f.interior, shapes, mx, mz), false, `Level ${f.id}: the walker cannot stand in the closing piece at ${at(mx, mz)}`);
      assert.strictEqual(core.lineClear(f.interior, shapes, mx, mz, mx, mz), false, `Level ${f.id}: and no route is drawn through it`);
    }
  }
  assert.ok(closers > 50, `${closers} partitions closed against the outer wall`);
});

test("walls: the site's copy has the same floors", () => {
  assert.deepStrictEqual(SITE.hospital.floors.map((f) => f.interior), FULL.hospital.floors.map((f) => f.interior));
});
