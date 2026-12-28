// The names drawn on the 2D map (map.jsx's label rules): what a building is called there, and
// which labels are drawn when several would land on top of each other.
"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { loadSiteMap } = require("./map2d-harness.js");

const { win } = loadSiteMap();
const B = Array.from(win.BUILDINGS);
const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

test("a building's name on the map is its short label, or its name: never a cut of its letter code", () => {
  const labels = new Map(B.map((b) => [b.code, win.mapLabelOf(b, win.BUILDINGS)]));
  assert.strictEqual(labels.get("M"), "Cancer N", "the data's own short label");
  assert.strictEqual(labels.get("K2"), "ACC");
  assert.strictEqual(labels.get("P3"), "P3", "a car park is known by its number");
  // The Medical Center's short label in the data is the editor's unfilled "Custom Label".
  assert.strictEqual(labels.get("T"), "Medical Center");
  for (const [code, label] of labels) {
    assert.ok(label && label.trim() === label && !/custom label/i.test(label), `${code}: "${label}"`);
  }
  // No two places read the same: the four Aggie Square buildings were all "AS".
  assert.strictEqual(new Set(labels.values()).size, labels.size, "every label is its own");
  // Two share a name and a short label in the data (both "Aggie Square - Anova"): each carries its code.
  assert.strictEqual(labels.get("C"), "AS Anova (C)");
  assert.strictEqual(labels.get("AS3"), "AS Anova (AS3)");
  // A record with no label at all is called by its name.
  assert.strictEqual(win.mapLabelOf({ code: "ZZ", name: "Some Hall" }, [{ code: "ZZ", name: "Some Hall" }]), "Some Hall");
});

test("labels that would land on each other: the first keeps its place, the next takes another side or is left off", () => {
  const at = (key, text, x, y) => ({ key, text, spots: [{ x, y, anchor: "start" }, { x, y, anchor: "end" }] });
  const placed = Array.from(win.placeMapLabels([
    at("a", "Main Hospital Bike Locker", 100, 100),
    at("b", "Main Hospital Bike Repair Station", 90, 102), // on top of a: goes to its other side
    at("c", "Main Hospital Valet", 95, 101),               // both sides taken: left off
    at("d", "Far Away", 600, 400),
  ], 12));
  assert.deepStrictEqual(placed.map((p) => `${p.key}:${p.anchor}`), ["a:start", "b:end", "d:start"]);
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) assert.ok(!overlap(placed[i].box, placed[j].box), `${placed[i].key} and ${placed[j].key}`);
  }
  // What is drawn on the map already (the word over a closure) is kept clear of, and is not handed back.
  const clearOf = Array.from(win.placeMapLabels([at("a", "Cal Tower", 100, 100)], 12, [{ x0: 105, y0: 95, x1: 180, y1: 105 }]));
  assert.deepStrictEqual(clearOf.map((p) => `${p.key}:${p.anchor}`), ["a:end"]);
  // Smaller letters take less room: what collided at one size fits at a third of it.
  const small = Array.from(win.placeMapLabels([at("a", "Main Hospital Bike Locker", 100, 100), { key: "c", text: "Main Hospital Valet", spots: [{ x: 100, y: 108, anchor: "start" }] }], 4));
  assert.strictEqual(small.length, 2);
  const big = Array.from(win.placeMapLabels([at("a", "Main Hospital Bike Locker", 100, 100), { key: "c", text: "Main Hospital Valet", spots: [{ x: 100, y: 108, anchor: "start" }] }], 12));
  assert.strictEqual(big.length, 1);
});

test("every building's name on the map at once: none is drawn over another", () => {
  const wanted = B.map((b) => {
    const c = win.buildingCentroid(b);
    return { key: b.code, text: win.mapLabelOf(b, win.BUILDINGS), spots: [{ x: c.cx, y: c.cy, anchor: "middle" }] };
  });
  const placed = Array.from(win.placeMapLabels(wanted, 12));
  assert.ok(placed.length >= 30 && placed.length <= wanted.length, `${placed.length} of ${wanted.length} fit with the whole campus in view`);
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) assert.ok(!overlap(placed[i].box, placed[j].box), `${placed[i].text} and ${placed[j].text}`);
  }
  // Zoomed in, the letters are a third of the size in map units, and nearly every name fits.
  assert.ok(win.placeMapLabels(wanted, 4).length >= wanted.length - 3);
});

// A name whose building is near the edge of the view was cut off by the map's frame
// ("ehavioral Health" at the left edge, "Sac Employmen" at the right; 2026-12-27).
test("a name near the edge of the view is moved inside it, and one whose place is outside the view is not drawn half in", () => {
  const view = { x0: 0, y0: 0, x1: 400, y1: 300 };
  const whole = (p) => p.box.x0 >= view.x0 && p.box.x1 <= view.x1 && p.box.y0 >= view.y0 && p.box.y1 <= view.y1;
  const mid = (key, text, x, y) => ({ key, text, spots: [{ x, y, anchor: "middle" }] });
  const placed = Array.from(win.placeMapLabels([
    mid("left", "Behavioral Health", 20, 100),   // would start 41 units left of the view
    mid("right", "Sac Employment", 390, 150),
    mid("top", "Cancer N", 200, 3),
    mid("fine", "ACC", 200, 200),
    mid("out", "Shriners Hospital", -10, 250),   // its place is outside the view: half a name helps nobody
    mid("gone", "Far Away", 900, 900),           // wholly outside: as before (it cannot be seen)
  ], 12, [], view));
  const by = new Map(placed.map((p) => [p.key, p]));
  for (const key of ["left", "right", "top", "fine"]) assert.ok(by.has(key) && whole(by.get(key)), `${key} is whole inside the view ${JSON.stringify(by.get(key))}`);
  assert.ok(by.get("left").x > 20 && by.get("right").x < 390 && by.get("top").y > 3, "moved inward, not shrunk");
  assert.deepStrictEqual([by.get("fine").x, by.get("fine").y], [200, 200], "a name with room stays on its place");
  assert.ok(!by.has("out"), "not drawn half in");
  assert.ok(by.has("gone"));
  // moved names still keep off each other
  const two = Array.from(win.placeMapLabels([mid("a", "Behavioral Health", 20, 100), mid("b", "Behavioral Annex", 30, 104)], 12, [], view));
  assert.deepStrictEqual(two.map((p) => p.key), ["a"]);
  // a name wider than the view cannot be moved inside it: it stays on its place
  const wide = Array.from(win.placeMapLabels([mid("w", "A Very Long Name Indeed For A Narrow View", 30, 100)], 12, [], { x0: 0, y0: 0, x1: 100, y1: 300 }));
  assert.strictEqual(wide[0].x, 30);
  // with no view given, nothing changes
  assert.strictEqual(Array.from(win.placeMapLabels([mid("left", "Behavioral Health", 20, 100)], 12))[0].x, 20);
});

test("a bus stop's name on the map drops the operator in brackets, unless two stops would then share a name", () => {
  const stops = Array.from(win.BUS_STOPS);
  assert.strictEqual(stops.length, 16);
  const labels = stops.map((s) => win.busMapLabelOf(s, stops));
  assert.strictEqual(new Set(labels).size, stops.length, "each stop's own");
  for (const [i, s] of stops.entries()) {
    assert.ok(s.name.startsWith(labels[i]) && labels[i].length >= 10, `${s.name} -> ${labels[i]}`);
    assert.ok(!/\)$/.test(labels[i]), `${labels[i]} keeps no bracket`);
  }
  assert.ok(labels.includes("Stockton + X St Medcenter, northbound") && labels.includes("Y St & 45th St"), labels.join(" | "));
  // two operators at one stop name: the bracket is what tells them apart, so it stays
  const twins = [{ id: "a", name: "Y St & 45th St (SacRT)" }, { id: "b", name: "Y St & 45th St (Causeway Connection)" }];
  assert.deepStrictEqual(twins.map((s) => win.busMapLabelOf(s, twins)), ["Y St & 45th St (SacRT)", "Y St & 45th St (Causeway Connection)"]);
  // nothing but a bracket, or no name: never an empty label from a name
  assert.strictEqual(win.busMapLabelOf({ id: "c", name: "(SacRT)" }, []), "(SacRT)");
  assert.strictEqual(win.busMapLabelOf({ id: "d", name: "Broadway (north side) + 50th St" }, []), "Broadway (north side) + 50th St");
});

test("a name marked whole is left out where it is wider than the view, and keeps off a taken box", () => {
  const mid = (key, text, x, y, whole) => ({ key, text, whole, spots: [{ x, y, anchor: "middle" }] });
  const narrow = { x0: 0, y0: 0, x1: 100, y1: 300 };
  const long = "Stockton + X St Medcenter, northbound";
  assert.deepStrictEqual(Array.from(win.placeMapLabels([mid("w", long, 30, 100, true)], 12, [], narrow)), []);
  assert.strictEqual(Array.from(win.placeMapLabels([mid("w", long, 30, 100, false)], 12, [], narrow)).length, 1, "a building's still stays");
  // with room it is drawn, moved inside the view like any other
  const roomy = Array.from(win.placeMapLabels([mid("w", long, 30, 100, true)], 12, [], { x0: 0, y0: 0, x1: 600, y1: 300 }));
  assert.ok(roomy.length === 1 && roomy[0].box.x0 >= 0, JSON.stringify(roomy));
  // a bus stop's name keeps off the marks it is given; another name is not moved by them
  const mark = { x0: 190, y0: 91, x1: 208, y1: 109 };
  const wide = { x0: 0, y0: 0, x1: 600, y1: 300 };
  assert.deepStrictEqual(Array.from(win.placeMapLabels([{ ...mid("n", "45th St & Y St", 200, 100, true), keepOff: [mark] }], 12, [], wide)), []);
  assert.strictEqual(Array.from(win.placeMapLabels([{ ...mid("n", "45th St & Y St", 200, 130, true), keepOff: [mark] }, mid("p", "Main Hospital Valet", 200, 100)], 12, [], wide)).length, 2);
});

test("bus stop marks that would lie on each other, or on a shuttle stop, are drawn apart; one with room stays on its stop", () => {
  const stops = Array.from(win.BUS_STOPS);
  const lie = (a, b, need) => Math.abs(a.x - b.x) < need - 1e-6 && Math.abs(a.y - b.y) < need - 1e-6;
  for (const side of [18, 26, 38, 62]) {   // a desktop's true size, a tablet, a phone, a phone at 400%
    const at = Array.from(win.spreadBusMarks(stops, side));
    assert.deepStrictEqual(at.map((s) => s.id), stops.map((s) => s.id));
    for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) assert.ok(!lie(at[i], at[j], side), `side ${side}: ${stops[i].name} on ${stops[j].name}`);
    for (const [i, s] of stops.entries()) {
      const crowded = stops.some((o) => o !== s && lie(o, s, side));
      const moved = Math.hypot(at[i].x - s.x, at[i].y - s.y);
      if (!crowded) assert.ok(moved < 1e-9 || side > 30, `side ${side}: ${s.name} has room and moved ${moved.toFixed(1)}`);
      assert.ok(moved <= side, `side ${side}: ${s.name} moved ${moved.toFixed(1)}`);
    }
  }
  // at true size only the pair at Broadway + 49th St touches; every other mark is on its stop
  const true18 = Array.from(win.spreadBusMarks(stops, 18));
  const movedNames = stops.filter((s, i) => Math.hypot(true18[i].x - s.x, true18[i].y - s.y) > 1e-9).map((s) => s.name).sort();
  assert.deepStrictEqual(movedNames, ["Broadway + 49th St, eastbound (SacRT)", "Broadway + 49th St, westbound (SacRT)"]);
  // a shuttle stop stays where it is: the bus mark moves off it
  const shuttle = Array.from(win.SHUTTLE_STOPS).map((s) => ({ x: s.x, y: s.y, half: 10.5 }));
  const clear = Array.from(win.spreadBusMarks(stops, 18, shuttle));
  for (const [i, m] of clear.entries()) for (const f of shuttle) assert.ok(!lie(f, m, 9 + 10.5), `${stops[i].name} on a shuttle stop`);
  // the data is not changed
  assert.deepStrictEqual(stops.map((s) => [s.x, s.y]), Array.from(win.BUS_STOPS).map((s) => [s.x, s.y]));
  // two stops on one spot are still parted
  const same = Array.from(win.spreadBusMarks([{ id: "a", x: 5, y: 5 }, { id: "b", x: 5, y: 5 }], 10));
  assert.ok(Math.abs(same[0].x - same[1].x) >= 10 - 1e-6, JSON.stringify(same));
});

test("a mark moves the shorter way off its neighbour", () => {
  // two stops facing each other 11.8 across and 14.5 along: parted along the street, by what they lack, half each
  const pair = Array.from(win.spreadBusMarks([{ id: "e", x: 0, y: 0 }, { id: "w", x: 11.8, y: 14.5 }], 18));
  assert.deepStrictEqual(pair.map((p) => [p.x, +p.y.toFixed(2)]), [[0, -1.75], [11.8, 16.25]]);
  // a stop on a shuttle stop's place moves just clear of it, not along the hair's breadth between them
  const [m] = Array.from(win.spreadBusMarks([{ id: "c", x: 103.3, y: 91.7 }], 18, [{ x: 102.3, y: 92.3, half: 10.5 }]));
  assert.ok(Math.hypot(m.x - 103.3, m.y - 91.7) <= 19.5, JSON.stringify(m));
});
