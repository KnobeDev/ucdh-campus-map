// The 3D page in a real browser, in each build.
//
//   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright [AXE_MODULE=/path/to/node_modules/axe-core] \
//   node --test tools/test/site-3d.browser.test.js
//
// Skipped without PLAYWRIGHT_MODULE. Chromium draws the scene in software here, which is
// slow but enough: these tests are about what the page asks for, offers and stores, not
// about how the campus looks.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { ROOT, serve } = require("./browser-harness.js");

const PLAYWRIGHT = process.env.PLAYWRIGHT_MODULE;
const AXE = process.env.AXE_MODULE;
const NOTICE = "Unofficial test build — not affiliated with UC Davis Health";
const SITE_DATA = JSON.parse(fs.readFileSync(path.join(ROOT, "3d", "campus-data.site.json"), "utf8"));

test("the 3D page in a browser", { skip: !PLAYWRIGHT && "set PLAYWRIGHT_MODULE to run the browser checks" }, async (t) => {
  const { chromium } = require(PLAYWRIGHT);
  const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  t.after(() => browser.close());

  /** Open the 3D page; returns the page, the paths its server was asked for, and page errors. */
  async function open(options, before) {
    const { server, asked, posted, base } = await serve(options);
    t.after(() => server.close());
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message)));
    if (before) await before(page);
    await page.goto(`${base}/3d/index.html`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#lobby[open]", { timeout: 30000 });
    return { page, asked, posted, errors, base };
  }
  /** Through the door, and wait for the map to be up. */
  async function enter(page) {
    await page.locator("#lobby-guest").click();
    await page.waitForFunction(() => document.getElementById("loading").hidden && !document.getElementById("hud").hidden, null, { timeout: 90000 });
  }

  await t.test("site build: one door, no server asked, no tours, the site's data, the device's voice", async () => {
    const { page, asked, posted, errors } = await open({ site: true }, (p) => p.addInitScript(() => {
      // what an earlier local session on this origin would have left behind
      sessionStorage.setItem("ucdh3d-session", JSON.stringify({ code: "ABC234", id: "x", token: "y", name: "Pat" }));
      localStorage.setItem("ucdh3d-name", "Pat");
    }));
    // the door
    assert.strictEqual(await page.locator("#lobby-build-notice").textContent(), NOTICE);
    assert.ok(await page.locator("#lobby-build-notice").isVisible());
    const choices = await page.locator("#lobby button:visible").allTextContents();
    assert.strictEqual(choices.length, 1, `one way in: ${JSON.stringify(choices)}`);
    assert.match(choices[0], /Start exploring/);
    for (const id of ["lobby-tour", "lobby-event", "lobby-join", "lobby-name", "lobby-code"]) {
      assert.strictEqual(await page.locator(`#${id}`).isVisible(), false, `${id} is not offered`);
    }
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), "lobby-guest", "focus is on the one choice");

    await enter(page);
    assert.deepStrictEqual(errors, []);
    // what it asked its server for
    for (const p of asked) {
      assert.doesNotMatch(p, /^\/api\//, `the site build asked ${p}`);
      assert.doesNotMatch(p, /lib\/piper\//, `the site build asked for the Piper voice: ${p}`);
      assert.doesNotMatch(p, /\/fun\//, `no members' extras without a yes: ${p}`);
    }
    assert.ok(asked.includes("/3d/campus-data.site.json"));
    assert.ok(!asked.includes("/3d/campus-data.json"), "the full data file, which holds traced outlines, is never read");
    assert.ok(asked.includes("/health-campus/api/entitlement"), "it asked whether this visit has members' extras");
    // what it offers
    assert.ok(await page.locator("#hud-build-notice").isVisible());
    assert.strictEqual(await page.locator("#hud-build-notice").textContent(), NOTICE);
    assert.strictEqual(await page.locator("#join-btn").isVisible(), false, "no Join a tour");
    assert.strictEqual(await page.locator("#conn-btn").isVisible(), false);
    assert.strictEqual(await page.locator("a.hud-link[href='../index.html']").count(), 1, "the 2D map is one link away");
    assert.strictEqual(await page.evaluate(() => typeof window.__ucd3d), "undefined", "no debugging handle on the site");
    // the destination list has every building, the signposted ones too
    const options = await page.locator("#wf-dest option").allTextContents();
    for (const b of SITE_DATA.buildings.filter((x) => x.marker)) assert.ok(options.some((o) => o.includes(b.name)), `${b.name} can be guided to`);
    // the summary a screen reader gets says how the outline-less buildings are shown
    assert.match(await page.locator("#status").textContent(), /Loaded \d+ campus buildings: \d+ drawn from OpenStreetMap and \d+ shown as named signposts, plus/);
    // the notice stays in the page for a screen reader when the menu is collapsed
    await page.locator("#hud-toggle").click();
    assert.strictEqual(await page.locator("#hud-body").isHidden(), true);
    assert.strictEqual(await page.locator("#hud-build-notice").evaluate((el) => el.closest("[hidden]") === null && getComputedStyle(el).display !== "none"), true);
    await page.locator("#hud-toggle").click();

    // A hidden control is still in the page. Forced, it must reach nothing: not the site's own
    // /api, not the browser's storage.
    const before = asked.length;
    await page.evaluate(() => {
      document.getElementById("late-name").value = "Mallory";
      document.getElementById("late-code").value = "ABC234";
      document.getElementById("late-join").click();
      document.getElementById("join-btn").click();
      document.getElementById("lobby-tour").click();
      document.getElementById("lobby-join").click();
      document.getElementById("conn-leave").click();
      window.dispatchEvent(new Event("pagehide"));
    });
    await page.waitForTimeout(600);
    for (const p of asked.slice(before)) assert.doesNotMatch(p, /^\/api\//, `a forced control asked ${p}`);
    assert.deepStrictEqual(posted, [], "nothing was posted anywhere");
    assert.strictEqual(await page.locator("#lobby").evaluate((el) => el.open), false, "and no join dialog opened");
    // what it kept: nothing of a session, and what was there before is untouched and unread
    const kept = await page.evaluate(() => ({
      local: Object.keys(localStorage).sort(), session: Object.keys(sessionStorage).sort(),
      name: localStorage.getItem("ucdh3d-name"), stored: sessionStorage.getItem("ucdh3d-session"),
    }));
    assert.deepStrictEqual(kept.session, ["ucdh3d-session"], "left as found");
    assert.strictEqual(kept.name, "Pat", "the name an earlier local visit left is neither changed nor replaced");
    assert.strictEqual(kept.stored, JSON.stringify({ code: "ABC234", id: "x", token: "y", name: "Pat" }));
    assert.ok(kept.local.every((k) => /^ucdh3d-(name|panel|voice|captions|minimap-(corner|zoom|shown))$/.test(k)), `only the visitor's own display choices: ${kept.local}`);
    await page.close();
  });

  // Cloudflare Web Analytics adds a cross-origin module script to every page on the preview,
  // and the campus's CSP blocks it. It fails while the map loads; the loading line must not
  // call that a failure to start (it wrote "The 3D campus failed to start: Failed to load
  // https://static.cloudflareinsights…", 2026-11-17), and the map opens as usual.
  await t.test("site build: another origin's module script failing while the map loads is not a failure to start", async () => {
    const BEACON = "https://static.cloudflareinsights.com/beacon.min.js/vcd15cbe7772f49c399c6a5babf22c1241717689176015";
    const failed = [];
    const { page, errors } = await open({ site: true }, async (p) => {
      await p.route("**/3d/index.html", async (route) => {
        const response = await route.fetch();
        const html = await response.text();
        assert.ok(html.includes("</body>"));
        const tag = `<script defer type="module" src="${BEACON}" data-cf-beacon='{"token": "0123"}'></script>`;
        await route.fulfill({ response, body: html.replace("</body>", `${tag}</body>`) });
      });
      await p.route("https://static.cloudflareinsights.com/**", (route) => route.abort("blockedbyclient"));
      p.on("requestfailed", (request) => failed.push(request.url()));
    });
    assert.ok(failed.includes(BEACON), `the beacon was asked for and failed: ${JSON.stringify(failed)}`);
    assert.strictEqual(await page.locator("#loading").textContent(), "Loading the 3D campus…");
    await enter(page);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await t.test("site build: members' extras load only when the server says yes", async () => {
    const no = await open({ site: true, entitlement: { fun: false } });
    await enter(no.page);
    await no.page.waitForTimeout(800); // a late import() would show up by now
    assert.ok(no.asked.includes("/health-campus/api/entitlement"));
    assert.ok(!no.asked.some((p) => /\/fun\//.test(p)), "a no loads nothing from fun/");
    await no.page.close();

    const yes = await open({ site: true, entitlement: { fun: true } });
    await enter(yes.page);
    await yes.page.waitForFunction(() => performance.getEntriesByType("resource").some((r) => /\/3d\/fun\/fun\.js/.test(r.name)), null, { timeout: 15000 });
    assert.ok(yes.asked.includes("/3d/fun/fun.js"));
    assert.deepStrictEqual(yes.errors, []);
    await yes.page.close();
  });

  await t.test("site build: the door and the open menu pass the axe scan (WCAG 2.1 A and AA)", { skip: !AXE && "set AXE_MODULE to run the axe scans" }, async () => {
    const { page } = await open({ site: true });
    const scan = async (where) => {
      // Evaluated, not added as a script tag: the page's own policy allows scripts from itself only.
      await page.evaluate(fs.readFileSync(path.join(AXE, "axe.min.js"), "utf8"));
      const found = await page.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }, resultTypes: ["violations"] })
        .then((r) => r.violations.map((v) => `${v.id} x${v.nodes.length}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`)));
      assert.deepStrictEqual(found, [], where);
    };
    await scan("the door");
    await enter(page);
    await scan("the map with its menu open");
    await page.close();
  });

  await t.test("local build: a tour still reaches the session server", async () => {
    const { page, posted } = await open({ site: false, sessions: true });
    await page.waitForFunction(() => !document.getElementById("lobby-tour").disabled);
    await page.locator("#lobby-name").fill("Pat");
    await page.locator("#lobby-tour").click();
    // this server has no session API beyond /api/health, so the create is refused; what
    // matters is that it was asked, once, and the page said so instead of hanging
    await page.waitForFunction(() => /session server|Couldn't create/.test(document.getElementById("lobby-status").textContent), null, { timeout: 10000 });
    assert.deepStrictEqual(posted, ["/api/session/create"]);
    await page.close();
  });

  await t.test("local build: tours, events and joining are offered, as they always were", async () => {
    const { page, asked } = await open({ site: false });
    const choices = await page.locator("#lobby .lobby-choice:visible").allTextContents();
    assert.strictEqual(choices.length, 3, JSON.stringify(choices));
    assert.ok(await page.locator("#lobby-name").isVisible());
    assert.ok(await page.locator("#lobby-join").isVisible());
    await page.waitForFunction(() => /session server/.test(document.getElementById("lobby-status").textContent));
    assert.ok(asked.includes("/api/health"), "the local build looks for its session server");
    assert.ok(await page.locator("#lobby-build-notice").isVisible(), "the notice is there in both builds");
    await enter(page);
    assert.ok(asked.some((p) => p === "/3d/campus-data.json"), "the full data file");
    assert.ok(!asked.includes("/3d/campus-data.site.json"));
    assert.strictEqual(await page.evaluate(() => typeof window.__ucd3d), "object");
    assert.ok(await page.locator("#join-btn").isVisible());
    await page.close();
  });

  await t.test("both doors: walk in, walk back out, and stay out (the Main Entrance used to loop in and out)", async () => {
    const { page } = await open({ site: false }); // the local build keeps its debugging handle
    await enter(page);
    const trips = await page.evaluate(() => {
      const { player, hospital } = window.__ucd3d;
      const STEP = 0.1; // ~ one frame of walking
      const walk = (dx, dz, n) => {
        const seen = [];
        for (let k = 0; k < n; k++) {
          const p = player.object.position;
          player.nudgeTo(p.x + dx * STEP, p.z + dz * STEP);
          const f = player.state.floor;
          if (seen[seen.length - 1] !== f) seen.push(f);
        }
        return seen;
      };
      return hospital.entrances.map((e) => {
        const dx = e.inside.x - e.x;
        const dz = e.inside.z - e.z;
        const l = Math.hypot(dx, dz);
        const ux = dx / l;
        const uz = dz / l;
        player.leaveBuilding();
        player.teleport(e.x - ux * 12, e.z - uz * 12); // 12 m out, facing the door
        const goingIn = walk(ux, uz, 150);
        const inside = player.state.floor;
        const comingOut = walk(-ux, -uz, 150);
        const p = player.object.position;
        return { label: e.label, goingIn, inside, comingOut, end: player.state.floor, fromDoor: Math.hypot(p.x - e.x, p.z - e.z) };
      });
    });
    for (const trip of trips) {
      assert.strictEqual(trip.inside, "1", `${trip.label}: walking at the door takes you in: ${JSON.stringify(trip)}`);
      assert.deepStrictEqual(trip.comingOut, ["1", null], `${trip.label}: walking back out leaves once and stays out: ${JSON.stringify(trip)}`);
      assert.ok(trip.fromDoor > 5, `${trip.label}: and keeps walking away from the door: ${JSON.stringify(trip)}`);
    }
    await page.close();
  });

  await t.test("the California Tower: drawn as its finished design, still fenced, and identify says both", async () => {
    const { page, errors } = await open({ site: false }); // the local build keeps its debugging handle
    await enter(page);
    const seen = await page.evaluate(() => {
      const { world, player, picking } = window.__ucd3d;
      const parts = [];
      let ghostOfTower = false;
      world.scene.traverse((o) => {
        if (o.userData && o.userData.design) parts.push(o.userData.design);
        if (o.userData && o.userData.bucket === "construction") {
          o.geometry.computeBoundingBox();
          const b = o.geometry.boundingBox; // the tower stands around x -95..-8, z -339..-178
          if (b.max.x > -100 && b.min.x < -10 && b.max.z > -330 && b.min.z < -190) ghostOfTower = true;
        }
      });
      // stand on 45th Street, east of the slab, and face it (west)
      player.leaveBuilding();
      player.teleport(15, -280);
      player.object.rotation.y = Math.PI / 2;
      player.object.children[0].rotation.x = 0;
      return { parts, ghostOfTower };
    });
    // the camera follows the walker when a frame is drawn
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    Object.assign(seen, await page.evaluate(() => {
      window.__ucd3d.picking.identifyAhead();
      return { title: document.getElementById("info-title").textContent, meta: document.getElementById("info-meta").textContent, shown: !document.getElementById("info").hidden };
    }));
    assert.deepStrictEqual(seen.parts.filter((n) => n.startsWith("California Tower")).sort(), ["California Tower · tower"], JSON.stringify(seen));
    assert.strictEqual(seen.ghostOfTower, false, "no orange ghost over the tower any more");
    assert.ok(seen.shown, "identify opens the card");
    assert.strictEqual(seen.title, "California Tower");
    assert.match(seen.meta, /14 floors \(estimated\)/);
    assert.match(seen.meta, /under construction until 2 February 2030, shown as the finished design/);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await t.test("Shriners Hospital: 8 storeys drawn with its own walls, identified as a finished building", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const seen = await page.evaluate(() => {
      const { world, player } = window.__ucd3d;
      let top = null;
      world.scene.traverse((o) => {
        if (o.userData && o.userData.design === "Shriners Hospital · main") { o.geometry.computeBoundingBox(); top = o.geometry.boundingBox.max.y; }
      });
      // north of the building on X Street, facing south at it
      player.leaveBuilding();
      player.teleport(-200, -175);
      player.object.rotation.y = Math.PI;
      player.object.children[0].rotation.x = 0;
      return { top };
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    Object.assign(seen, await page.evaluate(() => {
      window.__ucd3d.picking.identifyAhead();
      return { title: document.getElementById("info-title").textContent, meta: document.getElementById("info-meta").textContent };
    }));
    assert.ok(seen.top > 30 && seen.top < 40, `8 storeys of 4.2 m: ${seen.top}`);
    assert.strictEqual(seen.title, "Shriners Hospital", JSON.stringify(seen));
    assert.match(seen.meta, /8 floors \(estimated\)/);
    assert.doesNotMatch(seen.meta, /under construction/, "a finished building says nothing of a site");
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await t.test("the MIND Institute: on its OSM outline, 2 storeys with a taller round tower, identified by name", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const seen = await page.evaluate(() => {
      const { world, player } = window.__ucd3d;
      const tops = {};
      world.scene.traverse((o) => {
        if (o.userData && typeof o.userData.design === "string" && o.userData.design.startsWith("MIND Institute")) {
          o.geometry.computeBoundingBox();
          tops[o.userData.design] = o.geometry.boundingBox.max.y;
        }
      });
      // south of the building, facing north at its long south front
      player.leaveBuilding();
      player.teleport(588, 305);
      player.object.rotation.y = 0;
      player.object.children[0].rotation.x = 0;
      return { tops };
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    Object.assign(seen, await page.evaluate(() => {
      window.__ucd3d.picking.identifyAhead();
      return { title: document.getElementById("info-title").textContent, meta: document.getElementById("info-meta").textContent };
    }));
    assert.ok(seen.tops["MIND Institute · main"] > 8 && seen.tops["MIND Institute · main"] < 10, JSON.stringify(seen));
    assert.ok(seen.tops["MIND Institute · rotunda"] > seen.tops["MIND Institute · main"], "the round tower rises above the wings");
    assert.strictEqual(seen.title, "MIND Institute", JSON.stringify(seen));
    assert.match(seen.meta, /2 floors \(estimated\)/);
    // the round tower where it stands outside OSM's outline: identify names it, and it is solid
    await page.evaluate(() => {
      const { player } = window.__ucd3d;
      player.teleport(530, 262); // south-west of the tower, facing it
      player.object.rotation.y = Math.atan2(-16.5, 18.5);
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const drum = await page.evaluate(() => {
      const { picking, player } = window.__ucd3d;
      picking.identifyAhead();
      const title = document.getElementById("info-title").textContent;
      // walk straight at the tower's west side (it sticks out past the outline there)
      player.teleport(530, 243.5);
      for (let k = 0; k < 200; k++) player.nudgeTo(player.object.position.x + 0.1, 243.5);
      return { title, stoppedAt: player.object.position.x };
    });
    assert.strictEqual(drum.title, "MIND Institute", JSON.stringify(drum));
    assert.ok(drum.stoppedAt < 539.6, `the tower's wall stops the walker (rim at x 539.5): ${drum.stoppedAt}`);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await t.test("Aggie Square: glass over a brick base, brick, pale walls and a garage, each identified by its name", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const seen = await page.evaluate(() => {
      const { world, player, data } = window.__ucd3d;
      const box = {};
      world.scene.traverse((o) => {
        const n = o.userData && o.userData.design;
        if (typeof n === "string" && /Aggie Square/.test(n)) { o.geometry.computeBoundingBox(); box[n] = [o.geometry.boundingBox.min.y, o.geometry.boundingBox.max.y]; }
      });
      // stand on 3rd Avenue south of 400 Aggie Square and face north at it
      const ring = data.buildings.find((b) => b.code === "AS4").footprints[0].ring;
      const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length;
      const maxZ = Math.max(...ring.map((p) => p[1]));
      player.leaveBuilding();
      player.teleport(cx, maxZ + 25);
      player.object.rotation.y = 0;
      player.object.children[0].rotation.x = 0;
      return { box };
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    Object.assign(seen, await page.evaluate(() => {
      window.__ucd3d.picking.identifyAhead();
      return { title: document.getElementById("info-title").textContent, meta: document.getElementById("info-meta").textContent };
    }));
    const base = seen.box["Aggie Square - Lifelong Learning Building & East Lab · base"];
    const main = seen.box["Aggie Square - Lifelong Learning Building & East Lab · main"];
    assert.ok(base && main, JSON.stringify(seen.box));
    assert.ok(Math.abs(base[0]) < 1e-3 && Math.abs(base[1] - 8.4) < 1e-3, `the brick base: two storeys from the ground: ${base}`);
    assert.ok(Math.abs(main[0] - 8.4) < 1e-3 && Math.abs(main[1] - 33.6) < 1e-3, `the glass starts on top of it: ${main}`);
    assert.ok(Math.abs(seen.box["400 Aggie Square · main"][1] - 12.6) < 1e-3, "400 stands 3 storeys");
    assert.ok(seen.box["Aggie Square Garage · main"], "the garage is drawn as designed");
    assert.strictEqual(seen.title, "400 Aggie Square", JSON.stringify(seen));
    assert.match(seen.meta, /3 floors \(estimated\)/);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  // The owner, 2026-11-20: "in the helicopter view I seem to be stuck in one area and can't move
  // around the map with it." A plain drag only orbited the same spot (panning needed Shift held,
  // which nothing said and a finger can't do), so a mouse, pen or touch could not move the view.
  await t.test("overhead view: a drag moves the view across the whole campus, as on the 2D map", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    await page.locator("#view-btn").click();
    const state = () => page.evaluate(() => {
      const { overhead, world, player } = window.__ucd3d;
      const c = world.camera.position;
      return { x: overhead.focus.x, z: overhead.focus.z, cam: [c.x, c.y, c.z], mode: player.state.mode, box: world.box };
    });
    const first = await state();
    assert.strictEqual(first.mode, "over");
    const { box } = first;
    // the drags run over the map itself, clear of the panel and the inset map
    const L = 560, R = 900, T = 240, B = 560, MX = 730, MY = 400;
    const onMap = await page.evaluate((pts) => pts.every(([x, y]) => document.elementFromPoint(x, y)?.id === "scene"),
      [[L, MY], [R, MY], [MX, T], [MX, B]]);
    assert.ok(onMap, "the drag area is on the map, not on the panel or the inset map");
    const drag = async (from, to, times) => {
      for (let i = 0; i < times; i++) {
        await page.mouse.move(...from);
        await page.mouse.down();
        await page.mouse.move(...to, { steps: 6 });
        await page.mouse.up();
      }
    };
    const centre = () => page.evaluate(() => window.__ucd3d.overhead.lookAt(0, 0));
    // Grab the ground and pull: dragging it left takes the view east, and so on, to every edge.
    // What is held on the campus (the 3D world's box) is the spot the camera looks at.
    const reach = {};
    await centre(); await drag([R, MY], [L, MY], 8); reach.east = (await state()).x;
    await centre(); await drag([L, MY], [R, MY], 8); reach.west = (await state()).x;
    await centre(); await drag([MX, T], [MX, B], 8); reach.north = (await state()).z;
    await centre(); await drag([MX, B], [MX, T], 8); reach.south = (await state()).z;
    assert.ok(reach.east > 0.8 * box.maxX, `a drag reaches the east edge: ${JSON.stringify(reach)}`);
    assert.ok(reach.west < 0.8 * box.minX, `a drag reaches the west edge: ${JSON.stringify(reach)}`);
    assert.ok(reach.north < 0.8 * box.minZ, `a drag reaches the north edge: ${JSON.stringify(reach)}`);
    assert.ok(reach.south > 0.8 * box.maxZ, `a drag reaches the south edge: ${JSON.stringify(reach)}`);
    for (const v of Object.values(reach)) assert.ok(Number.isFinite(v), "and the view stays a number");
    assert.ok(reach.east <= box.maxX + 1e-6 && reach.west >= box.minX - 1e-6 && reach.north >= box.minZ - 1e-6 && reach.south <= box.maxZ + 1e-6,
      `but never leaves the campus: ${JSON.stringify(reach)}`);
    // A drag is not a click: no place opened under the pointer (SC 2.5.2).
    assert.strictEqual(await page.locator("#info").isHidden(), true, "dragging opened nothing");

    // W A S D move the camera forward, left, back and right, the way it faces; the arrows
    // tilt and turn it where it is; the wheel still zooms; Shift+drag looks around.
    const same = (p, q, eps = 1e-6) => p.every((v, i) => Math.abs(v - q[i]) < eps);
    const moved = (from, to) => [to.cam[0] - from.cam[0], to.cam[1] - from.cam[1], to.cam[2] - from.cam[2]];
    await centre();
    const c0 = await state();
    await page.keyboard.press("ArrowLeft"); // turn first, so "forward" can't just mean "north"
    await page.keyboard.press("ArrowLeft");
    const afterTurn = await state();
    assert.ok(same(afterTurn.cam, c0.cam), `an arrow turns the camera where it is: ${c0.cam} -> ${afterTurn.cam}`);
    assert.ok(Math.hypot(afterTurn.x - c0.x, afterTurn.z - c0.z) > 30, "and the spot it looks at swings round");
    await page.keyboard.press("w");
    let d = moved(afterTurn, await state());
    const yawNow = await page.evaluate(() => window.__ucd3d.overhead.yaw);
    const fwd = [-Math.sin(yawNow), -Math.cos(yawNow)], rgt = [Math.cos(yawNow), -Math.sin(yawNow)]; // on the ground (x east, z south)
    const along = (v, u) => v[0] * u[0] + v[2] * u[1];
    assert.ok(yawNow > 0.3, `it faces west of north now: ${yawNow}`);
    assert.ok(along(d, fwd) > 5 && Math.abs(along(d, rgt)) < 1e-6 && Math.abs(d[1]) < 1e-6 && d[0] < -1, `W moves the way the camera faces, not due north: ${d}`);
    let from = await state(); await page.keyboard.press("s"); d = moved(from, await state());
    assert.ok(along(d, fwd) < -5 && Math.abs(along(d, rgt)) < 1e-6, `S moves back: ${d}`);
    from = await state(); await page.keyboard.press("d"); d = moved(from, await state());
    assert.ok(along(d, rgt) > 5 && Math.abs(along(d, fwd)) < 1e-6, `D moves to the camera's right: ${d}`);
    from = await state(); await page.keyboard.press("a"); d = moved(from, await state());
    assert.ok(along(d, rgt) < -5 && Math.abs(along(d, fwd)) < 1e-6, `A moves to its left: ${d}`);
    await centre();
    const flat = await state();
    const tiltOf = () => page.evaluate(() => window.__ucd3d.overhead.pitch);
    const t0 = await tiltOf();
    await page.keyboard.press("ArrowUp");
    const lower = await state();
    assert.ok(await tiltOf() < t0 - 0.1, "the up arrow tilts the view up, toward the horizon");
    assert.ok(same(lower.cam, flat.cam), `where the camera is: ${flat.cam} -> ${lower.cam}`);
    assert.ok(Math.hypot(lower.x - flat.x, lower.z - flat.z) > 30, "so it looks further off");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    assert.ok(await tiltOf() > t0 + 0.1, "the down arrow tilts it back down, toward the ground");
    await page.keyboard.press("ArrowRight");
    const st2 = await state();
    assert.ok(same(st2.cam, flat.cam), "and no arrow moves the camera");
    const before = await state();
    await page.mouse.move(MX, MY);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(100);
    const zoomed = await state();
    assert.ok(zoomed.cam[1] > before.cam[1] + 1, `the wheel zooms out: ${before.cam[1]} -> ${zoomed.cam[1]}`);
    assert.ok(Math.abs(zoomed.x - before.x) < 1e-6 && Math.abs(zoomed.z - before.z) < 1e-6, "away from the spot it looks at, which stays");
    await page.keyboard.down("Shift");
    await drag([L, MY], [R, MY], 1);
    await page.keyboard.up("Shift");
    const turned = await state();
    assert.ok(same(turned.cam, zoomed.cam), `Shift+drag keeps the camera where it is: ${zoomed.cam} -> ${turned.cam}`);
    assert.ok(Math.hypot(turned.x - zoomed.x, turned.z - zoomed.z) > 10, "and looks around from there");
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  // The owner, 2026-12-29: "Fix the overhead movements. The camera should be focused on the
  // overhead, not on the ground. I seem to go in circles when turning side to side." The view
  // orbited a spot on the ground, so one turn tap swung the camera about 33 m sideways. Now a turn
  // or a tilt happens where the camera is, by every control that turns or tilts.
  await t.test("overhead view: turning and tilting leave the camera where it is, by keys, buttons and Shift+drag", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    await page.locator("#view-btn").click();
    await page.waitForFunction(() => window.__ucd3d.player.state.mode === "over");
    const frames = (n = 2) => page.evaluate((k) => new Promise((r) => { const f = () => (k-- > 0 ? requestAnimationFrame(f) : r()); f(); }), n);
    const state = async () => {
      await frames();
      return page.evaluate(() => {
        const { overhead, world, player } = window.__ucd3d;
        const c = world.camera.position;
        const f = new c.constructor();
        world.camera.getWorldDirection(f);
        return {
          cam: [c.x, c.y, c.z], facing: [f.x, f.y, f.z], spot: [overhead.focus.x, overhead.focus.z], yaw: overhead.yaw, pitch: overhead.pitch,
          dist: overhead.distance, you: [player.object.position.x, player.object.position.z], heading: document.getElementById("heading-value").textContent,
        };
      });
    };
    const still = (a, b, what) => assert.ok(a.cam.every((v, i) => Math.abs(v - b.cam[i]) < 1e-6), `${what}: the camera stayed where it was: ${a.cam} -> ${b.cam}`);
    const open0 = await state();
    // the view opens 260 m from the walker, at 45, facing north: so the camera stands south of them
    assert.ok(Math.abs(open0.spot[0] - open0.you[0]) < 1e-6 && Math.abs(open0.spot[1] - open0.you[1]) < 1e-6, "the view opens looking at where you stand");
    assert.ok(Math.abs(open0.dist - 260) < 1e-6 && Math.abs(open0.cam[1] - 260 * Math.SQRT1_2) < 1e-6, JSON.stringify(open0));
    // the camera looks along its heading and tilt, at the spot
    const want = [open0.spot[0] - open0.cam[0], -open0.cam[1], open0.spot[1] - open0.cam[2]].map((v) => v / open0.dist);
    assert.ok(want.every((v, i) => Math.abs(v - open0.facing[i]) < 1e-6), `it faces the spot: ${open0.facing} vs ${want}`);

    await page.locator("#scene").focus();
    // A full turn, a tap at a time (35 taps of 0.18 rad pass 360 degrees), each way, by each key.
    for (const key of ["ArrowLeft", "ArrowRight", "q", "e"]) {
      const a = await state();
      let seen = 0;
      for (let i = 0; i < 35; i++) {
        await page.keyboard.press(key);
        if (i % 6 === 0) { const s = await state(); still(a, s, `${key}, tap ${i + 1}`); if (s.heading !== a.heading) seen++; }
      }
      const b = await state();
      still(a, b, `a full turn by ${key}`);
      // a tap is one step of 0.18 rad, and a little more for as long as the key was down
      assert.ok(Math.abs(b.yaw - a.yaw) > 2 * Math.PI && seen >= 5, `${key} turned it all the way round: ${a.yaw} -> ${b.yaw}`);
      assert.ok(Math.abs(b.cam[1] - a.cam[1]) < 1e-9, "at the same height");
    }
    // A held key turns smoothly, and still on the spot.
    let a = await state();
    await page.keyboard.down("ArrowLeft");
    await frames(20);
    await page.keyboard.up("ArrowLeft");
    let b = await state();
    still(a, b, "the left arrow held");
    assert.ok(b.yaw > a.yaw + 0.2, `and it turned: ${a.yaw} -> ${b.yaw}`);
    // Tilting: the arrows and Page Up / Page Down, to both ends of the scale and back.
    for (const [down, up] of [["ArrowUp", "ArrowDown"], ["PageUp", "PageDown"]]) {
      a = await state();
      for (let i = 0; i < 10; i++) await page.keyboard.press(down);
      const low = await state();
      still(a, low, `${down} to the horizon`);
      assert.ok(low.pitch < a.pitch - 0.3 && low.dist > a.dist * 2, `it looks far off: ${JSON.stringify(low)}`);
      for (let i = 0; i < 20; i++) await page.keyboard.press(up);
      const high = await state();
      still(a, high, `${up} to straight down`);
      assert.ok(high.pitch > 1.5 && Math.hypot(high.spot[0] - high.cam[0], high.spot[1] - high.cam[2]) < 5, `it looks at the ground below it: ${JSON.stringify(high)}`);
      await page.keyboard.down(down);
      await frames(12);
      await page.keyboard.up(down);
      still(a, await state(), `${down} held`);
      await page.evaluate(() => window.__ucd3d.overhead.setPitch(Math.PI / 4));
      still(a, await state(), "set back to 45");
    }
    // The Turn and Tilt buttons: a full turn each way, and a tilt each way.
    for (const id of ["over-turn-left", "over-turn-right"]) {
      a = await state();
      for (let i = 0; i < 35; i++) await page.locator(`#${id}`).click();
      b = await state();
      still(a, b, `a full turn by #${id}`);
      assert.ok(Math.abs(Math.abs(b.yaw - a.yaw) - 35 * 0.18) < 1e-6, `#${id} turned it all the way round`);
    }
    for (const id of ["over-tilt-down", "over-tilt-up", "over-tilt-up", "over-tilt-down"]) {
      a = await state();
      await page.locator(`#${id}`).click();
      b = await state();
      still(a, b, `#${id}`);
      assert.ok(Math.abs(b.pitch - a.pitch) > 0.1, `#${id} tilted it`);
    }
    // Shift+drag: all the way round (a 360 degree turn is 1257 px of drag) and up and down.
    await page.locator("#scene").focus();
    a = await state();
    await page.keyboard.down("Shift");
    for (const [x0, x1] of [[560, 900], [560, 900], [560, 900], [560, 900]]) {
      await page.mouse.move(x0, 400); await page.mouse.down(); await page.mouse.move(x1, 430, { steps: 8 }); await page.mouse.up();
    }
    await page.mouse.move(730, 300); await page.mouse.down(); await page.mouse.move(730, 520, { steps: 8 }); await page.mouse.up();
    await page.keyboard.up("Shift");
    b = await state();
    still(a, b, "Shift+drag, right round and tilted");
    assert.ok(Math.abs(b.yaw - a.yaw) > 2 * Math.PI && b.pitch !== a.pitch, `it turned all the way and tilted: ${a.yaw} -> ${b.yaw}`);

    // Moving still moves the camera, by the same ground whatever the tilt (the helicopter is no
    // faster for looking at the horizon): 6% of 260 m a tap at this height.
    // (one key-down and its key-up with no frame between: exactly one tap's step)
    const tap = (key) => page.evaluate((k) => {
      const el = document.getElementById("scene");
      el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent("keyup", { key: k, bubbles: true, cancelable: true }));
    }, key);
    await page.evaluate(() => { const { overhead } = window.__ucd3d; overhead.setPitch(Math.PI / 4); overhead.lookAt(0, 0, 260); });
    // a move as [metres forward, metres to the right] of the way the camera faces
    const stepOf = (p, q) => {
      const dx = q.cam[0] - p.cam[0], dz = q.cam[2] - p.cam[2];
      return [-dx * Math.sin(p.yaw) - dz * Math.cos(p.yaw), dx * Math.cos(p.yaw) - dz * Math.sin(p.yaw)];
    };
    a = await state();
    await tap("w");
    b = await state();
    let st = stepOf(a, b);
    assert.ok(Math.abs(st[0] - 15.6) < 1e-6 && Math.abs(st[1]) < 1e-6 && Math.abs(b.cam[1] - a.cam[1]) < 1e-9, `W: 15.6 m forward: ${a.cam} -> ${b.cam}`);
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowUp");
    a = await state();
    await tap("d");
    b = await state();
    st = stepOf(a, b);
    assert.ok(Math.abs(st[1] - 15.6) < 1e-6 && Math.abs(st[0]) < 1e-6, `D, tilted toward the horizon: still 15.6 m to the right: ${a.cam} -> ${b.cam}`);
    // The owner, 2026-12-29: W A S D follow the camera. Facing north, east, south and west
    // (a Shift+drag of pi / 0.005 px is a half turn), W goes up the screen, S down it, A to its
    // left and D to its right: a tap, and a held key.
    const E = [1, 0], Wd = [-1, 0], N = [0, -1], S = [0, 1];
    const facings = [
      ["north", 0, { w: N, s: S, d: E, a: Wd }], ["east", -Math.PI / 2, { w: E, s: Wd, d: S, a: N }],
      ["south", Math.PI, { w: S, s: N, d: Wd, a: E }], ["west", Math.PI / 2, { w: Wd, s: E, d: N, a: S }],
    ];
    // Turn to a heading with a real Shift+drag (0.005 rad a pixel), in short drags that stay on the map.
    const wrap = (r) => Math.atan2(Math.sin(r), Math.cos(r));
    const face = async (yaw) => {
      const cur = await page.evaluate(() => { const { overhead } = window.__ucd3d; overhead.setPitch(Math.PI / 4); overhead.lookAt(0, 0, 260); return overhead.yaw; });
      const px = Math.round(-wrap(yaw - cur) / 0.005);
      const n = Math.max(1, Math.ceil(Math.abs(px) / 160));
      await page.keyboard.down("Shift");
      for (let i = 0; i < n; i++) {
        const dx = Math.round((px * (i + 1)) / n) - Math.round((px * i) / n);
        await page.mouse.move(730, 400); await page.mouse.down();
        await page.mouse.move(730 + dx / 2, 400); await page.mouse.move(730 + dx, 400);
        await page.mouse.up();
      }
      await page.keyboard.up("Shift");
      await frames(2);
      return page.evaluate(() => window.__ucd3d.overhead.yaw);
    };
    // where a ground point 30 m off shows on the screen, from the centre of the view
    const onScreen = (ux, uz) => page.evaluate(([x, z]) => {
      const { world, overhead } = window.__ucd3d;
      const p = overhead.focus.clone(); p.x += 30 * x; p.z += 30 * z;
      const q = overhead.focus.clone().project(world.camera); p.project(world.camera);
      return [p.x - q.x, p.y - q.y]; // right and up are positive
    }, [ux, uz]);
    for (const [name, yaw, want] of facings) {
      const got = await face(yaw);
      assert.ok(Math.abs(wrap(got - yaw)) < 0.006, `facing ${name}, to a pixel of the drag: ${got}`);
      assert.match(await page.locator("#gauge-text").textContent(), new RegExp(`^Facing ${name},`), "the gauge agrees");
      const fwd = [-Math.sin(got), -Math.cos(got)], rgt = [Math.cos(got), -Math.sin(got)];
      for (const [key, [cx, cz]] of Object.entries(want)) {
        // the exact way for this heading, within a pixel's turn of the compass point
        const [ux, uz] = { w: fwd, s: [-fwd[0], -fwd[1]], d: rgt, a: [-rgt[0], -rgt[1]] }[key];
        assert.ok(ux * cx + uz * cz > 0.9999, `facing ${name}, ${key} is ${["north", "south", "east", "west"][[N, S, E, Wd].findIndex((u) => u[0] === cx && u[1] === cz)]} on the ground`);
        const sc = await onScreen(ux, uz);
        const ws = { w: [0, 1], s: [0, -1], d: [1, 0], a: [-1, 0] }[key];
        assert.ok(sc[0] * ws[0] + sc[1] * ws[1] > 0.02 && Math.abs(sc[0] * ws[1] - sc[1] * ws[0]) < 1e-6, `facing ${name}, ${key} is ${{ w: "up", s: "down", d: "right", a: "left" }[key]} on the screen: ${sc}`);
        a = await state();
        await tap(key);
        b = await state();
        assert.ok(Math.abs(b.cam[0] - a.cam[0] - 15.6 * ux) < 1e-5 && Math.abs(b.cam[2] - a.cam[2] - 15.6 * uz) < 1e-5 && Math.abs(b.cam[1] - a.cam[1]) < 1e-9, `facing ${name}, ${key} tapped: ${a.cam} -> ${b.cam}`);
        a = await state();
        await page.keyboard.down(key);
        await frames(12);
        await page.keyboard.up(key);
        b = await state();
        const went = (b.cam[0] - a.cam[0]) * ux + (b.cam[2] - a.cam[2]) * uz, across = (b.cam[0] - a.cam[0]) * uz - (b.cam[2] - a.cam[2]) * ux;
        assert.ok(went > 20 && Math.abs(across) < 1e-5 && Math.abs(b.yaw - a.yaw) < 1e-9, `facing ${name}, ${key} held: ${went} m along, ${across} across`);
        await page.evaluate(() => { const { overhead } = window.__ucd3d; overhead.lookAt(0, 0, 260); }); // back to the middle, heading kept
      }
    }
    await face(0);
    // Zooming moves along the line of sight: the spot looked at stays, the heading and tilt too.
    await page.evaluate(() => { const { overhead } = window.__ucd3d; overhead.setPitch(Math.PI / 4); overhead.lookAt(0, 0, 260); });
    a = await state();
    await tap("+");
    b = await state();
    assert.ok(Math.abs(b.dist - 208) < 1e-6 && Math.abs(b.spot[0]) < 1e-6 && Math.abs(b.spot[1]) < 1e-6 && b.yaw === a.yaw && b.pitch === a.pitch, `+ zooms in on the spot: ${JSON.stringify(b)}`);
    await tap("-");
    b = await state();
    assert.ok(b.cam.every((v, i) => Math.abs(v - a.cam[i]) < 1e-6), "and - undoes it");
    // The zoom's range is the camera's height, so a tilt never uses it up: as far out as it goes,
    // zooming out does nothing and says so; tilted to the horizon there, zooming in still works,
    // and one step does not throw the camera across the campus.
    await page.evaluate(() => window.__ucd3d.overhead.lookAt(0, 0, 2500));
    a = await state();
    await tap("-");
    still(a, await state(), "zooming out at the far end");
    await page.locator("#over-zoom-out").click();
    assert.strictEqual(await page.locator("#status").textContent(), "As far out as the view goes.");
    await page.locator("#scene").focus();
    for (let i = 0; i < 8; i++) await page.keyboard.press("PageUp");
    a = await state();
    assert.ok(a.dist > 2500, `toward the horizon the sight is ${a.dist} m long`);
    await tap("-");
    still(a, await state(), "still as far out as it goes");
    await tap("+");
    b = await state();
    assert.ok(Math.abs(b.cam[1] - a.cam[1] * 0.8) < 1e-6, `zooming in comes a step lower: ${a.cam[1]} -> ${b.cam[1]}`);
    assert.ok(Math.hypot(b.cam[0] - a.cam[0], b.cam[2] - a.cam[2]) < a.cam[1], `without a leap over the ground: ${a.cam} -> ${b.cam}`);
    // and at a middling height the same tilt leaves the zoom working both ways
    await page.evaluate(() => { const { overhead } = window.__ucd3d; overhead.setPitch(Math.PI / 4); overhead.lookAt(0, 0, 900); });
    for (let i = 0; i < 8; i++) await page.keyboard.press("PageUp");
    a = await state();
    assert.ok(a.dist > 2500, `sight ${a.dist} m`);
    await page.locator("#over-zoom-out").click();
    b = await state();
    assert.ok(Math.abs(b.cam[1] - a.cam[1] * 1.25) < 1e-6, "Zoom out still climbs, however far the view looks");
    assert.match(await page.locator("#status").textContent(), /^Zoomed out, \d+ metres away\.$/);
    // Moving at that tilt is held by a point a little ahead of the camera, not by the far spot:
    // W still goes forward (north here, to a pixel's turn) from the middle of the campus.
    await page.locator("#scene").focus();
    await page.evaluate(() => { const { overhead } = window.__ucd3d; overhead.setPitch(Math.PI / 4); overhead.lookAt(0, 0, 260); overhead.setPitch(0.15); });
    a = await state();
    assert.ok(a.spot[1] < -900, `the spot looked at is off the campus to the north: ${a.spot}`);
    await tap("w");
    b = await state();
    st = stepOf(a, b);
    assert.ok(Math.abs(st[0] - 15.6) < 1e-6 && Math.abs(st[1]) < 1e-6 && b.cam[2] < a.cam[2] - 15.5, `and W still moves 15.6 m forward: ${a.cam} -> ${b.cam}`);

    // The inset map is centred on the camera in this view, so it holds still through a turn,
    // and its click still looks at the spot clicked.
    await page.evaluate(() => { const { overhead } = window.__ucd3d; overhead.setPitch(Math.PI / 4); overhead.lookAt(40, -60, 260); });
    a = await state();
    const mm = await page.locator("#minimap-canvas").boundingBox();
    const inset = () => page.evaluate(() => window.__ucd3d.minimap.centre);
    await page.waitForFunction(([x, z]) => { const c = window.__ucd3d.minimap.centre; return Math.abs(c.x - x) < 1e-6 && Math.abs(c.z - z) < 1e-6; }, [a.cam[0], a.cam[2]]);
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(400); // the inset map redraws a few times a second
    const c1 = await inset();
    assert.ok(Math.abs(c1.x - a.cam[0]) < 1e-6 && Math.abs(c1.z - a.cam[2]) < 1e-6, `the inset map did not slide as the view turned: ${JSON.stringify(c1)}`);
    await page.mouse.click(mm.x + mm.width / 2 + 20, mm.y + mm.height / 2 - 20);
    b = await state();
    const across = await page.evaluate(() => Number(/\d+/.exec(document.getElementById("minimap-scale").textContent)[0]));
    const perPx = across / Math.min(mm.width, mm.height);
    assert.ok(Math.abs(b.spot[0] - (a.cam[0] + 20 * perPx)) < 2 && Math.abs(b.spot[1] - (a.cam[2] - 20 * perPx)) < 2, `a click on the inset map looks at that spot: ${JSON.stringify(b.spot)} from ${a.cam}`);
    assert.ok(b.yaw === (await state()).yaw && Math.abs(b.cam[1] - a.cam[1]) < 1e-6, "from the same height, facing the same way");

    // Walk and back: the view opens again over where you stand, at 45, 260 m off.
    await page.locator("#scene").focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowUp");
    await page.keyboard.press("v");
    await page.waitForFunction(() => window.__ucd3d.player.state.mode === "walk");
    await page.keyboard.press("v");
    await page.waitForFunction(() => window.__ucd3d.player.state.mode === "over");
    b = await state();
    assert.ok(Math.abs(b.pitch - Math.PI / 4) < 1e-9 && Math.abs(b.dist - 260) < 1e-6, `opens at 45, 260 m off: ${JSON.stringify(b)}`);
    assert.ok(Math.abs(b.spot[0] - b.you[0]) < 1e-6 && Math.abs(b.spot[1] - b.you[1]) < 1e-6, `looking at where you stand: ${b.spot} vs ${b.you}`);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await t.test("Betty Irene Moore Hall: stone under white panels, its canopy on posts over the courtyard, identified as 2 floors from OSM", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const seen = await page.evaluate(() => {
      const { world, player, data } = window.__ucd3d;
      const box = {};
      world.scene.traverse((o) => {
        const n = o.userData && o.userData.design;
        if (typeof n === "string" && n.startsWith("Betty Irene Moore Hall")) {
          const bb = { min: Infinity, max: -Infinity };
          o.traverse((m) => { if (m.geometry) { m.geometry.computeBoundingBox(); bb.min = Math.min(bb.min, m.geometry.boundingBox.min.y); bb.max = Math.max(bb.max, m.geometry.boundingBox.max.y); } });
          box[n] = [bb.min, bb.max];
        }
      });
      // west of the building on the lawn, facing east at it
      const ring = data.buildings.find((b) => b.code === "D").footprints[0].ring;
      const minX = Math.min(...ring.map((p) => p[0]));
      player.leaveBuilding();
      player.teleport(minX - 25, 0);
      player.object.rotation.y = -Math.PI / 2;
      player.object.children[0].rotation.x = 0;
      return { box };
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    Object.assign(seen, await page.evaluate(() => {
      window.__ucd3d.picking.identifyAhead();
      return { title: document.getElementById("info-title").textContent, meta: document.getElementById("info-meta").textContent };
    }));
    const base = seen.box["Betty Irene Moore Hall · base"];
    const main = seen.box["Betty Irene Moore Hall · main"];
    const canopy = seen.box["Betty Irene Moore Hall · canopy"];
    assert.ok(base && main && canopy, JSON.stringify(seen.box));
    assert.ok(Math.abs(base[1] - 5) < 1e-3 && Math.abs(main[0] - 5) < 1e-3 && Math.abs(main[1] - 10) < 1e-3, `stone to 5 m, panels 5-10 m: ${base} ${main}`);
    assert.ok(Math.abs(canopy[0]) < 1e-3 && canopy[1] > 7 && canopy[1] < 8, `the canopy stands on posts from the ground to about 7.5 m: ${canopy}`);
    assert.strictEqual(seen.title, "Betty Irene Moore Hall", JSON.stringify(seen));
    assert.match(seen.meta, /2 floors \(OpenStreetMap\)/);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await t.test("overhead view: the map's name and its linked hint say how to move it, and switch back on Walk", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const read = () => page.evaluate(() => {
      const c = document.getElementById("scene");
      return { label: c.getAttribute("aria-label"), describedby: c.getAttribute("aria-describedby"), hint: document.getElementById("hint").textContent };
    });
    const walk = await read();
    assert.strictEqual(walk.describedby, "hint", "the hint describes the map");
    assert.match(walk.label, /first person/);
    await page.locator("#view-btn").click();
    const over = await read();
    assert.match(over.label, /overhead view/i);
    assert.match(over.label, /W, A, S and D move the camera the way it faces: W forward, S back, A left and D right\./);
    assert.doesNotMatch(over.label + over.hint, /north, west|N W S E/);
    assert.match(over.label, /arrow keys tilt and turn it/);
    assert.match(over.hint, /W A S D move forward, left, back, right/);
    assert.match(over.hint, /arrows tilt and turn/);
    await page.locator("#view-btn").click(); // now labelled "Walk"
    assert.strictEqual((await read()).label, walk.label, "back to the walking name");
    assert.deepStrictEqual(errors, []);
    await page.close();
  });
  await t.test("Shriners Hospital: a 2-storey curved front on the plaza, the 8-storey block behind it, identified from the plaza", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const seen = await page.evaluate(() => {
      const { world, player } = window.__ucd3d;
      const box = {};
      world.scene.traverse((o) => {
        const n = o.userData && o.userData.design;
        if (typeof n === "string" && n.startsWith("Shriners Hospital") && o.geometry) {
          o.geometry.computeBoundingBox();
          const b = o.geometry.boundingBox;
          box[n] = { minY: b.min.y, maxY: b.max.y, minX: b.min.x, maxX: b.max.x, minZ: b.min.z, maxZ: b.max.z };
        }
      });
      // in the plaza, at the centre of the curved front (OSM's quarter circle), facing it (south-east)
      player.leaveBuilding();
      player.teleport(-240, -137);
      player.object.rotation.y = (-3 * Math.PI) / 4; // forward = (-sin, -cos) = south-east
      player.object.children[0].rotation.x = 0;
      return { box };
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    Object.assign(seen, await page.evaluate(() => {
      window.__ucd3d.picking.identifyAhead();
      return { title: document.getElementById("info-title").textContent, meta: document.getElementById("info-meta").textContent };
    }));
    const front = seen.box["Shriners Hospital · front"];
    const main = seen.box["Shriners Hospital · main"];
    assert.ok(front && main, JSON.stringify(seen.box));
    assert.ok(Math.abs(front.minY) < 1e-3 && Math.abs(front.maxY - 8.4) < 1e-3, `the front: 2 storeys of 4.2 m from the ground: ${JSON.stringify(front)}`);
    assert.ok(Math.abs(main.maxY - 33.6) < 1e-3, `the block behind: 8 storeys: ${JSON.stringify(main)}`);
    assert.ok(front.maxX < -205 && front.maxZ < -105, `the front is the north-west corner, on the plaza: ${JSON.stringify(front)}`);
    assert.strictEqual(seen.title, "Shriners Hospital", JSON.stringify(seen));
    assert.match(seen.meta, /8 floors \(estimated\)/);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });
  // The owner, 2026-11-20: "Recheck the Medical Center parking structure (night image) nearest
  // Stockton Blvd." Parking Structure 3 (OSM way 198423271) was a plain 7-storey box.
  await t.test("Parking Structure 3: six open decks, two stair towers and three solar canopies on its roof, identified from Stockton Boulevard", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const seen = await page.evaluate(() => {
      const { world, player } = window.__ucd3d;
      const box = {};
      let glows = false;
      world.scene.traverse((o) => {
        const n = o.userData && o.userData.design;
        if (typeof n === "string" && n.startsWith("Parking Structure 3") && o.geometry) {
          o.geometry.computeBoundingBox();
          (box[n] = box[n] || []).push([o.geometry.boundingBox.min.y, o.geometry.boundingBox.max.y]);
          if (n.endsWith("· main")) glows = [].concat(o.material).some((m) => (world.themeTargets.designMats || []).includes(m));
        }
      });
      // on Stockton Boulevard, 25 m out from the garage's south-west face (the chamfer between
      // OSM vertices (-360.94,-230.36) and (-336.76,-195.38)), facing it (north-east)
      player.leaveBuilding();
      player.teleport(-369.4, -198.6);
      player.object.rotation.y = Math.atan2(-0.823, 0.569); // forward = (-sin, -cos) = (0.823, -0.569)
      player.object.children[0].rotation.x = 0;
      return { box, glows };
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    Object.assign(seen, await page.evaluate(() => {
      window.__ucd3d.picking.identifyAhead();
      return { title: document.getElementById("info-title").textContent, meta: document.getElementById("info-meta").textContent };
    }));
    const near = (a, b) => Math.abs(a - b) < 1e-3;
    const [main] = seen.box["Parking Structure 3 · main"] || [];
    assert.ok(main && near(main[0], 0) && near(main[1], 19.8), `six decks of 3.3 m from the ground: ${JSON.stringify(seen.box)}`);
    const towers = seen.box["Parking Structure 3 · stair tower"] || [];
    assert.strictEqual(towers.length, 2, JSON.stringify(seen.box));
    for (const [lo, hi] of towers) assert.ok(near(lo, 19.8) && near(hi, 24.3), `a tower rises from the roof deck: ${lo}-${hi}`);
    const panels = seen.box["Parking Structure 3 · solar canopy"] || [];
    assert.strictEqual(panels.length, 3, `three solar canopies: ${JSON.stringify(seen.box)}`);
    for (const [lo, hi] of panels) assert.ok(lo > 19.8 + 3 && near(hi, 24), `a canopy over the roof deck: ${lo}-${hi}`);
    const posts = seen.box["Parking Structure 3 · solar canopy posts"] || [];
    assert.ok(posts.length && near(posts[0][0], 19.8), `its posts stand on the roof deck: ${JSON.stringify(posts)}`);
    assert.ok(seen.glows, "the decks take the night glow, like every other building");
    assert.strictEqual(seen.title, "Parking 3 (hospital main)", JSON.stringify(seen));
    assert.match(seen.meta, /6 floors \(estimated\)/);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });
  // Checker, 2026-11-20: the card said "8 floors (estimated)" for the Medical Center's outline
  // and its Pavilion, where hospital.js draws 1 and 3 storeys; then "1 floor (floorplan)" for
  // the outline, which the floor plan does not say either (second pass). Where the crosshair
  // lands, the card names the top floor the plan shows there (Pavilion 3, Davis Tower 14),
  // and over the rest of the outline says its height is not mapped.
  await t.test("the Medical Center: identify names the floor plan's top floor where it is looked at, and says where the height is not mapped", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const rings = await page.evaluate(() => Object.fromEntries(window.__ucd3d.data.buildings.find((b) => b.code === "T").footprints.map((f) => [f.osmName, f.ring])));
    const inRing = ([x, z], ring) => {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, zi] = ring[i]; const [xj, zj] = ring[j];
        if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
      }
      return inside;
    };
    const views = [
      // west of the outline's west lobe, facing it (east): a one-storey wall
      { at: [-420, -300], yaw: -Math.PI / 2, pitch: 0, part: "UC Davis Medical Center", not: ["Surgery and Emergency Services Pavilion", "UC Davis Davis Tower", "UC Davis University Tower", "UC Davis East Wing"], says: "height not mapped, drawn one storey high" },
      // on X Street, facing the Pavilion (north)
      { at: [-170, -215], yaw: 0, pitch: 0, part: "Surgery and Emergency Services Pavilion", says: "top floor 3 (floorplan)" },
      // at the roundabout, looking up over the Pavilion at the Davis Tower (north)
      { at: [-220, -215], yaw: 0, pitch: 0.52, part: "UC Davis Davis Tower", says: "top floor 14 (floorplan)" },
    ];
    for (const v of views) {
      await page.evaluate((v) => {
        const { player } = window.__ucd3d;
        player.leaveBuilding();
        player.teleport(v.at[0], v.at[1]);
        player.object.rotation.y = v.yaw;
        player.object.children[0].rotation.x = v.pitch;
      }, v);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const seen = await page.evaluate(() => {
        const { picking } = window.__ucd3d;
        picking.identifyAhead();
        return { hit: picking.lastHit ? picking.lastHit() : null, title: document.getElementById("info-title").textContent, meta: document.getElementById("info-meta").textContent };
      });
      const why = `${v.part}: ${JSON.stringify(seen)}`;
      assert.strictEqual(seen.title, "Medical Center", why);
      assert.ok(seen.hit, why);
      assert.ok(inRing([seen.hit.x, seen.hit.z], rings[v.part]), `the crosshair is on ${why}`);
      for (const other of v.not || []) assert.ok(!inRing([seen.hit.x, seen.hit.z], rings[other]), `not on ${other}: ${why}`);
      assert.ok(seen.meta.includes(v.says), why);
      assert.ok(!/\d+ floors? \(/.test(seen.meta), `no storey count is claimed: ${why}`);
    }
    assert.deepStrictEqual(errors, []);
    await page.close();
  });
  // Checker, 2026-11-20: the real Medical Center was blank category-blue massing with no
  // helipads, while the finished California Tower beside it, white with two red-cross pads,
  // read as "the hospital". The Medical Center now has its own walls drawn in code (pale
  // walls, one band of windows per storey) and OSM's two rooftop helipads on the Davis Tower.
  await t.test("the Medical Center: walls with a window band per storey, OSM's two helipads on the Davis Tower roof", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const seen = await page.evaluate(() => {
      const { world, data } = window.__ucd3d;
      const pads = [];
      let walls = null;
      let massing = 0;
      world.scene.traverse((o) => {
        if (o.userData.hospitalPart === "helipad") {
          o.geometry.computeBoundingBox();
          const b = o.geometry.boundingBox;
          pads.push({ x: (b.min.x + b.max.x) / 2, y: b.max.y, z: (b.min.z + b.max.z) / 2, r: (b.max.x - b.min.x) / 2, map: !!o.material.map });
        }
        if (o.userData.hospitalPart === "massing") {
          massing++;
          const m = [].concat(o.material);
          walls = walls || { n: m.length, map: !!(m[1] && m[1].map), glows: (world.themeTargets.designMats || []).includes(m[1]) && !(world.themeTargets.designMats || []).includes(m[0]), repeatV: m[1] && m[1].map ? m[1].map.repeat.y : null };
        }
      });
      return { pads, walls, massing, floorH: data.hospital.floorH, want: data.hospital.helipads };
    });
    assert.ok(seen.massing > 13, `every floor ring and connector is drawn: ${seen.massing}`);
    assert.deepStrictEqual({ n: seen.walls.n, map: seen.walls.map, glows: seen.walls.glows }, { n: 2, map: true, glows: true }, JSON.stringify(seen.walls));
    assert.ok(Math.abs(-1 / seen.walls.repeatV - seen.floorH) < 1e-6, `one window band per ${seen.floorH} m storey: ${seen.walls.repeatV}`);
    assert.strictEqual(seen.pads.length, 2, JSON.stringify(seen.pads));
    for (const w of seen.want) {
      const p = seen.pads.find((q) => Math.hypot(q.x - w.x, q.z - w.z) < 0.5);
      assert.ok(p, `a helipad at OSM ${w.osmId}: ${JSON.stringify(seen.pads)}`);
      assert.ok(p.y > w.y && p.y < w.y + 0.5, `on the roof at ${w.y} m: ${p.y}`);
      assert.ok(Math.abs(p.r - w.radius) < 0.1 && p.map, JSON.stringify(p));
    }
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await t.test("the California Tower: only the slab is a building; its lot along X Street is not (owner, 2026-11-20)", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const seen = await page.evaluate(() => {
      const { index, data } = window.__ucd3d;
      const f = data.buildings.find((b) => b.name === "California Tower").footprints[0];
      const tower = f.design.parts[0].ring;
      const entries = index.entries.filter((e) => e.building && e.building.name === "California Tower");
      // a point in the site's south part (the former wing), and one in the slab
      const pip = (x, z, r) => { let i = false; for (let a = 0, b = r.length - 1; a < r.length; b = a++) { const [xa, za] = r[a]; const [xb, zb] = r[b]; if (za > z !== zb > z && x < ((xb - xa) * (z - za)) / (zb - za) + xa) i = !i; } return i; };
      const lot = [-120, -200];
      const slab = tower.reduce((m, p) => [m[0] + p[0] / tower.length, m[1] + p[1] / tower.length], [0, 0]);
      return {
        parts: f.design.parts.map((p) => p.role),
        lotInSite: pip(lot[0], lot[1], f.ring),
        lotIsBuilding: entries.some((e) => pip(lot[0], lot[1], e.ring)),
        slabIsBuilding: entries.some((e) => pip(slab[0], slab[1], e.ring)),
      };
    });
    assert.deepStrictEqual(seen.parts, ["tower"]);
    assert.ok(seen.lotInSite, "the test point is on the site");
    assert.strictEqual(seen.lotIsBuilding, false, "the lot is no building: nothing invisible stands there");
    assert.strictEqual(seen.slabIsBuilding, true);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await t.test("sonar measures to a building's nearest drawn part, and the California Tower's whole lot is fenced", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const seen = await page.evaluate(async () => {
      const { player, sonar, construction } = window.__ucd3d;
      // in the plaza, 4.8 m from Shriners' 2-storey front wall
      player.leaveBuilding();
      player.teleport(-230.5, -127.9);
      sonar.fire();
      await new Promise((r) => setTimeout(r, 300));
      const status = document.getElementById("status").textContent;
      // the lot's west end along X Street, outside the old traced fence but inside OSM's site
      const fenced = construction.zoneAt(-160, -185) != null;
      player.teleport(-200, -185);
      for (let k = 0; k < 60; k++) player.nudgeTo(player.object.position.x + 0.5, -185);
      return { status, fenced, reached: player.object.position.x };
    });
    const m = /Shriners Hospital, (\d+) metres?/.exec(seen.status);
    assert.ok(m, `sonar names Shriners: ${seen.status}`);
    assert.ok(Number(m[1]) <= 6, `to its front wall, not the block behind it: ${seen.status}`);
    assert.ok(seen.fenced, "the lot's west end is inside the fence");
    assert.ok(seen.reached < -177, `the fence stops the walker at the site's west edge (x -178): ${seen.reached}`);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  // The owner, 2026-11-21: in the overhead view, the heading 0-360 along the top (0 north, 90 east,
  // the way the camera faces, N E S W marked) and the pitch 0-90 on the side (0 straight down at
  // the map, 90 level with the horizon, 45 halfway), opening at 45.
  await t.test("overhead view: a heading strip on top and a pitch scale on the side, opening at 45, clear of the menu and the map", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const read = async () => {
      await frames();
      return page.evaluate(() => {
        const { overhead } = window.__ucd3d;
        const $ = (id) => document.getElementById(id);
        const box = (id) => { const r = $(id).getBoundingClientRect(); return r.width && r.height ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null; };
        return {
          hidden: $("gauges").hidden, heading: $("heading-value").textContent, pitch: $("pitch-value").textContent,
          text: $("gauge-text").textContent, status: $("status").textContent,
          strip: box("heading-strip"), scale: box("pitch-scale"), hud: box("hud"), map: box("minimap"),
          pe: getComputedStyle($("gauges")).pointerEvents, yaw: overhead.yaw, p: overhead.pitch,
          live: [$("gauges"), ...$("gauges").querySelectorAll("*")].filter((el) => el.getAttribute("aria-live") || /status|alert|log/.test(el.getAttribute("role") || "")).length,
        };
      });
    };
    const num = (t) => Number(/-?\d+/.exec(t)[0]);
    const turned = (a, b) => ((num(b) - num(a) + 540) % 360) - 180; // signed change, across north
    const hits = (a, b) => a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

    let g = await read();
    assert.strictEqual(g.hidden, true, "no gauges while walking");
    await page.locator("#view-btn").click();
    g = await read();
    assert.strictEqual(g.hidden, false, "the gauges show in the overhead view");
    assert.ok(g.strip && g.scale, `both drawn at 1100 x 760: ${JSON.stringify(g)}`);
    assert.ok(g.strip.top < 30, "the heading strip runs along the top");
    assert.ok(g.scale.right > 1100 - 30 || g.scale.left < 30, "the pitch scale stands at a side");
    assert.strictEqual(g.pe, "none", "never in the way of a drag");
    assert.ok(Math.abs(g.p - Math.PI / 4) < 1e-9, `opens at pitch 45: ${g.p}`);
    assert.strictEqual(num(g.pitch), 45, g.pitch);
    assert.match(g.text, /Pitch 45 degrees/);
    assert.match(g.status, /pitch 45/i, "the spoken line says it as the view opens");
    assert.strictEqual(g.live, 0, "the gauges are no live region: #status stays the one voice");

    // Turning left (the left arrow, Q) is counter-clockwise: the heading falls; right, it rises.
    await page.keyboard.press("ArrowLeft");
    let h = await read();
    assert.ok(turned(g.heading, h.heading) < -5, `left arrow: ${g.heading} -> ${h.heading}`);
    await page.keyboard.press("q");
    const q = await read();
    assert.ok(turned(h.heading, q.heading) < -5, `Q: ${h.heading} -> ${q.heading}`);
    await page.keyboard.press("ArrowRight");
    h = await read();
    assert.ok(turned(q.heading, h.heading) > 5, `right arrow: ${q.heading} -> ${h.heading}`);
    // the shown heading is the way the camera faces, clockwise from north
    const facing = await page.evaluate(() => {
      const { world, overhead } = window.__ucd3d;
      const d = { x: overhead.focus.x - world.camera.position.x, z: overhead.focus.z - world.camera.position.z };
      return ((Math.atan2(d.x, -d.z) * 180) / Math.PI + 360) % 360;
    });
    assert.ok(Math.abs(((num(h.heading) - facing + 540) % 360) - 180) <= 0.5, `${h.heading} vs the camera's facing ${facing}`);
    assert.match(h.text, new RegExp(`heading ${num(h.heading)} degrees`));
    // W moves the view forward and keeps the heading.
    await page.keyboard.press("w");
    const w = await read();
    assert.strictEqual(w.heading, h.heading, "W keeps the heading");
    // Up looks up, toward the horizon (toward 90); down looks down, toward the ground (toward 0).
    await page.keyboard.press("ArrowUp");
    const up = await read();
    assert.ok(num(up.pitch) > 45, `up arrow: ${up.pitch}`);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    const down = await read();
    assert.ok(num(down.pitch) < 45, `down arrow: ${down.pitch}`);
    for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowDown");
    const top = await read();
    assert.ok(num(top.pitch) >= 0 && num(top.pitch) <= 2, `close to straight down at the end of the scale: ${top.pitch}`);
    for (let i = 0; i < 14; i++) await page.keyboard.press("ArrowUp");
    const level = await read();
    assert.ok(num(level.pitch) >= 80 && num(level.pitch) < 90, `toward the horizon, short of level: ${level.pitch}`);
    // H says it on request.
    await page.keyboard.press("h");
    assert.strictEqual((await read()).status, level.text, "H reads the heading and pitch aloud");

    // Clear of the panel and the inset map, in both corners, at desktop, phone and short sizes.
    for (const [vw, vh] of [[1100, 760], [375, 812], [800, 300]]) {
      await page.setViewportSize({ width: vw, height: vh });
      // On a window this short the inset map steps aside to its Show map button until the
      // visitor chooses (tools/test/hud.browser.test.js); opened by choice, the gauges clear it.
      if (vh < 340) {
        await page.locator("#minimap-show").click(); // waits for it: the map steps aside on the resize
        await page.locator("#scene").focus();
      }
      for (const corner of ["first", "moved"]) {
        if (corner === "moved") { await page.locator("#minimap-move").click(); await page.locator("#scene").focus(); }
        await page.waitForTimeout(400); // the gauges re-measure the panel and the map a few times a second
        g = await read();
        const at = `${vw} x ${vh}, map ${corner}`;
        for (const gauge of [g.strip, g.scale]) {
          if (!gauge) continue;
          assert.ok(gauge.left >= 0 && gauge.top >= 0 && gauge.right <= vw && gauge.bottom <= vh, `${at}: on screen ${JSON.stringify(gauge)}`);
          assert.ok(!hits(gauge, g.hud), `${at}: clear of the panel ${JSON.stringify(gauge)} ${JSON.stringify(g.hud)}`);
          assert.ok(!hits(gauge, g.map), `${at}: clear of the inset map ${JSON.stringify(gauge)} ${JSON.stringify(g.map)}`);
        }
        assert.ok(!hits(g.strip, g.scale), `${at}: the two don't overlap`);
        if (vw === 1100) assert.ok(g.strip && g.scale, `${at}: both drawn`);
      }
      await page.locator("#minimap-move").click(); // back to where it started
      await page.locator("#scene").focus();
    }
    await page.setViewportSize({ width: 1100, height: 760 });

    // SC 1.4.12: with the text-spacing overrides on, the pitch title and the heading readout keep all their text.
    // (set through each element's style: the page's CSP refuses an injected <style>)
    await page.evaluate(() => {
      for (const el of document.querySelectorAll("#gauges *")) {
        for (const [k, v] of [["line-height", "1.5"], ["letter-spacing", "0.12em"], ["word-spacing", "0.16em"]]) el.style.setProperty(k, v, "important");
      }
    });
    await page.waitForTimeout(400);
    const clipped = await page.evaluate(() => [...document.querySelectorAll("#gauges .ps-head, #gauges .hs-readout")]
      .filter((el) => el.getClientRects().length && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1))
      .map((el) => `${el.className}: ${el.textContent} (${el.scrollWidth} x ${el.scrollHeight} in ${el.clientWidth} x ${el.clientHeight})`));
    assert.deepStrictEqual(clipped, [], "no gauge text clipped under text-spacing overrides");
    if (process.env.GAUGE_SHOTS) await page.screenshot({ path: path.join(process.env.GAUGE_SHOTS, "gauges-spacing.png") });

    if (AXE) {
      await page.evaluate(fs.readFileSync(path.join(AXE, "axe.min.js"), "utf8"));
      const found = await page.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }, resultTypes: ["violations"] })
        .then((r) => r.violations.map((v) => `${v.id} x${v.nodes.length}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`)));
      assert.deepStrictEqual(found, [], "the overhead view with its gauges");
    }

    await page.locator("#view-btn").click();
    assert.strictEqual((await read()).hidden, true, "hidden again on walking");
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  // The palette's street was lifted off the dark ground (the inset map draws those colours as they
  // are), but the scene multiplies them by the night's dim lights: drawn, a street was still
  // 1.04:1 on the ground against 1.7:1 by day (2026-12-27). This reads the pixels the scene draws.
  await t.test("the dark theme: a street, a service road and a car park are drawn as far off the ground as by day, and darker than a footpath", async () => {
    const { page, errors } = await open({ site: false });
    await enter(page);
    await page.locator("#view-btn").click();
    /** The colours drawn for one kind of surface and for the ground beside it, looking straight down. */
    const drawn = (theme, kind) => page.evaluate(async ([theme, kind]) => {
      const { world, overhead } = window.__ucd3d;
      world.applyTheme(theme);
      const mat = world.themeTargets.surfaceMats[kind];
      const hidden = [];
      let mesh = null;
      world.scene.traverse((o) => {
        if (!o.material) return;
        if (o.material === mat) mesh = mesh || o;
        else if (o.material !== world.groundMat && o.visible) { o.visible = false; hidden.push(o); }
      });
      // the middle of one of its triangles, a little way into the surface
      const pos = mesh.geometry.attributes.position;
      const idx = mesh.geometry.index;
      const at = (i) => mesh.localToWorld(world.camera.position.clone().fromBufferAttribute(pos, idx ? idx.getX(i) : i));
      const [a, b, c] = [at(0), at(1), at(2)];
      overhead.setPitch(Math.PI / 2);
      overhead.lookAt((a.x + b.x + c.x) / 3, (a.z + b.z + c.z) / 3, 150);
      world.renderer.render(world.scene, world.camera);
      const gl = world.renderer.getContext();
      const [w, h] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      for (const o of hidden) o.visible = true;
      const rgb = (i) => [px[i], px[i + 1], px[i + 2]];
      const surface = rgb(4 * (Math.floor(h / 2) * w + Math.floor(w / 2)));
      const counts = new Map();
      for (let i = 0; i < px.length; i += 4) {
        const far = Math.max(Math.abs(px[i] - surface[0]), Math.abs(px[i + 1] - surface[1]), Math.abs(px[i + 2] - surface[2])) > 3;
        if (far) { const k = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; counts.set(k, (counts.get(k) || 0) + 1); }
      }
      const top = [...counts].sort((x, y) => y[1] - x[1])[0];
      return { surface, ground: top ? [top[0] >> 16, (top[0] >> 8) & 255, top[0] & 255] : null };
    }, [theme, kind]);
    const lum = ([r, g, b]) => [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const foot = await drawn("dark", "foot");
    for (const kind of ["street", "service", "parking"]) {
      const day = await drawn("light", kind);
      const night = await drawn("dark", kind);
      assert.ok(day.ground && night.ground, `${kind}: the ground is in the picture`);
      const [d, n] = [ratio(day.surface, day.ground), ratio(night.surface, night.ground)];
      assert.ok(n >= d, `${kind}: drawn ${n.toFixed(2)}:1 on the ground at night (${night.surface} on ${night.ground}), ${d.toFixed(2)}:1 by day (${day.surface} on ${day.ground})`);
      assert.ok(lum(night.surface) < lum(foot.surface), `${kind} (${night.surface}) is still darker than a footpath (${foot.surface})`);
    }
    assert.deepStrictEqual(errors, []);
    await page.close();
  });
});
