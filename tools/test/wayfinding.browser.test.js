// Guided routes and the guiding sound, in a real browser.
//
//   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright [AXE_MODULE=/path/to/node_modules/axe-core] \
//   node --test --test-concurrency=1 tools/test/wayfinding.browser.test.js
//
// Skipped without PLAYWRIGHT_MODULE; the axe scan is skipped without AXE_MODULE, and finds only
// a minority of failures: it does not stand in for a person with a screen reader. The local build, for its debugging handle (the site build
// has none); the code under test is the same in both. Chromium draws in software here and a
// frame can take a second, so keys are held for rendered frames, never for a time. What a
// person hears is not checked here: only that a sound was asked for, when, and from where.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { serve } = require("./browser-harness.js");

const PLAYWRIGHT = process.env.PLAYWRIGHT_MODULE;
const AXE = process.env.AXE_MODULE;
const WCAG21 = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const PAUSED = "Guiding sound paused while you walk backwards.";
const BACK = "Guiding sound back on.";
const AHEAD = 3.048;

test("guided routes and the guiding sound", { skip: !PLAYWRIGHT && "set PLAYWRIGHT_MODULE to run the browser checks" }, async (t) => {
  const { chromium } = require(PLAYWRIGHT);
  const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  t.after(() => browser.close());
  const { server, base } = await serve({ site: false });
  t.after(() => server.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message)));
  await page.goto(`${base}/3d/index.html`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#lobby[open]", { timeout: 30000 });
  await page.locator("#lobby-guest").click();
  await page.waitForFunction(() => document.getElementById("loading").hidden && !document.getElementById("hud").hidden, null, { timeout: 90000 });
  // Every line the live region is given, in order; and the map's own clock: the page moves the
  // walker and counts the guide's seconds in frame times of at most 0.1 s, so this does too.
  await page.evaluate(() => {
    window.__said = [];
    const el = document.getElementById("status");
    new MutationObserver(() => { if (el.textContent) window.__said.push(el.textContent); }).observe(el, { childList: true, characterData: true, subtree: true });
    window.__mapSeconds = 0;
    let last = performance.now();
    const tick = () => { const now = performance.now(); window.__mapSeconds += Math.min((now - last) / 1000, 0.1); last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  /** Let `seconds` of the map's own time pass. */
  const mapTime = (seconds) => page.evaluate((s) => new Promise((done) => {
    const until = window.__mapSeconds + s;
    const tick = () => (window.__mapSeconds >= until ? done() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  }), seconds);

  /** Wait for n more rendered frames. */
  const frames = (n) => page.evaluate((count) => new Promise((done) => {
    const info = window.__ucd3d.world.renderer.info.render;
    const until = info.frame + count;
    const tick = () => (info.frame >= until ? done() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  }), n);
  /** Frames until `fn` (run in the page) is true; false if it never is within `most` frames. */
  async function framesUntil(fn, arg, most = 400) {
    for (let i = 0; i < most; i++) {
      if (await page.evaluate(fn, arg)) return true;
      await frames(1);
    }
    return false;
  }
  const guide = () => page.evaluate(async () => {
    const { guideSound, wayfinder, player, hospital } = window.__ucd3d;
    const poly = await import("./polyline-core.js?v=1");
    const pts = wayfinder.routePoints();
    const p = player.object.position;
    const at = guideSound.lastAt;
    const here = pts ? poly.nearestOnLine(pts, p.x, p.z) : null;
    const there = pts && at ? poly.nearestOnLine(pts, at.x, at.z) : null;
    return {
      played: guideSound.played, enabled: guideSound.enabled, backwards: guideSound.backwards, at,
      active: wayfinder.active, points: pts ? pts.length : 0, length: pts ? poly.lineLength(pts) : 0,
      x: p.x, z: p.z, floor: player.state.floor,
      aheadBy: here && there ? there.along - here.along : null, // metres along the route from the walker to the sound
      offLine: there ? there.dist : null,
      walkable: at && player.state.floor !== null ? hospital.walkable(player.state.floor, at.x, at.z) : null,
    };
  });
  const said = () => page.evaluate(() => window.__said.slice());
  const guideTo = (value) => page.evaluate((v) => {
    const sel = document.getElementById("wf-dest");
    if (![...sel.options].some((o) => o.value === v)) throw new Error(`no destination ${v}`);
    sel.value = v;
    document.getElementById("wf-go").click();
  }, value);

  await t.test("the switch: a real button, its words are its name, the keyboard reaches and works it, nothing fires on press-down", async () => {
    const b = page.locator("#guide-btn");
    assert.strictEqual(await b.evaluate((el) => el.tagName), "BUTTON");
    assert.ok(await b.isVisible());
    assert.strictEqual((await b.locator(".btn-txt").textContent()).trim(), "Guiding sound on");
    assert.strictEqual(await b.getAttribute("aria-pressed"), "true");
    assert.strictEqual(await b.getAttribute("aria-label"), null, "named by its visible words (SC 2.5.3)");
    assert.strictEqual(await b.locator(".btn-ico").getAttribute("aria-hidden"), "true");
    // Tab from Guide me lands on it (Stop guiding is hidden with no route) and shows a focus ring.
    await page.locator("#wf-go").focus();
    await page.keyboard.press("Tab");
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), "guide-btn");
    const ring = await b.evaluate((el) => { const c = getComputedStyle(el); return { style: c.outlineStyle, width: parseFloat(c.outlineWidth) }; });
    assert.ok(ring.style !== "none" && ring.width >= 2, `a visible focus ring: ${JSON.stringify(ring)}`);
    // pressing down does nothing (SC 2.5.2): the action is on the click
    await b.dispatchEvent("pointerdown");
    await b.dispatchEvent("mousedown");
    assert.strictEqual(await b.getAttribute("aria-pressed"), "true");
    await page.keyboard.press("Space");
    assert.strictEqual(await b.getAttribute("aria-pressed"), "false");
    assert.strictEqual((await b.locator(".btn-txt").textContent()).trim(), "Guiding sound off");
    assert.strictEqual(await page.locator("#status").textContent(), "Guiding sound off.");
    await page.keyboard.press("Enter");
    assert.strictEqual(await b.getAttribute("aria-pressed"), "true");
    assert.strictEqual((await b.locator(".btn-txt").textContent()).trim(), "Guiding sound on");
    assert.strictEqual(await page.locator("#status").textContent(), "Guiding sound on.");
    assert.strictEqual((await guide()).played, 0, "no route yet: no sound");
  });

  await t.test("outdoors: with a route, a sound about once a second from 10 feet ahead along it", async () => {
    await mapTime(1.5);
    assert.strictEqual((await guide()).played, 0, "still none without a route");
    // Start at the Administrative Support Building's nearest walkway, go to the Ellison centre.
    await page.evaluate(() => { document.getElementById("wf-start").value = "b:B"; });
    await guideTo("b:K2");
    assert.ok(await framesUntil(() => window.__ucd3d.guideSound.played >= 1), "a sound played");
    const g = await guide();
    assert.ok(g.active && g.points >= 2 && g.length > 100, `a route is drawn: ${g.points} points, ${g.length} m`);
    assert.ok(g.offLine < 0.01, `the sound is on the route (${g.offLine} m off it)`);
    assert.ok(Math.abs(g.aheadBy - AHEAD) < 0.05, `10 feet ahead of the walker along the route: ${g.aheadBy} m`);
    // Set down at the chosen start, the walker faces along the route with a level look.
    const facing = await page.evaluate(async () => {
      const { player, wayfinder, world } = window.__ucd3d;
      const { headingAlong } = await import("./guide-core.js?v=1");
      const p = player.object.position;
      const want = headingAlong(wayfinder.routePoints(), p.x, p.z);
      return { off: Math.abs(Math.atan2(Math.sin(player.object.rotation.y - want), Math.cos(player.object.rotation.y - want))), pitch: world.camera.parent.rotation.x };
    });
    assert.ok(facing.off < 0.05, `the walker faces along the route: ${facing.off} rad off it`);
    assert.strictEqual(facing.pitch, 0, "looking level");
    const first = g.played;
    await mapTime(3.5);
    const later = (await guide()).played;
    assert.ok(later >= first + 3 && later <= first + 4, `about one a second: ${later - first} more in 3.5 s of the map's time`);
  });

  await t.test("walking backwards holds the sound and says so once; stopping brings it back and says so once", async () => {
    // Face along the route, so S walks back along the walkway the walker stands on.
    await page.evaluate(() => {
      const { wayfinder, player } = window.__ucd3d;
      const [a, b] = wayfinder.routePoints();
      player.object.rotation.y = Math.atan2(-(b[0] - a[0]), -(b[1] - a[1]));
    });
    await frames(2);
    const mark = (await said()).length;
    const before = await guide();
    await page.locator("#scene").focus();
    await page.keyboard.down("s");
    const held = await framesUntil(() => window.__ucd3d.guideSound.backwards);
    const moved = await guide();
    assert.ok(Math.hypot(moved.x - before.x, moved.z - before.z) > 0.3, "S walked the walker backwards");
    assert.ok(held, "the sound holds");
    const atHold = moved.played;
    await mapTime(2.5); // still walking backwards
    assert.strictEqual((await guide()).played, atHold, "no sound while walking backwards");
    assert.deepStrictEqual((await said()).slice(mark).filter((s) => /Guiding sound/.test(s)), [PAUSED], "said once");
    await page.keyboard.up("s");
    assert.ok(await framesUntil(() => !window.__ucd3d.guideSound.backwards), "standing still ends the hold");
    assert.ok(await framesUntil((n) => window.__ucd3d.guideSound.played > n, atHold), "and the sound plays again");
    assert.deepStrictEqual((await said()).slice(mark).filter((s) => /Guiding sound/.test(s)), [PAUSED, BACK], "each said once");
    const g = await guide();
    assert.ok(Math.abs(g.aheadBy - AHEAD) < 0.05 || g.aheadBy < AHEAD, `from 10 feet ahead of where the walker now is: ${g.aheadBy}`);
  });

  await t.test("switched off: no sound, and nothing kept in the browser's storage", async () => {
    await page.locator("#guide-btn").click();
    assert.strictEqual(await page.locator("#guide-btn").getAttribute("aria-pressed"), "false");
    const n = (await guide()).played;
    await mapTime(2.5);
    assert.strictEqual((await guide()).played, n, "silent while off");
    const keys = await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]);
    assert.ok(keys.every((k) => !/guid/i.test(k)), `the switch is kept for the visit only: ${keys}`);
    await page.locator("#guide-btn").click();
    assert.ok(await framesUntil((m) => window.__ucd3d.guideSound.played > m, n), "on again: the sound is back");
  });

  await t.test("the panel with a route and the switch off, then on: no WCAG 2.1 A or AA failure axe can find, day and night", { skip: !AXE && "set AXE_MODULE to run the axe scan" }, async () => {
    await page.evaluate(fs.readFileSync(path.join(AXE, "axe.min.js"), "utf8"));
    const scan = () => page.evaluate((tags) => window.axe.run(document, { runOnly: { type: "tag", values: tags }, resultTypes: ["violations"] })
      .then((r) => r.violations.map((v) => `${v.id} x${v.nodes.length}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`)), WCAG21);
    assert.ok((await guide()).active, "a route is active");
    await page.locator("#guide-btn").click();
    assert.deepStrictEqual(await scan(), [], "switch off");
    await page.locator("#guide-btn").click();
    assert.deepStrictEqual(await scan(), [], "switch on");
    await page.locator("#theme-btn").click();
    assert.deepStrictEqual(await scan(), [], "the other theme");
    await page.locator("#theme-btn").click();
  });

  await t.test("a room on Level 3: listed, guided to from Level 1 by a lift that goes there, and along Level 3 to its door", async () => {
    const offered = await page.locator("#wf-dest option").evaluateAll((os) => os.map((o) => o.value));
    for (const level of ["2", "3"]) assert.ok(offered.filter((v) => v.startsWith(`r:${level}:`)).length >= 5, `rooms on Level ${level} are listed`);
    // On Level 1; the room on Level 3 furthest from where the lift will set the walker down.
    const room = await page.evaluate(() => {
      const { player, hospital } = window.__ucd3d;
      player.goToFloor("1");
      document.getElementById("wf-start").value = "";
      const p = player.object.position;
      const lift = hospital.elevatorOn("3", null, p.x, p.z);
      const rooms = hospital.floors.find((x) => x.id === "3").nodes.filter((x) => x.kind === "room");
      const n = rooms.reduce((far, r) => (Math.hypot(r.x - lift.x, r.z - lift.z) > Math.hypot(far.x - lift.x, far.z - lift.z) ? r : far));
      return { id: `r:3:${n.id}`, label: n.label, x: n.x, z: n.z };
    });
    assert.ok(offered.includes(room.id), `${room.label} is in the Guide me to list`);
    // Guided to it: the line leads to a lift, and the picker is told to offer Level 3.
    await guideTo(room.id);
    await frames(3);
    const onOne = await guide();
    assert.strictEqual(onOne.floor, "1");
    assert.ok(onOne.active && onOne.points >= 2, "a line to the lift");
    assert.strictEqual(await page.evaluate(() => window.__ucd3d.wayfinder.preferredFloor()), "3");
    assert.match((await said()).join(" | "), /Level 3/, "and says which floor");
    // Up to Level 3 (the picker's own call), and the line leads on to the room.
    await page.evaluate(() => window.__ucd3d.player.goToFloor("3"));
    // the route is planned again a moment after the floor changes: wait for the line to the room
    const led = await framesUntil((r) => {
      const pts = window.__ucd3d.wayfinder.routePoints();
      const end = pts && pts.at(-1);
      return !!end && window.__ucd3d.player.state.floor === "3" && Math.hypot(end[0] - r.x, end[1] - r.z) < 0.01;
    }, room);
    assert.ok(led, "on Level 3 the line ends at the room");
    // Stepping out of the lift the walker faces open floor, not a wall a step away.
    const openAhead = await page.evaluate(() => {
      const { player, hospital } = window.__ucd3d;
      const p = player.object.position;
      const yaw = player.object.rotation.y;
      let run = 0;
      while (run < 20 && hospital.walkable("3", p.x - Math.sin(yaw) * (run + 0.25), p.z - Math.cos(yaw) * (run + 0.25))) run += 0.25;
      return run;
    });
    assert.ok(openAhead >= 3, `${openAhead} m of open floor ahead of the walker on Level 3`);
    const m = (await guide()).played;
    assert.ok(await framesUntil((k) => window.__ucd3d.guideSound.played > k, m), "a sound on Level 3");
    const up = await guide();
    assert.ok(up.active && up.points >= 2 && up.length > 5, `a line along Level 3: ${up.points} points, ${up.length} m`);
    assert.ok(up.offLine < 0.01 && Math.abs(up.aheadBy - Math.min(AHEAD, up.length)) < 0.3, `the sound is 10 feet along it: ${up.aheadBy}`);
    assert.strictEqual(up.walkable, true, "at a place on the floor a walker can stand, not inside a wall");
    assert.deepStrictEqual((await said()).filter((s) => /Guiding sound paused/.test(s)).length, 1, "the lift ride was not taken for walking backwards");
  });

  await t.test("a place inside a fenced site: guided to the nearest ground outside the fence, and told so at the start and on arrival", async () => {
    const mark = (await said()).length;
    await page.evaluate(() => { document.getElementById("wf-start").value = "b:P3"; });
    await guideTo("p:poi_51fna");
    await frames(3);
    const opening = (await said()).slice(mark).find((s) => /Main Hospital Valet is inside/.test(s));
    assert.ok(opening, `the opening says where the valet is: ${(await said()).slice(mark).join(" | ")}`);
    assert.match(opening, /^Main Hospital Valet is inside a fenced construction site, California Tower Construction\. I'll guide you to the nearest point outside the fence\. \d+ metres, about \d+ minutes?\./);
    assert.match(await page.locator("#wf-summary").textContent(), /^\d+ m · about \d+ min · to the nearest point outside the fence$/);
    const end = await page.evaluate(() => {
      const { wayfinder, player } = window.__ucd3d;
      const pts = wayfinder.routePoints();
      const [x, z] = pts.at(-1);
      const d = wayfinder.destination;
      // the line's end is ground the walker can be put on by a hop from beside it, and short of the valet point
      return { x, z, short: Math.hypot(d.x - x, d.z - z), floor: player.state.floor, active: wayfinder.active };
    });
    assert.ok(end.active && end.floor === null);
    assert.ok(end.short > 7 && end.short < 14, `the line ends ${end.short} m from the valet point, outside the fence`);
    // At the line's end: arrival, in the words for a place that cannot be reached.
    await page.evaluate(({ x, z }) => window.__ucd3d.player.teleport(x, z), end);
    assert.ok(await framesUntil(() => !window.__ucd3d.wayfinder.active), "the route ends there");
    const last = (await said()).slice(mark).find((s) => /as close as the map can take you/.test(s));
    assert.match(last || "", /^This is as close as the map can take you to Main Hospital Valet\. It is about \d+ metres further on, inside the fenced construction site\.$/);
    assert.strictEqual(await page.locator("#wf-summary").textContent(), "Nearest point to Main Hospital Valet.");
    assert.ok(!(await said()).slice(mark).some((s) => /You have arrived/.test(s)), "not called an arrival at the valet");
  });

  assert.deepStrictEqual(errors, []);
});
