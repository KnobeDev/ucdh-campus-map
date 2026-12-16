// A route as drawn is a line through points [[x, z], ...]. These are the few measures the
// router and the guiding sound both take of one: how long it is, the point a distance along
// it, and the point of it nearest to somewhere. Pure, so they are tested in node.

/** The line's length in metres. */
export function lineLength(pts) {
  let len = 0;
  for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
  return len;
}

/**
 * The point `dist` metres along the line from its start.
 * @returns {{x, z, seg, end} | null}  seg: the segment it is on (0 = first); end: the line ran
 *   out first, and this is its last point. null for a line with no points.
 */
export function pointAlong(pts, dist) {
  if (!pts || !pts.length) return null;
  let left = Math.max(0, dist);
  for (let k = 1; k < pts.length; k++) {
    const [ax, az] = pts[k - 1];
    const [bx, bz] = pts[k];
    const len = Math.hypot(bx - ax, bz - az);
    if (left < len) return { x: ax + ((bx - ax) * left) / len, z: az + ((bz - az) * left) / len, seg: k - 1, end: false };
    left -= len;
  }
  const [x, z] = pts[pts.length - 1];
  return { x, z, seg: Math.max(0, pts.length - 2), end: true };
}

/**
 * The point of the line nearest to (x, z); of two equally near, the one earlier along it.
 * @returns {{x, z, seg, along, dist} | null}  along: metres from the line's start; dist: metres
 *   from (x, z) to it.
 */
export function nearestOnLine(pts, x, z) {
  if (!pts || !pts.length) return null;
  let best = { x: pts[0][0], z: pts[0][1], seg: 0, along: 0, dist: Math.hypot(pts[0][0] - x, pts[0][1] - z) };
  let run = 0;
  for (let k = 1; k < pts.length; k++) {
    const [ax, az] = pts[k - 1];
    const [bx, bz] = pts[k];
    const dx = bx - ax;
    const dz = bz - az;
    const l2 = dx * dx + dz * dz;
    const len = Math.sqrt(l2);
    const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    const px = ax + dx * t;
    const pz = az + dz * t;
    const d = Math.hypot(px - x, pz - z);
    if (d < best.dist - 1e-9) best = { x: px, z: pz, seg: k - 1, along: run + len * t, dist: d };
    run += len;
  }
  return best;
}
