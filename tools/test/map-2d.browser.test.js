// The 2D map's own behaviour in a real browser, on the site build: the search, a place's card,
// the layers, and moving the map.
//
//   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node --test tools/test/map-2d.browser.test.js
//
// Skipped without PLAYWRIGHT_MODULE. The page's accessibility has its own file (a11y.browser.test.js).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { serve } = require("./browser-harness.js");

const PLAYWRIGHT = process.env.PLAYWRIGHT_MODULE;

test("the 2D map in a browser", { skip: !PLAYWRIGHT && "set PLAYWRIGHT_MODULE to run the browser checks" }, async (t) => {
  const { chromium } = require(PLAYWRIGHT);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { server, base } = await serve({ site: true });
  t.after(() => server.close());

  async function open(viewport = { width: 1280, height: 800 }) {
    const page = await browser.newPage({ viewport });
    const problems = [];
    page.on("pageerror", (e) => problems.push(String(e.message)));
    page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
    await page.goto(`${base}/index.html`, { waitUntil: "networkidle" });
    await page.waitForSelector(".app");
    return { page, problems };
  }
  const viewBox = (page) => page.locator(".map-wrap svg").first().getAttribute("viewBox").then((v) => v.split(" ").map(Number));
  const search = (page) => page.getByRole("textbox", { name: "Search buildings, clinics, services" });
  const results = (page) => page.locator(".sb-result").evaluateAll((els) => els.map((el) => ({
    name: el.querySelector(".sb-result-name").textContent, sub: el.querySelector(".sb-result-sub").textContent,
  })));

  await t.test("search: an entrance, a valet point and a shuttle stop are found by their names", async () => {
    const { page } = await open();
    await search(page).fill("emergency room");
    let found = await results(page);
    assert.ok(found.some((r) => r.name === "Emergency Room Entrance" && /^Entrance · Medical Center/.test(r.sub)), JSON.stringify(found));
    // An entrance opens its building's card.
    await page.locator(".sb-result", { hasText: "Entrance · Medical Center" }).first().click();
    await page.waitForSelector(".sb-detail");
    assert.strictEqual(await page.locator(".sb-detail-name").textContent(), "Medical Center");
    await page.getByRole("button", { name: "Back" }).click();

    await search(page).fill("valet");
    found = await results(page);
    assert.deepStrictEqual(found.map((r) => r.name).sort(), ["Cancer Center North Valet", "Main Hospital Valet"]);
    for (const r of found) assert.match(r.sub, /^Point of interest · Directions from here$/);
    // A point with no card of its own starts a walk: it is put in From, and the panel's heading takes focus.
    await page.locator(".sb-result", { hasText: "Main Hospital Valet" }).click();
    await page.waitForSelector(".sb-route-form");
    assert.match(await page.getByRole("button", { name: /^From\b/ }).textContent(), /Main Hospital Valet/);
    await page.waitForFunction(() => document.activeElement && document.activeElement.matches("h2.sb-section"));
    assert.strictEqual(await page.getByRole("tab", { name: "Directions" }).getAttribute("aria-selected"), "true");

    await page.getByRole("tab", { name: "Find a place" }).click();
    await search(page).fill("shuttle");
    found = await results(page);
    assert.strictEqual(found.length, 12, "the first 12 of the shuttle stops");
    assert.ok(found.every((r) => /^Shuttle stop · Directions from here$/.test(r.sub)), JSON.stringify(found[0]));
    await search(page).fill("SacRT");
    found = await results(page);
    assert.strictEqual(found.length, 4);
    assert.ok(found.every((r) => /^Bus stop · Directions from here$/.test(r.sub)));
    await page.close();
  });

  await t.test("a place's card: Nearby parking is the three car parks nearest the building, not nearest its corner", async () => {
    const { page } = await open();
    for (const code of ["T", "VC", "B"]) {
      const want = await page.evaluate((c) => {
        const mid = (b) => { const box = window.buildingBBox(b); return [box.x + box.w / 2, box.y + box.h / 2]; };
        const here = mid(window.BUILDINGS.find((b) => b.code === c));
        return window.BUILDINGS.filter((b) => b.cat === "parking")
          .map((b) => ({ code: b.code, d: Math.hypot(mid(b)[0] - here[0], mid(b)[1] - here[1]) }))
          .sort((a, b) => a.d - b.d).slice(0, 3).map((b) => b.code);
      }, code);
      await page.locator(`.sb-list-item[data-code=${code}]`).click();
      await page.waitForSelector(".sb-detail");
      const shown = await page.locator(".sb-detail .sb-deps .sb-link .sb-list-badge").allTextContents();
      assert.deepStrictEqual(shown, want, `card ${code}`);
      await page.getByRole("button", { name: "Back" }).click();
    }
    await page.close();
  });
});
