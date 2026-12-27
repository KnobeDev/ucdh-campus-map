// CampusMap — the campus backdrop with interactive overlays on top. The backdrop is the
// picture the owner edits against in the local build, and the campus drawn from data
// (drawn-basemap.js) in the site build, which never loads the picture.

const { useState, useEffect, useRef } = React;

// ---- Map labels (no JSX from here to the end marker: tools/test/map2d-harness.js runs this part in node) ----
const LABEL_PX = 12;      // a name's letter height on screen, whatever the zoom
const LABEL_CHAR = 0.6;   // a bold letter's width as a share of its height (an estimate, on the wide side)

/**
 * What a building is called on the map: the data's own short label where it has one, else its
 * name. Never a cut of its letter code ("AS" was four different buildings). Two places with
 * the same short name are told apart by their codes.
 * @param b a building record
 * @param all every building record (window.BUILDINGS)
 */
function mapLabelOf(b, all) {
  const own = (x) => {
    const label = typeof x.label === "string" ? x.label.trim() : "";
    // "Custom Label" is what the editor's label box holds before anyone fills it in.
    return label && !/^custom label$/i.test(label) ? label : String(x.name || x.code || "").trim();
  };
  const text = own(b);
  return (all || []).some(o => o.code !== b.code && own(o) === text) ? `${text} (${b.code})` : text;
}

/**
 * Which labels are drawn, and where, so none is on top of another. Taken in the order given:
 * each goes to the first of its spots that is free, and is left off when none is.
 * @param wanted [{ key, text, spots: [{ x, y, anchor: "start" | "middle" | "end" }] }]: y is the
 *   middle of the line of text
 * @param size the letter height, in map units
 * @param taken boxes ({ x0, y0, x1, y1 }) already drawn on, which no label may cover
 * @param view the part of the map on screen ({ x0, y0, x1, y1 }), when known: a label that would
 *   cross its edge is moved inside it when its spot is in view and the view has the room, and is
 *   not tried at a spot outside the view (half a name helps nobody). One wholly out of view is
 *   left as it is.
 * @returns [{ key, text, x, y, anchor, box: { x0, y0, x1, y1 } }]
 */
function placeMapLabels(wanted, size, taken = [], view = null) {
  const placed = taken.map(box => ({ fixed: true, box }));
  const pad = size * 0.2;
  for (const want of wanted) {
    const width = want.text.length * LABEL_CHAR * size;
    for (const spot of want.spots) {
      const x0 = spot.anchor === "middle" ? spot.x - width / 2 : (spot.anchor === "end" ? spot.x - width : spot.x);
      let box = { x0: x0 - pad, y0: spot.y - size * 0.6 - pad, x1: x0 + width + pad, y1: spot.y + size * 0.6 + pad };
      let dx = 0, dy = 0;
      if (view) {
        const seen = box.x0 < view.x1 && view.x0 < box.x1 && box.y0 < view.y1 && view.y0 < box.y1;
        const cut = box.x0 < view.x0 || box.x1 > view.x1 || box.y0 < view.y0 || box.y1 > view.y1;
        const fits = box.x1 - box.x0 <= view.x1 - view.x0 && box.y1 - box.y0 <= view.y1 - view.y0;
        if (seen && cut && fits) {
          if (spot.x < view.x0 || spot.x > view.x1 || spot.y < view.y0 || spot.y > view.y1) continue;
          dx = Math.max(view.x0 - box.x0, 0) + Math.min(view.x1 - box.x1, 0);
          dy = Math.max(view.y0 - box.y0, 0) + Math.min(view.y1 - box.y1, 0);
          box = { x0: box.x0 + dx, y0: box.y0 + dy, x1: box.x1 + dx, y1: box.y1 + dy };
        }
      }
      if (placed.some(p => box.x0 < p.box.x1 && p.box.x0 < box.x1 && box.y0 < p.box.y1 && p.box.y0 < box.y1)) continue;
      placed.push({ key: want.key, text: want.text, x: spot.x + dx, y: spot.y + dy, anchor: spot.anchor, box });
      break;
    }
  }
  return placed.filter(p => !p.fixed);
}

window.mapLabelOf = mapLabelOf;
window.placeMapLabels = placeMapLabels;
// ---- end of map labels ----

// The outline of a place the "Filter map" chips matched (measured in tools/test/site-data.test.js).
const MATCH_INK = window.DrawnBasemap.INK.match;

function CampusMap({
  selectedId, hoveredId, onHover, onSelect,
  filters, route, routeFromId, routeToId, recomputeRoute,
  showShuttle, showPois, showLabels, showHotspots, theme, drawn, basemap,
  showEntrances, showCrosswalks, showPaths,
  showEvents, showAccessibility, showParkingBikes, showValet, showConstruction,
  editMode, editSubMode, editTargetId, setEditTargetId,
  edgePickFirst, setEdgePickFirst, pathTypeDefault,
}) {
  const svgRef = useRef(null);
  const W = window.MAP_IMG.w, H = window.MAP_IMG.h;
  const [vb, setVb] = useState({ x: 0, y: 0, w: W, h: H });
  const dragRef = useRef(null);
  // The map's size on screen, so a name is drawn at one size whatever the zoom (below).
  const [pane, setPane] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const measure = () => {
      const r = svgRef.current?.getBoundingClientRect();
      if (r && r.width > 0 && r.height > 0) setPane(p => (p.w === r.width && p.h === r.height ? p : { w: r.width, h: r.height }));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  // Whether the pointer that just came up had dragged the map: read by the click that follows
  // (the drag itself is over by then), so a pan that ends on a building does not open it.
  const draggedRef = useRef(false);

  // The view is kept over the map: its middle never leaves the drawing area, so the buttons
  // and a drag stop at the map's edge instead of ending on an empty pane.
  const keepInView = (v) => ({
    ...v,
    x: Math.min(W - v.w / 2, Math.max(-v.w / 2, v.x)),
    y: Math.min(H - v.h / 2, Math.max(-v.h / 2, v.y)),
  });

  // The wheel zooms about the pointer. Listened for on the element itself, not through React:
  // React's wheel listener is passive, so it could not stop the page scrolling under the map,
  // and the browser logged an error for every notch.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const pt = svg.createSVGPoint();
      pt.x = e.clientX; pt.y = e.clientY;
      const cur = pt.matrixTransform(svg.getScreenCTM().inverse());
      const scale = e.deltaY > 0 ? 1.15 : 1/1.15;
      setVb(v => {
        const newW = Math.max(300, Math.min(W*1.2, v.w * scale));
        const newH = newW * (H/W);
        return keepInView({
          x: cur.x - (cur.x - v.x) * (newW/v.w),
          y: cur.y - (cur.y - v.y) * (newH/v.h),
          w: newW, h: newH,
        });
      });
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, []);
  // Dragging the map: pointer events, so a finger or a pen pans it as a mouse does. One
  // pointer at a time (the first that went down); a second finger is ignored.
  const onPointerDown = (e) => {
    if (editMode) return; // disable pan in edit mode
    if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
    const r = svgRef.current.getBoundingClientRect();
    draggedRef.current = false;
    dragRef.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: vb.x, vy: vb.y,
      kx: vb.w/r.width, ky: vb.h/r.height, moved: false };
  };
  const onPointerMove = (e) => {
    if (!dragRef.current || dragRef.current.id !== e.pointerId) return;
    const d = dragRef.current;
    const dx = (e.clientX - d.sx) * d.kx;
    const dy = (e.clientY - d.sy) * d.ky;
    if (Math.abs(dx)+Math.abs(dy) > 4) { d.moved = true; draggedRef.current = true; }
    setVb(v => keepInView({...v, x: d.vx - dx, y: d.vy - dy }));
  };
  const onPointerUp = () => { dragRef.current = null; };

  // The same move without dragging: a quarter of the view per press (the buttons below).
  const pan = (dx, dy) => setVb(v => keepInView({ ...v, x: v.x + dx * v.w / 4, y: v.y + dy * v.h / 4 }));

  const reset = () => setVb({ x:0, y:0, w:W, h:H });
  const zoom = (f) => {
    const cx = vb.x + vb.w/2, cy = vb.y + vb.h/2;
    const newW = Math.max(300, Math.min(W*1.2, vb.w*f));
    const newH = newW * (H/W);
    setVb({ x: cx-newW/2, y: cy-newH/2, w:newW, h:newH });
  };

  // Auto-fit selection
  useEffect(() => {
    if (!selectedId) return;
    const b = window.BUILDINGS.find(x => x.code === selectedId);
    if (!b) return;
    const bb = window.buildingBBox(b);
    const cx = bb.x + bb.w/2, cy = bb.y + bb.h/2;
    const w = 500, h = w * (H/W);
    setVb({ x: cx-w/2, y: cy-h/2, w, h });
  }, [selectedId]);

  // Auto-fit route
  useEffect(() => {
    if (!route) return;
    const xs = route.points.map(p=>p.x), ys = route.points.map(p=>p.y);
    const pad = 80;
    const minX=Math.min(...xs)-pad, minY=Math.min(...ys)-pad;
    const maxX=Math.max(...xs)+pad, maxY=Math.max(...ys)+pad;
    let w=maxX-minX, h=maxY-minY;
    if (w/h > W/H) h = w * (H/W); else w = h * (W/H);
    setVb({ x:(minX+maxX)/2 - w/2, y:(minY+maxY)/2 - h/2, w, h });
  }, [route]);

  const isFiltered = (cat) => filters.size === 0 || filters.has(cat);

  // Names on the map: the points of interest of the layers that are on, then (with "Building
  // names" on) the buildings, the selected one first and then the largest. Letters keep one
  // size on screen, so zooming in makes room for more of them; a name with no free place is
  // left off the map (it is in the list beside it).
  const poiShown = (p) => {
    const layer = (window.poiTypeOf ? window.poiTypeOf(p) : { layer: "pois" }).layer;
    if (layer === "events") return showEvents;
    if (layer === "accessibility") return showAccessibility;
    if (layer === "parkingBikes") return showParkingBikes;
    if (layer === "valet") return showValet;
    return showPois;
  };
  const drawPois = !(editMode && editSubMode === "pois");
  const unitsPerPx = pane.w > 0 ? Math.max(vb.w / pane.w, vb.h / pane.h) : 1;
  const labelSize = LABEL_PX * unitsPerPx;
  const beside = (x, y, gap) => [
    { x: x + gap, y, anchor: "start" }, { x: x - gap, y, anchor: "end" },
    { x, y: y + gap + labelSize * 0.6, anchor: "middle" }, { x, y: y - gap - labelSize * 0.6, anchor: "middle" },
  ];
  const labelsWanted = [];
  if (drawPois) {
    for (const p of (window.POIS || [])) {
      if (p.name && poiShown(p)) labelsWanted.push({ key: `poi_${p.id}`, text: p.name, spots: beside(p.x, p.y, 14) });
    }
  }
  if (showLabels && !(editMode && editSubMode === "hotspots")) {
    const area = (b) => { const box = window.buildingBBox(b); return b.marker ? 0 : box.w * box.h; };
    [...window.BUILDINGS]
      .filter(b => isFiltered(b.cat))
      .sort((a, b) => (b.code === selectedId) - (a.code === selectedId) || area(b) - area(a))
      .forEach(b => {
        const c = window.buildingCentroid(b);
        const text = mapLabelOf(b, window.BUILDINGS);
        // on its middle, or a line lower or higher when that is taken
        const within = [0, 1.5, -1.5].map(lines => ({ x: c.cx, y: c.cy + lines * labelSize, anchor: "middle" }));
        labelsWanted.push({ key: `b_${b.code}`, text, spots: b.marker ? beside(c.cx, c.cy, 11) : within });
      });
  }
  // The word CONSTRUCTION over each closure is drawn already (below): names keep off it.
  const closureWords = showConstruction && !(editMode && editSubMode === "construction")
    ? (window.CONSTRUCTION_ZONES || []).filter(z => z.points && z.points.length >= 3).map(z => {
        const cx = z.points.reduce((sum, p) => sum + p[0], 0) / z.points.length;
        const cy = z.points.reduce((sum, p) => sum + p[1], 0) / z.points.length;
        return { x0: cx - 44, y0: cy - 7, x1: cx + 44, y1: cy + 7 };
      })
    : [];
  // What is on screen: the view box, and with it whatever the pane shows beyond it on its longer
  // side (the view box is fitted inside the pane). A name keeps inside it.
  const seen = pane.w > 0 ? {
    x0: vb.x + vb.w / 2 - pane.w * unitsPerPx / 2, x1: vb.x + vb.w / 2 + pane.w * unitsPerPx / 2,
    y0: vb.y + vb.h / 2 - pane.h * unitsPerPx / 2, y1: vb.y + vb.h / 2 + pane.h * unitsPerPx / 2,
  } : null;
  const mapLabels = placeMapLabels(labelsWanted, labelSize, closureWords, seen);

  // The map is a picture to a screen reader: its shapes are mouse and touch conveniences, and
  // everything they do is in the sidebar's lists. So it is named as an image that says where
  // those are. (Not while editing, in the local build: the editor's handles are real controls.)
  const selectedName = selectedId ? window.BUILDINGS.find(b => b.code === selectedId)?.name : null;
  const mapLabel = "Map of the UC Davis Health Sacramento campus. Every place on it is in the Buildings A–Z and Parking lists, "
    + "where it can be opened with the keyboard; construction and entrances are listed there too."
    + (selectedName ? ` ${selectedName} is highlighted.` : "")
    + (route ? " A walking route is drawn on it; its steps are listed under Directions." : "");

  return (
    <section className="map-wrap" id="campus-map" aria-label="Map" tabIndex={-1}>
      <svg
        ref={svgRef}
        role={editMode ? undefined : "img"}
        aria-label={editMode ? undefined : mapLabel}
        viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
        preserveAspectRatio="xMidYMid meet"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={onPointerUp}
        style={{ cursor: editMode ? "default" : (dragRef.current?.moved ? "grabbing" : "grab"), userSelect: "none" }}
      >
        <defs>
          <filter id="bldgGlow">
            <feGaussianBlur stdDeviation="2" />
          </filter>
          {/* Diagonal hash for active construction zones */}
          <pattern id="czStripes" patternUnits="userSpaceOnUse" width="10" height="10" patternTransform="rotate(45)">
            <rect width="10" height="10" fill="#FFC72C" fillOpacity="0.35" />
            <line x1="0" y1="0" x2="0" y2="10" stroke="#7A0019" strokeWidth="3" />
          </pattern>
        </defs>

        {/* Base map: drawn from data in the site build (one path per layer, decorative: the
            buildings above it carry the names), the picture in the local build. */}
        {drawn ? (basemap && (
          <g className="basemap" aria-hidden="true" pointerEvents="none">
            {basemap.map(l => (
              <path key={l.id} d={l.d} fill={l.fill || "none"} stroke={l.stroke || "none"}
                strokeWidth={l.stroke ? l.width : undefined} strokeDasharray={l.dash}
                vectorEffect={l.fixed ? "non-scaling-stroke" : undefined}
                strokeLinejoin="round" strokeLinecap="round" />
            ))}
          </g>
        )) : (
        <image href={window.MAP_IMG.src} x="0" y="0" width={W} height={H}
               style={{ filter: ((() => {
                 const parts = [];
                 if (theme.imgFilter && theme.imgFilter !== "none") parts.push(theme.imgFilter);
                 if (filters.size > 0) parts.push("saturate(0.35) brightness(1.05)");
                 return parts.length ? parts.join(" ") : "none";
               })()) }} />
        )}

        {/* When filters are active, the PNG is desaturated above (CSS filter)
            so matched buildings stand out via their colored hotspot overlays. */}

        {/* Hotspots — hidden during hotspots edit submode (overlay handles them) */}
        {!(editMode && editSubMode === "hotspots") && window.BUILDINGS.map(b => {
          const cat = b.cat === "parking" ? "parking" : b.cat;
          const isF = isFiltered(cat);
          const isSel = selectedId === b.code;
          const isHov = hoveredId === b.code;
          const dim = filters.size > 0 && !isF;
          const matched = filters.size > 0 && isF;
          const path = window.buildingPath(b);
          const bbox = window.buildingBBox(b);
          if (dim && !isSel && !isHov) return (
            <g key={b.code} onMouseEnter={() => onHover(b.code)} onMouseLeave={() => onHover(null)}
               onClick={() => { if (!draggedRef.current) onSelect(b.code); }}
               style={{ cursor:"pointer" }}>
              {/* Not what was asked for: on the drawn map it is washed towards the ground, so
                  the matches stand out by more than their outline. (The picture is greyed above.) */}
              <path d={path} fill={drawn && !b.marker ? window.DrawnBasemap.INK.ground : "transparent"} fillOpacity={drawn && !b.marker ? 0.6 : 0} />
            </g>
          );
          const catColor = b.cat === "parking"
            ? window.parkingColorOf(b)
            : (window.CATEGORIES[b.cat]?.color || "#5A6470");
          // A building with no outline to draw (the site build, where OpenStreetMap lacks
          // one) is a marker at its place: a dot in its category's colour inside a dark ring
          // that shows on every ground, with a larger unseen target around it.
          if (b.marker) {
            const cx = bbox.x + bbox.w/2, cy = bbox.y + bbox.h/2;
            return (
              <g key={b.code} className="bldg-marker"
                 onMouseEnter={() => onHover(b.code)} onMouseLeave={() => onHover(null)}
                 onClick={() => { if (!draggedRef.current) onSelect(b.code); }}
                 style={{ cursor:"pointer" }}>
                <title>{b.name}</title>
                {/* the unseen target, then a white halo so the ring also shows on a route line */}
                <circle cx={cx} cy={cy} r="14" fill="transparent" />
                <circle cx={cx} cy={cy} r={(isSel ? 8 : (isHov ? 7 : 6)) + 2} fill="white" />
                <circle cx={cx} cy={cy} r={isSel ? 8 : (isHov ? 7 : 6)}
                  fill={catColor} stroke={window.DrawnBasemap.INK.markerEdge} strokeWidth={isSel ? 3 : 1.5} />
                <circle cx={cx} cy={cy} r="2" fill="white" />
              </g>
            );
          }
          return (
            <g key={b.code}
               onMouseEnter={() => onHover(b.code)} onMouseLeave={() => onHover(null)}
               onClick={() => { if (!draggedRef.current) onSelect(b.code); }}
               style={{ cursor:"pointer" }}>
              {/* Shape */}
              {/* A place the filter matched is outlined in one dark ink, whatever its category:
                  several category colours are under 3:1 on the ground (SC 1.4.11). The colour
                  is its fill. The selected place among them has the heavier line. */}
              <path d={path} className={matched ? "bldg-match" : undefined}
                fill={isSel ? `${catColor}40` : (isHov ? `${catColor}30` : (filters.size > 0 ? `${catColor}40` : (showHotspots ? `${catColor}11` : "transparent")))}
                stroke={isSel ? "#022851" : (matched ? MATCH_INK : (isHov ? catColor : (showHotspots ? `${catColor}55` : "transparent")))}
                strokeWidth={isSel ? (matched ? 4.5 : 3) : (matched ? (isHov ? 3 : 2.5) : (isHov ? 2 : 1))}
                strokeLinejoin="round" />
              {/* The letter code of the selected place, or the one under the pointer: all of
                  it, in a pill as wide as it needs. (Names are the "Building names" layer, below.) */}
              {(isSel || isHov) && (
                <g pointerEvents="none" className="bldg-badge">
                  <rect x={bbox.x + bbox.w/2 - (b.code.length > 2 ? 4 + b.code.length * 3.6 : 11)} y={bbox.y - 23}
                    width={b.code.length > 2 ? 8 + b.code.length * 7.2 : 22} height="22" rx="11"
                    fill={isSel ? "#022851" : "white"}
                    stroke={isSel ? "white" : catColor}
                    strokeWidth="2" />
                  <text x={bbox.x + bbox.w/2} y={bbox.y - 11} textAnchor="middle" dominantBaseline="middle"
                    fill={isSel ? "white" : "#022851"}
                    fontSize="11" fontWeight="800">
                    {b.code}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {/* Path lines (walk vs car) — visible by default in non-edit mode */}
        {showPaths && !editMode && (
          <g pointerEvents="none">
            {window.GRAPH_EDGES.map(([a,b], i) => {
              const A = window.GRAPH_NODES[a], B = window.GRAPH_NODES[b];
              if (!A || !B) return null;
              const k = window.edgeKey([a,b]);
              const type = (window.EDGE_META || {})[k]?.type;
              if (!type) return null;  // only show paths that have been explicitly typed
              const meta = window.EDGE_TYPES[type] || window.EDGE_TYPES.walk;
              return (
                <line key={i+"_p_"+k} x1={A.x} y1={A.y} x2={B.x} y2={B.y}
                  stroke={meta.color} strokeWidth={meta.width} opacity="0.75"
                  strokeDasharray={type === "car" ? "8 5" : (type === "both" ? "2 4" : "none")}
                  strokeLinecap="round" />
              );
            })}
          </g>
        )}

        {/* Construction zones — striped polygons routed around */}
        {showConstruction && !(editMode && editSubMode === "construction") && (window.CONSTRUCTION_ZONES || []).map(z => {
          if (!z.points || z.points.length < 3) return null;
          const ptsAttr = z.points.map(p => p.join(",")).join(" ");
          const cx = z.points.reduce((s, p) => s + p[0], 0) / z.points.length;
          const cy = z.points.reduce((s, p) => s + p[1], 0) / z.points.length;
          return (
            <g key={z.id} pointerEvents="none">
              <polygon points={ptsAttr} fill="url(#czStripes)" stroke="#7A0019" strokeWidth="1.5" />
              <title>{`Construction: ${z.name}${" · until " + (z.endDate ? (z.endYearOnly ? z.endDate.slice(0, 4) : z.endDate) : "further notice")}`}</title>
              <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle"
                fontSize="10" fontWeight="800" fill="#7A0019"
                stroke="#FFF8E0" strokeWidth="2.5" paintOrder="stroke">
                CONSTRUCTION
              </text>
            </g>
          );
        })}

        {/* Crosswalks */}
        {showCrosswalks && !(editMode && editSubMode === "crosswalks") && (window.CROSSWALKS || []).map(xw => (
          <g key={xw.id} pointerEvents="none"
             transform={`translate(${xw.x} ${xw.y}) rotate(${xw.angle || 0})`}>
            <window.CrosswalkMarker selected={false} />
          </g>
        ))}

        {/* Entrances */}
        {showEntrances && !(editMode && editSubMode === "entrances") && (window.ENTRANCES || []).map(en => (
          <g key={en.id} pointerEvents="none">
            <window.EntranceMarker x={en.x} y={en.y} accessible={en.accessible} selected={false} />
          </g>
        ))}

        {/* Shuttle stops */}
        {showShuttle && !(editMode && editSubMode === "shuttle") && window.SHUTTLE_STOPS.map(s => (
          <g key={s.id} pointerEvents="none">
            <circle cx={s.x} cy={s.y} r="9" fill="#FFBF00" stroke="#022851" strokeWidth="2" />
            <text x={s.x} y={s.y+1} textAnchor="middle" dominantBaseline="middle" fontSize="10" fontWeight="800" fill="#022851">S</text>
          </g>
        ))}

        {/* POIs — each type belongs to a layer; show only when its toggle is on.
            Edit-overlay handles rendering+interaction in pois submode, so skip here. */}
        {drawPois && (window.POIS || []).filter(poiShown).map(p => (
          <g key={p.id} pointerEvents="none">
            <window.POIMarker x={p.x} y={p.y} selected={false} type={p.type} />
          </g>
        ))}

        {/* Names: points of interest and buildings, placed so none covers another (above). */}
        <g pointerEvents="none">
          {mapLabels.map(l => (
            <text key={l.key} className="map-label" x={l.x} y={l.y} textAnchor={l.anchor} dominantBaseline="middle"
              fontSize={labelSize} fontWeight="700" fill="#022851"
              style={{ paintOrder: "stroke", stroke: "white", strokeWidth: labelSize * 0.28, strokeLinejoin: "round" }}>
              {l.text}
            </text>
          ))}
        </g>

        {/* Route */}
        {route && (
          <g pointerEvents="none">
            <polyline points={route.points.map(p => `${p.x},${p.y}`).join(" ")}
              fill="none" stroke="rgba(200,16,46,0.35)" strokeWidth="14"
              strokeLinejoin="round" strokeLinecap="round" />
            <polyline points={route.points.map(p => `${p.x},${p.y}`).join(" ")}
              fill="none" stroke="#C8102E" strokeWidth="6"
              strokeLinejoin="round" strokeLinecap="round" />
            <polyline points={route.points.map(p => `${p.x},${p.y}`).join(" ")}
              fill="none" stroke="white" strokeWidth="2"
              strokeDasharray="8 12" strokeLinejoin="round" strokeLinecap="round"
              className="route-flow" />
            <RoutePin x={route.points[0].x} y={route.points[0].y} color="#0E7C66" label="A" />
            <RoutePin x={route.points[route.points.length-1].x} y={route.points[route.points.length-1].y} color="#C8102E" label="B" />
          </g>
        )}
        {!route && routeFromId && <PendingPin id={routeFromId} color="#0E7C66" label="A" />}
        {!route && routeToId && <PendingPin id={routeToId} color="#C8102E" label="B" />}

        {/* Edit overlay */}
        {editMode && window.EditOverlay && (
          <window.EditOverlay
            svgRef={svgRef}
            mode={editSubMode}
            editTargetId={editTargetId}
            setEditTargetId={setEditTargetId}
            edgePickFirst={edgePickFirst}
            setEdgePickFirst={setEdgePickFirst}
            pathTypeDefault={pathTypeDefault}
            route={route} routeFromId={routeFromId} routeToId={routeToId}
            recomputeRoute={recomputeRoute}
          />
        )}
      </svg>

      <div className="map-controls" role="group" aria-label="Zoom the map">
        <button type="button" onClick={() => zoom(1/1.3)} aria-label="Zoom in"><span aria-hidden="true">+</span></button>
        <button type="button" onClick={() => zoom(1.3)} aria-label="Zoom out"><span aria-hidden="true">−</span></button>
        <button type="button" onClick={reset} aria-label="Reset view"><span aria-hidden="true">⌂</span></button>
      </div>
      {/* Moving the map without dragging it: for a keyboard, a switch, or voice ("click Move map left"). */}
      <div className="map-pan" role="group" aria-label="Move the map">
        <button type="button" className="map-pan-up" onClick={() => pan(0, -1)} aria-label="Move map up"><span aria-hidden="true">↑</span></button>
        <button type="button" className="map-pan-left" onClick={() => pan(-1, 0)} aria-label="Move map left"><span aria-hidden="true">←</span></button>
        <button type="button" className="map-pan-right" onClick={() => pan(1, 0)} aria-label="Move map right"><span aria-hidden="true">→</span></button>
        <button type="button" className="map-pan-down" onClick={() => pan(0, 1)} aria-label="Move map down"><span aria-hidden="true">↓</span></button>
      </div>
    </section>
  );
}

function RoutePin({ x, y, color, label }) {
  return (
    <g>
      <ellipse cx={x} cy={y+3} rx="8" ry="2" fill="rgba(0,0,0,0.25)" />
      <circle cx={x} cy={y-14} r="11" fill={color} stroke="white" strokeWidth="2.5" />
      <path d={`M ${x-6} ${y-7} L ${x+6} ${y-7} L ${x} ${y+1} Z`} fill={color} />
      <text x={x} y={y-13} textAnchor="middle" dominantBaseline="middle" fill="white" fontSize="11" fontWeight="800">{label}</text>
    </g>
  );
}
function PendingPin({ id, color, label }) {
  const code = id.startsWith("B_") ? id.slice(2) : null;
  if (!code) return null;
  const b = window.BUILDINGS.find(x => x.code === code);
  if (!b) return null;
  const c = window.buildingCentroid(b);
  return <RoutePin x={c.cx} y={c.cy} color={color} label={label} />;
}

window.CampusMap = CampusMap;
