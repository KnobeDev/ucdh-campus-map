// campus-edits.js: the published-edits document (closures and events), its strict reader, and
// how a map combines it with the closures its release ships. Shared by both maps, the site's
// server and the editor, so every rule here holds for all of them.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const E = require(path.join(ROOT, "campus-edits.js"));
const cover = require(path.join(ROOT, "tools", "lib", "construction-cover.js"));
const SITE = JSON.parse(fs.readFileSync(path.join(ROOT, "3d", "campus-data.site.json"), "utf8"));

const BOUNDS = { x0: -700, x1: 840, z0: -590, z1: 735 };
const square = (x, z, side) => [[x, z], [x + side, z], [x + side, z + side], [x, z + side]];
const closure = (over = {}) => ({
  id: "cz_abc12", name: "Lot 4 resurfacing", notes: "Use the east walk.", startDate: "2027-02-01", endDate: "2027-06-30",
  endYearOnly: false, affects: ["P4"], ring: square(0, 0, 20), ...over,
});
const event = (over = {}) => ({ id: "ev_abc12", title: "Health fair", note: "Free screenings.", starts: "2027-03-14T09:00", ends: "2027-03-14T15:00", place: "poi_fjxgk", ...over });
const doc = (closures = [], events = []) => ({ schema: 1, closures, events });
const errorsOf = (value, opts = { bounds: BOUNDS }) => {
  const r = E.parse(value, opts);
  assert.strictEqual(r.ok, false, "expected a refusal");
  return r.errors.join(" | ");
};

test("reader: a good document is read into a fresh copy", () => {
  const input = doc([closure()], [event()]);
  const before = JSON.stringify(input);
  const r = E.parse(input, { bounds: BOUNDS });
  assert.deepStrictEqual(r, { ok: true, doc: { schema: 1, closures: [closure()], events: [event()] } });
  assert.notStrictEqual(r.doc.closures[0].ring, input.closures[0].ring);
  assert.strictEqual(JSON.stringify(input), before, "the input is never modified");
  assert.deepStrictEqual(E.parse(E.empty(), { bounds: BOUNDS }), { ok: true, doc: E.empty() });
  // optional things left out
  const bare = { id: "cz_bare1", name: "Trench", ring: square(50, 50, 10) };
  assert.deepStrictEqual(E.parse(doc([bare])).doc.closures[0], { id: "cz_bare1", name: "Trench", notes: "", startDate: null, endDate: null, endYearOnly: false, affects: [], ring: square(50, 50, 10) });
});

test("reader: anything not a schema 1 document is refused whole", () => {
  for (const bad of [null, undefined, 7, "x", [], doc().closures]) assert.match(errorsOf(bad), /must be an object/);
  assert.match(errorsOf({ schema: 2, closures: [], events: [] }), /schema 1 only/);
  assert.match(errorsOf({ schema: "1", closures: [], events: [] }), /schema 1 only/);
  assert.match(errorsOf({ schema: 1, closures: {}, events: [] }), /must be lists/);
  assert.match(errorsOf({ schema: 1, closures: [] }), /must be lists/);
  assert.match(errorsOf({ ...doc(), html: "<b>" }), /unknown key "html"/);
});

test("reader: a closure with anything wrong is refused, and says what", () => {
  const bad = (over, pattern) => assert.match(errorsOf(doc([closure(over)])), pattern, JSON.stringify(over));
  bad({ id: "CZ_1" }, /not a closure id/);
  bad({ id: "cz_cp_2026" }, /not a closure id/); // a release's id cannot be taken by an added closure
  bad({ name: "" }, /name: is needed/);
  bad({ name: 5 }, /name: must be text/);
  bad({ name: " padded " }, /no space at the start or end/);
  bad({ name: "x".repeat(81) }, /at most 80 characters/);
  bad({ notes: "x".repeat(301) }, /at most 300 characters/);
  bad({ name: "a\u0000b" }, /control or hidden/);
  bad({ name: "a\nb" }, /control or hidden/);
  bad({ name: "evil\u202egnp.exe" }, /control or hidden/); // right-to-left override
  bad({ notes: "zero\u200bwidth" }, /control or hidden/);
  bad({ startDate: "2027-02-30" }, /startDate: not a date/);
  bad({ startDate: "02/01/2027" }, /startDate: not a date/);
  bad({ endDate: "2027-13-01" }, /endDate: not a date/);
  bad({ startDate: "2027-07-01" }, /ends before it starts/);
  bad({ endYearOnly: "yes" }, /endYearOnly: true or false/);
  bad({ endYearOnly: true }, /31 December/);
  bad({ affects: "P4" }, /building codes/);
  bad({ affects: ["P4", "P4"] }, /building codes/);
  bad({ affects: ["<script>"] }, /building codes/);
  bad({ affects: Array.from({ length: 13 }, (_, i) => `B${i}`) }, /building codes/);
  bad({ colour: "red" }, /unknown key "colour"/);
  bad({ removed: "true" }, /removed: true or false/);
  bad({ replaces: { id: "cz_cp_2026" } }, /shippedHash: not a hash/);
  bad({ replaces: { id: "x", shippedHash: "0".repeat(16) } }, /replaces.id: not a closure id/);
  bad({ replaces: { id: "cz_cp_2026", shippedHash: "0".repeat(16), extra: 1 } }, /unknown key "extra"/);
  assert.match(errorsOf(doc(["cz"])), /must be an object/);
  // a name may hold what looks like markup: it is text, and the maps show it as text
  assert.strictEqual(E.parse(doc([closure({ name: "<b>Lot 4</b> & more" })])).ok, true);
  assert.strictEqual(E.parse(doc([closure({ endDate: "2030-12-31", endYearOnly: true })])).ok, true);
});

test("reader: an outline must be a real, sane piece of ground inside the map", () => {
  const bad = (ring, pattern) => assert.match(errorsOf(doc([closure({ ring })])), pattern, String(JSON.stringify(ring)).slice(0, 80));
  bad(undefined, /at least 3 corners/);
  bad([[0, 0], [1, 1]], /at least 3 corners/);
  bad(Array.from({ length: 201 }, (_, i) => [i, i % 2]), /at most 200 corners/);
  bad([[0, 0], [10, 0], ["10", 10]], /a corner is \[x, z\]/);
  bad([[0, 0], [10, 0], [10, NaN]], /a corner is \[x, z\]/);
  bad([[0, 0], [10, 0], [10, Infinity]], /a corner is \[x, z\]/);
  bad([[0, 0], [10, 0], [10, 10, 3]], /a corner is \[x, z\]/);
  bad([[0, 0], [10, 0], [10.001, 10]], /2 decimal places/);
  bad([[0, 0], [10, 0], [10, 10], [10, 10]], /twice in a row/);
  bad([[0, 0], [10, 0], [10, 10], [0, 0]], /twice in a row/); // a closed ring repeats its first corner
  bad([[0, 0], [10, 10], [10, 0], [0, 10]], /crosses itself/); // a bow tie
  bad([[0, 0], [10, 0], [5, 0], [5, 10]], /crosses itself/); // a side folded back along the last
  bad([[0, 0], [20, 0], [20, 20], [10, 0], [0, 20]], /crosses itself/); // touches its own side
  bad(square(0, 0, 4.9), /smaller than 25/);
  bad(square(0, 0, 142), /larger than 20000/);
  bad(square(830, 0, 20), /outside the map/);
  bad(square(0, -600, 20), /outside the map/);
  // with no bounds given (a map re-reading what the server already checked) position is not judged
  assert.strictEqual(E.parse(doc([closure({ ring: square(5000, 0, 20) })])).ok, true);
  // a concave outline that does not cross itself is fine
  assert.strictEqual(E.parse(doc([closure({ ring: [[0, 0], [30, 0], [30, 30], [15, 10], [0, 30]] })]), { bounds: BOUNDS }).ok, true);
});

test("reader: the limits hold across the whole document", () => {
  const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));
  const id = (i) => `cz_n${String(i).padStart(3, "0")}`;
  assert.match(errorsOf(doc(many(41, (i) => closure({ id: id(i) })))), /at most 40 closures/);
  assert.match(errorsOf(doc([], many(61, (i) => event({ id: `ev_n${String(i).padStart(3, "0")}` })))), /at most 60 events/);
  assert.match(errorsOf(doc([closure(), closure()])), /an id is used twice/);
  assert.match(errorsOf(doc([], [event(), event()])), /an id is used twice/);
  // 40 closures of 1,600 square metres each: every one is fine, together they are too much ground
  assert.match(errorsOf(doc(many(40, (i) => closure({ id: id(i), ring: square(-600 + (i % 20) * 50, (i < 20 ? 0 : 100), 40) })))), /60000 square metres closed in all/);
  // 11 closures of 200 corners each
  const gear = (cx) => Array.from({ length: 200 }, (_, k) => {
    const a = (k / 200) * 2 * Math.PI;
    const r = k % 2 ? 9 : 10;
    return [Math.round((cx + r * Math.cos(a)) * 100) / 100, Math.round(r * Math.sin(a) * 100) / 100];
  });
  assert.strictEqual(E.parse(doc(many(10, (i) => closure({ id: id(i), ring: gear(-600 + i * 30) }))), { bounds: BOUNDS }).ok, true);
  assert.match(errorsOf(doc(many(11, (i) => closure({ id: id(i), ring: gear(-600 + i * 30) })))), /at most 2000 corners in all/);
  const hash = "0123456789abcdef";
  assert.match(errorsOf(doc([
    closure({ id: "cz_one11", replaces: { id: "cz_cp_2026", shippedHash: hash } }),
    { id: "cz_two22", replaces: { id: "cz_cp_2026", shippedHash: hash }, removed: true },
  ])), /changed twice/);
});

test("reader: switching off a shipped closure carries nothing but which one", () => {
  const off = { id: "cz_off11", replaces: { id: "cz_cp_2026", shippedHash: "0123456789abcdef" }, removed: true };
  assert.deepStrictEqual(E.parse(doc([off])).doc.closures, [off]);
  assert.match(errorsOf(doc([{ ...off, name: "x" }])), /unknown key "name"/);
  assert.match(errorsOf(doc([{ id: "cz_off11", removed: true }])), /only a closure of the release can be switched off/);
});

test("reader: an event with anything wrong is refused", () => {
  const bad = (over, pattern) => assert.match(errorsOf(doc([], [event(over)])), pattern, JSON.stringify(over));
  bad({ id: "cz_abc12" }, /not an event id/);
  bad({ title: "" }, /title: is needed/);
  bad({ title: "x".repeat(81) }, /at most 80/);
  bad({ note: "a\u0007b" }, /control or hidden/);
  bad({ starts: "2027-03-14" }, /starts: not a time/);
  bad({ starts: "2027-03-14T24:00" }, /starts: not a time/);
  bad({ ends: "2027-03-14T09:60" }, /ends: not a time/);
  bad({ ends: "2027-03-14T09:00" }, /must end after it starts/);
  bad({ ends: "2027-03-13T15:00" }, /must end after it starts/);
  bad({ place: "" }, /not a place/);
  bad({ place: "../x" }, /not a place/);
  bad({ place: undefined }, /not a place/);
  bad({ url: "https://example.org" }, /unknown key "url"/);
  assert.match(errorsOf(doc([], [null])), /must be an object/);
});

test("dates: a closure is in force from its first day to its last, on the campus's calendar", () => {
  const z = { startDate: "2027-02-01", endDate: "2027-06-30" };
  assert.strictEqual(E.closureState(z, "2027-01-31"), "upcoming");
  assert.strictEqual(E.closureState(z, "2027-02-01"), "active");
  assert.strictEqual(E.closureState(z, "2027-06-30"), "active");
  assert.strictEqual(E.closureState(z, "2027-07-01"), "ended");
  assert.strictEqual(E.closureState({ startDate: null, endDate: "2027-06-30" }, "2020-01-01"), "active", "no start: already started");
  assert.strictEqual(E.closureState({ startDate: "2027-02-01", endDate: null }, "2099-01-01"), "active", "no end: until removed");
  assert.strictEqual(E.closureState({}, "2027-01-01"), "active");
  assert.strictEqual(E.isInForce(z, "2027-01-31"), false);
  assert.strictEqual(E.isInForce(z, "2027-03-01"), true);
  // the campus's day, not UTC's and not the visitor's: 07:30 UTC on 1 Feb is still 31 Jan in Sacramento
  assert.strictEqual(E.campusToday(new Date("2027-02-01T07:30:00Z")), "2027-01-31");
  assert.strictEqual(E.campusToday(new Date("2027-02-01T08:00:00Z")), "2027-02-01");
  assert.strictEqual(E.campusNow(new Date("2027-07-01T06:59:00Z")), "2027-06-30T23:59", "daylight time: UTC-7");
  assert.strictEqual(E.campusNow(new Date("2027-03-14T17:05:00Z")), "2027-03-14T10:05");
  assert.strictEqual(E.campusNow(new Date("2027-01-01T08:00:00Z")), "2027-01-01T00:00", "midnight is 00, not 24");
});

test("dates: the campus day is the same one the 3D map and the 2D map already use", async () => {
  const { pathToFileURL } = require("url");
  const caution = await import(pathToFileURL(path.join(ROOT, "3d", "caution-core.js")).href);
  const mapMode = require(path.join(ROOT, "map-mode.js"));
  for (const iso of ["2027-02-01T07:30:00Z", "2027-02-01T08:00:00Z", "2027-07-01T06:59:00Z", "2027-07-01T07:00:00Z", "2026-12-31T23:59:00Z", "2027-11-07T09:30:00Z"]) {
    const now = new Date(iso);
    assert.strictEqual(E.campusToday(now), caution.campusToday(now), iso);
    assert.strictEqual(E.campusToday(now), mapMode.campusToday(now), iso);
  }
});

test("dates: an event is on from its start to its end minute", () => {
  const e = event();
  assert.strictEqual(E.eventState(e, "2027-03-14T08:59"), "upcoming");
  assert.strictEqual(E.eventState(e, "2027-03-14T09:00"), "on");
  assert.strictEqual(E.eventState(e, "2027-03-14T14:59"), "on");
  assert.strictEqual(E.eventState(e, "2027-03-14T15:00"), "ended");
});

test("wording: dates are written out, and a future closure says when it starts", () => {
  assert.strictEqual(E.longDate("2027-02-01"), "1 February 2027");
  assert.strictEqual(E.longDate("2027-02-30"), null);
  assert.strictEqual(E.longMinute("2027-03-14T09:00"), "14 March 2027, 9:00 am");
  assert.strictEqual(E.longMinute("2027-03-14T00:05"), "14 March 2027, 12:05 am");
  assert.strictEqual(E.longMinute("2027-03-14T12:00"), "14 March 2027, 12:00 pm");
  assert.strictEqual(E.longMinute("2027-03-14T23:30"), "14 March 2027, 11:30 pm");
  const z = { startDate: "2027-02-01", endDate: "2027-06-30" };
  assert.strictEqual(E.datesText(z, "2027-01-15"), "Starts on 1 February 2027, until 30 June 2027");
  assert.strictEqual(E.datesText({ startDate: "2027-02-01", endDate: null }, "2027-01-15"), "Starts on 1 February 2027");
  assert.strictEqual(E.datesText(z, "2027-02-01"), "until 30 June 2027");
  assert.strictEqual(E.datesText({ endDate: "2030-12-31", endYearOnly: true }, "2027-01-01"), "until 2030");
  assert.strictEqual(E.datesText({ endDate: null }, "2027-01-01"), "until further notice");
  assert.strictEqual(E.eventTimesText(event()), "14 March 2027, 9:00 am to 3:00 pm");
  assert.strictEqual(E.eventTimesText(event({ ends: "2027-03-15T10:00" })), "14 March 2027, 9:00 am to 15 March 2027, 10:00 am");
});

test("combine: with nothing published, a map shows exactly what its release ships", () => {
  for (const none of [null, undefined, E.empty()]) {
    const out = E.combine(SITE.construction, none);
    assert.deepStrictEqual(out.closures, SITE.construction.map((z) => ({ ...z, source: "release" })));
    assert.deepStrictEqual(out.events, []);
    assert.deepStrictEqual(out.skipped, []);
  }
  assert.deepStrictEqual(E.combine(undefined, null), { closures: [], events: [], skipped: [] });
});

test("combine: an added closure joins the release's, in the release's shape", () => {
  const before = JSON.stringify(SITE.construction);
  const parsed = E.parse(doc([closure()], [event()]), { bounds: BOUNDS }).doc;
  const out = E.combine(SITE.construction, parsed);
  assert.deepStrictEqual(out.closures.map((z) => [z.id, z.source]), [...SITE.construction.map((z) => [z.id, "release"]), ["cz_abc12", "edit"]]);
  assert.deepStrictEqual(out.closures.at(-1), {
    id: "cz_abc12", name: "Lot 4 resurfacing", notes: "Use the east walk.", startDate: "2027-02-01", endDate: "2027-06-30",
    affects: ["P4"], ring: square(0, 0, 20), coversHeight: 0, ringSource: "edit", source: "edit",
  });
  assert.notStrictEqual(out.closures.at(-1).ring, parsed.closures[0].ring);
  assert.deepStrictEqual(out.events, [event()]);
  assert.strictEqual(JSON.stringify(SITE.construction), before, "the release's data is never modified");
});

test("combine: a shipped closure can be changed or switched off, but only the one the edit was made against", () => {
  const plant = SITE.construction.find((z) => z.id === "cz_cp_2026");
  const hash = E.shippedHash(plant);
  assert.match(hash, /^[0-9a-f]{16}$/);
  const changed = closure({ id: "cz_new11", name: "Plant yard", replaces: { id: plant.id, shippedHash: hash } });
  let out = E.combine(SITE.construction, E.parse(doc([changed])).doc);
  assert.strictEqual(out.closures.length, SITE.construction.length);
  const got = out.closures.find((z) => z.id === plant.id);
  assert.deepStrictEqual([got.name, got.source, got.ring], ["Plant yard", "edit", square(0, 0, 20)], "it keeps the release's id");
  assert.strictEqual(out.closures.indexOf(got), SITE.construction.indexOf(plant), "and its place in the list");
  assert.deepStrictEqual(out.skipped, []);

  out = E.combine(SITE.construction, E.parse(doc([{ id: "cz_off11", replaces: { id: plant.id, shippedHash: hash }, removed: true }])).doc);
  assert.deepStrictEqual(out.closures.map((z) => z.id), SITE.construction.filter((z) => z !== plant).map((z) => z.id));

  // a later release ships the closure differently: the edit stands aside and says so
  const later = SITE.construction.map((z) => (z === plant ? { ...z, endDate: "2031-12-31" } : z));
  out = E.combine(later, E.parse(doc([changed])).doc);
  assert.strictEqual(out.closures.find((z) => z.id === plant.id).endDate, "2031-12-31");
  assert.deepStrictEqual(out.skipped, [{ id: "cz_new11", reason: "changed" }]);
  // ... or no longer ships it at all
  out = E.combine(SITE.construction.filter((z) => z !== plant), E.parse(doc([changed])).doc);
  assert.deepStrictEqual(out.skipped, [{ id: "cz_new11", reason: "gone" }]);
  assert.strictEqual(out.closures.some((z) => z.name === "Plant yard"), false);
});

test("combine: every part of a shipped closure that visitors or routes use is in its fingerprint", () => {
  const z = SITE.construction[0];
  const base = E.shippedHash(z);
  assert.strictEqual(E.shippedHash({ ...z }), base);
  assert.strictEqual(E.shippedHash({ ...z, coversHeight: 99, ringSource: "x", source: "release" }), base, "what is worked out from it is not");
  for (const change of [{ name: "Other" }, { notes: "Other" }, { startDate: "2026-02-01" }, { endDate: "2031-01-01" }, { endYearOnly: !z.endYearOnly }, { affects: ["ZZ"] },
    { ring: z.ring.slice(1) }, { ring: [[z.ring[0][0] + 0.01, z.ring[0][1]], ...z.ring.slice(1)] }]) {
    assert.notStrictEqual(E.shippedHash({ ...z, ...change }), base, JSON.stringify(change).slice(0, 60));
  }
});

test("under construction: worked out in the browser, it matches what the generator baked for the day it ran", () => {
  const day = SITE.meta.generated.slice(0, 10);
  const out = E.markUnderConstruction(SITE.buildings, E.combine(SITE.construction, null).closures, day);
  const marks = (buildings) => buildings.flatMap((b) => b.footprints.map((f) => [b.code, f.osmId, f.underConstruction || null]));
  assert.deepStrictEqual(marks(out.buildings), marks(SITE.buildings));
  assert.ok(marks(out.buildings).some((m) => m[2]), "the California Tower site is one");
  assert.deepStrictEqual(out.closures.map((z) => [z.id, z.coversHeight]), SITE.construction.map((z) => [z.id, z.coversHeight]));
  // and it is the generator's own rule, for any day
  const ref = cover.markUnderConstruction(SITE.buildings.map((b) => ({ ...b, footprints: b.footprints.map(({ underConstruction, ...f }) => f) })), SITE.construction, "2028-06-01");
  assert.deepStrictEqual(marks(E.markUnderConstruction(SITE.buildings, SITE.construction, "2028-06-01").buildings), marks(ref.buildings));
  assert.strictEqual(E.INSIDE_FRACTION, cover.INSIDE_FRACTION);
});

test("under construction: a building is a site only while its closure is in force", () => {
  const tower = SITE.construction.find((z) => z.id === "cz_epu3j"); // 2026-05-09 to 2030-02-02
  const count = (day) => E.markUnderConstruction(SITE.buildings, SITE.construction, day).buildings.flatMap((b) => b.footprints).filter((f) => f.underConstruction).length;
  assert.ok(count("2027-01-01") >= 1);
  assert.strictEqual(count("2026-05-08"), 0, "the day before it starts: a baked mark is cleared, not kept");
  assert.strictEqual(count("2030-02-03"), 0, "the day after it ends");
  assert.strictEqual(E.markUnderConstruction(SITE.buildings, SITE.construction, "2030-02-03").closures.find((z) => z.id === tower.id).coversHeight, 0);
  // an edit-made closure over a building makes it a site too, and its sign clears the roof
  const s = SITE.buildings.find((b) => b.code === "S").footprints[0];
  const xs = s.ring.map((p) => p[0]);
  const zs = s.ring.map((p) => p[1]);
  const box = [[Math.min(...xs) - 5, Math.min(...zs) - 5], [Math.max(...xs) + 5, Math.min(...zs) - 5], [Math.max(...xs) + 5, Math.max(...zs) + 5], [Math.min(...xs) - 5, Math.max(...zs) + 5]].map((p) => p.map((v) => Math.round(v * 100) / 100));
  const combined = E.combine(SITE.construction, E.parse(doc([closure({ ring: box, startDate: "2027-02-01", endDate: "2027-06-30", affects: ["S"] })]), { bounds: BOUNDS }).doc);
  const during = E.markUnderConstruction(SITE.buildings, combined.closures, "2027-03-01");
  assert.deepStrictEqual(during.buildings.find((b) => b.code === "S").footprints[0].underConstruction, { zoneId: "cz_abc12", endDate: "2027-06-30" });
  assert.strictEqual(during.closures.find((z) => z.id === "cz_abc12").coversHeight, s.height);
  const beforeIt = E.markUnderConstruction(SITE.buildings, combined.closures, "2027-01-31");
  assert.strictEqual(beforeIt.buildings.find((b) => b.code === "S").footprints[0].underConstruction, undefined, "not before its first day");
  assert.strictEqual(SITE.buildings.find((b) => b.code === "S").footprints[0].underConstruction, undefined, "the release's data is never modified");
});

test("the shared file depends on nothing of this map and touches nothing outside itself", () => {
  const src = fs.readFileSync(path.join(ROOT, "campus-edits.js"), "utf8");
  for (const word of ["document.", "localStorage", "sessionStorage", "fetch(", "XMLHttpRequest", "require(", "import ", "innerHTML", "eval(", "new Function"]) {
    assert.ok(!src.includes(word), `campus-edits.js must not use ${word}`);
  }
  assert.ok(Object.isFrozen(E) && Object.isFrozen(E.LIMITS));
});

test("an outline's length is limited too: a fence is drawn along every metre of it", () => {
  // a comb: long thin teeth, small in area, kilometres round
  const comb = [];
  for (let i = 0; i < 25; i++) comb.push([i * 2, 0], [i * 2, 700], [i * 2 + 1, 700], [i * 2 + 1, 0]);
  comb.push([49, -5], [0, -5]);
  assert.ok(E.area(comb) < E.LIMITS.maxArea && !E.selfCrossing(comb), "inside every other limit");
  assert.match(errorsOf(doc([closure({ ring: comb })])), /more than 1500 metres round/);
  // a trench is fine: narrow is not long
  assert.strictEqual(E.parse(doc([closure({ ring: [[1, -13], [2, -13], [2, 13], [1, 13]] })])).ok, true);
  assert.strictEqual(E.perimeter([[0, 0], [3, 0], [3, 4]]), 12);
  // in all: seven closures of 1,200 m each are over the 8,000 m together
  const strip = (i) => [[0, i * 100], [590, i * 100], [590, i * 100 + 10], [0, i * 100 + 10]];
  const seven = Array.from({ length: 7 }, (_, i) => closure({ id: `cz_strip${i}`, ring: strip(i) }));
  assert.match(errorsOf(doc(seven)), /at most 8000 metres of outline in all/);
  assert.strictEqual(E.parse(doc(seven.slice(0, 6))).ok, true);
});

test("text: no character that hides, reorders or draws as nothing, and a needed text has a letter or digit", () => {
  for (const ch of ["\u061c", "\u00ad", "\u{e0041}", "\u200d", "\u202e", "\u2066", "\ufeff", "\u0007", "\u2028", "\ue000", "\ufdd0", "\uffff", "\u3164", "\u115f", "\u2800"]) {
    assert.match(errorsOf(doc([closure({ name: `Lot${ch}4` })])), /no control or hidden characters/, `U+${ch.codePointAt(0).toString(16)}`);
    assert.match(errorsOf(doc([], [event({ title: `Fair${ch}` })])), /no control or hidden characters/, `U+${ch.codePointAt(0).toString(16)} in a title`);
  }
  for (const name of ["\u3164", "...", "—", "\u00a0\u00a0"]) assert.strictEqual(E.parse(doc([closure({ name })])).ok, false, JSON.stringify(name));
  for (const name of ["Lot 4", "Édifice Nº 2", "駐車場", "P3", "<b>Lot 4</b> & more"]) assert.strictEqual(E.parse(doc([closure({ name })])).ok, true, name);
  // A code point no Unicode version has given a character yet (as a new emoji is to an older browser):
  // every engine must answer the same, or that browser refuses the whole document.
  assert.ok(/\p{Cn}/u.test("\u{8fffd}"));
  assert.strictEqual(E.parse(doc([closure({ name: "Lot 4 \u{8fffd}" })])).ok, true);
});
