// The closures and events an admin has published on the site, brought into the 3D map's data
// before anything is built from it: buildings, fences, lists and the route network all read
// the combined data, so none of them knows an edit from the release's own closures.
//
// The rules live in two classic scripts the 2D map shares (../campus-edits.js, the document
// and how it combines; ../campus-edits-loader.js, how it is fetched), loaded by index.html
// before this module. If either is missing the map opens on its release's data and says so.
const reader = () => globalThis.CampusEdits || null;
const loader = () => globalThis.CampusEditsLoader || null;

// The 2D map's drawing area (data.jsx MAP_IMG): a closure must be inside what both maps can draw.
const FRAME_W = 919;
const FRAME_H = 792;

/** The words the 3D map uses, or the loader's own where it has them. */
export const words = () => (loader() ? loader().WORDS : FALLBACK_WORDS);
/** The same sentences, for when the loader's script itself did not arrive: the warning must still be said. */
const FALLBACK_WORDS = Object.freeze({ failed: "The latest closures could not be loaded. Directions may cross a closed area.", changed: "The map has changed. Reload to see the changes.", route: "Your route may now cross a closed area.", reload: "Reload map" });

/**
 * Ask the site for the published edits. Never rejects.
 * @param {object} config the resolved app config (editsUrl, or null for no one to ask)
 * @param {object} data the parsed campus data file
 * @returns {Promise<{status: "off"|"none"|"ok"|"failed", doc: object|null, version: number|null, hash: string|null}>}
 */
export async function loadEdits(config, data, { fetchImpl } = {}) {
  if (!config?.editsUrl) return { status: "off", doc: null, version: null, hash: null };
  if (!reader() || !loader()) {
    console.warn("[edits] the shared edits scripts are not on the page: showing the release's own closures.");
    return { status: "failed", doc: null, version: null, hash: null, reason: "scripts missing" };
  }
  const bounds = loader().boundsOf(data?.meta?.frame2d, FRAME_W, FRAME_H) || undefined;
  const result = await loader().load({ url: config.editsUrl, edits: reader(), bounds, fetchImpl });
  if (result.status === "failed") console.warn(`[edits] not loaded (${result.reason}): showing the release's own closures.`);
  return result;
}

/**
 * The data the map is built from: the release's data with the published edits combined in.
 * `construction` gains the added closures (each with `source`), buildings are marked as sites
 * for the closures in force today, and `events` is the published events. With no document
 * (and without the shared script) it is the release's data, with the same marks worked out.
 * @returns {object} a copy; `data` is never modified
 */
export function withEdits(data, result, today) {
  const E = reader();
  if (!E) return { ...data, events: [] };
  const combined = E.combine(data.construction, result?.status === "ok" ? result.doc : null);
  for (const s of combined.skipped) console.warn(`[edits] ${s.id} no longer applies to this release (${s.reason}).`);
  const marked = E.markUnderConstruction(data.buildings, combined.closures, today || E.campusToday());
  return { ...data, buildings: marked.buildings, construction: marked.closures, events: combined.events };
}

/** What the map is showing, to compare with what the site has later (loader.signature). */
export function showing(result, data, today) {
  return loader() && reader() ? loader().signature(result, data.construction, reader(), today) : null;
}

/**
 * Watch for a newer version, or a dated closure starting or ending, while the map is open.
 * Nothing changes by itself: onChange is called once, and the map offers a reload.
 * @returns {{ stop: Function, checkNow: Function } | null} null when there is no one to ask
 */
export function watchEdits(config, rawData, was, onChange, { fetchImpl, doc, everyMs } = {}) {
  if (!config?.editsUrl || !loader() || !reader() || was == null) return null;
  const check = async () => {
    const now = await loadEdits(config, rawData, { fetchImpl });
    if (now.status === "failed") return null; // cannot tell: say nothing
    return showing(now, withEdits(rawData, now));
  };
  return loader().watch({ check, showing: was, onChange, doc, everyMs });
}

/** The events to list now: the ones that are on, then the ones still to come, soonest first. */
export function eventsToList(events, now) {
  const E = reader();
  if (!E) return [];
  const at = now || E.campusNow();
  return (events || [])
    .filter((e) => E.eventState(e, at) !== "ended")
    .sort((a, b) => (a.starts < b.starts ? -1 : a.starts > b.starts ? 1 : a.id < b.id ? -1 : 1));
}

/** Where an event is, by name: a place of interest by its id, or a building by its code. Null if the map has neither. */
export function eventPlace(event, data) {
  const poi = (data.points?.pois || []).find((p) => p.id === event.place);
  if (poi) return { kind: "poi", name: poi.name, x: poi.x, z: poi.z };
  const b = (data.buildings || []).find((x) => x.code === event.place);
  return b ? { kind: "building", name: b.name, code: b.code, x: b.center?.x, z: b.center?.z } : null;
}

/** One event as a line of text: "Health fair, at Main Entrance: 14 March 2027, 9:00 am to 3:00 pm. Free screenings." */
export function eventText(event, data) {
  const E = reader();
  const place = eventPlace(event, data);
  const note = event.note ? ` ${/[.!?]$/.test(event.note) ? event.note : `${event.note}.`}` : "";
  return `${event.title}${place ? `, at ${place.name}` : ""}: ${E ? E.eventTimesText(event) : ""}.${note}`;
}
