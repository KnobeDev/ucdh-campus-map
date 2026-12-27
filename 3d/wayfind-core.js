// The wayfinder's decisions, with no three.js in them, so they can be tested
// in node exactly as they run in the browser.
//
// A guided route is a sequence of LEGS decided from two facts: where the goal
// is (outdoors, or a room on a floor) and where the walker is (outdoors, or on
// a floor). Everything else — ribbons, beacons, speech — presents a leg.

export const ARRIVE_OUT = 7; // metres from an outdoor goal counts as arrived
export const ARRIVE_IN = 3.5; // metres from a room counts as arrived
export const ARRIVE_DOOR = 20; // just inside the door of an entrance goal counts as arrived
export const MILESTONE = 30; // metres between spoken distance updates

/**
 * Which leg applies.
 * @param {object} dest   {kind: "room", floor} | {kind: "building"}
 * @param {string|null} floor  the walker's floor, null outdoors
 * @returns {"outdoor"|"on-floor"|"to-elevator"|"to-door"}
 */
export function legFor(dest, floor) {
  const inside = floor !== null;
  if (dest.kind === "room") {
    if (!inside) return "outdoor";
    return floor === dest.floor ? "on-floor" : "to-elevator";
  }
  if (!inside) return "outdoor";
  return floor === "1" ? "to-door" : "to-elevator";
}

/**
 * Has the walker arrived?
 * @param {object} dest
 * @param {string|null} floor
 * @param {number} dist  metres from the walker to the goal point (room node or outdoor point)
 */
export function arrived(dest, floor, dist) {
  const leg = legFor(dest, floor);
  if (dest.kind === "room") return leg === "on-floor" && dist <= ARRIVE_IN;
  if (leg === "outdoor") return dist <= Math.max(ARRIVE_OUT, dest.radius || 0);
  // An entrance (or any outdoor goal) reached by walking THROUGH its door:
  // the walker is now inside, a step past the goal point. That is arrival,
  // not a reason to send them back out.
  return floor === "1" && dist <= ARRIVE_DOOR;
}

/** Whether a distance milestone is due, and the new "last spoken" value. */
export function milestoneDue(lastSpokenAt, remaining) {
  return lastSpokenAt - remaining >= MILESTONE;
}

/**
 * Debounce a leg change: the leg must be observed `stableTicks` times in a row
 * before it counts, so a walker dithering on a doorstep doesn't get told to go
 * in, out, in, out. Returns the new tracker state and whether the leg changed.
 */
export function settleLeg(tracker, observed, stableTicks = 2) {
  const t = { current: tracker.current ?? null, candidate: tracker.candidate ?? null, count: tracker.count ?? 0 };
  if (observed === t.current) {
    return { tracker: { ...t, candidate: null, count: 0 }, leg: t.current, changed: false };
  }
  if (observed === t.candidate) t.count += 1;
  else { t.candidate = observed; t.count = 1; }
  // A fresh route (no current leg yet) settles immediately.
  if (t.current === null || t.count >= stableTicks) {
    return { tracker: { current: observed, candidate: null, count: 0 }, leg: observed, changed: true };
  }
  return { tracker: t, leg: t.current, changed: false };
}

/** The route is solved again once the walker is this far from where it was last solved. */
export const RESOLVE_AFTER_M = 1;

/**
 * Is a new solve due? Not for a walker standing where the last one was made: the answer would
 * be the same line, and a solve costs a frame or more (in a headset, a dropped one).
 * @param {{x: number, z: number, floor: string|null}|null} solvedAt  where the last solve was made
 */
export function resolveDue(solvedAt, x, z, floor) {
  if (!solvedAt || solvedAt.floor !== floor) return true;
  return Math.hypot(x - solvedAt.x, z - solvedAt.z) >= RESOLVE_AFTER_M;
}

/**
 * What a walker is told when the place they asked for cannot be reached and the route goes to
 * the nearest ground instead (route-core nearestStandPoint).
 * @param {string} name  the place asked for
 * @param {{inside: "zone" | "building", name: string | null}} standIn  name: the fenced site's or the building's
 * @returns {{opening: string, arrived: (metres: number) => string, summary: string, beacon: string}}
 *   opening: said before the route's own first words.  arrived(m): said on arrival, m metres from the place.
 *   summary: ends the line under "Guide me".  beacon: the post's label.
 */
export function standInWords(name, standIn) {
  const fenced = standIn.inside === "zone";
  const where = fenced ? "the fenced construction site" : standIn.name || "the building";
  const outside = fenced ? "the fence" : standIn.name || "the building";
  const opening = fenced
    ? `${name} is inside a fenced construction site${standIn.name ? `, ${standIn.name}` : ""}. I'll guide you to the nearest point outside the fence.`
    : `${name} is inside ${standIn.name || "a building"}, and the map has no way in. I'll guide you to the nearest point outside it.`;
  return {
    opening,
    arrived: (metres) => `This is as close as the map can take you to ${name}. It is about ${Math.round(metres)} metres further on, inside ${where}.`,
    summary: `to the nearest point outside ${outside}`,
    beacon: `Nearest point to ${name}`,
  };
}

/** Minutes for a walking distance, never less than one. */
export const walkMinutes = (metres) => Math.max(1, Math.round(metres / 80));

// --- rooms and lifts -------------------------------------------------------------

/**
 * Every Medical Center room as a destination, floor by floor in the building's order, rooms
 * by their number on the printed plan (unnumbered ones last): what the "Guide me to" list
 * offers under "Medical Center — by floor".
 * @param {Array} floors  the hospital's floors ({ id, nodes })
 * @param {(id: string) => string} floorName
 * @returns {Array<{id, kind: "room", name, floor, floorName, node, x, z}>}
 */
export function roomDestinations(floors, floorName) {
  const out = [];
  for (const f of floors) {
    const rooms = f.nodes.filter((n) => n.kind === "room").sort((a, c) => (a.roomN ?? 999) - (c.roomN ?? 999));
    for (const n of rooms) {
      const name = n.roomN != null ? `${n.roomN} · ${n.label}` : n.label;
      out.push({ id: `r:${f.id}:${n.id}`, kind: "room", name, floor: f.id, floorName: floorName(f.id), node: n, x: n.x, z: n.z });
    }
  }
  return out;
}

/** The floors a lift's bank goes to, in the building's order; a lift with no known bank is taken to reach them all. */
export function liftReaches(banks, elevatorId, order) {
  const bank = banks && elevatorId ? banks[elevatorId] : null;
  return bank ? order.filter((id) => bank.reaches.includes(id)) : [...order];
}

/**
 * The lift to walk to on this floor when the route continues on `wantFloor`: the nearest one
 * whose bank goes there, so the picker can offer that floor. If none does, the nearest of all
 * (the picker then says the lift does not go there). `bank` keeps to one bank: the lift you
 * step out of is the one you rode.
 * @param {Array} lifts  this floor's elevator nodes ({ elevatorId, x, z })
 */
export function liftToward(lifts, banks, wantFloor, x, z, bank = null) {
  const near = (list) => list.reduce((best, n) => {
    const d = Math.hypot(n.x - x, n.z - z);
    return !best || d < best.d ? { n, d } : best;
  }, null)?.n || null;
  const mine = bank ? lifts.filter((n) => n.elevatorId === bank) : lifts;
  const pool = mine.length ? mine : lifts;
  const going = wantFloor == null ? pool : pool.filter((n) => {
    const b = banks && n.elevatorId ? banks[n.elevatorId] : null;
    return !b || b.reaches.includes(wantFloor);
  });
  return near(going.length ? going : pool);
}

/** The floor picker's choices for a lift: every floor it reaches, the one you are on, the one the route continues on. */
export function liftChoices(reaches, current, preferred) {
  return reaches.map((id) => ({ id, current: id === current, preferred: id !== current && id === preferred }));
}

/** The line under the picker's title. */
export function liftHint(reaches, current, preferred, floorName) {
  if (!preferred || preferred === current) return "Choose a floor.";
  if (!reaches.includes(preferred)) return `This elevator does not go to ${floorName(preferred)}. Choose a floor, or stay and follow the gold line to one that does.`;
  return `Your route continues on ${floorName(preferred)}.`;
}
