// campus-edits-loader.js: asking the site for the published edits, and noticing a change.
// The map must open whatever this request does: every failure is an answer, never an error.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const E = require(path.join(ROOT, "campus-edits.js"));
const L = require(path.join(ROOT, "campus-edits-loader.js"));

const HASH = "a".repeat(64);
const DOC = { schema: 1, closures: [{ id: "cz_abc12", name: "Lot 4", ring: [[0, 0], [20, 0], [20, 20], [0, 20]] }], events: [] };
const answer = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
const load = (fetchImpl, more = {}) => L.load({ url: "/health-campus/api/edits", edits: E, fetchImpl, timeoutMs: 80, ...more });

test("load: with no address in the settings, nothing is asked", async () => {
  let asked = 0;
  for (const url of [null, undefined, ""]) {
    assert.deepStrictEqual(await L.load({ url, edits: E, fetchImpl: () => { asked++; } }), { status: "off", doc: null, version: null, hash: null });
  }
  assert.strictEqual(asked, 0);
});

test("load: a good answer is read by the strict reader and returned", async () => {
  let seen;
  const r = await load(async (url, init) => { seen = { url, init }; return answer(200, { map: "health", version: 3, hash: HASH, doc: DOC }); });
  assert.strictEqual(r.status, "ok");
  assert.strictEqual(r.version, 3);
  assert.strictEqual(r.hash, HASH);
  assert.strictEqual(r.doc.closures[0].name, "Lot 4");
  assert.strictEqual(seen.url, "/health-campus/api/edits");
  assert.strictEqual(seen.init.cache, "no-store", "always the live version");
  assert.strictEqual(seen.init.credentials, "same-origin");
  const zero = await load(async () => answer(200, { map: "health", version: 0, hash: HASH, doc: E.empty() }));
  assert.deepStrictEqual([zero.status, zero.version, zero.doc], ["ok", 0, E.empty()]);
});

test("load: not found means edits are off for this map, and that is not a failure", async () => {
  assert.deepStrictEqual(await load(async () => answer(404, "Not found")), { status: "none", doc: null, version: null, hash: null });
});

test("load: every broken answer is 'failed' with a reason, never an exception", async () => {
  const cases = [
    [async () => answer(503, "down"), /HTTP 503/],
    [async () => answer(500, "x"), /HTTP 500/],
    [async () => answer(401, "sign in"), /HTTP 401/],
    [async () => answer(200, "<!doctype html><title>Sign in</title>"), /not JSON/],
    [async () => answer(200, "[1,2]"), /not an object/],
    [async () => answer(200, "null"), /not an object/],
    [async () => answer(200, { hash: HASH, doc: DOC }), /no version/],
    [async () => answer(200, { version: -1, hash: HASH, doc: DOC }), /no version/],
    [async () => answer(200, { version: 1.5, hash: HASH, doc: DOC }), /no version/],
    [async () => answer(200, { version: 1, hash: "abc", doc: DOC }), /no hash/],
    [async () => answer(200, { version: 1, hash: HASH }), /refused/],
    [async () => answer(200, { version: 1, hash: HASH, doc: { ...DOC, schema: 2 } }), /refused: schema/],
    [async () => answer(200, { version: 1, hash: HASH, doc: { ...DOC, closures: [{ ...DOC.closures[0], name: "a\u0000" }] } }), /refused/],
    [async () => answer(200, "x".repeat(600 * 1024)), /too large/],
    [async () => { throw new TypeError("Failed to fetch"); }, /Failed to fetch/],
    [() => { throw new Error("sync throw"); }, /sync throw/],
    [async () => ({ status: 200, ok: true, text: async () => { throw new Error("body cut off"); } }), /body cut off/],
  ];
  for (const [fetchImpl, reason] of cases) {
    const r = await load(fetchImpl);
    assert.deepStrictEqual([r.status, r.doc, r.version], ["failed", null, null]);
    assert.match(r.reason, reason);
  }
});

test("load: a corner outside the map's drawing area is refused when the map says what that area is", async () => {
  const far = { ...DOC, closures: [{ ...DOC.closures[0], ring: [[5000, 0], [5020, 0], [5020, 20], [5000, 20]] }] };
  const fetchImpl = async () => answer(200, { version: 1, hash: HASH, doc: far });
  assert.strictEqual((await load(fetchImpl)).status, "ok");
  const bounds = L.boundsOf({ x0: -696.6, z0: -589, metresPerUnit: 1.6669 }, 919, 792);
  assert.deepStrictEqual(Object.keys(bounds).sort(), ["x0", "x1", "z0", "z1"]);
  assert.ok(Math.abs(bounds.x1 - 835.28) < 0.01 && Math.abs(bounds.z1 - 731.18) < 0.01);
  const r = await load(fetchImpl, { bounds });
  assert.strictEqual(r.status, "failed");
  assert.match(r.reason, /outside the map/);
  assert.strictEqual(L.boundsOf(null, 919, 792), null);
});

test("load: a request that never answers is given up on, and the map goes on", async () => {
  let aborted = false;
  const started = Date.now();
  const r = await load((url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); });
  }));
  assert.strictEqual(r.status, "failed");
  assert.match(r.reason, /no answer in 80 ms|aborted/);
  assert.ok(Date.now() - started < 1000, "it did not wait for ever");
  assert.strictEqual(aborted, true, "the request is cancelled, not left running");
  // a body that never finishes is given up on too
  const slowBody = await load(async () => ({ status: 200, ok: true, text: () => new Promise(() => {}) }));
  assert.strictEqual(slowBody.status, "failed");
  assert.strictEqual(L.LOAD_WITHIN_MS, 4000);
});

test("signature: changes with the published version and with which closures are in force", () => {
  const ok = { status: "ok", version: 3, hash: HASH, doc: DOC };
  const closures = [{ id: "cz_b", startDate: "2027-02-01", endDate: "2027-06-30" }, { id: "cz_a", endDate: "2030-12-31" }];
  const s = (r, day) => L.signature(r, closures, E, day);
  assert.strictEqual(s(ok, "2027-01-31"), `v3:${HASH}|cz_a`);
  assert.strictEqual(s(ok, "2027-02-01"), `v3:${HASH}|cz_a,cz_b`, "a closure started");
  assert.notStrictEqual(s(ok, "2027-06-30"), s(ok, "2027-07-01"), "a closure ended");
  assert.strictEqual(s(ok, "2027-03-01"), s(ok, "2027-03-02"), "an ordinary new day changes nothing");
  assert.notStrictEqual(s(ok, "2027-03-01"), s({ ...ok, version: 4 }, "2027-03-01"));
  assert.notStrictEqual(s(ok, "2027-03-01"), s({ ...ok, hash: "b".repeat(64) }, "2027-03-01"));
  // what is shown, not how the request went: a failed load, edits switched off and an empty
  // published document all show the release's own closures, and none of them is "a change"
  for (const r of [{ status: "none" }, { status: "failed" }, { status: "off" }, { status: "ok", version: 0, hash: HASH, doc: E.empty() }, { status: "ok", version: 9, hash: "b".repeat(64), doc: E.empty() }]) {
    assert.strictEqual(s(r, "2027-03-01"), "release|cz_a,cz_b", JSON.stringify(r).slice(0, 40));
  }
  assert.strictEqual(L.signature({ status: "off" }, [], E, "2027-03-01"), "release|");
  assert.notStrictEqual(s({ status: "ok", version: 2, hash: HASH, doc: { schema: 1, closures: [], events: [{ id: "ev_abc12" }] } }, "2027-03-01"), "release|cz_a,cz_b", "a version with only an event is a change");
});

test("load: a body far too large is given up on while it arrives, never held whole", async () => {
  let sent = 0;
  let cancelled = false;
  const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
  const endless = { status: 200, ok: true, body: { getReader: () => ({ read: async () => { sent++; return { done: false, value: chunk }; }, cancel: async () => { cancelled = true; } }) }, text: async () => { throw new Error("read whole"); } };
  const r = await load(async () => endless, { timeoutMs: 2000 });
  assert.deepStrictEqual([r.status, r.reason], ["failed", "too large"]);
  assert.ok(sent <= 9 && cancelled, `stopped after ${sent} pieces of 64 KiB`);
  // a real answer read in pieces, a character split across two of them
  const bytes = new TextEncoder().encode(JSON.stringify({ map: "health", version: 1, hash: HASH, doc: { ...DOC, closures: [{ ...DOC.closures[0], name: "Édifice" }] } }));
  const cut = bytes.indexOf(0xc3) + 1;
  const pieces = [bytes.slice(0, cut), bytes.slice(cut)];
  const good = await load(async () => ({ status: 200, ok: true, body: { getReader: () => ({ read: async () => (pieces.length ? { done: false, value: pieces.shift() } : { done: true }), cancel: async () => {} }) } }));
  assert.deepStrictEqual([good.status, good.doc.closures[0].name], ["ok", "Édifice"]);
  // where a body cannot be read in pieces, the length it declares is enough to refuse it
  const declared = await load(async () => ({ status: 200, ok: true, headers: { get: () => String(10 * 1024 * 1024) }, text: async () => { throw new Error("read whole"); } }));
  assert.strictEqual(declared.reason, "too large");
});

function fakeDocument() {
  const listeners = new Set();
  return {
    visibilityState: "visible",
    addEventListener: (type, fn) => { if (type === "visibilitychange") listeners.add(fn); },
    removeEventListener: (type, fn) => listeners.delete(fn),
    show() { this.visibilityState = "visible"; listeners.forEach((fn) => fn()); },
    hide() { this.visibilityState = "hidden"; listeners.forEach((fn) => fn()); },
    get listening() { return listeners.size; },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test("watch: an open map is told once that something newer exists, and nothing is done for it", async () => {
  const doc = fakeDocument();
  let now = "v1";
  let checks = 0;
  let told = 0;
  const w = L.watch({ doc, showing: "v1", everyMs: 60000, check: async () => { checks++; return now; }, onChange: () => { told++; } });
  assert.strictEqual(checks, 0, "nothing is asked while the map has only just loaded");
  doc.hide(); await tick();
  assert.strictEqual(checks, 0, "a hidden tab asks nothing");
  doc.show(); await tick();
  assert.deepStrictEqual([checks, told], [1, 0], "back in view: one check, nothing new");
  now = "v2";
  doc.show(); await tick();
  assert.deepStrictEqual([checks, told], [2, 1]);
  doc.show(); await tick();
  assert.deepStrictEqual([checks, told, doc.listening], [2, 1, 0], "told once; watching has stopped");
  assert.strictEqual(await w.checkNow(), false);
});

test("watch: a check that fails or cannot tell says nothing, and watching goes on", async () => {
  const doc = fakeDocument();
  const answers = [null, () => { throw new Error("offline"); }, "v1", "v2"];
  let told = 0;
  const w = L.watch({ doc, showing: "v1", everyMs: 60000, onChange: () => { told++; }, check: async () => { const a = answers.shift(); return typeof a === "function" ? a() : a; } });
  assert.strictEqual(await w.checkNow(), false);
  assert.strictEqual(await w.checkNow(), false);
  assert.strictEqual(await w.checkNow(), false);
  assert.strictEqual(told, 0);
  assert.strictEqual(await w.checkNow(), true);
  assert.strictEqual(told, 1);
  w.stop();
});

test("watch: it checks on a timer while in view, never two at once, and stop() ends it", async () => {
  const doc = fakeDocument();
  let checks = 0;
  let release;
  const w = L.watch({ doc, showing: "v1", everyMs: 15, onChange: () => {}, check: () => { checks++; return new Promise((r) => { release = () => r("v1"); }); } });
  await new Promise((r) => setTimeout(r, 70));
  assert.strictEqual(checks, 1, "the first check has not answered: no second one is started");
  release(); await tick();
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(checks >= 2, "after it answers, the timer checks again");
  release(); w.stop();
  const after = checks;
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(checks, after, "stopped");
  assert.strictEqual(L.CHECK_EVERY_MS, 5 * 60 * 1000);
});

test("the words every map uses", () => {
  assert.deepStrictEqual(L.WORDS, {
    failed: "The latest closures could not be loaded. Directions may cross a closed area.",
    changed: "The map has changed. Reload to see the changes.",
    route: "Your route may now cross a closed area.",
    reload: "Reload map",
  });
  assert.ok(Object.isFrozen(L.WORDS));
});
