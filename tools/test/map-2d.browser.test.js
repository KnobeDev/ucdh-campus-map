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

  await t.test("map: the wheel zooms it once, keeps the page still, and logs nothing", async () => {
    // a short window, where the page itself scrolls (styles.css): the wheel over the map must not move it
    const { page, problems } = await open({ width: 900, height: 420 });
    const start = await viewBox(page);
    const box = await page.locator(".map-wrap svg").first().boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction((w) => Number(document.querySelector(".map-wrap svg").getAttribute("viewBox").split(" ")[2]) < w, start[2]);
    const vb = await viewBox(page);
    assert.ok(Math.abs(vb[2] - start[2] / 1.15) < 0.01, `one step in: ${start[2]} -> ${vb[2]}`);
    assert.strictEqual(await page.evaluate(() => window.scrollY), 0, "the page did not scroll");
    const cancelled = await page.evaluate(() => {
      const svg = document.querySelector(".map-wrap svg");
      const r = svg.getBoundingClientRect();
      const ev = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 120, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
      svg.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    assert.strictEqual(cancelled, true, "the map takes the wheel for itself");
    await page.waitForFunction((w) => Math.abs(Number(document.querySelector(".map-wrap svg").getAttribute("viewBox").split(" ")[2]) - w) < 0.01, start[2]);
    assert.deepStrictEqual(problems.filter((p) => /passive|preventDefault/i.test(p)), []);
    await page.close();
  });

  await t.test("map: it cannot be moved out of view, by the buttons or by a drag", async () => {
    const { page } = await open();
    const [, , W, H] = await viewBox(page);
    const centre = async () => { const v = await viewBox(page); return [v[0] + v[2] / 2, v[1] + v[3] / 2]; };
    const inView = ([x, y]) => x >= -0.01 && x <= W + 0.01 && y >= -0.01 && y <= H + 0.01;
    for (const [name, n] of [["Move map left", 30], ["Move map up", 30], ["Move map right", 60], ["Move map down", 60]]) {
      const button = page.getByRole("button", { name });
      for (let i = 0; i < n; i++) await button.click();
      const at = await centre();
      assert.ok(inView(at), `${n} presses of ${name}: the middle of the view is at ${at.map(Math.round)}, the map is ${W} by ${H}`);
    }
    await page.getByRole("button", { name: "Reset view" }).click();
    const box = await page.locator(".map-wrap svg").first().boundingBox();
    await page.evaluate(([x, y]) => {
      const svg = document.querySelector(".map-wrap svg");
      const fire = (type, cx, cy) => svg.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 3, pointerType: "touch", isPrimary: true, button: 0, clientX: cx, clientY: cy }));
      fire("pointerdown", x, y); fire("pointermove", x + 4000, y + 4000); fire("pointerup", x + 4000, y + 4000);
    }, [box.x + box.width / 2, box.y + box.height / 2]);
    await page.waitForFunction(() => Number(document.querySelector(".map-wrap svg").getAttribute("viewBox").split(" ")[0]) < 0); // drawn a frame later
    const dragged = await centre();
    assert.ok(inView(dragged), `a long drag: the middle of the view is at ${dragged.map(Math.round)}`);
    assert.ok(dragged[0] < 1 && dragged[1] < 1, `it stops at the map's corner: ${dragged}`);
    await page.close();
  });

  await t.test("map: on a phone the four move buttons are one row along the bottom, not a block over the middle", async () => {
    const { page } = await open({ width: 320, height: 640 });
    const m = await page.evaluate(() => {
      const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, bottom: r.bottom, right: r.right }; };
      return {
        map: rect(document.querySelector(".map-wrap")),
        pad: rect(document.querySelector(".map-pan")),
        zoom: rect(document.querySelector(".map-controls")),
        buttons: [...document.querySelectorAll(".map-pan button")].map((b) => ({ name: b.getAttribute("aria-label"), ...rect(b) })),
      };
    });
    assert.strictEqual(m.buttons.length, 4);
    assert.ok(m.pad.h <= 40, `the pad is one row tall (${m.pad.h}px of a ${m.map.h}px map)`);
    assert.ok(m.map.bottom - m.pad.bottom <= 12 && m.pad.y > m.map.y + m.map.h * 0.75, "it sits along the bottom edge");
    for (const b of m.buttons) assert.ok(b.w >= 24 && b.h >= 24, `${b.name} is ${b.w} by ${b.h}`);
    // left to right in the order a keyboard reaches them, none on top of another or of the zoom buttons
    const xs = m.buttons.map((b) => b.x);
    assert.deepStrictEqual(xs, [...xs].sort((a, b) => a - b));
    for (let i = 1; i < m.buttons.length; i++) assert.ok(m.buttons[i].x >= m.buttons[i - 1].right - 1.5, "side by side");
    assert.ok(m.pad.right < m.zoom.x || m.pad.y > m.zoom.bottom, "clear of the zoom buttons");
    // each still moves the map
    const before = await viewBox(page);
    await page.getByRole("button", { name: "Move map right" }).click();
    assert.ok((await viewBox(page))[0] > before[0]);
    await page.close();
    // a wide window keeps the plus
    const wide = await open();
    const plus = await wide.page.locator(".map-pan").boundingBox();
    assert.ok(plus.height > 90 && plus.width > 90, "the plus, on a wide window");
    await wide.page.close();
  });
});
