// The inset map's and the side panel's decisions, with no three.js and no DOM,
// so they can be tested in node exactly as they run in the browser.
//
// The data frame is ENU metres: +x east, +z south (world.js). The inset is
// north-up, so a world point maps to the screen with no rotation at all:
// right is east, down is south.

/** Metres shown across the inset's shorter side, closest first. */
export const ZOOM_LEVELS = [120, 250, 500, 1000, 2000];
export const DEFAULT_ZOOM = 1;
/** Below this viewport width the side panel starts collapsed. */
export const NARROW_PX = 700;
export const CORNERS = ["bottom-left", "top-right"];
/** Below this viewport height the inset map starts as its Show map button: the Menu row ends
 *  64 px down and the map, at its smallest, is about 250 px tall with its buttons, so
 *  on a shorter window (a desktop at 400% zoom is 256 to 270 px tall) it would lie over Menu. */
export const SHORT_PX = 340;

/**
 * World <-> inset pixels for a view centred on (cx, cz) showing `across`
 * metres over the shorter side of a width × height inset.
 */
export function viewTransform({ cx, cz, across, width, height }) {
  const scale = Math.min(width, height) / across;
  const ox = width / 2;
  const oy = height / 2;
  return {
    scale,
    toScreen: (x, z) => [ox + (x - cx) * scale, oy + (z - cz) * scale],
    toWorld: (px, py) => ({ x: cx + (px - ox) / scale, z: cz + (py - oy) / scale }),
  };
}

/** The next zoom level in `dir` (-1 closer, +1 wider), clamped; junk becomes the default. */
export function stepZoom(level, dir) {
  const i = Number.isFinite(level) ? Math.round(level) : DEFAULT_ZOOM;
  return Math.min(Math.max(i + dir, 0), ZOOM_LEVELS.length - 1);
}

/**
 * Canvas rotation for the "you" arrow, drawn pointing up at angle 0.
 * The walker faces (-sin yaw, -cos yaw) in (x, z), which is (right, down) on
 * the inset; rotate(a) turns "up" into (sin a, -cos a), so a = -yaw.
 */
export const headingAngle = (yaw) => -yaw;

export const normalizeCorner = (v) => (CORNERS.includes(v) ? v : CORNERS[0]);
export const otherCorner = (c) => (normalizeCorner(c) === CORNERS[0] ? CORNERS[1] : CORNERS[0]);

/** A saved choice wins; with none, the panel is open unless the screen is narrow. */
export function initialPanelOpen(saved, viewportWidth) {
  if (saved === "open") return true;
  if (saved === "closed") return false;
  return viewportWidth >= NARROW_PX;
}

/** A saved Hide ("no") wins. Otherwise the inset map is shown unless the window is short: a
 *  saved Show map ("yes") was most likely pressed on a taller window, and on a short one the map
 *  would lie over the Menu button on load. Show map still opens it for the visit. */
export function initialMapShown(saved, viewportHeight) {
  if (saved === "no") return false;
  return viewportHeight >= SHORT_PX;
}

/** 0x002855 -> "#002855": theme.js palettes are three.js hex numbers. */
export const cssHex = (n) => `#${(n >>> 0).toString(16).padStart(6, "0")}`;

/** localStorage that never throws (private mode, blocked storage): a preference just won't persist. */
export const prefs = {
  get(key) {
    try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
  },
  set(key, value) {
    try { globalThis.localStorage?.setItem(key, value); } catch { /* not persisted */ }
  },
};
