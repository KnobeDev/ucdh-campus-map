// Main app
const { useState: useS, useEffect: useE } = React;

const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
  "theme": "uc-classic",
  // First-visit defaults: only Construction is on. Visitors can opt into
  // additional overlays from the Layers panel; their choices stick via
  // localStorage so they don't have to re-toggle on every load.
  "showLabels": false,
  "showShuttle": false,
  // On from the first visit: a bus stop is where many visitors arrive, and the 16 of them sit
  // on the streets at the campus's edge, clear of the buildings.
  "showBusStops": true,
  "showPois": false,
  "showEvents": false,
  "showAccessibility": false,
  "showParkingBikes": false,
  "showValet": false,
  "showConstruction": true,
  "showHotspots": true,
  "showEntrances": false,
  "showCrosswalks": false,
  "showPaths": true,
  "imageOpacity": 1,
  "editMode": false,
  "reduceMotion": false
}/*EDITMODE-END*/;

const THEMES = {
  "uc-classic": { name: "Original (PNG)", imgFilter: "none" },
  "soft":       { name: "Soft / muted",   imgFilter: "saturate(0.7) brightness(1.05)" },
  "high-contrast": { name: "High contrast", imgFilter: "contrast(1.15) saturate(1.2)" },
  "dimmed":     { name: "Dimmed (route focus)", imgFilter: "saturate(0.5) brightness(0.92)" },
};

/** Whether the window is narrow enough that the map is drawn above the list (styles.css, 800px). */
function useNarrow() {
  const query = "(max-width: 800px)";
  const [narrow, setNarrow] = useS(() => window.matchMedia(query).matches);
  useE(() => {
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow;
}

function App({ basemap }) {
  // Local or site (map-mode.js): decided once, before this first draws (boot, below).
  const mode = window.MapMode.current;
  // On a narrow window the map sits above the list, so it comes first in the page too:
  // the order a keyboard and a screen reader go through matches what is on screen.
  const narrow = useNarrow();
  const [tweaks, setTweak] = window.useTweaks(TWEAK_DEFAULTS);
  const [selectedId, setSelectedId] = useS(null);
  const [hoveredId, setHoveredId] = useS(null);
  const [filters, setFilters] = useS(new Set());
  const [routeFromId, setRouteFromId] = useS(null);
  const [routeToId, setRouteToId] = useS(null);
  const [route, setRoute] = useS(null);
  const [panelMode, setPanelMode] = useS("browse");
  // Lifted so the sidebar floor browser and the floor-diagram in the map
  // area stay in sync. Defaults to Level 1 (street level) — the entry floor
  // users care about most often.
  const [activeLevelId, setActiveLevelId] = useS("1");
  // Multi-floor route computed by WalkingDirections; consumed by FloorPlanMap.
  const [floorRoute, setFloorRoute] = useS(null);
  // Which floor-plan editor sub-mode is active when edit mode is on.
  const [editFloorMode, setEditFloorMode] = useS("nodes");
  // Local edit toggle for the floor plan ONLY — independent of the
  // global campus editor (tweaks.editMode). This lets a hospital ops user
  // tune room positions without unleashing the full campus-map editor.
  const [floorPlanEditMode, setFloorPlanEditMode] = useS(false);

  // Edit-mode state
  const [editSubMode, setEditSubMode] = useS("hotspots");
  const [editTargetId, setEditTargetId] = useS(null);
  const [edgePickFirst, setEdgePickFirst] = useS(null);
  const [pathTypeDefault, setPathTypeDefault] = useS("walk");
  // The site build has no editor, whatever a tweak says.
  const editMode = mode.editor && !!tweaks.editMode;

  // Need to subscribe so non-edit map re-renders when entrances/crosswalks change
  window.useEdits();

  const theme = THEMES[tweaks.theme] || THEMES["uc-classic"];

  useE(() => { setRoute(null); }, [routeFromId, routeToId]);

  // Drop any in-progress floor-plan route the moment the user leaves floor-
  // plan mode or switches to a different building. Without this the red
  // dashed polyline lingers in the SVG the next time the user re-enters
  // floor-plan view — it looks like a "phantom path" they never asked for.
  // Also turns off the local floor-plan editor so the user starts every
  // visit in a clean read-only state.
  useE(() => {
    if (panelMode !== "floorplan") {
      setFloorRoute(null);
      setFloorPlanEditMode(false);
    }
  }, [panelMode]);
  useE(() => { setFloorRoute(null); setFloorPlanEditMode(false); }, [selectedId]);

  // Reduce-motion: respect explicit toggle, fall back to OS preference.
  useE(() => {
    const prefersReduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const on = !!tweaks.reduceMotion || prefersReduce;
    document.documentElement.setAttribute("data-reduce-motion", on ? "1" : "0");
  }, [tweaks.reduceMotion]);

  const sidebar = (
      <window.Sidebar key="sidebar"
        selectedId={selectedId} setSelectedId={setSelectedId}
        hoveredId={hoveredId} setHoveredId={setHoveredId}
        filters={filters} setFilters={setFilters}
        routeFromId={routeFromId} setRouteFromId={setRouteFromId}
        routeToId={routeToId} setRouteToId={setRouteToId}
        route={route} setRoute={setRoute}
        showShuttle={tweaks.showShuttle} setShowShuttle={(v) => setTweak("showShuttle", v)}
        showBusStops={tweaks.showBusStops} setShowBusStops={(v) => setTweak("showBusStops", v)}
        showPois={tweaks.showPois} setShowPois={(v) => setTweak("showPois", v)}
        showEvents={tweaks.showEvents} setShowEvents={(v) => setTweak("showEvents", v)}
        showAccessibility={tweaks.showAccessibility} setShowAccessibility={(v) => setTweak("showAccessibility", v)}
        showParkingBikes={tweaks.showParkingBikes} setShowParkingBikes={(v) => setTweak("showParkingBikes", v)}
        showValet={tweaks.showValet} setShowValet={(v) => setTweak("showValet", v)}
        showConstruction={tweaks.showConstruction} setShowConstruction={(v) => setTweak("showConstruction", v)}
        showEntrances={tweaks.showEntrances} setShowEntrances={(v) => setTweak("showEntrances", v)}
        showCrosswalks={tweaks.showCrosswalks} setShowCrosswalks={(v) => setTweak("showCrosswalks", v)}
        showLabels={tweaks.showLabels} setShowLabels={(v) => setTweak("showLabels", v)}
        reduceMotion={tweaks.reduceMotion} setReduceMotion={(v) => setTweak("reduceMotion", v)}
        panelMode={panelMode} setPanelMode={setPanelMode}
        activeLevelId={activeLevelId} setActiveLevelId={setActiveLevelId}
        floorRoute={floorRoute} setFloorRoute={setFloorRoute}
        floorPlanEditMode={floorPlanEditMode} setFloorPlanEditMode={setFloorPlanEditMode}
        theme={theme}
      />
  );
  const map = (
    <React.Fragment key="map">
      {/* The floor-plan panel is drawn over the official floor diagram: the local build only
          (mode.floorPlans). The site build never opens it, whether or not floorplan.jsx is on the page. */}
      {mode.floorPlans && panelMode === "floorplan" && selectedId && window.getFloorPlanForBuilding && window.getFloorPlanForBuilding(selectedId) && window.FloorPlanMap ? (
        <window.FloorPlanMap
          buildingCode={selectedId}
          activeLevelId={activeLevelId}
          setActiveLevelId={setActiveLevelId}
          editMode={editMode || floorPlanEditMode}
          editFloorMode={editFloorMode}
          setEditFloorMode={setEditFloorMode}
          route={floorRoute && floorRoute.ok ? floorRoute : null}
        />
      ) : (
      <window.CampusMap
        selectedId={selectedId} hoveredId={hoveredId}
        onHover={setHoveredId}
        onSelect={(id) => { if (!editMode) { setSelectedId(id); setPanelMode("detail"); } }}
        filters={filters}
        route={route} routeFromId={routeFromId} routeToId={routeToId}
        recomputeRoute={() => {
          if (routeFromId && routeToId) setRoute(window.buildRoute(routeFromId, routeToId));
        }}
        showShuttle={tweaks.showShuttle} showPois={tweaks.showPois}
        showBusStops={tweaks.showBusStops}
        showEvents={tweaks.showEvents}
        showAccessibility={tweaks.showAccessibility}
        showParkingBikes={tweaks.showParkingBikes}
        showValet={tweaks.showValet}
        showConstruction={tweaks.showConstruction}
        showLabels={tweaks.showLabels}
        showHotspots={tweaks.showHotspots}
        showEntrances={tweaks.showEntrances}
        showCrosswalks={tweaks.showCrosswalks}
        showPaths={tweaks.showPaths}
        theme={theme}
        drawn={mode.drawnBasemap} basemap={basemap}
        editMode={editMode} editSubMode={editSubMode}
        editTargetId={editTargetId} setEditTargetId={setEditTargetId}
        edgePickFirst={edgePickFirst} setEdgePickFirst={setEdgePickFirst}
        pathTypeDefault={pathTypeDefault}
      />
      )}
    </React.Fragment>
  );

  return (
    <React.Fragment>
    {/* Before the map in the page, and in the page's flow: where it is drawn is where it is
        read and tabbed to, and it can never lie over the control that has focus. */}
    <MapNotices routeShowing={!!(routeFromId && routeToId)} />
    <main className="app">
      {narrow ? [map, sidebar] : [sidebar, map]}
      {editMode && window.EditToolbar && (
        <window.EditToolbar
          mode={editSubMode}
          setMode={setEditSubMode}
          editTargetId={editTargetId}
          setEditTargetId={setEditTargetId}
          pathTypeDefault={pathTypeDefault}
          setPathTypeDefault={setPathTypeDefault}
          onClose={() => setTweak("editMode", false)}
        />
      )}
      {mode.editor && <TweaksPanelInner tweaks={tweaks} setTweak={setTweak} />}
    </main>
    </React.Fragment>
  );
}

/** What the map says when it has loaded: its closures and events, in one sentence each. */
function loadMessage(notices) {
  const zones = (window.CONSTRUCTION_ZONES || []).length;
  const later = (window.UPCOMING_ZONES || []).length;
  const events = (window.CAMPUS_EVENTS || []).length;
  return [
    "The map has loaded.",
    zones ? `${zones} construction area${zones === 1 ? " is" : "s are"} closed; directions go around ${zones === 1 ? "it" : "them"}.` : "",
    later && zones ? `${later} more start${later === 1 ? "s" : ""} later.` : "",
    later && !zones ? `${later} construction area${later === 1 ? " starts" : "s start"} later; directions are not changed until then.` : "",
    zones || later ? "Each is listed under Construction." : "",
    events ? `${events} event${events === 1 ? " is" : "s are"} listed under Events.` : "",
    notices.failed ? notices.words.failed : "",
  ].filter(Boolean).join(" ");
}

// The map's own notices (site map): what loaded, in a live region; a plain warning when the
// latest closures could not be loaded; and, when the site has something newer than this open
// map, an offer to reload. The map never changes by itself: the visitor reloads when they choose
// (SC 2.2.2). Focus moves only when a notice is put away by its own button (then to the map's
// region) or when the reload notice takes the place of the warning that had it (then to that
// notice): never to nothing.
function MapNotices({ routeShowing }) {
  const notices = window.MAP_NOTICES;
  // What the live region says. Each message is said once: putting a notice away says so and
  // nothing more (the load message is not read again).
  const [said, setSaid] = useS("");
  const [changed, setChanged] = useS(false);
  const [warningOpen, setWarningOpen] = useS(true);
  const warningEl = React.useRef(null);
  const changedEl = React.useRef(null);
  const hadFocus = React.useRef(false);
  const route = React.useRef(routeShowing);
  route.current = routeShowing;
  // The live region is on the page, empty, before its text arrives: that is what gets it read.
  useE(() => {
    if (!notices) return undefined;
    const t = setTimeout(() => setSaid((now) => now || loadMessage(notices)), 400);
    return () => clearTimeout(t);
  }, []);
  useE(() => {
    if (!notices || !notices.watch) return undefined;
    const watching = notices.watch(() => {
      const w = notices.words;
      hadFocus.current = !!warningEl.current?.contains(document.activeElement);
      setChanged(true);
      setSaid(`${w.changed}${route.current ? ` ${w.route}` : ""} The ${w.reload} button is above the map, at the top of the page.`);
    });
    return () => { if (watching) watching.stop(); };
  }, []);
  // The warning went, with the button that had focus: the notice that replaced it takes focus.
  // The notice itself, not its first button, so a key meant for "Close" cannot reload the map.
  React.useLayoutEffect(() => {
    if (changed && hadFocus.current) changedEl.current?.focus();
    hadFocus.current = false;
  }, [changed]);
  if (!notices) return null;
  const w = notices.words;
  const changedText = w.changed + (routeShowing ? ` ${w.route}` : "");
  // The button that was pressed goes with its notice, so focus is put on the map's own
  // region, which says where the reader now is; it is never left on nothing.
  const putAway = (close) => {
    close();
    setSaid("Notice closed.");
    document.getElementById("campus-map")?.focus();
  };
  return (
    <div className="map-notices">
      <p className="sr-only" role="status">{said}</p>
      {notices.failed && warningOpen && !changed && (
        <section ref={warningEl} className="map-notice map-notice-warning" aria-label="Map notice">
          <p>{w.failed}</p>
          <div className="map-notice-actions">
            <button type="button" className="map-notice-plain" onClick={() => putAway(() => setWarningOpen(false))}>Close</button>
          </div>
        </section>
      )}
      {changed && (
        <section ref={changedEl} tabIndex={-1} className="map-notice" aria-label="Map notice">
          <p>{changedText}</p>
          <div className="map-notice-actions">
            <button type="button" className="map-notice-go" onClick={() => window.location.reload()}>{w.reload}</button>
            <button type="button" className="map-notice-plain" onClick={() => putAway(() => setChanged(false))}>Not now</button>
          </div>
        </section>
      )}
    </div>
  );
}

function TweaksPanelInner({ tweaks, setTweak }) {
  const { TweaksPanel, TweakSection, TweakToggle, TweakSelect } = window;
  return (
    <TweaksPanel>
      <TweakSection label="Map style" />
      <TweakSelect label="Image treatment" value={tweaks.theme}
        onChange={(v) => setTweak("theme", v)}
        options={Object.entries(THEMES).map(([k, v]) => ({ value: k, label: v.name }))} />
      <TweakSection label="Overlays" />
      <TweakToggle label="Building hotspots" value={tweaks.showHotspots} onChange={(v) => setTweak("showHotspots", v)} />
      <TweakToggle label="Building badges" value={tweaks.showLabels} onChange={(v) => setTweak("showLabels", v)} />
      <TweakToggle label="Walking / car paths" value={tweaks.showPaths} onChange={(v) => setTweak("showPaths", v)} />
      <TweakToggle label="Building entrances" value={tweaks.showEntrances} onChange={(v) => setTweak("showEntrances", v)} />
      <TweakToggle label="Crosswalks" value={tweaks.showCrosswalks} onChange={(v) => setTweak("showCrosswalks", v)} />
      <TweakToggle label="Shuttle stops" value={tweaks.showShuttle} onChange={(v) => setTweak("showShuttle", v)} />
      <TweakToggle label="Bus stops" value={tweaks.showBusStops} onChange={(v) => setTweak("showBusStops", v)} />
      <TweakToggle label="Points of interest" value={tweaks.showPois} onChange={(v) => setTweak("showPois", v)} />
      <TweakSection label="Editor" />
      <TweakToggle label="Edit map" value={tweaks.editMode} onChange={(v) => setTweak("editMode", v)} />
    </TweaksPanel>
  );
}

// Shown instead of the map when the site build's data cannot be read. Never a half map:
// without the data file the only positions left would be the base records', which were
// placed on the official printed map.
function MapUnavailable() {
  // Focus goes to the heading, so a screen reader reads what happened at once. (A role="alert"
  // that is already there when the page first draws is not reliably announced.)
  const heading = React.useRef(null);
  useE(() => { heading.current?.focus(); }, []);
  return (
    <main className="map-unavailable">
      <h1 ref={heading} tabIndex={-1}>The map could not load</h1>
      <p>The map's data did not arrive. Check your connection, then try again.</p>
      <button type="button" className="map-unavailable-retry" onClick={() => window.location.reload()}>Reload the map</button>
    </main>
  );
}

// Decide the mode, load that mode's data, then draw. Nothing is drawn and nothing is read
// from storage before the mode is known.
//   local  the bundled defaults are seeded into the browser's storage (default-edits-loader.js)
//          and the edit store reads them, with the owner's own edits on top: as it always was.
//   site   everything comes from 3d/campus-data.site.json: the map's records (site-data.js) and the
//          campus drawn under them (drawn-basemap.js). Nothing is stored.
async function boot() {
  const root = ReactDOM.createRoot(document.getElementById("root"));
  try {
    const mode = await window.MapMode.ready;
    if (!mode.site) {
      if (window.DefaultEdits) window.DefaultEdits.load(window.MapMode.storage());
      else console.warn("[map] default-edits-loader.js is not on the page: the bundled defaults were not seeded.");
      window.editStore.reload();
      root.render(<App basemap={null} />);
      return;
    }
    const released = await window.SiteData.load();
    // What an admin has published on the site since the release (campus-edits-loader.js),
    // combined in before the map's records are made, so the lists, the drawing and the routes
    // all agree. The request has its own short limit and every failure is an answer.
    const E = window.CampusEdits, L = window.CampusEditsLoader;
    const ask = () => (E && L
      ? L.load({ url: mode.editsUrl, edits: E, bounds: L.boundsOf(released.meta.frame2d, window.MAP_IMG.w, window.MAP_IMG.h) || undefined })
      : Promise.resolve({ status: mode.editsUrl ? "failed" : "off", doc: null, version: null, hash: null, reason: "scripts missing" }));
    const edits = await ask();
    if (edits.status === "failed") console.warn("[map] the published closures were not loaded:", edits.reason);
    const combined = window.SiteData.withEdits(released, edits, E);
    combined.skipped.forEach((s) => console.warn(`[map] the edit ${s.id} no longer applies to this release (${s.reason}).`));
    const data = combined.data;
    window.CAMPUS_EVENTS = combined.events;
    const showing = E && L ? L.signature(edits, data.construction, E) : null;
    window.MAP_NOTICES = {
      // the loader's own words; the same sentences if its script did not arrive, so the warning is still said
      words: L ? L.WORDS : { failed: "The latest closures could not be loaded. Directions may cross a closed area.", changed: "The map has changed. Reload to see the changes.", route: "Your route may now cross a closed area.", reload: "Reload map" },
      failed: edits.status === "failed",
      // tell the open map, once, when the site has something newer; a check that fails says nothing
      watch: mode.editsUrl && E && L && showing != null ? (onChange) => L.watch({
        showing, onChange,
        check: async () => {
          const now = await ask();
          return now.status === "failed" ? null : L.signature(now, window.SiteData.withEdits(released, now, E).data.construction, E);
        },
      }) : null,
    };
    const built = window.SiteData.siteEdits(data, {
      buildings: window.BASE_BUILDINGS, nodes: window.BASE_NODES, edges: window.BASE_EDGES, shuttle: window.BASE_SHUTTLE,
      frame: window.MAP_IMG,
    });
    if (built.skipped.length) console.warn("[map] the data file gave no place for:", built.skipped.join(", "));
    const projector = window.SiteData.projector(data.meta.frame2d);
    const basemap = window.DrawnBasemap.layers(data, projector.toPx, projector.metresPerPx);
    window.editStore.loadSite(built.edits);
    // The store swallows storage errors; never draw base records over the data-drawn campus.
    if (!window.SiteData.applied(built, window.BUILDINGS)) throw new Error("the map's records did not take the site data");
    window.BUS_STOPS = built.busStops;
    window.MAP_SCALE = built.scale; // routing.jsx and sidebar.jsx: real feet to a frame unit
    window.CONTEXT_RINGS = built.contextRings; // routing.jsx: the neighbours' buildings, walked round
    root.render(<App basemap={basemap} />);
  } catch (err) {
    console.warn("[map] the map didn't load:", (err && err.message) || err);
    root.render(<MapUnavailable />);
  }
}
boot();
