// Entry point: loads campus data, assembles the world, wires the HUD.
import { createWorld } from "./world.js?v=9";
import { buildBuildings } from "./buildings.js?v=15";
import { buildGroundSurfaces } from "./ground.js?v=8";
import { createOverheadCamera } from "./overhead.js?v=14";
import { OPEN_PITCH, gaugeReadout, compassName, degreesWord } from "./overhead-core.js?v=7";
import { createGauges } from "./gauges.js?v=6";
import { initialTheme, savedTheme, deviceTheme, saveTheme } from "./theme.js?v=7";
import { buildHospital } from "./hospital.js?v=25";
import { createPlayer } from "./player.js?v=29";
import { createFloorPicker } from "./elevator-ui.js?v=9";
import { buildRouteGraph, snapToGraph, obstacleRings } from "./route-core.js?v=6";
import { createWayfinder } from "./wayfind.js?v=10";
import { createGuideSound } from "./guide-sound.js?v=2";
import { headingAlong } from "./guide-core.js?v=2";
import { roomDestinations, liftChoices, liftHint } from "./wayfind-core.js?v=3";
import { buildConstruction, buildPointLayers, buildPlaceMarkers } from "./layers.js?v=17";
import { zoneListText } from "./caution-core.js?v=3";
import { createSpeech } from "./speech.js?v=9";
import { readingMs } from "./speech-core.js?v=3";
import { createCaptions } from "./captions.js?v=2";
import { createSonar } from "./sonar.js?v=8";
import { createPicking, enuToLonLat, mapsUrl } from "./picking.js?v=13";
import { createSession } from "./session.js?v=4";
import { createMinimap } from "./minimap.js?v=12";
import { loadAppConfig } from "./app-config.js?v=2";
import { checkFun } from "./entitlement.js?v=1";
import { loadEdits, withEdits, showing, watchEdits, eventsToList, eventText, words } from "./edits.js?v=1";
import { initialPanelOpen, prefs } from "./minimap-core.js?v=2";
import { wireTouch } from "./touch-controls.js?v=1";
import { wireVr } from "./vr.js?v=6";

const $ = (id) => document.getElementById(id);

// Where a chosen theme is kept: the browser's storage in the local build, nowhere in the site build.
let themeStore = { stored: false };
/** persist: only the visitor's own press of the theme button. Showing the device's setting, or a
 *  tour guide's theme, must not pin a preference the visitor never expressed. */
function setTheme(world, name, { persist = false } = {}) {
  document.documentElement.dataset.theme = name;
  world.applyTheme(name);
  if (persist) saveTheme(name, themeStore);
  const btn = $("theme-btn");
  const dark = name === "dark";
  // The words say what the button does next, so it carries no pressed state: "Light mode,
  // pressed" on a dark page would say the opposite of the truth (SC 4.1.2).
  btn.querySelector(".btn-txt").textContent = dark ? "Light mode" : "Dark mode";
  btn.querySelector(".btn-ico").textContent = dark ? "☀️" : "🌙";
}

const FLOOR_NAMES = { LL: "Lower Level", 1: "Level 1 (street)", 2: "Level 2", 3: "Level 3", 4: "Level 4", 5: "Level 5", 6: "Level 6", 7: "Level 7", 8: "Level 8", 10: "Level 10", 11: "Level 11", 12: "Level 12", 14: "Level 14" };
const floorName = (id) => FLOOR_NAMES[id] || `Level ${id}`;

/** Spoken/live-region announcement. An unchanged value may not be re-announced
 *  by every AT, so identical text is cleared first and re-set a beat later. */
let speech = null; // set in boot; say() mirrors to the voice when it's on
let captions = null; // set in boot; with the voice on, captions follow the voice itself (speech.js hooks)
function say(text, { interrupt = true, speak = true } = {}) {
  // speak: false writes the live region only, for a caller that voices the same content its own way (sonar).
  if (speak) speech?.speak(text, { interrupt });
  // Voice off: nothing is heard, so caption the announcement itself, long enough to read.
  if (speech && !speech.enabled) captions?.show(text, { holdMs: readingMs(text) });
  const el = $("status");
  if (el.textContent !== text) {
    el.textContent = text;
    return;
  }
  el.textContent = "";
  setTimeout(() => { el.textContent = text; }, 40);
}

/** Call fn at most once per `ms`; used for the wall bump so it can't spam. */
function throttle(fn, ms) {
  let last = 0;
  return (...args) => {
    const now = performance.now();
    if (now - last < ms) return;
    last = now;
    fn(...args);
  };
}

function wireWalker(world, player, overhead, gauges, hospital, canvas) {
  const viewBtn = $("view-btn");
  const useBtn = $("use-btn");
  const where = $("where");
  const hint = $("hint");
  // The map's name says how to drive the current view; the hint (aria-describedby) repeats it in short.
  const WALK_LABEL = canvas.getAttribute("aria-label");
  const OVERHEAD_LABEL = "3D map of the UC Davis Health Sacramento campus, overhead view. W, A, S and D move the camera the way it faces: W forward, S back, A left and D right. Dragging moves the map. The arrow keys tilt and turn it: up looks up toward the horizon, down looks down at the ground, left and right turn; Shift+drag, Q and E, and Page Up and Page Down do the same. Plus and minus zoom. H says the heading and the pitch. V or the Walk button returns to walking. Press Tab to leave the map.";

  const setWhere = () => {
    const f = player.state.floor;
    $("elev-btn").hidden = f === null; // only inside is there an elevator to find
    if (f !== null) {
      where.textContent = `Inside the Medical Center · ${floorName(f)}`;
      return;
    }
    // Outside: name the nearest entrance when one is close enough to matter.
    const { x, z } = player.object.position;
    const near = hospital.entrances
      .map((e) => ({ e, d: Math.hypot(e.x - x, e.z - z) }))
      .sort((a, b) => a.d - b.d)[0];
    where.textContent = near && near.d < 80 ? `Outside · near the ${near.e.label}` : "Outside";
  };

  let onViewChange = null; // the touch joystick lets go when the view changes, as the keys stop
  function setView(mode) {
    onViewChange?.();
    player.setMode(mode);
    overhead.setEnabled(mode === "over");
    if (mode === "over") {
      overhead.setPitch(OPEN_PITCH); // the view opens at pitch 45, halfway between straight down and level
      overhead.lookAt(player.object.position.x, player.object.position.z, 260); // after the tilt: the camera tilts where it is
    }
    const over = mode === "over";
    gauges.show(over);
    $("view-controls").hidden = !over; // Zoom, Turn and Tilt: only where they do something
    // No pressed state: the words name the view the button goes to, and say() names the one you are in.
    viewBtn.querySelector(".btn-txt").textContent = over ? "Walk" : "Overhead view";
    viewBtn.querySelector(".btn-ico").textContent = over ? "🚶" : "🚁";
    hint.textContent = over
      ? "Overhead: W A S D move forward, left, back, right · drag moves the map · arrows tilt and turn · Shift+drag looks around · + − zoom · the Zoom, Turn and Tilt buttons do the same · H heading and pitch · V or the Walk button to walk"
      : "Walk: W A S D · Shift runs · arrows look · E what's ahead / use elevator · P sonar · G guide me · V overhead · drag to look";
    canvas.setAttribute("aria-label", over ? OVERHEAD_LABEL : WALK_LABEL);
    const r = gaugeReadout(overhead.yaw, overhead.pitch);
    say(over
      ? `Overhead view, facing ${compassName(r.heading)}, pitch ${degreesWord(r.pitch)}. W, A, S and D move forward, left, back and right; the arrow keys tilt and turn the view; H says the heading and pitch.`
      : "Walking view.");
    canvas.focus();
  }
  viewBtn.addEventListener("click", () => setView(player.state.mode === "over" ? "walk" : "over"));
  // The overhead view's Zoom, Turn and Tilt buttons: one key tap's worth each, on click (so on
  // release, SC 2.5.2). Focus stays on the button, to press it again. What changed goes to
  // #status only: the voice would talk over itself on every tap, and H still reads it aloud.
  $("view-controls").addEventListener("click", (e) => {
    const action = e.target.closest("button[data-nudge]")?.dataset.nudge;
    const was = overhead.distance;
    if (!action || !overhead.nudge(action)) return;
    const zoomed = action === "in" || action === "out";
    // at the end of the zoom's range nothing moved: say that, not a zoom that did not happen
    const atEnd = zoomed && overhead.distance === was;
    say(atEnd ? (action === "in" ? "As close as the view goes." : "As far out as the view goes.")
      : zoomed ? `Zoomed ${action}, ${Math.round(overhead.distance)} metres away.` : gauges.text, { speak: false });
  });
  // V is a single-character shortcut, so it only fires while the map has focus (SC 2.1.4).
  const onViewKey = (e) => {
    if ((e.code === "KeyV" || String(e.key).toLowerCase() === "v") && !e.repeat
        && document.activeElement === canvas && !document.querySelector("dialog[open]")) {
      setView(player.state.mode === "over" ? "walk" : "over");
    }
  };
  window.addEventListener("keydown", onViewKey);
  // H, in the overhead view: the gauges' heading and pitch, aloud and in #status, on request only.
  // A single-character shortcut, so only while the map has focus (SC 2.1.4); H is used nowhere else.
  const onGaugeKey = (e) => {
    if ((e.code === "KeyH" || String(e.key).toLowerCase() === "h") && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey
        && player.state.mode === "over" && document.activeElement === canvas && !document.querySelector("dialog[open]")) {
      say(gauges.text);
    }
  };
  window.addEventListener("keydown", onGaugeKey);

  const picker = createFloorPicker({
    onChoose: (id) => {
      const cell = pendingCell;
      pendingCell = null;
      player.resume();
      if (!cell) return; // the picker was cancelled before the choice landed
      player.goToFloor(id, cell.kind === "stairs" ? "stairs" : cell.node.elevatorId);
      setWhere();
      say(`${cell.kind === "stairs" ? "Took the stairs" : "Took the elevator"} to ${floorName(id)}.`);
      canvas.focus();
    },
    onCancel: () => { pendingCell = null; player.resume(); canvas.focus(); },
  });
  let pendingCell = null;

  let wayfinder = null;
  player.onUse = (cell) => {
    pendingCell = cell;
    player.pause(); // nothing keeps walking behind the modal
    if (cell.kind === "elevator") {
      const ids = hospital.reachableBy(cell.node.elevatorId);
      const preferred = wayfinder && wayfinder.preferredFloor();
      picker.open({
        title: cell.node.label || "Elevator",
        hint: liftHint(ids, cell.floor, preferred, floorName),
        floors: liftChoices(ids, cell.floor, preferred).map((c) => ({ ...c, name: floorName(c.id) })),
      });
    } else {
      const { up, down } = hospital.stairNeighbours(cell.floor);
      const floors = [];
      if (up) floors.push({ id: up, name: `Up to ${floorName(up)}` });
      if (down) floors.push({ id: down, name: `Down to ${floorName(down)}` });
      picker.open({ title: "Stairs", hint: "Stair position is estimated — the printed plan doesn't show stairwells.", floors });
    }
  };
  useBtn.addEventListener("click", () => player.useNearby());
  player.onNearby = (cell) => {
    useBtn.hidden = !cell;
    if (!cell) return;
    const label = cell.kind === "stairs" ? "Use stairs" : `Use ${cell.node.label || "elevator"}`;
    useBtn.querySelector(".btn-txt").textContent = label;
    useBtn.querySelector(".btn-ico").textContent = cell.kind === "stairs" ? "🪜" : "🛗";
    // In VR the keys and the panel are out of reach: the menu inside the headset has the same button.
    const how = player.inXr() ? `Open the menu (B or Y, or pinch pointing up) and choose ${label}.` : `Press E or use the ${label} button.`;
    say(`${cell.kind === "stairs" ? "Stairs" : cell.node.label || "Elevator"} here. ${how}`);
  };
  // A wall is the one thing a non-visual walker can't see coming.
  player.onBlocked = throttle(() => say("Wall — no way through here."), 1200);
  player.onZoneBlocked = throttle((z) => {
    const guided = wayfinder && wayfinder.active;
    // The same words as the sign on the fence and the Layers list.
    say(`${zoneListText(z)}. ${guided ? "Follow the gold line — it goes around." : "Go around it, or pick a destination for a route that does."}`);
  }, 2500);
  player.onEnter = (d) => { setWhere(); say(`Entered the Medical Center through the ${d.label || "entrance"}. Level 1, street level.`); };
  player.onExit = (d) => { setWhere(); say(`Left the Medical Center through the ${d.label || "entrance"}.`); };
  setWhere();
  return {
    set onViewChange(fn) { onViewChange = fn; },
    setWayfinder(w) { wayfinder = w; },
    setWhere,
    /** The inset map's click: go and look at that spot from overhead, switching view if walking. */
    showOverheadAt(x, z) {
      if (player.state.mode !== "over") setView("over");
      overhead.lookAt(x, z);
      canvas.focus(); // so W A S D move the view on from there straight away
    },
    dispose() { window.removeEventListener("keydown", onViewKey); window.removeEventListener("keydown", onGaugeKey); player.dispose(); },
  };
}

/** Voice, sonar and identify: the non-visual layer. */
function wireSenses(speech, sonar, picking, player, canvas) {
  const voiceBtn = $("voice-btn");
  // persist only on a real toggle: syncing the button to the default must not
  // silently pin a preference the user never expressed.
  const setVoice = (on, persist) => {
    speech.setEnabled(on, persist);
    voiceBtn.setAttribute("aria-pressed", String(on));
    voiceBtn.querySelector(".btn-txt").textContent = on ? "Voice on" : "Voice off";
    voiceBtn.querySelector(".btn-ico").textContent = on ? "🔊" : "🔇";
  };
  setVoice(speech.enabled, false);
  // Nothing can speak here: the voice is off (speech.js), so the button reads "Voice off", and
  // every announcement is captioned as it is with the voice off.
  if (!speech.supported) { voiceBtn.disabled = true; voiceBtn.title = "Speech synthesis isn't available in this browser"; }
  voiceBtn.addEventListener("click", () => { setVoice(!speech.enabled, true); say(speech.enabled ? "Voice on." : "Voice off."); });
  $("captions-btn").addEventListener("click", () => say(captions.enabled ? "Captions on." : "Captions off."));
  $("sonar-btn").addEventListener("click", () => { sonar.fire(); canvas.focus(); });
  $("identify-btn").addEventListener("click", () => { picking.identifyAhead(); canvas.focus(); });
  // E with nothing to use nearby identifies what's ahead (player.js routes it here).
  player.onIdentify = () => picking.identifyAhead();
  const onSenseKey = (e) => {
    if (e.repeat || document.activeElement !== canvas || document.querySelector("dialog[open]")) return;
    if (e.code === "KeyP" || String(e.key).toLowerCase() === "p") sonar.fire();
  };
  window.addEventListener("keydown", onSenseKey);
}

/** The identified building: announce it and show the persistent card. */
let infoDest = null;
function showInfo(d, data) {
  const card = $("info");
  if (!d) {
    say("Nothing ahead within reach.");
    return;
  }
  say(d.text, { interrupt: false }); // a fast P afterwards must not cut the description off
  $("info-title").textContent = d.name;
  const meta = [];
  if (d.building) meta.push(data.categories[d.building.cat]?.label || d.building.cat);
  if (d.floors) meta.push(d.floors);
  if (d.status) meta.push(d.status);
  meta.push(`${Math.round(d.distance)} m ${d.dir}`);
  $("info-meta").textContent = meta.join(" · ");
  const ul = $("info-depts");
  ul.replaceChildren();
  for (const dep of d.building?.departments || []) {
    const li = document.createElement("li");
    li.textContent = dep.note ? `${dep.name} (${dep.note})` : dep.name;
    ul.append(li);
  }
  const center = d.building ? d.building.center : { x: d.footprint.ring[0][0], z: d.footprint.ring[0][1] };
  const { lat, lon } = enuToLonLat(center.x, center.z, data.meta.georef.enuOrigin);
  $("info-maps").href = mapsUrl(lat, lon, d.name);
  infoDest = { kind: "building", name: d.name, x: center.x, z: center.z, radius: 12 };
  $("info-guide").hidden = !d.building;
  showInfoEvents(d.building, data);
  card.hidden = false;
}

/** The published events, as a list in the panel: what, where and when. Hidden when there are none. */
function wireEvents(data) {
  const list = eventsToList(data.events);
  const ul = $("event-items");
  ul.replaceChildren();
  for (const e of list) {
    const li = document.createElement("li");
    li.textContent = eventText(e, data); // text only: a title is never read as markup
    ul.append(li);
  }
  $("events").hidden = list.length === 0;
  return list.length;
}

/** The events at one building, on its card. */
function showInfoEvents(building, data) {
  const here = building ? eventsToList(data.events).filter((e) => e.place === building.code) : [];
  const ul = $("info-events");
  ul.replaceChildren();
  for (const e of here) {
    const li = document.createElement("li");
    li.textContent = eventText(e, { ...data, buildings: [], points: {} }); // the card already names the place
    ul.append(li);
  }
  $("info-events-wrap").hidden = here.length === 0;
}

/**
 * The site has newer closures than this open map. Nothing is changed: the visitor is told
 * once, without focus moving and without cutting the voice off, and reloads when they choose.
 */
function offerReload(wayfinder) {
  const w = words();
  const text = w.changed + (wayfinder?.active ? ` ${w.route}` : "");
  showNotice(text, { reload: w.reload });
  say(`${text} The ${w.reload} button is at the top of the page.`, { interrupt: false, speak: false });
}

/**
 * The page's one notice, across the top: the offer to reload, or (with no reload) the warning
 * that the latest closures were not loaded, which stays in sight until it is closed. The panel
 * is moved down by the notice's height, so the notice never lies over a control.
 */
function showNotice(text, { reload = null } = {}) {
  const box = $("map-changed");
  $("map-changed-text").textContent = text;
  $("map-changed-reload").hidden = !reload;
  if (reload) $("map-changed-reload").textContent = reload;
  $("map-changed-later").textContent = reload ? "Not now" : "Close";
  box.hidden = false;
  const clear = () => document.documentElement.style.setProperty("--notice-h", box.hidden ? "0px" : `${Math.ceil(box.getBoundingClientRect().height) + 8}px`);
  clear();
  if (!showNotice.watching && typeof ResizeObserver === "function") {
    showNotice.watching = new ResizeObserver(clear);
    showNotice.watching.observe(box);
  }
  showNotice.clear = clear;
}

/** Layer toggles mirror the 2D map's: construction on by default, the rest off. */
function wireLayers(construction, pointLayers) {
  const bind = (id, apply) => {
    const el = $(id);
    apply(el.checked);
    el.addEventListener("change", () => apply(el.checked));
  };
  bind("layer-construction", (v) => construction.setVisible(v));
  // Text equivalent of the fences and the caution signs: the same words, as real text.
  const ul = $("construction-items");
  ul.replaceChildren();
  for (const z of construction.active) {
    const li = document.createElement("li");
    li.textContent = zoneListText(z);
    ul.append(li);
  }
  // Closures still to start: by name, with the day they start. Nothing fences them yet.
  const later = $("upcoming-items");
  later.replaceChildren();
  for (const z of construction.upcoming) {
    const li = document.createElement("li");
    li.textContent = `${z.name} — ${globalThis.CampusEdits ? globalThis.CampusEdits.datesText(z) : `starts on ${z.startDate}`}. Directions are not changed until then.`;
    later.append(li);
  }
  $("upcoming-list").hidden = construction.upcoming.length === 0;
  if (!construction.active.length) {
    const li = document.createElement("li");
    li.textContent = "No active construction zones.";
    ul.append(li);
  }
  bind("layer-shuttle", (v) => pointLayers.setVisible("shuttle", v));
  bind("layer-bus", (v) => pointLayers.setVisible("bus", v));
  bind("layer-pois", (v) => pointLayers.setVisible("pois", v));
}

/** The wayfinder's view of the HUD: summary line, steps list, active state. */
function wayfindUi() {
  return {
    summary: (text) => { $("wf-summary").textContent = text; },
    steps: (items) => {
      const ol = $("wf-steps");
      ol.replaceChildren();
      for (const t of items) {
        const li = document.createElement("li");
        li.textContent = t;
        ol.append(li);
      }
    },
    active: (on) => { $("wf-stop").hidden = !on; },
  };
}

/** Destinations: every campus building, every department (→ its building),
 *  every Medical Center room (→ floor + node). Starts: any building. */
function wireWayfinding(data, hospital, player, wayfinder, graph, canvas, walker, session) {
  const dest = $("wf-dest");
  const start = $("wf-start");
  const byCode = new Map(data.buildings.map((b) => [b.code, b]));
  const targets = new Map();
  const group = (label) => { const g = document.createElement("optgroup"); g.label = label; return g; };
  const opt = (id, text) => { const o = document.createElement("option"); o.value = id; o.textContent = text; return o; };

  const buildingTarget = (b) => ({
    kind: "building", name: b.name, x: b.center.x, z: b.center.z, code: b.code,
    // A big footprint counts as reached from further out.
    radius: b.footprints.length ? Math.max(...b.footprints.map((f) => {
      const xs = f.ring.map((p) => p[0]); const zs = f.ring.map((p) => p[1]);
      return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) / 2 + 6;
    })) : 8, // a building shown as a signpost (no outline): reached within a few steps of it
  });

  const gB = group("Buildings");
  const gS = group("Buildings");
  for (const b of [...data.buildings].sort((a, c) => a.name.localeCompare(c.name))) {
    if (b.renderedBy === "hospital") continue; // reached via its rooms and entrances below
    targets.set(`b:${b.code}`, buildingTarget(b));
    gB.append(opt(`b:${b.code}`, b.name));
    gS.append(opt(`b:${b.code}`, b.name));
  }
  const gE = group("Medical Center entrances & elevators");
  const mainElev = hospital.floor("1")?.nodes.find((n) => n.id === "T_1_elev_main");
  if (mainElev) {
    targets.set("elev:1", { kind: "room", name: mainElev.label || "Main elevators", floor: "1", floorName: floorName("1"), node: mainElev, x: mainElev.x, z: mainElev.z });
    gE.append(opt("elev:1", `Main elevators (Level 1)`));
  }
  for (const e of hospital.entrances) {
    targets.set(`e:${e.id}`, { kind: "building", name: e.label || "Entrance", x: e.x, z: e.z, radius: 6 });
    gE.append(opt(`e:${e.id}`, `${e.label}${e.accessible ? " ♿" : ""}`));
    gS.append(opt(`e:${e.id}`, `Medical Center · ${e.label}`));
  }
  const gD = group("Departments");
  for (const d of [...data.buildings.flatMap((b) => b.departments.map((d) => ({ ...d, b })))].sort((a, c) => a.name.localeCompare(c.name))) {
    if (d.b.renderedBy === "hospital") continue;
    const id = `d:${d.b.code}:${d.name}`; // keyed by building too — two buildings may share a department name
    targets.set(id, { ...buildingTarget(d.b), name: `${d.name} (${d.b.name})` });
    gD.append(opt(id, `${d.name} — ${d.b.label || d.b.name}`));
  }
  const gR = group("Medical Center — by floor");
  // Every room on every floor (wayfind-core roomDestinations; tools/test/floors-wayfinding.test.js).
  for (const { id, ...t } of roomDestinations(hospital.floors, floorName)) {
    targets.set(id, t);
    gR.append(opt(id, `${t.floorName} — ${t.name}`));
  }
  const gT = group("Shuttle & bus stops");
  for (const st of data.points.shuttle) {
    targets.set(`s:${st.id}`, { kind: "building", name: `${st.name} shuttle stop`, x: st.x, z: st.z, radius: 6 });
    gT.append(opt(`s:${st.id}`, `🚐 ${st.name}`));
  }
  for (const st of data.points.busStops) {
    targets.set(`bus:${st.id}`, { kind: "building", name: st.name, x: st.x, z: st.z, radius: 6 });
    gT.append(opt(`bus:${st.id}`, `🚌 ${st.name}`));
  }
  const gP = group("Points of interest");
  for (const p of data.points.pois) {
    const t = data.poiTypes[p.type] || data.poiTypes.general;
    targets.set(`p:${p.id}`, { kind: "building", name: p.name, x: p.x, z: p.z, radius: 6 });
    gP.append(opt(`p:${p.id}`, `${t.icon} ${p.name}`));
  }
  dest.append(gB, gE, gD, gR, gT, gP);
  start.append(gS);

  // Sensible defaults for the first try: P3 → Cancer Center South.
  if (targets.has("b:P3")) start.value = "b:P3";
  if (targets.has("b:L")) dest.value = "b:L";

  $("wf-stepfree").addEventListener("change", (e) => wayfinder.setStepFree(e.target.checked));
  $("wf-go").addEventListener("click", () => {
    if (session.blockWayfinding()) { say(session.blockedWayfindingMsg()); return; }
    const t = targets.get(dest.value);
    if (!t) return;
    const s = targets.get(start.value);
    if (s) {
      // Begin on the nearest walkway outside the chosen start — never inside its footprint.
      const snap = snapToGraph(graph, s.x, s.z, { outside: true });
      player.leaveBuilding();
      player.teleport(snap ? snap.x : s.x, snap ? snap.z : s.z);
      walker.setWhere();
      say(`Starting at ${s.name}.`);
    }
    wayfinder.guideTo(t);
    // Set down at the start, the walker faces along the route: the gold line is in front of
    // them, not a wall. A walker guided from where they stand keeps the way they face.
    if (s) player.face(headingAlong(wayfinder.routePoints(), player.object.position.x, player.object.position.z));
    canvas.focus();
  });
  $("wf-stop").addEventListener("click", () => { wayfinder.stop(); canvas.focus(); });
  // Inside and lost: guide to the nearest elevator on this floor.
  $("elev-btn").addEventListener("click", () => {
    const f = player.state.floor;
    if (f === null) return;
    if (session.blockWayfinding()) { say(session.blockedWayfindingMsg()); return; }
    const { x, z } = player.object.position;
    const node = hospital.elevatorOn(f, null, x, z);
    if (!node) { say("No elevator on this floor."); return; }
    wayfinder.guideTo({ kind: "room", name: node.label || "Elevator", floor: f, floorName: floorName(f), node, x: node.x, z: node.z });
    canvas.focus();
  });
  $("info-guide").addEventListener("click", () => {
    if (session.blockWayfinding()) { say(session.blockedWayfindingMsg()); return; }
    if (infoDest) { wayfinder.guideTo(infoDest); canvas.focus(); }
  });
  $("info-close").addEventListener("click", () => { $("info").hidden = true; canvas.focus(); });
  const onGuideKey = (e) => {
    if ((e.code === "KeyG" || String(e.key).toLowerCase() === "g") && !e.repeat && document.activeElement === canvas
        && !document.querySelector("dialog[open]")) {
      if (wayfinder.active) wayfinder.stop(); else $("wf-go").click();
    }
  };
  window.addEventListener("keydown", onGuideKey);
  return { dispose() { window.removeEventListener("keydown", onGuideKey); } };
}

/** The side panel collapses to its Menu button; the choice persists per browser. */
const PANEL_KEY = "ucdh3d-panel";
function wirePanel() {
  const hud = $("hud");
  const body = $("hud-body");
  const btn = $("hud-toggle");
  // The name stays "Menu"; aria-expanded carries the state, the icon mirrors it.
  const set = (open, persist) => {
    body.hidden = !open;
    hud.classList.toggle("collapsed", !open);
    btn.setAttribute("aria-expanded", String(open));
    btn.querySelector(".btn-ico").textContent = open ? "✕" : "☰";
    if (persist) prefs.set(PANEL_KEY, open ? "open" : "closed");
  };
  set(initialPanelOpen(prefs.get(PANEL_KEY), innerWidth), false);
  btn.addEventListener("click", () => set(body.hidden, true));
}

async function boot() {
  document.documentElement.dataset.theme = deviceTheme(); // until the build is known: storage is not read yet
  // Local or site (app-config.js): decided once, from the one file, before anything else.
  // Anything wrong with the file is the site build: no tours, no server asked, the device's voice.
  const config = await loadAppConfig();
  themeStore = { stored: config.mode === "local" };
  // Chosen on an earlier visit (local build), or by the theme button on this one. Until then the
  // map follows the device's light or dark setting, also when that changes while the map is open.
  let themeChosen = savedTheme(themeStore) !== null;
  document.documentElement.dataset.theme = initialTheme(themeStore);
  // Members' extras: asked now, loaded (below) only on a yes. Never awaited by the map itself.
  const funCheck = checkFun(config);
  // The lobby (Guest / Tour / Event / Join; on the site, one door) opens first; the data
  // downloads concurrently with the user's think-time.
  const session = createSession({ sessions: config.sessions });
  const lobbyDone = session.openLobby();
  // The site ships its own copy of the data, with no outline traced over the official map
  // (tools/site-data.js); the browser revalidates it. Locally, t= defeats heuristic caching:
  // the file changes on every data regeneration.
  const dataFile = config.mode === "site" ? "campus-data.site.json" : "campus-data.json";
  const dataRequest = config.mode === "site" ? [dataFile, { cache: "no-cache" }] : [`${dataFile}?t=${Date.now()}`];
  const res = await fetch(...dataRequest);
  if (!res.ok) throw new Error(`${dataFile}: HTTP ${res.status}`);
  // What the release ships, then what an admin has published on the site since (edits.js):
  // combined here, before anything is built, so buildings, fences, lists and routes all agree.
  // The request has its own short limit and every failure is an answer: the map always opens.
  const released = await res.json();
  const edits = await loadEdits(config, released);
  const data = withEdits(released, edits);
  await lobbyDone;

  const canvas = $("scene");
  const world = createWorld(canvas, data.meta.world);
  const { index } = buildBuildings(world, data.buildings, data.context);
  buildGroundSurfaces(world, data.paths, data.areas);
  const hospital = buildHospital(world, data.hospital);
  const overhead = createOverheadCamera(world, canvas);
  overhead.setEnabled(false);
  const gauges = createGauges({ overhead });

  // Spawn on the street outside the Main Entrance, facing it.
  const construction = buildConstruction(world, data.construction);
  const pointLayers = buildPointLayers(world, data.points, data.osmBusStops, data.poiTypes);
  const placeMarkers = buildPlaceMarkers(world, data.buildings); // the site's data: buildings with no outline
  wireLayers(construction, pointLayers);
  wireEvents(data);
  const door = hospital.entrances[0];
  const player = createPlayer(world, index, hospital, { x: door.x, z: door.z + 28, yaw: 0 }, construction.zoneAt);
  setTheme(world, initialTheme(themeStore));
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (!themeChosen) setTheme(world, deviceTheme()); });
  captions = createCaptions($("captions"), $("captions-btn"), { panel: () => $("hud") });
  speech = createSpeech({
    onStart: (text) => captions.show(text), onEnd: () => captions.end(),
    // The voice is on but this device has no voice to say the line with: captioned as with the voice off.
    onUnheard: (text) => captions.show(text, { holdMs: readingMs(text) }),
    engine: config.voice,
  });
  const walker = wireWalker(world, player, overhead, gauges, hospital, canvas);
  // Buildings that are a signpost, not an outline: sonar and What's ahead name them too, so
  // the sign is never something only a sighted visitor can read.
  const places = data.buildings.filter((b) => b.marker && b.center).map((b) => ({ name: b.name, x: b.center.x, z: b.center.z, building: b }));
  const sonar = createSonar(world, { index, hospital, player, speech, say, places });
  const picking = createPicking(world, { index, player, places, floorAt: (x, z) => hospital.topFloorAt(x, z), onSelect: (d) => showInfo(d, data) });
  wireSenses(speech, sonar, picking, player, canvas);
  // The route network knows the buildings the walker cannot walk through, so the gold line never does.
  const graph = buildRouteGraph(data.paths, { construction: data.construction, obstacles: obstacleRings(data.buildings, data.context) });
  const placeName = (code) => data.buildings.find((b) => b.code === code)?.name || null;
  const wayfinder = createWayfinder(world, { graph, hospital, player, say, ui: wayfindUi(), placeName });
  walker.setWayfinder(wayfinder);
  const guideSound = createGuideSound({ world, player, wayfinder, speech, say, button: $("guide-btn") });
  const wayfindingWiring = wireWayfinding(data, hospital, player, wayfinder, graph, canvas, walker, session);
  const minimap = createMinimap({
    data, hospital, construction, player, overhead, wayfinder,
    onLookAt: (x, z) => walker.showOverheadAt(x, z),
  });
  wirePanel();
  session.start({
    player, world, say,
    speak: (msg) => speech.speak(msg),
    getTheme: () => document.documentElement.dataset.theme,
    applyTheme: (name) => { if (document.documentElement.dataset.theme !== name) setTheme(world, name); },
  });

  $("theme-btn").addEventListener("click", () => {
    themeChosen = true;
    setTheme(world, document.documentElement.dataset.theme === "dark" ? "light" : "dark", { persist: true });
  });

  $("loading").hidden = true;
  $("hud").hidden = false;
  $("minimap").hidden = false;
  minimap.layout(); // measured only once visible: it reserves room under the panel
  // A touch screen (decided once, here, by feature, never by the user agent) gets the joystick:
  // it walks while walking and moves the map overhead, stepping around the inset map.
  const joystick = wireTouch({ player, overhead, walker });
  // A headset, where the browser has one: the Enter VR button shows, and the controllers and a
  // menu inside the headset take over from the panel and the keys (vr.js).
  const vr = wireVr({ world, player, overhead, joystick, say, speak: (text) => speech.speak(text) });
  canvas.focus();

  // Anyone using assistive tech gets the same summary the sighted user infers
  // from the picture: what's here and how much of it is real. #status lives
  // outside #hud and is never hidden, so it is in the accessibility tree from
  // page load and a plain synchronous write is announced. (Setting it while an
  // ancestor is display:none is silently dropped — that was the first version.)
  const shells = data.buildings.reduce((n, b) => n + b.footprints.length, 0);
  const named = data.buildings.filter((b) => b.footprints.some((f) => f.geomSource === "osm")).length;
  const zones = construction.active.length;
  const later = construction.upcoming.length;
  const eventCount = eventsToList(data.events).length;
  // Live region only: nothing starts talking before the user has done anything (SC 1.4.2).
  // With the voice on, a screen-reader user learns here that it exists and how to silence it.
  const loaded = placeMarkers.count
    ? `Loaded ${data.buildings.length} campus buildings: ${named} drawn from OpenStreetMap and ${placeMarkers.count} shown as named signposts, ` +
      `plus ${data.context.length} neighbourhood buildings and ${data.paths.length} paths. `
    : `Loaded ${data.buildings.length} campus buildings (${shells} footprints, ${named} from OpenStreetMap), ` +
      `${data.context.length} neighbourhood buildings and ${data.paths.length} paths. `;
  say(loaded +
    (zones ? `Caution: ${zones} active construction site${zones === 1 ? "" : "s"}, each listed under Layers with how long it lasts; routes avoid them. ` : "") +
    (later ? `${later} ${zones ? "more " : ""}construction site${later === 1 ? " starts" : "s start"} later, listed under Layers with the day. ` : "") +
    (eventCount ? `${eventCount} event${eventCount === 1 ? " is" : "s are"} listed under Events. ` : "") +
    (edits.status === "failed" ? `${words().failed} ` : "") +
    (speech.enabled && speech.supported ? "The voice reads buildings aloud when you ask what's ahead or send a sonar pulse; the Voice button turns it off." : ""),
    { speak: false });
  // An open map never changes by itself. When the site has a newer version, or a dated closure
  // starts or ends, the visitor is offered a reload (SC 2.2.2: they stay in control).
  $("map-changed-reload").addEventListener("click", () => location.reload());
  $("map-changed-later").addEventListener("click", () => {
    $("map-changed").hidden = true;
    if (showNotice.clear) showNotice.clear();
    canvas.focus();
  });
  // Not only said: the warning stays in sight until it is closed, for a visitor with the
  // voice on (no caption is drawn then) or with captions off.
  if (edits.status === "failed") showNotice(words().failed);
  const editsWatch = watchEdits(config, released, showing(edits, data), () => offerReload(wayfinder));
  // A handle for devtools and the owner's own tests: the local build only.
  if (config.mode === "local") {
    window.__ucd3d = { world, index, data, overhead, gauges, player, hospital, walker, wayfinder, guideSound, wayfindingWiring, graph, sonar, picking, speech, captions, session, minimap, construction, config, joystick, vr, edits, editsWatch };
  }
  // Members' extras (3d/fun/): loaded only after the server said yes, and never needed to
  // find your way. A file the server will not send, or a module that fails, changes nothing.
  funCheck.then((yes) => (yes ? import("./fun/fun.js?v=1") : null))
    .then((fun) => fun?.initFun({ world, player, say }))
    .catch((err) => console.warn("Members' extras did not load:", err?.message || err));

  // setAnimationLoop, not requestAnimationFrame: inside a VR session the page's own frames stop
  // and three.js runs this from the headset's frame loop instead.
  let last = performance.now();
  function frame() {
    const now = performance.now();
    const dt = Math.min(Math.max((now - last) / 1000, 0), 0.1);
    last = now;
    vr.update(dt); // in VR the controllers set this frame's walk and turn
    player.update(dt);
    wayfinder.update(dt);
    guideSound.update(dt); // after the route is up to date for where the walker now is
    sonar.update(dt);
    session.update(dt);
    overhead.update(dt); // a no-op in VR: the camera rides a rig there (overhead.js)
    vr.beforeRender(); // before anything reads the camera's place: in VR a view change goes back on a rig
    // The gauges and the inset map are drawn on the page, which a headset never shows: in VR
    // they wait, and the first frame back on the flat screen catches them up.
    if (!vr.presenting) gauges.update(dt); // after the camera has moved, so the gauges show this frame's view
    construction.update(); // after the cameras have moved for this frame
    if (!vr.presenting) minimap.update(dt);
    world.renderer.render(world.scene, world.camera);
  }
  world.renderer.setAnimationLoop(frame);
}

boot().catch((err) => {
  console.error(err);
  const el = $("loading");
  el.textContent = `The 3D campus failed to start: ${err.message}`;
});
