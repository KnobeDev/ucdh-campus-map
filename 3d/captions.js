// Captions: one visible line at the bottom of the screen showing what the voice
// is saying, as it says it, lingering briefly after. With the voice off, it shows
// the announcement the voice would have made, held long enough to read. For
// anyone who can't hear the voice (deaf or hard of hearing, sound muted, a noisy
// room) and anyone who wants to read along.
//
// aria-hidden in index.html: the same text already reaches assistive technology
// through the #status live region, and exposing it twice would read it twice.
import { prefs } from "./minimap-core.js?v=1";

const KEY = "ucdh3d-captions";
const LINGER_MS = 1500; // after the voice finishes a line, so its last words can still be read
const FADE_MS = 200; // matches the CSS transition

const GAP = 12; // px, as the inset map's corner offset

/**
 * How far down from the top of the screen a caption must stay to clear the collapsed menu: the
 * menu's bottom and a gap when the caption's width reaches the menu's (nearer than the gap
 * counts), else 0. Rects are getBoundingClientRect's; `hud` is null when the menu is open or gone.
 */
export function hudClear({ hud, caption, gap }) {
  if (!hud || !caption) return 0;
  const beside = caption.left >= hud.right + gap || caption.right <= hud.left - gap;
  return beside ? 0 : Math.ceil(hud.bottom + gap);
}

/**
 * @param {HTMLElement} el      the caption line
 * @param {HTMLElement} button  the Captions on/off button
 * @param {{ panel?: () => HTMLElement | null }} [o]  the side menu (#hud): collapsed, a caption
 *   stays below it (styles.css --hud-clear) and one too long for the room left can be scrolled
 */
export function createCaptions(el, button, { panel } = {}) {
  let enabled = prefs.get(KEY) !== "off";
  let hideTimer = 0;
  let fadeTimer = 0;
  let held = false; // the line up now was shown for a time of its own, not for as long as the voice says it
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  const clearTimers = () => { clearTimeout(hideTimer); clearTimeout(fadeTimer); };
  // The caption's room: measured when a line goes up, when the menu changes size (its buttons
  // for the overhead view come and go) and when the window does; and once more a frame later,
  // because the joystick and the inset map take their places a frame after the menu changes.
  let frame = 0;
  function fit() {
    if (!panel || el.hidden) return;
    const hud = panel();
    const collapsed = hud && !hud.hidden && hud.classList.contains("collapsed");
    const clear = hudClear({ hud: collapsed ? hud.getBoundingClientRect() : null, caption: el.getBoundingClientRect(), gap: GAP });
    if (clear) el.style.setProperty("--hud-clear", `${clear}px`);
    else el.style.removeProperty("--hud-clear");
    el.classList.toggle("is-scrolling", el.scrollHeight > el.clientHeight + 1);
  }
  function fitSoon() {
    fit();
    if (!panel || frame) return;
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { frame = 0; fit(); }); });
  }
  if (panel) {
    const hud = panel();
    if (hud && typeof ResizeObserver === "function") new ResizeObserver(fitSoon).observe(hud);
    addEventListener("resize", fitSoon);
  }

  function hideNow() {
    clearTimers();
    el.classList.remove("is-fading");
    el.classList.remove("is-scrolling");
    el.hidden = true;
    el.textContent = "";
  }
  function hideAfter(ms) {
    clearTimers();
    hideTimer = setTimeout(() => {
      if (reduced.matches) { hideNow(); return; } // no fade under reduced motion: just go
      el.classList.add("is-fading");
      fadeTimer = setTimeout(hideNow, FADE_MS);
    }, ms);
  }

  function syncButton() {
    button.setAttribute("aria-pressed", String(enabled));
    button.querySelector(".btn-txt").textContent = enabled ? "Captions on" : "Captions off";
  }
  syncButton();
  button.addEventListener("click", () => {
    enabled = !enabled;
    prefs.set(KEY, enabled ? "on" : "off"); // only a real toggle persists
    syncButton();
    if (!enabled) hideNow();
  });

  return {
    get enabled() { return enabled; },
    /**
     * Show a line. With holdMs it hides itself on a timer (nothing is being
     * spoken); without, it stays until end() says the voice has finished it.
     */
    show(text, { holdMs } = {}) {
      if (!enabled || !text) return;
      clearTimers();
      el.classList.remove("is-fading");
      el.textContent = text; // text, never markup: it can carry a tour member's name
      el.hidden = false;
      held = !!holdMs;
      if (holdMs) hideAfter(holdMs);
      fitSoon();
    },
    /** The voice finished the line, or was cut off: let it linger, then go. A line shown for a
     *  time of its own keeps that time: the voice letting go of an earlier line must not cut it short. */
    end() {
      if (!el.hidden && !held) hideAfter(LINGER_MS);
    },
  };
}
