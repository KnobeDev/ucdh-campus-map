// Published edits on both maps, in a real browser, on the site build: what a visitor is shown
// and told when an admin has published closures and events, when the request fails, and when
// the site has something newer than an open map.
//
//   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright \
//   AXE_MODULE=/path/to/node_modules/axe-core \
//   node --test --test-concurrency=1 tools/test/edits.browser.test.js
//
// Skipped without PLAYWRIGHT_MODULE; the axe scans are skipped without AXE_MODULE (WCAG 2.1
// Level A and AA are pass/fail). None of this replaces a person with a screen reader.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { ROOT, serve } = require("./browser-harness.js");
const E = require(path.join(ROOT, "campus-edits.js"));

const PLAYWRIGHT = process.env.PLAYWRIGHT_MODULE;
const AXE = process.env.AXE_MODULE;
const WCAG21 = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const day = (offset) => {
  const [y, m, d] = E.campusToday().split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
};
const MARKUP = '<img src=x onerror="window.__pwned=1">Lot work';
const DOC = {
  schema: 1,
  closures: [
    { id: "cz_now11", name: MARKUP, notes: "Use the east walk.", startDate: day(-2), endDate: day(60), affects: ["S"], ring: [[100, 50], [140, 50], [140, 90], [100, 90]] },
    { id: "cz_soon1", name: "Plaza repaving", startDate: day(30), endDate: day(90), ring: [[-100, 50], [-60, 50], [-60, 90], [-100, 90]] },
  ],
  events: [
    { id: "ev_fair1", title: "Health fair", note: "Free screenings.", starts: `${day(3)}T09:00`, ends: `${day(3)}T15:00`, place: "S" },
    { id: "ev_gone1", title: "Finished event", note: "", starts: `${day(-3)}T09:00`, ends: `${day(-3)}T10:00`, place: "S" },
  ],
};
const version = (n, doc = DOC) => ({ status: 200, body: { map: "health", version: n, hash: String(n).repeat(64).slice(0, 64).replace(/[^0-9a-f]/g, "a"), doc } });
const LONG_START = E.longDate(day(30));

async function axeScan(page, what) {
  if (!AXE) return;
  // evaluated, not added as a script tag: the 3D page's own policy refuses inline scripts
  await page.evaluate(fs.readFileSync(path.join(AXE, "axe.min.js"), "utf8"));
  const result = await page.evaluate((tags) => window.axe.run(document, { runOnly: { type: "tag", values: tags } }), WCAG21);
  assert.deepStrictEqual(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`), [], what);
}
/** Run in the page: the focusable controls a notice lies over (none is the pass). */
const coveredBy = (selector) => {
  const box = document.querySelector(selector).getBoundingClientRect();
  return [...document.querySelectorAll("button, a[href], input, select, textarea, summary, [tabindex]")]
    // (the 3D scene fills the window, so anything shown at all is over it; its focus ring is the window's edge)
    .filter((el) => el.id !== "scene" && !el.closest(selector) && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden")
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.left < box.right && box.left < r.right && r.top < box.bottom && box.top < r.bottom; })
    .map((el) => `${el.tagName.toLowerCase()}#${el.id || el.className || el.textContent.trim().slice(0, 20)}`);
};
const comeBack = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

test("published edits in a browser", { skip: !PLAYWRIGHT && "set PLAYWRIGHT_MODULE to run the browser checks" }, async (t) => {
  const { chromium } = require(PLAYWRIGHT);
  const browser = await chromium.launch();
  t.after(() => browser.close());

  let answer = () => version(1);
  const { server, base, asked } = await serve({ site: true, edits: (req) => answer(req) });
  t.after(() => server.close());
  t.beforeEach(() => { answer = () => version(1); });

  async function open2d(viewport = { width: 1280, height: 800 }) {
    const page = await browser.newPage({ viewport });
    const problems = [];
    page.on("pageerror", (e) => problems.push(String(e.message)));
    await page.goto(`${base}/index.html`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".app", { timeout: 30000 });
    return { page, problems };
  }
  async function open3d(viewport = { width: 1280, height: 800 }) {
    const page = await browser.newPage({ viewport });
    const problems = [];
    page.on("pageerror", (e) => problems.push(String(e.message)));
    await page.goto(`${base}/3d/index.html`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#lobby[open]", { timeout: 30000 });
    await page.locator("#lobby-guest").click();
    await page.waitForFunction(() => document.getElementById("loading").hidden && !document.getElementById("hud").hidden, null, { timeout: 90000 });
    return { page, problems };
  }
  const status2d = (page) => page.locator('p.sr-only[role="status"]');

  await t.test("2D: the closures and events are listed in words, and the load message says so", async () => {
    const { page, problems } = await open2d();
    await page.waitForFunction(() => /has loaded/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""));
    const said = await status2d(page).textContent();
    // the two shipped closures and the published one are in force; one more is still to start
    assert.match(said, /^The map has loaded\. 3 construction areas are closed; directions go around them\. 1 more starts later\. Each is listed under Construction\. 1 event is listed under Events\.$/);
    assert.ok(asked.includes("/health-campus/api/edits"));

    await page.getByRole("button", { name: "Construction" }).click();
    const items = await page.locator(".sb-notice-list").first().locator("li").allTextContents();
    const now = items.find((s) => s.includes("Lot work"));
    assert.ok(now && now.includes(MARKUP), "a name that looks like markup is shown as the text it is");
    assert.match(now, /Use the east walk\./);
    assert.match(now, /Directions go around this area\./);
    const soon = items.find((s) => s.includes("Plaza repaving"));
    assert.ok(soon.includes(`Starts on ${LONG_START}`), soon);
    assert.match(soon, /Directions are not changed until then\./);
    assert.strictEqual(await page.evaluate(() => window.__pwned), undefined, "and nothing in it ran");
    assert.strictEqual(await page.locator('img[src="x"]').count(), 0);

    await page.getByRole("button", { name: "Events" }).click();
    const events = await page.locator(".sb-notice-list").nth(1).locator("li").allTextContents();
    assert.strictEqual(events.length, 1, "an event that has ended is not listed");
    assert.match(events[0], /^Health fair · at Facilities Support Services · .* 9:00 am to 3:00 pm/);
    assert.match(events[0], /Free screenings\./);

    // drawn: the closure in force is striped, the one to come is an outline with its day
    assert.strictEqual(await page.locator(".map-wrap svg g.cz-upcoming").count(), 1);
    assert.match(await page.locator(".map-wrap svg g.cz-upcoming title").textContent(), new RegExp(`Plaza repaving · starts on ${LONG_START}`));
    assert.strictEqual(await page.locator(".map-notice").count(), 0, "no notice when everything loaded");
    await axeScan(page, "2D with edits listed");
    assert.deepStrictEqual(problems, []);
  });

  await t.test("2D: when the site has something newer, the open map offers a reload and changes nothing itself", async () => {
    const { page, problems } = await open2d();
    await page.waitForFunction(() => /has loaded/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""));
    await comeBack(page);
    await page.waitForTimeout(600);
    assert.strictEqual(await page.locator(".map-notice").count(), 0, "the same version: nothing is said");

    const focusBefore = await page.evaluate(() => document.activeElement?.tagName);
    answer = () => version(2, { ...DOC, closures: [] });
    await comeBack(page);
    const notice = page.locator(".map-notice");
    await notice.waitFor({ timeout: 10000 });
    assert.match(await notice.textContent(), /^The map has changed\. Reload to see the changes\./);
    assert.match(await status2d(page).textContent(), /^The map has changed\. Reload to see the changes\. The Reload map button is above the map, at the top of the page\.$/);
    assert.strictEqual(await page.evaluate(() => document.activeElement?.tagName), focusBefore, "focus did not move");
    // where it is drawn is where it is read: before the map in the page, and in its flow
    assert.strictEqual(await page.evaluate(() => !!(document.querySelector(".map-notice").compareDocumentPosition(document.querySelector("main.app")) & Node.DOCUMENT_POSITION_FOLLOWING)), true, "the notice comes before the map in the page");
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.querySelector(".map-notice")).position), "static");
    const mapTop = await page.evaluate(() => document.querySelector("main.app").getBoundingClientRect().top);
    const noticeBottom = await page.evaluate(() => document.querySelector(".map-notice").getBoundingClientRect().bottom);
    assert.ok(noticeBottom <= mapTop + 0.5, "the map starts below the notice; nothing is covered");
    assert.strictEqual(await page.evaluate(() => window.CONSTRUCTION_ZONES.length), 3, "the map itself has not changed");
    const reload = page.getByRole("button", { name: "Reload map" });
    const box = await reload.boundingBox();
    assert.ok(box.height >= 44 && box.width >= 44, "a target a finger can hit");
    await axeScan(page, "2D with the reload notice");

    // put away: it goes, and it is not offered again by the next check
    await page.getByRole("button", { name: "Not now" }).focus();
    await page.keyboard.press("Enter");
    assert.strictEqual(await notice.count(), 0);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), "campus-map", "focus goes to the map's region, not to nothing");
    assert.strictEqual(await status2d(page).textContent(), "Notice closed.", "and the load message is not read out again");
    await comeBack(page);
    await page.waitForTimeout(600);
    assert.strictEqual(await notice.count(), 0, "told once");
    assert.deepStrictEqual(problems, []);
  });

  await t.test("2D: Reload map loads the newer version", async () => {
    const { page } = await open2d();
    await page.waitForFunction(() => /has loaded/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""));
    answer = () => version(2, { ...DOC, closures: [] });
    await comeBack(page);
    await page.getByRole("button", { name: "Reload map" }).click();
    await page.waitForFunction(() => /2 construction areas are closed/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""), null, { timeout: 30000 });
    assert.strictEqual(await page.locator(".map-notice").count(), 0);
  });

  await t.test("2D: a route showing when the map changes is warned about", async () => {
    const { page } = await open2d();
    await page.waitForFunction(() => typeof window.buildRoute === "function" && /has loaded/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""));
    await page.getByRole("tab", { name: "Directions" }).click();
    await page.getByRole("button", { name: /^From\b/ }).click();
    await page.locator(".sb-route-option").first().click();
    await page.getByRole("button", { name: /^To\b/ }).click();
    await page.locator(".sb-route-option").first().click();
    answer = () => version(2);
    await comeBack(page);
    await page.locator(".map-notice").waitFor({ timeout: 10000 });
    assert.match(await page.locator(".map-notice p").textContent(), /^The map has changed\. Reload to see the changes\. Your route may now cross a closed area\.$/);
  });

  for (const [what, make] of [
    ["answers 503", () => ({ status: 503, body: "down" })],
    ["answers a sign-in page", () => ({ status: 200, body: "<!doctype html><title>Sign in</title>" })],
    ["answers a document the reader refuses", () => version(1, { ...DOC, schema: 9 })],
    ["never answers", () => new Promise(() => {})],
  ]) {
    await t.test(`2D: the edits address ${what}: the map opens on its release's data and says so`, async () => {
      answer = make;
      const started = Date.now();
      const { page, problems } = await open2d();
      assert.ok(Date.now() - started < 15000, "the map did not wait on it");
      await page.waitForFunction(() => /has loaded/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""));
      assert.match(await status2d(page).textContent(), /2 construction areas are closed.* The latest closures could not be loaded\. Directions may cross a closed area\.$/);
      const warning = page.locator(".map-notice-warning");
      assert.strictEqual(await warning.locator("p").textContent(), "The latest closures could not be loaded. Directions may cross a closed area.");
      assert.strictEqual(await page.evaluate(() => typeof window.buildRoute("B_P3", "B_L")?.totalFt), "number", "directions still work");
      if (what === "answers 503") await axeScan(page, "2D with the warning");
      await warning.getByRole("button", { name: "Close" }).click();
      assert.strictEqual(await warning.count(), 0);
      assert.strictEqual(await page.evaluate(() => document.activeElement.id), "campus-map");
      assert.deepStrictEqual(problems, []);
    });
  }

  await t.test("2D: the reload notice replaces the warning while its Close button has focus: focus goes to the new notice, never to nothing", async () => {
    answer = () => ({ status: 503, body: "down" });
    const { page, problems } = await open2d();
    await page.waitForFunction(() => /has loaded/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""));
    await page.locator(".map-notice-warning").getByRole("button", { name: "Close" }).focus();
    answer = () => version(1);
    await comeBack(page);
    const reload = page.getByRole("button", { name: "Reload map" });
    await reload.waitFor({ timeout: 10000 });
    assert.deepStrictEqual(await page.evaluate(() => [document.activeElement.className, document.activeElement.getAttribute("aria-label")]), ["map-notice", "Map notice"]);
    assert.notStrictEqual(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), "none", "and it shows");
    await page.keyboard.press("Enter"); // a key meant for Close
    await page.waitForTimeout(200);
    assert.strictEqual(await reload.count(), 1, "nothing reloaded");
    await page.keyboard.press("Tab");
    assert.strictEqual(await page.evaluate(() => document.activeElement.textContent), "Reload map");
    await axeScan(page, "2D, the reload notice with focus");
    assert.deepStrictEqual(problems, []);
  });

  await t.test("2D: directions to a place inside a closure say so, beside the route and aloud", async () => {
    const plant = { ...DOC, closures: [{ ...DOC.closures[0], id: "cz_big11", name: "Yard work", ring: [[-100, -100], [30, -100], [30, 30], [-100, 30]] }] };
    answer = () => version(1, plant);
    const { page, problems } = await open2d();
    await page.waitForFunction(() => typeof window.buildRoute === "function" && /has loaded/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""));
    // a car park and a building with a route between them, one of the two inside the closure
    const [from, to] = await page.evaluate(() => {
      const ids = (parking) => window.BUILDINGS.filter((b) => (b.cat === "parking") === parking).map((b) => `B_${b.code}`);
      for (const a of ids(true)) for (const b of ids(false)) {
        const r = a !== b && window.buildRoute(a, b);
        if (r && r.closedEnds.length === 1 && r.closedEnds[0].endsWith(": Yard work.")) return [a, b].map((id) => window.BUILDINGS.find((x) => `B_${x.code}` === id).name);
      }
      return [];
    });
    assert.ok(from && to, "the closure takes in no building of the map: move the test's ring");
    await page.getByRole("tab", { name: "Directions" }).click();
    for (const [box, name] of [[/^From\b/, from], [/^To\b/, to]]) {
      await page.getByRole("button", { name: box }).click();
      await page.locator(".sb-route-option").filter({ hasText: name }).first().click();
    }
    await page.getByRole("button", { name: "Get directions" }).click();
    const said = page.locator(".sb-route-closed p");
    await said.waitFor({ timeout: 10000 });
    const words = await said.textContent();
    assert.match(words, /is inside a closed area: Yard work\.$/);
    await page.waitForFunction((w) => [...document.querySelectorAll('[role="status"]')].some((el) => el.textContent.startsWith("Route found") && el.textContent.includes(w)), words);
    await axeScan(page, "2D, a route into a closed area");
    assert.deepStrictEqual(problems, []);
  });

  await t.test("2D: edits switched off for the map (not found) is not a failure: nothing is said about it", async () => {
    answer = () => ({ status: 404, body: "Not found" });
    const { page, problems } = await open2d();
    await page.waitForFunction(() => /has loaded/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""));
    assert.match(await status2d(page).textContent(), /^The map has loaded\. 2 construction areas are closed; directions go around them\. Each is listed under Construction\.$/);
    assert.strictEqual(await page.locator(".map-notice").count(), 0);
    assert.deepStrictEqual(problems, []);
  });

  await t.test("2D at 320 px: the notice fits the window and its buttons can be reached", async () => {
    const { page } = await open2d({ width: 320, height: 640 });
    await page.waitForFunction(() => /has loaded/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""));
    answer = () => version(2);
    await comeBack(page);
    const notice = page.locator(".map-notice");
    await notice.waitFor({ timeout: 10000 });
    const box = await notice.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 320.5, `the notice runs off the side: ${JSON.stringify(box)}`);
    for (const name of ["Reload map", "Not now"]) {
      const b = await page.getByRole("button", { name }).boundingBox();
      assert.ok(b.x >= 0 && b.x + b.width <= 320.5 && b.height >= 44, `${name}: ${JSON.stringify(b)}`);
    }
    assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "no sideways scrolling");
  });

  await t.test("2D at 320 by 256 (1280 by 1024 at 400% zoom): the notice covers no control", async () => {
    const { page } = await open2d({ width: 320, height: 256 });
    await page.waitForFunction(() => /has loaded/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""));
    answer = () => version(2);
    await comeBack(page);
    await page.locator(".map-notice").waitFor({ timeout: 10000 });
    assert.deepStrictEqual(await page.evaluate(coveredBy, ".map-notice"), []);
  });

  await t.test("2D: with no closure in force, one still to start is not called 'more'", async () => {
    const off = (id, shipped) => ({ id, replaces: { id: shipped.id, shippedHash: E.shippedHash(shipped) }, removed: true });
    const SITE = JSON.parse(fs.readFileSync(path.join(ROOT, "3d", "campus-data.site.json"), "utf8"));
    answer = () => version(1, { schema: 1, closures: [...SITE.construction.map((z, i) => off(`cz_off${i}`, z)), DOC.closures[1]], events: [] });
    const { page } = await open2d();
    await page.waitForFunction(() => /has loaded/.test(document.querySelector('p.sr-only[role="status"]')?.textContent || ""));
    assert.strictEqual(await status2d(page).textContent(), "The map has loaded. 1 construction area starts later; directions are not changed until then. Each is listed under Construction.");
    const three = await open3d();
    assert.match(await three.page.locator("#status").textContent(), /paths\. 1 construction site starts later, listed under Layers with the day\. /);
  });

  await t.test("3D: closures and events are listed in words and named in the load message", async () => {
    const { page, problems } = await open3d();
    const said = await page.locator("#status").textContent();
    assert.match(said, /Caution: 3 active construction sites, each listed under Layers/);
    assert.match(said, /1 more construction site starts later, listed under Layers with the day\. /);
    assert.match(said, /1 event is listed under Events\. /);
    assert.ok(!/could not be loaded/.test(said));
    const active = await page.locator("#construction-items li").allTextContents();
    assert.strictEqual(active.length, 3);
    assert.ok(active.some((s) => s.startsWith(`${MARKUP} — `)), "a name that looks like markup is the text it is");
    assert.strictEqual(await page.evaluate(() => window.__pwned), undefined);
    assert.strictEqual(await page.locator("#upcoming-list").isHidden(), false);
    assert.deepStrictEqual(await page.locator("#upcoming-items li").allTextContents(), [`Plaza repaving — Starts on ${LONG_START}, until ${E.longDate(day(90))}. Directions are not changed until then.`]);
    assert.strictEqual(await page.locator("#events").isHidden(), false);
    const events = await page.locator("#event-items li").allTextContents();
    assert.strictEqual(events.length, 1);
    assert.match(events[0], /^Health fair, at Facilities Support Services: .* 9:00 am to 3:00 pm\. Free screenings\.$/);
    assert.strictEqual(await page.locator("#map-changed").isHidden(), true);
    await axeScan(page, "3D with edits listed");
    assert.deepStrictEqual(problems, []);
  });

  await t.test("3D: when the site has something newer, the open map offers a reload and changes nothing itself", async () => {
    const { page, problems } = await open3d();
    await comeBack(page);
    await page.waitForTimeout(600);
    assert.strictEqual(await page.locator("#map-changed").isHidden(), true, "the same version: nothing is said");
    await page.locator("#scene").focus();
    answer = () => version(2, { ...DOC, closures: [] });
    await comeBack(page);
    await page.waitForFunction(() => !document.getElementById("map-changed").hidden, null, { timeout: 10000 });
    assert.strictEqual(await page.locator("#map-changed-text").textContent(), "The map has changed. Reload to see the changes.");
    assert.strictEqual(await page.locator("#status").textContent(), "The map has changed. Reload to see the changes. The Reload map button is at the top of the page.");
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), "scene", "focus did not move");
    assert.strictEqual(await page.locator("#construction-items li").count(), 3, "the map itself has not changed");
    for (const id of ["map-changed-reload", "map-changed-later"]) {
      const b = await page.locator(`#${id}`).boundingBox();
      assert.ok(b.height >= 44 && b.x >= 0 && b.x + b.width <= 1280, id);
    }
    await axeScan(page, "3D with the reload notice");
    await page.locator("#map-changed-later").click();
    assert.strictEqual(await page.locator("#map-changed").isHidden(), true);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), "scene", "focus goes back to the scene");
    await comeBack(page);
    await page.waitForTimeout(600);
    assert.strictEqual(await page.locator("#map-changed").isHidden(), true, "told once");
    assert.deepStrictEqual(problems, []);
  });

  await t.test("3D: the edits address fails: the map opens on its release's data and says so", async () => {
    answer = () => ({ status: 503, body: "down" });
    const { page, problems } = await open3d();
    const said = await page.locator("#status").textContent();
    assert.match(said, /Caution: 2 active construction sites/);
    assert.match(said, /The latest closures could not be loaded\. Directions may cross a closed area\. /);
    assert.strictEqual(await page.locator("#upcoming-list").isHidden(), true);
    assert.strictEqual(await page.locator("#events").isHidden(), true);
    // not only said: the warning stays in sight until it is closed, with nothing to reload
    assert.strictEqual(await page.locator("#map-changed").isVisible(), true);
    assert.strictEqual(await page.locator("#map-changed-text").textContent(), "The latest closures could not be loaded. Directions may cross a closed area.");
    assert.strictEqual(await page.locator("#map-changed-reload").isHidden(), true);
    assert.deepStrictEqual(await page.evaluate(coveredBy, "#map-changed"), [], "the notice lies over no control");
    await axeScan(page, "3D with the warning");
    await page.getByRole("button", { name: "Close" }).click();
    assert.strictEqual(await page.locator("#map-changed").isHidden(), true);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), "scene");
    assert.deepStrictEqual(problems, []);
  });

  await t.test("3D: the edits address never answers: the map still opens", async () => {
    answer = () => new Promise(() => {});
    const { page } = await open3d();
    assert.match(await page.locator("#status").textContent(), /The latest closures could not be loaded/);
  });

  await t.test("3D at 320 px: the notice fits the window", async () => {
    const { page } = await open3d({ width: 320, height: 640 });
    answer = () => version(2);
    await comeBack(page);
    await page.waitForFunction(() => !document.getElementById("map-changed").hidden, null, { timeout: 10000 });
    const box = await page.locator("#map-changed").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 320.5, JSON.stringify(box));
    for (const id of ["map-changed-reload", "map-changed-later"]) {
      const b = await page.locator(`#${id}`).boundingBox();
      assert.ok(b.x >= 0 && b.x + b.width <= 320.5 && b.height >= 44, `${id}: ${JSON.stringify(b)}`);
    }
    assert.deepStrictEqual(await page.evaluate(coveredBy, "#map-changed"), [], "the panel starts below the notice");
    await page.setViewportSize({ width: 320, height: 256 });
    await page.waitForTimeout(300);
    assert.deepStrictEqual(await page.evaluate(coveredBy, "#map-changed"), [], "at 400% zoom too");
  });
});
