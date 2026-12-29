// The 3D page's controls around the scene, in a real browser, in the site build (what ships):
// the caption line where nothing can speak, the inset map on a short window, the map credit,
// the theme, the door's card, and the overhead view's zoom, turn and tilt buttons.
//
//   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node --test --test-concurrency=1 tools/test/hud.browser.test.js
//
// Skipped without PLAYWRIGHT_MODULE. The site build has no debugging handle, so these read the
// page as a visitor's browser has it: its elements, its text and its storage.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { serve } = require("./browser-harness.js");

const PLAYWRIGHT = process.env.PLAYWRIGHT_MODULE;

test("the 3D page's controls around the scene", { skip: !PLAYWRIGHT && "set PLAYWRIGHT_MODULE to run the browser checks" }, async (t) => {
  const { chromium } = require(PLAYWRIGHT);
  const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  t.after(() => browser.close());
  const { server, base } = await serve({ site: true });
  t.after(() => server.close());

  /** The door, open. `context` is Playwright's (viewport, hasTouch, colorScheme); `before` runs on the page first. */
  async function door(context, before) {
    const ctx = await browser.newContext(context);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message)));
    if (before) await before(page);
    await page.goto(`${base}/3d/index.html`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#lobby[open]", { timeout: 30000 });
    return { page, errors, ctx };
  }
  async function enter(page) {
    await page.locator("#lobby-guest").click();
    await page.waitForFunction(() => document.getElementById("loading").hidden && !document.getElementById("hud").hidden, null, { timeout: 90000 });
  }
  const box = (page, sel) => page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el || el.closest("[hidden]")) return null;
    const r = el.getBoundingClientRect();
    return r.width && r.height ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null;
  }, sel);
  const hits = (a, b) => !!a && !!b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  /** Whether the element is what a pointer at its own centre reaches. */
  const onTop = (page, sel) => page.evaluate((s) => {
    const el = document.querySelector(s);
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!at && (at === el || el.contains(at));
  }, sel);
  const text = (page, sel) => page.evaluate((s) => document.querySelector(s).textContent.trim(), sel);
  const caption = (page) => page.evaluate(() => { const c = document.getElementById("captions"); return c.hidden ? null : c.textContent; });
  const CONTROLS = [["over-zoom-in", "Zoom in"], ["over-zoom-out", "Zoom out"], ["over-turn-left", "Turn left"],
    ["over-turn-right", "Turn right"], ["over-tilt-up", "Tilt up"], ["over-tilt-down", "Tilt down"]];

  /** The overhead view's six buttons: whole on screen and inside the menu's box, 44 px, reached by a
   *  pointer at their centres, clear of everything else drawn around the scene, a caption included. */
  const controlsClear = async (page, at) => {
    await page.waitForTimeout(600); // the joystick and the gauges re-place themselves
    const size = await page.evaluate(() => ({ vw: innerWidth, vh: innerHeight }));
    const hud = await box(page, "#hud");
    for (const [id] of CONTROLS) {
      const r = await box(page, `#${id}`);
      assert.ok(r && r.left >= 0 && r.top >= 0 && r.right <= size.vw && r.bottom <= size.vh, `${at}: ${id} whole on screen ${JSON.stringify(r)}`);
      assert.ok(r.bottom <= hud.bottom && r.right <= hud.right, `${at}: ${id} is not cut off by the menu's own box ${JSON.stringify(r)} in ${JSON.stringify(hud)}`);
      assert.ok(r.bottom - r.top >= 44 && r.right - r.left >= 44, `${at}: ${id} is a 44 px target`);
      assert.strictEqual(await onTop(page, `#${id}`), true, `${at}: nothing covers ${id}`);
      for (const other of ["#minimap", "#joystick", "#heading-strip", "#pitch-scale", "#captions"]) {
        assert.ok(!hits(r, await box(page, other)), `${at}: ${id} clear of ${other}`);
      }
      const fits = await page.locator(`#${id}`).evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight);
      assert.ok(fits, `${at}: ${id} holds its words`);
    }
    const j = await box(page, "#joystick");
    if (j) assert.ok(j.left >= 0 && j.bottom <= size.vh && !hits(j, await box(page, "#hud")) && !hits(j, await box(page, "#minimap")), `${at}: the joystick is clear too`);
  };

  await t.test("a phone: the credit, the inset map's buttons, captions with no voice to speak, and the overhead buttons", async () => {
    const { page, errors } = await door({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await enter(page);
    const view = () => page.evaluate(() => ({ vw: innerWidth, vh: innerHeight }));

    // The OpenStreetMap credit is on screen with the menu collapsed, as a phone starts, and with the inset map hidden.
    assert.strictEqual(await page.locator("#hud-body").isHidden(), true, "a phone starts with the menu collapsed");
    const credit = page.locator("#map-credit");
    assert.strictEqual(await credit.isVisible(), true, "the credit is shown with the menu collapsed");
    assert.match(await credit.textContent(), /© OpenStreetMap contributors/);
    assert.strictEqual(await credit.locator("a").getAttribute("href"), "https://www.openstreetmap.org/copyright");
    const { vw, vh } = await view();
    let c = await box(page, "#map-credit");
    assert.ok(c.left >= 0 && c.top >= 0 && c.right <= vw && c.bottom <= vh, `whole on screen ${JSON.stringify(c)}`);
    assert.ok(!hits(c, await box(page, "#hud")) && !hits(c, await box(page, "#joystick")), "clear of the menu and the joystick");
    // along the inset map's lower edge, as a map's credit is: the corner is no taller for it
    const canvas = await box(page, "#minimap-canvas");
    const panel = await box(page, "#minimap-panel");
    assert.ok(c.left >= panel.left && c.right <= panel.right && c.bottom <= panel.bottom && c.top > (canvas.top + canvas.bottom) / 2, `on the map's lower edge ${JSON.stringify([c, panel, canvas])}`);
    assert.ok(c.bottom - c.top < 30, "one line");
    assert.ok(!hits(c, await box(page, ".mm-bar")), "clear of the map's own buttons");
    assert.strictEqual(await onTop(page, "#map-credit a"), true, "and its link can be reached");
    assert.strictEqual(await page.locator("#hud .hud-attrib").count(), 0, "one credit, not a second one inside the menu");

    // Each of the inset map's buttons holds its own words (Move ran into its border at 170 px).
    const clipped = await page.evaluate(() => [...document.querySelectorAll(".mm-bar button")]
      .filter((b) => b.scrollWidth > b.clientWidth).map((b) => `${b.id}: ${b.scrollWidth} in ${b.clientWidth}`));
    assert.deepStrictEqual(clipped, []);

    await page.locator("#minimap-hide").click();
    assert.strictEqual(await credit.isVisible(), true, "the credit stays when the inset map is hidden");
    c = await box(page, "#map-credit");
    assert.ok(c.left >= 0 && c.bottom <= vh && !hits(c, await box(page, "#minimap-show")), "beside nothing, under the Show map button");
    await page.locator("#minimap-show").click();

    // Captions: the voice is on, but this browser has no voice to speak with (or one that
    // starts): the line is captioned either way.
    assert.strictEqual(await text(page, "#captions-btn .btn-txt"), "Captions on");
    await page.locator("#scene").focus();
    await page.keyboard.press("p");
    await page.waitForFunction(() => !document.getElementById("captions").hidden && document.getElementById("captions").textContent.length > 3, null, { timeout: 8000 });
    assert.match(await text(page, "#status"), /^Sonar: /);

    // The overhead view's buttons: only there, named by their words, pressed on release.
    assert.strictEqual(await page.locator("#view-controls").isVisible(), false, "not while walking");
    await page.keyboard.press("v");
    await page.waitForFunction(() => !document.getElementById("gauges").hidden);
    assert.strictEqual(await page.locator("#view-controls").isVisible(), true);
    assert.strictEqual(await page.locator("#view-controls").getAttribute("role"), "group");
    for (const [id, name] of CONTROLS) {
      const b = page.locator(`#${id}`);
      assert.strictEqual((await b.textContent()).trim(), name, id);
      assert.strictEqual(await b.getAttribute("aria-label"), null, `${id}: its words are its name`);
      assert.strictEqual(await b.evaluate((el) => el.tagName + ":" + el.type), "BUTTON:button");
    }
    const clear = (at) => controlsClear(page, at);
    await clear("390 x 844");

    const gauge = () => text(page, "#gauge-text");
    const start = await gauge();
    assert.match(start, /^Facing north, heading 0 degrees\. Pitch 45 degrees/);
    await page.locator("#over-turn-left").dispatchEvent("pointerdown");
    assert.strictEqual(await gauge(), start, "nothing happens on the press alone (SC 2.5.2)");
    await page.locator("#over-turn-left").tap();
    await page.waitForFunction((was) => document.getElementById("gauge-text").textContent !== was, start);
    const left = await gauge();
    assert.doesNotMatch(left, /heading 0 degrees/);
    assert.strictEqual(await text(page, "#status"), left, "and the new heading is said");
    await page.locator("#over-turn-right").tap();
    await page.waitForFunction((was) => document.getElementById("gauge-text").textContent !== was, left);
    assert.strictEqual(await gauge(), start, "Turn right undoes Turn left");
    const pitchOf = (s) => Number(/Pitch (\d+) degrees/.exec(s)[1]);
    await page.locator("#over-tilt-up").tap();
    await page.waitForFunction((was) => document.getElementById("gauge-text").textContent !== was, start);
    assert.ok(pitchOf(await gauge()) > 45, "Tilt up is the up arrow: it looks up, toward the horizon");
    await page.locator("#over-tilt-down").tap();
    await page.locator("#over-tilt-down").tap();
    await page.waitForFunction(() => /Pitch (\d+)/.exec(document.getElementById("gauge-text").textContent)[1] < 45);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), "over-tilt-down", "focus stays on the button, to press again");
    const metres = async () => Number(/^Zoomed (?:in|out), (\d+) metres away\.$/.exec(await text(page, "#status"))?.[1]);
    await page.locator("#over-zoom-in").tap();
    await page.waitForFunction(() => /^Zoomed in/.test(document.getElementById("status").textContent));
    const near = await metres();
    assert.ok(near > 0 && near < 260, `closer than the 260 m the view opens at: ${near}`);
    await page.locator("#over-zoom-out").tap();
    await page.waitForFunction(() => /^Zoomed out/.test(document.getElementById("status").textContent));
    await page.locator("#over-zoom-out").focus();
    await page.keyboard.press("Enter"); // and by keyboard
    await page.waitForFunction((was) => { const m = /^Zoomed out, (\d+)/.exec(document.getElementById("status").textContent); return m && Number(m[1]) > was; }, 260);
    assert.ok(await metres() > 260);

    // A phone held sideways, and with the menu open: still whole, still clear.
    await page.setViewportSize({ width: 844, height: 390 });
    await clear("844 x 390");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#hud-toggle").tap();
    await page.waitForTimeout(300);
    assert.strictEqual(await page.locator("#over-zoom-in").isVisible(), true, "with the menu open too");
    await page.locator("#hud-toggle").tap();

    await page.locator("#scene").focus();
    await page.keyboard.press("v");
    await page.waitForFunction(() => document.getElementById("gauges").hidden);
    assert.strictEqual(await page.locator("#view-controls").isVisible(), false, "gone again on walking");
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await t.test("no speech engine at all: the voice button says off, and every line is captioned; the theme follows the device until chosen", async () => {
    const { page, errors } = await door({ viewport: { width: 1100, height: 760 }, colorScheme: "dark" }, (p) => p.addInitScript(() => {
      // as in an in-app browser: the page has no speechSynthesis
      delete window.speechSynthesis;
      delete Window.prototype.speechSynthesis;
    }));
    assert.strictEqual(await page.evaluate(() => "speechSynthesis" in window), false, "the stub took");
    // The door's card is opaque: the loading line behind it cannot show through.
    const card = await page.evaluate(() => getComputedStyle(document.querySelector(".lobby-card")).backgroundColor);
    assert.match(card, /^rgb\(/, `no alpha: ${card}`);
    await enter(page);

    const voice = page.locator("#voice-btn");
    assert.strictEqual(await text(page, "#voice-btn .btn-txt"), "Voice off", "nothing can speak, so it does not say on");
    assert.strictEqual(await voice.getAttribute("aria-pressed"), "false");
    assert.strictEqual(await voice.isDisabled(), true);
    assert.doesNotMatch(await text(page, "#status"), /The voice reads/);
    await page.locator("#scene").focus();
    await page.keyboard.press("e"); // What's ahead
    await page.waitForFunction(() => !document.getElementById("captions").hidden, null, { timeout: 8000 });
    assert.strictEqual(await caption(page), await text(page, "#status"), "the caption is the announcement");
    await page.keyboard.press("p");
    await page.waitForFunction(() => /^Sonar: /.test(document.getElementById("captions").textContent), null, { timeout: 8000 });

    // The theme: the device's setting, also when it changes, until the visitor presses the button.
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    assert.strictEqual(await theme(), "dark", "the device is dark");
    assert.strictEqual(await text(page, "#theme-btn .btn-txt"), "Light mode");
    assert.strictEqual(await page.locator("#theme-btn").getAttribute("aria-pressed"), null);
    assert.strictEqual(await page.locator("#view-btn").getAttribute("aria-pressed"), null);
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
    await page.locator("#theme-btn").click(); // the visitor chooses dark
    assert.strictEqual(await theme(), "dark");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForTimeout(300);
    assert.strictEqual(await theme(), "dark", "a choice is kept while the map is open");
    const kept = await page.evaluate(() => Object.keys(localStorage));
    assert.ok(!kept.includes("ucdh3d-theme"), `the site build stores no theme: ${kept}`);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  // The overhead announcement is a long caption. On a small window it was drawn over Menu and the
  // six buttons, took the pointer from two of them at 400% zoom, the menu's box cut off the lower
  // row, and at 320 px wide the taller menu left no row for the heading strip (2026-12-27).
  for (const [width, height, touch, strip] of [[320, 256, false, false], [480, 270, false, false], [320, 640, true, true], [360, 640, true, true]]) {
    await t.test(`the overhead view on a small window (${width} x ${height}${touch ? ", touch" : ""}): a caption is clear of Menu and the buttons, and all of it can be read`, async () => {
      const { page, errors } = await door({ viewport: { width, height }, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
      await enter(page);
      await page.locator("#scene").focus();
      await page.keyboard.press("v");
      await page.waitForFunction(() => !document.getElementById("gauges").hidden);
      const at = `${width} x ${height}`;
      await controlsClear(page, at);
      assert.match(await caption(page) ?? "", /^Overhead view, facing north/, "the announcement is up as a caption (nothing can speak here)");
      const c = await box(page, "#captions");
      assert.ok(c.left >= 0 && c.top >= 0 && c.right <= width && c.bottom <= height, `${at}: the caption is on screen ${JSON.stringify(c)}`);
      assert.ok(!hits(c, await box(page, "#hud-toggle")), `${at}: the caption is clear of Menu`);
      assert.ok(!hits(c, await box(page, "#hud")), `${at}: and of the menu's whole box`);
      const read = await page.locator("#captions").evaluate((el) => ({
        over: el.scrollHeight > el.clientHeight + 1, scrolls: getComputedStyle(el).overflowY === "auto", pointer: getComputedStyle(el).pointerEvents, lines: el.clientHeight / parseFloat(getComputedStyle(el).lineHeight),
      }));
      if (read.over) assert.ok(read.scrolls && read.pointer === "auto" && read.lines >= 2, `${at}: a caption too long for its room scrolls under a pointer ${JSON.stringify(read)}`);
      else assert.strictEqual(read.pointer, "none", `${at}: a caption that fits takes no pointer from the scene`);
      if (strip) assert.ok(await box(page, "#heading-strip"), `${at}: the heading strip has its row`);
      assert.strictEqual(await onTop(page, "#hud-toggle"), true, `${at}: Menu is reached at its centre`);
      assert.deepStrictEqual(errors, []);
      await page.close();
    });
  }

  await t.test("a phone held sideways with the menu open: the overhead buttons are clear of the inset map", async () => {
    const { page, errors } = await door({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
    await enter(page);
    if (await page.locator("#hud-toggle").getAttribute("aria-expanded") !== "true") await page.locator("#hud-toggle").tap();
    await page.locator("#scene").focus();
    await page.keyboard.press("v");
    await page.waitForFunction(() => !document.getElementById("gauges").hidden);
    await page.waitForTimeout(600);
    for (const [id] of CONTROLS) {
      const r = await box(page, `#${id}`);
      assert.ok(!hits(r, await box(page, "#minimap")), `${id} clear of the inset map ${JSON.stringify(r)}`);
      assert.strictEqual(await onTop(page, `#${id}`), true, `nothing covers ${id}`);
      assert.ok(r.bottom - r.top >= 44 && r.right - r.left >= 44, `${id} is a 44 px target`);
    }
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  for (const [width, height] of [[320, 256], [480, 270]]) {
    await t.test(`a short window (${width} x ${height}, a desktop at 400% zoom): the Menu button is not under the inset map`, async () => {
      const { page, errors } = await door({ viewport: { width, height } });
      await enter(page);
      assert.strictEqual(await page.locator("#minimap-panel").isVisible(), false, "the inset map starts as its Show map button");
      assert.strictEqual(await page.locator("#minimap-show").isVisible(), true);
      assert.strictEqual(await onTop(page, "#hud-toggle"), true, "the Menu button is what a click at its centre reaches");
      assert.ok(!hits(await box(page, "#hud-toggle"), await box(page, "#minimap")), "and the map's corner is clear of it");
      assert.strictEqual(await page.locator("#map-credit").isVisible(), true, "the credit is still shown");
      assert.strictEqual(await page.evaluate(() => Object.keys(localStorage).includes("ucdh3d-minimap-shown")), false, "a default is not stored as a choice");
      // Opened by choice, the whole map is on screen (it scrolls inside itself if it must).
      await page.locator("#minimap-show").click();
      const m = await box(page, "#minimap");
      assert.ok(m.top >= 0 && m.bottom <= height && m.left >= 0 && m.right <= width, `the opened map is on screen ${JSON.stringify(m)}`);
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), "minimap-hide");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });
  }

  await t.test("a window made short after the map opened: the inset map steps aside until the visitor chooses", async () => {
    const { page, errors } = await door({ viewport: { width: 1100, height: 760 } });
    await enter(page);
    assert.strictEqual(await page.locator("#minimap-panel").isVisible(), true, "shown at a full-size window");
    await page.locator("#minimap-in").focus();
    await page.setViewportSize({ width: 800, height: 300 });
    await page.waitForFunction(() => document.getElementById("minimap-panel").hidden);
    assert.strictEqual(await onTop(page, "#hud-toggle"), true);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), "minimap-show", "focus goes with it, not to the page");
    await page.setViewportSize({ width: 1100, height: 760 });
    await page.waitForFunction(() => !document.getElementById("minimap-panel").hidden);
    await page.setViewportSize({ width: 800, height: 300 });
    await page.waitForFunction(() => document.getElementById("minimap-panel").hidden);
    await page.locator("#minimap-show").click(); // a choice
    await page.setViewportSize({ width: 1100, height: 760 });
    await page.setViewportSize({ width: 800, height: 300 });
    await page.waitForTimeout(300);
    assert.strictEqual(await page.locator("#minimap-panel").isVisible(), true, "a choice is kept through later changes of size");
    assert.deepStrictEqual(errors, []);
    await page.close();
  });
});
