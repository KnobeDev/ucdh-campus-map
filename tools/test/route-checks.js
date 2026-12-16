// Measures shared by the route tests (not a test file itself): what makes a line one a
// walker can follow, and how much it turns.
"use strict";

/** Do segments a-b and c-d properly cross? */
function crosses(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(a, b, c); const d2 = o(a, b, d); const d3 = o(c, d, a); const d4 = o(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

const shapesOf = (f) => [...f.rings, ...(f.links || []).map((l) => l.ring)];

/**
 * What is wrong with a route line on a Medical Center floor: points off the floor's shapes,
 * wall crossings, and points the walker's own collision (interior-core walkable) refuses.
 */
function indoorFaults(core, f, pts, step = 0.25) {
  const shapes = shapesOf(f);
  const walls = [...f.interior.perimeter, ...core.wallSegments(f.interior)];
  const out = { off: 0, wallCrossings: 0, blocked: 0 };
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1]; const b = pts[k];
    for (const w of walls) if (crosses(a, b, [w[0], w[1]], [w[2], w[3]])) out.wallCrossings++;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let q = 0; q <= n; q++) {
      const x = a[0] + ((b[0] - a[0]) * q) / n; const z = a[1] + ((b[1] - a[1]) * q) / n;
      if (!shapes.some((r) => core.inRing(r, x, z))) out.off++;
      else if (!core.walkable(f.interior, shapes, x, z)) out.blocked++;
    }
  }
  return out;
}

/** Turns sharper than `deg` degrees along a line (points on top of each other are one point). */
function turnsOver(pts, deg = 30) {
  const p = pts.filter((q, i) => i === 0 || Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]) > 1e-6);
  let n = 0;
  for (let i = 1; i + 1 < p.length; i++) {
    const ax = p[i][0] - p[i - 1][0]; const az = p[i][1] - p[i - 1][1];
    const bx = p[i + 1][0] - p[i][0]; const bz = p[i + 1][1] - p[i][1];
    const c = (ax * bx + az * bz) / (Math.hypot(ax, az) * Math.hypot(bx, bz));
    if ((Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI > deg) n++;
  }
  return n;
}

const lengthOf = (pts) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);

module.exports = { crosses, shapesOf, indoorFaults, turnsOver, lengthOf };
