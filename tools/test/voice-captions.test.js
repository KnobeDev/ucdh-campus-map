// The voice where nothing can speak (3d/speech.js) and the caption line (3d/captions.js).
//
// A device with no speech engine (an in-app browser, Linux with no speech service) left the
// Voice button reading "Voice on" and the captions empty: with the voice "on", a caption came
// only from the voice starting a line, which never happened (2026-12-26). The real modules run
// here against a fake window.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");

const SPEECH = pathToFileURL(path.join(__dirname, "..", "..", "3d", "speech.js")).href;
const CAPTIONS = pathToFileURL(path.join(__dirname, "..", "..", "3d", "captions.js")).href;
const GLOBALS = ["window", "speechSynthesis", "SpeechSynthesisUtterance", "addEventListener", "localStorage", "matchMedia"];

/** Run fn with the browser globals speech.js and captions.js read; put back what was there. */
async function withBrowser({ voices, stored = {} }, fn) {
  const before = GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const spoken = [];
  const synth = voices === null ? null : { getVoices: () => voices, addEventListener() {}, cancel() {}, speak: (u) => spoken.push(u) };
  const win = { ...(synth ? { speechSynthesis: synth } : {}) };
  const set = (k, value) => Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
  set("window", win);
  if (synth) set("speechSynthesis", synth); else delete globalThis.speechSynthesis;
  set("SpeechSynthesisUtterance", class { constructor(text) { this.text = text; } });
  set("addEventListener", () => {});
  set("localStorage", { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = String(v); } });
  set("matchMedia", () => ({ matches: false }));
  try { return await fn({ spoken }); } finally {
    for (const [k, d] of before) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
}
const settle = () => new Promise((done) => setTimeout(done, 5));

test("voice: with no speech engine the voice is off, whatever was saved, and cannot be switched on", async () => {
  await withBrowser({ voices: null, stored: { "ucdh3d-voice": "on" } }, async () => {
    const { createSpeech } = await import(SPEECH);
    const unheard = [];
    const speech = createSpeech({ engine: "device", onUnheard: (t) => unheard.push(t) });
    assert.strictEqual(speech.supported, false);
    assert.strictEqual(speech.enabled, false, "so the button reads Voice off and every line is captioned as with the voice off");
    speech.setEnabled(true, false);
    assert.strictEqual(speech.enabled, false);
    speech.speak("Wall — no way through here.");
    await settle();
    assert.deepStrictEqual(unheard, [], "the voice-off caption already covers it");
  });
});

test("voice: on, with a speech engine that has no voice, each line is handed over to be captioned, and still offered to the engine", async () => {
  await withBrowser({ voices: [] }, async ({ spoken }) => {
    const { createSpeech } = await import(SPEECH);
    const unheard = [];
    const started = [];
    const speech = createSpeech({ engine: "device", onUnheard: (t) => unheard.push(t), onStart: (t) => started.push(t) });
    assert.strictEqual(speech.enabled, true);
    speech.speak("Medical Center, 20 metres ahead.");
    speech.speak("Sonar line.", { interrupt: false, tag: "sonar" });
    assert.deepStrictEqual(unheard, ["Medical Center, 20 metres ahead.", "Sonar line."]);
    await settle();
    assert.deepStrictEqual(spoken.map((u) => u.text), ["Medical Center, 20 metres ahead.", "Sonar line."], "a voice that arrives late still speaks");
    assert.deepStrictEqual(started, [], "nothing claimed to be heard");
  });
});

test("voice: on, with a voice to speak with, nothing is captioned ahead of the voice", async () => {
  await withBrowser({ voices: [{ lang: "en-US", name: "Samantha" }] }, async ({ spoken }) => {
    const { createSpeech } = await import(SPEECH);
    const unheard = [];
    const speech = createSpeech({ engine: "device", onUnheard: (t) => unheard.push(t) });
    speech.speak("Walking view.");
    await settle();
    assert.deepStrictEqual(unheard, []);
    assert.strictEqual(spoken.length, 1);
    speech.setEnabled(false, false);
    speech.speak("Not said.");
    await settle();
    assert.deepStrictEqual(unheard, [], "off is off: main.js captions the announcement itself");
    assert.strictEqual(spoken.length, 1);
  });
});

// ---- the caption line ----

function captionParts() {
  const el = { hidden: true, textContent: "", classList: { add() {}, remove() {} } };
  const label = { textContent: "" };
  const button = { setAttribute() {}, querySelector: () => label, addEventListener() {} };
  return { el, button };
}

test("captions: a line shown for a time is not cut short when the voice lets go of an earlier one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await withBrowser({ voices: [] }, async () => {
    const { createCaptions } = await import(CAPTIONS);
    const { el, button } = captionParts();
    const captions = createCaptions(el, button);
    captions.show("Sonar: Medical Center, 20 metres, ahead.", { holdMs: 6000 });
    captions.end(); // the engine cancelling, or failing, the line before
    t.mock.timers.tick(1500 + 200 + 50);
    assert.strictEqual(el.hidden, false, "still up after the 1.5 s a finished line lingers");
    assert.strictEqual(el.textContent, "Sonar: Medical Center, 20 metres, ahead.");
    t.mock.timers.tick(6000);
    t.mock.timers.tick(250); // its fade
    assert.strictEqual(el.hidden, true, "and gone when its own time is up");
    // a line the voice is saying still ends with the voice
    captions.show("Walking view.");
    captions.end();
    t.mock.timers.tick(1500);
    t.mock.timers.tick(250);
    assert.strictEqual(el.hidden, true);
  });
});

// A caption steps down from the collapsed menu when it would lie over it: the overhead view's
// Zoom, Turn and Tilt buttons make the menu as wide as a small window, and the long overhead
// announcement was drawn over them (2026-12-27).
test("captions: the room a caption leaves the collapsed menu", async () => {
  const { hudClear } = await import(CAPTIONS);
  const hud = { left: 12, top: 12, right: 308, bottom: 122 };
  const over = { left: 12, top: 27, right: 308, bottom: 225 };
  assert.strictEqual(hudClear({ hud, caption: over, gap: 12 }), 134, "from the screen's top to the menu's bottom and a gap");
  assert.strictEqual(hudClear({ hud: { ...hud, right: 121 }, caption: { left: 211, top: 12, right: 308, bottom: 244 }, gap: 12 }), 0, "a caption beside the menu keeps its whole column");
  assert.strictEqual(hudClear({ hud: { ...hud, right: 121 }, caption: { left: 125, top: 12, right: 308, bottom: 244 }, gap: 12 }), 134, "nearer than the gap counts as over it");
  assert.strictEqual(hudClear({ hud: null, caption: over, gap: 12 }), 0, "no collapsed menu, nothing to clear");
  assert.strictEqual(hudClear({ hud, caption: null, gap: 12 }), 0);
});
