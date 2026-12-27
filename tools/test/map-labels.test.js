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
