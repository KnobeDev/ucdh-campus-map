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
