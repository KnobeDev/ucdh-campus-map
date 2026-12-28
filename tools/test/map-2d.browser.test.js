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
    assert.strictEqual(found.length, 12, "the first 12 of the 15 SacRT stops by the campus");
    assert.ok(found.every((r) => /^Bus stop · Directions from here$/.test(r.sub)));
    // the stops are OpenStreetMap's, under its names: the two sides of a street are told apart
    await search(page).fill("Medcenter");
    found = await results(page);
    assert.deepStrictEqual(found.map((r) => r.name).sort(), ["Stockton + X St Medcenter, northbound (SacRT)", "Stockton + X St Medcenter, southbound (SacRT)"]);
    await search(page).fill("Causeway");
    found = await results(page);
    // (the shuttle list has a stop of that name too, 30 m away: it is not one of the bus stops)
    assert.deepStrictEqual(found.map((r) => `${r.name} | ${r.sub}`).sort(), [
      "Causeway Connection Bus Stop | Shuttle stop · Directions from here",
      "Y St & 45th St (Causeway Connection) | Bus stop · Directions from here",
    ]);
    await page.close();
  });

  await t.test("a place's card: Nearby parking is the three patient and visitor car parks nearest the building, not nearest its corner", async () => {
    const { page } = await open();
    for (const code of ["T", "VC", "B"]) {
      const want = await page.evaluate((c) => {
        const mid = (b) => { const box = window.buildingBBox(b); return [box.x + box.w / 2, box.y + box.h / 2]; };
        const here = mid(window.BUILDINGS.find((b) => b.code === c));
        return window.BUILDINGS.filter((b) => b.cat === "parking" && !["P1", "P5", "P7"].includes(b.code))
          .map((b) => ({ code: b.code, d: Math.hypot(mid(b)[0] - here[0], mid(b)[1] - here[1]) }))
          .sort((a, b) => a.d - b.d).slice(0, 3).map((b) => b.code);
      }, code);
      await page.locator(`.sb-list-item[data-code=${code}]`).click();
      await page.waitForSelector(".sb-detail");
      const shown = await page.locator(".sb-detail .sb-deps .sb-link .sb-list-badge").allTextContents();
      assert.deepStrictEqual(shown, want, `card ${code}`);
      assert.strictEqual(shown.length, 3);
      // Parking 1 and 7 are staff only, Parking 5 is contractors only: never offered to a visitor
      assert.deepStrictEqual(shown.filter((c) => ["P1", "P5", "P7"].includes(c)), [], `card ${code}`);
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

  /** The labels drawn on the map: their words and their boxes on screen. */
  const mapLabels = (page) => page.locator(".map-wrap svg text.map-label").evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { text: el.textContent, x0: r.left, y0: r.top, x1: r.right, y1: r.bottom, h: r.height };
  }));
  const overlapping = (labels) => {
    const out = [];
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        const a = labels[i], b = labels[j];
        // the white edge round the letters may touch; the letters themselves may not
        if (Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 3 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 3) out.push(`${a.text} / ${b.text}`);
      }
    }
    return out;
  };

  await t.test("layers: Building names draws names, each its own, none over another, and more of them zoomed in", async () => {
    const { page } = await open();
    // (bus stops are named from the first visit: their own test is below)
    await page.getByRole("checkbox", { name: "Bus stops" }).uncheck({ force: true });
    await page.waitForFunction(() => !document.querySelector(".map-wrap svg g.bus-stop"));
    assert.strictEqual((await mapLabels(page)).length, 0, "none until the switch is on");
    await page.getByRole("checkbox", { name: "Building names" }).check({ force: true });
    await page.waitForSelector(".map-wrap svg text.map-label");
    const far = await mapLabels(page);
    assert.ok(far.length >= 25, `${far.length} names with the whole campus in view`);
    const words = far.map((l) => l.text);
    assert.ok(words.includes("Medical Center") && words.includes("ACC") && words.includes("P3"), words.join(", "));
    assert.ok(!words.includes("AS") && !words.includes("SE") && !words.includes("Custom Label"), "no cut-down code, no placeholder");
    assert.strictEqual(new Set(words).size, words.length, "no two the same");
    assert.deepStrictEqual(overlapping(far), []);
    for (const l of far) assert.ok(l.h >= 10 && l.h <= 22, `"${l.text}" is ${l.h.toFixed(1)}px tall on screen`);
    // Zoomed in, the letters stay the same size on screen, so more names have room.
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom in" }).click();
    const near = await mapLabels(page);
    for (const l of near) assert.ok(l.h >= 10 && l.h <= 22, `zoomed in, "${l.text}" is ${l.h.toFixed(1)}px tall`);
    assert.deepStrictEqual(overlapping(near), []);
    const all = await page.evaluate(() => window.BUILDINGS.length);
    const shown = await page.locator(".map-wrap svg text.map-label").count();
    assert.ok(shown > far.length || shown === all, `${shown} names zoomed in, ${far.length} zoomed out`);
    // A selected place's badge is its whole letter code.
    await page.getByRole("checkbox", { name: "Building names" }).uncheck({ force: true });
    await page.locator(".sb-list-item[data-code=AS3]").click();
    await page.waitForSelector(".sb-detail");
    assert.deepStrictEqual(await page.locator(".map-wrap svg .bldg-badge text").allTextContents(), ["AS3"]);
    await page.close();
  });

  // "ehavioral Health" at the left edge of a wide window, "Sac Employmen" at the right of a phone.
  for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 640 }]) {
    await t.test(`layers: no building name is cut off by the map's frame (${viewport.width} x ${viewport.height})`, async () => {
      const { page } = await open(viewport);
      await page.getByRole("checkbox", { name: "Building names" }).check({ force: true });
      await page.waitForSelector(".map-wrap svg text.map-label");
      const frame = await page.locator(".map-wrap svg").first().boundingBox();
      const cutOff = (labels) => labels.filter((l) => l.x1 > frame.x && l.x0 < frame.x + frame.width && l.y1 > frame.y && l.y0 < frame.y + frame.height) // on screen at all
        .filter((l) => l.x0 < frame.x - 1 || l.x1 > frame.x + frame.width + 1 || l.y0 < frame.y - 1 || l.y1 > frame.y + frame.height + 1).map((l) => l.text);
      const far = await mapLabels(page);
      assert.ok(far.length >= 10, `${far.length} names`);
      assert.deepStrictEqual(cutOff(far), []);
      assert.deepStrictEqual(overlapping(far), []);
      await page.getByRole("button", { name: "Zoom in" }).click();
      const near = await mapLabels(page);
      assert.deepStrictEqual(cutOff(near), [], "zoomed in");
      assert.deepStrictEqual(overlapping(near), []);
      await page.close();
    });
  }

  await t.test("layers: the points' names are not drawn over each other at the Medical Center", async () => {
    const { page } = await open();
    for (const name of ["Points of interest", "Accessible parking and drop-off", "Parking & bikes", "Valet"]) {
      await page.getByRole("checkbox", { name }).check({ force: true });
    }
    await page.waitForSelector(".map-wrap svg text.map-label");
    const far = await mapLabels(page);
    assert.ok(far.length >= 4, `${far.length} names`);
    assert.deepStrictEqual(overlapping(far), []);
    // Every point's name is in the list beside the map, whether or not it had room on it.
    await page.locator(".sb-section-toggle", { hasText: "Points of interest" }).click();
    const listed = await page.locator(".sb-poi-name").allTextContents();
    assert.strictEqual(listed.length, await page.evaluate(() => window.POIS.length));
    // Zoomed in on the main entrance, all five of its points are named.
    await page.locator(".sb-list-item[data-code=T]").click();
    await page.waitForSelector(".sb-detail");
    for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Zoom in" }).click();
    const near = await mapLabels(page);
    assert.deepStrictEqual(overlapping(near), []);
    const words = near.map((l) => l.text);
    for (const name of ["Emergency Room Entrance", "Main Hospital Valet", "Main Hospital Bike Locker", "Main Hospital Bike Repair Station", "Main Hospital Assisted Drop / Pickup"]) {
      assert.ok(words.includes(name), `${name} is named on the map: ${words.join(", ")}`);
    }
    await page.close();
  });

  /** The bus stop marks drawn on the map: their boxes on screen, in the order of window.BUS_STOPS. */
  const busMarks = (page) => page.locator(".map-wrap svg g.bus-stop").evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom, w: r.width, h: r.height };
  }));
  /** Where each bus stop's own point falls on screen, from the data and the map's own transform. */
  const busPoints = (page) => page.evaluate(() => {
    const svg = document.querySelector(".map-wrap svg");
    const m = svg.getScreenCTM();
    return window.BUS_STOPS.map((s) => { const p = new DOMPoint(s.x, s.y).matrixTransform(m); return { name: s.name, x: p.x, y: p.y }; });
  });

  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }, { width: 320, height: 640 }]) {
    await t.test(`bus stops: all 16 are marked on the map from the first visit, each on its own place (${viewport.width} x ${viewport.height})`, async () => {
      const { page, problems } = await open(viewport);
      assert.strictEqual(await page.getByRole("checkbox", { name: "Bus stops" }).isChecked(), true, "on without being asked");
      const frame = await page.locator(".map-wrap svg").first().boundingBox();
      const check = async (when) => {
        const marks = await busMarks(page);
        const points = await busPoints(page);
        assert.strictEqual(marks.length, 16, when);
        assert.strictEqual(points.length, 16, when);
        for (const [i, mk] of marks.entries()) {
          const cx = (mk.x0 + mk.x1) / 2, cy = (mk.y0 + mk.y1) / 2;
          // on its stop; one of a pair that would lie on the other is moved off it, by less than a mark
          const off = Math.hypot(cx - points[i].x, cy - points[i].y);
          const crowded = points.some((p, j) => j !== i && Math.abs(p.x - points[i].x) < mk.w + 1 && Math.abs(p.y - points[i].y) < mk.h + 1);
          assert.ok(off < (crowded ? mk.w : 1), `${when}: ${points[i].name} is drawn ${off.toFixed(1)}px off its place`);
          // big enough to see and to tell from a dot, at any zoom
          assert.ok(mk.w >= 11.5 && mk.h >= 11.5 && Math.abs(mk.w - mk.h) < 1, `${when}: ${points[i].name}'s mark is ${mk.w.toFixed(1)} x ${mk.h.toFixed(1)}px`);
        }
        // no mark on another: 16 can be counted
        const stacked = [];
        for (let i = 0; i < marks.length; i++) for (let j = i + 1; j < marks.length; j++) {
          if (Math.min(marks[i].x1, marks[j].x1) - Math.max(marks[i].x0, marks[j].x0) > 1 && Math.min(marks[i].y1, marks[j].y1) - Math.max(marks[i].y0, marks[j].y0) > 1) stacked.push(`${points[i].name} / ${points[j].name}`);
        }
        assert.deepStrictEqual(stacked, [], when);
        const labels = await mapLabels(page);
        assert.deepStrictEqual(overlapping(labels), [], when);
        // no name under the buttons drawn over the map, nor over the dot of a place with no outline
        const blocks = await page.locator(".map-controls, .map-pan, .map-wrap svg g.bldg-marker circle[fill='white']").evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom, what: el.className.baseVal === undefined ? el.className : "a place's dot" }; }));
        const hidden = [];
        for (const l of labels) for (const b of blocks) {
          if (Math.min(l.x1, b.x1) - Math.max(l.x0, b.x0) > 3 && Math.min(l.y1, b.y1) - Math.max(l.y0, b.y0) > 3) hidden.push(`${l.text} / ${b.what}`);
        }
        assert.deepStrictEqual(hidden, [], when);
        // no name over a mark (its own or another stop's)
        const covered = [];
        for (const l of labels) for (const [i, mk] of marks.entries()) {
          if (Math.min(l.x1, mk.x1) - Math.max(l.x0, mk.x0) > 2 && Math.min(l.y1, mk.y1) - Math.max(l.y0, mk.y0) > 2) covered.push(`${l.text} over ${points[i].name}`);
        }
        assert.deepStrictEqual(covered, [], when);
        // no name cut by the map's frame
        const cut = labels.filter((l) => l.x1 > frame.x && l.x0 < frame.x + frame.width && l.y1 > frame.y && l.y0 < frame.y + frame.height)
          .filter((l) => l.x0 < frame.x - 1 || l.x1 > frame.x + frame.width + 1 || l.y0 < frame.y - 1 || l.y1 > frame.y + frame.height + 1).map((l) => l.text);
        assert.deepStrictEqual(cut, [], when);
        return { marks, labels };
      };
      const far = await check("the whole campus");
      // every stop is in view with the whole campus on screen
      for (const mk of far.marks) assert.ok(mk.x0 >= frame.x - 1 && mk.x1 <= frame.x + frame.width + 1 && mk.y0 >= frame.y - 1 && mk.y1 <= frame.y + frame.height + 1, JSON.stringify(mk));
      // the names written are bus stops' (no building names until their switch is on), without the operator
      const short = await page.evaluate(() => window.BUS_STOPS.map((s) => window.busMapLabelOf(s, window.BUS_STOPS)));
      const onScreen = (labels) => labels.filter((l) => l.x1 > frame.x && l.x0 < frame.x + frame.width && l.y1 > frame.y && l.y0 < frame.y + frame.height);
      // a wide map names its stops at once; a phone's whole-campus view has no room and names none
      if (viewport.width >= 768) assert.ok(far.labels.length >= 10, `${far.labels.length} stops named`);
      else assert.strictEqual(far.labels.length, 0, "no names over the whole campus on a phone");
      for (const l of far.labels) assert.ok(short.includes(l.text), l.text);
      // Zoomed in, step by step to the closest: the stops in view are still named (they once all
      // lost their names from the second step on), and every rule above still holds.
      let before = far;
      for (let step = 1; step <= 6; step++) {
        await page.getByRole("button", { name: "Zoom in" }).click();
        const near = await check(`zoomed in ${step}`);
        const inView = near.marks.filter((mk) => mk.x0 > frame.x + 40 && mk.x1 < frame.x + frame.width - 40 && mk.y0 > frame.y + 40 && mk.y1 < frame.y + frame.height - 40).length;
        if (step >= 2 && inView > 0) assert.ok(onScreen(near.labels).length > 0, `zoomed in ${step}: ${inView} stops in view and none is named`);
        for (const l of near.labels) assert.ok(short.includes(l.text), l.text);
        assert.ok(near.marks[0].w >= before.marks[0].w - 0.5, "a mark grows with the map, or keeps its least size");
        before = near;
      }
      // closest in, every mark is on its own stop
      const last = await busMarks(page), pts = await busPoints(page);
      // (the two at Broadway + 49th St stand 14.5 map units apart, less than a mark: they stay just parted)
      for (const [i, mk] of last.entries()) assert.ok(Math.hypot((mk.x0 + mk.x1) / 2 - pts[i].x, (mk.y0 + mk.y1) / 2 - pts[i].y) < (/49th St/.test(pts[i].name) ? mk.w / 4 : 1), `${pts[i].name} is on its place zoomed in`);
      assert.deepStrictEqual(problems, []);
      await page.close();
    });
  }

  await t.test("bus stops: the switch takes the marks and the names off, building names come before a stop's, and the list starts a walk", async () => {
    const { page, problems } = await open();
    const sw = page.getByRole("checkbox", { name: "Bus stops" });
    // a shuttle stop's mark is not a bus stop's: a circle and a square, yellow and dark
    await page.getByRole("checkbox", { name: "Shuttle stops" }).check({ force: true });
    assert.ok(await page.locator(".map-wrap svg circle[fill='#FFBF00']").count() > 0);
    assert.strictEqual(await page.locator(".map-wrap svg g.bus-stop > rect[fill='#022851']").count(), 16);
    // no bus mark on a shuttle stop's circle (four shuttle stops stand within a mark of a bus stop)
    const circles = await page.locator(".map-wrap svg circle[fill='#FFBF00']").evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom }; }));
    const onShuttle = (await busMarks(page)).filter((mk) => circles.some((c) => Math.min(mk.x1, c.x1) - Math.max(mk.x0, c.x0) > 1.5 && Math.min(mk.y1, c.y1) - Math.max(mk.y0, c.y0) > 1.5));
    assert.deepStrictEqual(onShuttle, []);
    // ...and none is moved further for it than it must be (a stop on a shuttle stop's own place: about one mark)
    const moved = await busMarks(page), stopsAt = await busPoints(page);
    for (const [i, mk] of moved.entries()) {
      const off = Math.hypot((mk.x0 + mk.x1) / 2 - stopsAt[i].x, (mk.y0 + mk.y1) / 2 - stopsAt[i].y);
      assert.ok(off <= mk.w * 1.25, `${stopsAt[i].name} is drawn ${off.toFixed(1)}px from its stop, a mark being ${mk.w.toFixed(1)}px`);
    }
    await page.getByRole("checkbox", { name: "Shuttle stops" }).uncheck({ force: true });
    // the map is a picture: its marks are not controls, and its name says where the stops are listed
    assert.strictEqual(await page.locator(".map-wrap svg g.bus-stops").getAttribute("pointer-events"), "none");
    assert.match(await page.locator(".map-wrap svg").first().getAttribute("aria-label"), /bus stops are listed there too/);
    await sw.focus();
    await page.keyboard.press("Space");
    assert.strictEqual(await sw.isChecked(), false);
    assert.strictEqual(await page.locator(".map-wrap svg g.bus-stop").count(), 0);
    assert.strictEqual((await mapLabels(page)).length, 0, "their names go with them");
    await page.keyboard.press("Space");
    assert.strictEqual(await page.locator(".map-wrap svg g.bus-stop").count(), 16);
    // With Building names on, every building name drawn without the stops is still drawn with them.
    await page.keyboard.press("Space");
    await page.getByRole("checkbox", { name: "Building names" }).check({ force: true });
    await page.waitForSelector(".map-wrap svg text.map-label");
    const aloneAt = await mapLabels(page);
    await sw.check({ force: true });
    await page.waitForSelector(".map-wrap svg g.bus-stop");
    const withStops = await mapLabels(page);
    // Every name drawn without the stops is drawn with them, on the same place: a stop's name is
    // only ever added (so a building's or a point's name can run over a mark, as over a shuttle stop).
    const where = (labels) => labels.map((l) => `${l.text} @ ${Math.round(l.x0)},${Math.round(l.y0)}`);
    assert.deepStrictEqual(where(aloneAt).filter((x) => !where(withStops).includes(x)), []);
    assert.deepStrictEqual(overlapping(withStops), []);
    await page.getByRole("checkbox", { name: "Building names" }).uncheck({ force: true });

    // The list beside the map: all 16 by their whole names, in the data's order.
    await page.locator(".sb-section-toggle", { hasText: "Bus stops" }).click();
    const names = await page.evaluate(() => window.BUS_STOPS.map((s) => s.name));
    assert.deepStrictEqual(await page.locator("ul > li > .sb-bus-item .sb-list-name").allTextContents(), names);
    const item = page.getByRole("button", { name: /^Stockton \+ X St Medcenter, northbound \(SacRT\)/ });
    assert.match(await item.textContent(), /Directions from here$/);
    await item.focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector(".sb-route-form");
    assert.match(await page.getByRole("button", { name: /^From\b/ }).textContent(), /Bus stop · Stockton \+ X St Medcenter, northbound \(SacRT\)/);
    await page.waitForFunction(() => document.activeElement && document.activeElement.matches("h2.sb-section"));
    assert.strictEqual(await page.getByRole("tab", { name: "Directions" }).getAttribute("aria-selected"), "true");
    assert.strictEqual(await page.locator(".map-wrap svg g.bus-stop").count(), 16, "the marks stay under Directions");
    assert.deepStrictEqual(problems, []);
    await page.close();
  });

  await t.test("closures: the Central Utility Plant reads \"until 2030\" with no day, in the list and on the map", async () => {
    const { page, problems } = await open();
    // Only the year is known (endYearOnly), so the stored day, the year's last, must not be shown.
    const title = await page.locator(".map-wrap svg title").evaluateAll((els) => els.map((el) => el.textContent).find((x) => x.includes("Central Utility Plant upgrade")));
    assert.strictEqual(title, "Construction: Central Utility Plant upgrade · until 2030");
    await page.getByRole("button", { name: "Construction" }).click();
    const item = await page.locator(".sb-notice-list li").evaluateAll((els) => els.map((el) => el.textContent).find((x) => x.includes("Central Utility Plant upgrade")));
    assert.match(item, /· until 2030(?!-)/, item);
    const all = await page.evaluate(() => document.documentElement.outerHTML);
    assert.ok(!all.includes("2030-12-31"), "the stand-in day is on the page");
    assert.deepStrictEqual(problems, []);
    await page.close();
  });
});
