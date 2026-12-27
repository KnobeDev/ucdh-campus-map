// A walker who follows the guiding sound (not a test file itself): each frame they step toward
// the point the sound plays from (guide-core guidePoint, 10 feet along the drawn route), the
// route is solved again as the page solves it (wayfind.js: every 0.7 s, once moved 1 m), and
// they are stopped as the page stops them (player.js: fenced sites, solid outlines, a slide
// along what is in the way). Over the data the site ships. A route the map draws must be one
// this walker can finish.
"use strict";
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const url = (f) => pathToFileURL(path.join(__dirname, "..", "..", "3d", f)).href;
const DATA = path.join(__dirname, "..", "..", "3d", "campus-data.site.json");
const TODAY = "2026-12-15"; // the construction zones of the day the routes were measured
const WALK_SPEED = 3.2; // player.js
const REROUTE_EVERY = 0.7; // wayfind.js
const DOOR_RADIUS_OUT = 6; // hospital.js
const FPS = 60;

const inRing = (x, z, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
};

let loaded = null;
/** The shipped campus, its route graph and the walker's own collision outdoors. */
async function campus() {
  if (loaded) return loaded;
  const rc = await import(url("route-core.js"));
  const wc = await import(url("wayfind-core.js"));
  const gc = await import(url("guide-core.js"));
  const data = JSON.parse(fs.readFileSync(DATA, "utf8"));
  const rings = rc.obstacleRings(data.buildings, data.context);
  const graph = rc.buildRouteGraph(data.paths, { construction: data.construction, obstacles: rings, today: TODAY });
  const zones = data.construction.filter((z) => z.ring.length >= 3 && rc.isZoneActive(z, TODAY));
  const boxes = rings.map((r) => [Math.min(...r.map((p) => p[0])), Math.min(...r.map((p) => p[1])), Math.max(...r.map((p) => p[0])), Math.max(...r.map((p) => p[1]))]);
  const solidAt = (x, z) => rings.findIndex((r, i) => x >= boxes[i][0] && x <= boxes[i][2] && z >= boxes[i][1] && z <= boxes[i][3] && inRing(x, z, r));
  const hospitalRings = data.buildings.filter((b) => b.renderedBy === "hospital").flatMap((b) => b.footprints.map((f) => f.ring));
  /** player.js passableOutdoors: true, or what stops the walker ("zone", "wall"), or "door". */
  const passable = (x, z) => {
    if (zones.some((zn) => inRing(x, z, zn.ring))) return "zone";
    if (solidAt(x, z) < 0) return true;
    if (hospitalRings.some((r) => inRing(x, z, r)) && data.hospital.entrances.some((e) => Math.hypot(e.x - x, e.z - z) <= DOOR_RADIUS_OUT)) return "door";
    return "wall";
  };
  const door = data.hospital.entrances.find((e) => e.accessible) || data.hospital.entrances[0];
  const spawn = { x: door.x, z: door.z + 28 }; // main.js: where the walker starts
  loaded = { rc, wc, gc, data, rings, graph, zones, passable, door, spawn };
  return loaded;
}

/** The step a blocked walker takes instead (player.js tryMove): along x, or else along z. */
function slide(passable, x, z, nx, nz) {
  if (passable(nx, z) === true) return { x: nx, z };
  if (passable(x, nz) === true) return { x, z: nz };
  return { x, z };
}

/**
 * Walk from `start` toward `dest` ({x, z, radius?, code?}) as described above.
 * @returns {{ok: boolean, why?: string, t: number, at: {x, z}, nearest: number, blocked: number, route: object|null}}
 *   ok: within the arrival distance, or at a Medical Center door.  nearest: the least distance
 *   to the goal on the way (m).  blocked: frames stopped by a wall or a fence.
 */
async function walkTo(start, dest, { seconds = 600, stuckAfter = 90, goalOf = null } = {}) {
  const c = await campus();
  const dt = 1 / FPS;
  const goal = goalOf ? goalOf(c, dest) : dest;
  const radius = Math.max(c.wc.ARRIVE_OUT, goal.radius || 0);
  let p = { x: start.x, z: start.z };
  let solvedAt = null;
  let r = null;
  let clock = REROUTE_EVERY;
  let blocked = 0;
  let nearest = Infinity;
  let nearestAt = 0;
  const end = (ok, why, t) => ({ ok, why, t, at: p, nearest, blocked, route: r });
  for (let n = 0; n * dt < seconds; n++) {
    const t = n * dt;
    clock += dt;
    const d = Math.hypot(goal.x - p.x, goal.z - p.z);
    if (d < nearest - 0.5) { nearest = d; nearestAt = t; }
    if (t - nearestAt > stuckAfter) return end(false, "no nearer for a long while", t);
    if (clock >= REROUTE_EVERY) {
      clock = 0;
      if (d <= radius) return end(true, undefined, t);
      if (c.wc.resolveDue(solvedAt, p.x, p.z, null)) {
        solvedAt = { x: p.x, z: p.z, floor: null };
        r = c.rc.route(c.graph, p, goal, {});
        if (!r.ok) return end(false, `no route: ${r.reason}`, t);
      }
    }
    const g = c.gc.guidePoint(r.pts, p.x, p.z);
    const gap = Math.hypot(g.x - p.x, g.z - p.z);
    if (gap < 0.02) continue;
    const step = Math.min(WALK_SPEED * dt, gap);
    const nx = p.x + ((g.x - p.x) / gap) * step;
    const nz = p.z + ((g.z - p.z) / gap) * step;
    const ahead = c.passable(nx, nz);
    if (ahead === "door") return end(true, undefined, t);
    if (ahead === true || c.passable(p.x, p.z) !== true) p = { x: nx, z: nz };
    else { blocked++; p = slide(c.passable, p.x, p.z, nx, nz); }
  }
  return end(false, "out of time", seconds);
}

/** A building of the campus as the "Guide me to" list offers it (main.js buildingTarget). */
function buildingTarget(b) {
  return {
    kind: "building", name: b.name, x: b.center.x, z: b.center.z, code: b.code,
    radius: b.footprints.length ? Math.max(...b.footprints.map((f) => {
      const xs = f.ring.map((q) => q[0]); const zs = f.ring.map((q) => q[1]);
      return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) / 2 + 6;
    })) : 8,
  };
}

module.exports = { campus, walkTo, buildingTarget, inRing, TODAY };
