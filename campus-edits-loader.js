// Getting the published edits (campus-edits.js) from the site, for a map that is loading, and
// noticing later that they have changed, for a map that is open.
//
// SHARED, WORD FOR WORD, by every map that takes edits, 2D and 3D. A classic script
// (window.CampusEditsLoader) and a CommonJS module (node tests).
//
// The rules, the same on every map:
//   - The address comes from the build's own settings file, never from the visitor. With no
//     address there is nothing to ask ("off").
//   - The map never waits long and never fails because of this: a slow, broken or unreadable
//     answer means the map opens on its release's own data and says so ("failed").
//   - "Not found" means edits are switched off for this map: the release's data, and nothing
//     said ("none").
//   - What arrives is read by the strict reader again, here, before anything uses it.
//   - A map that is open never changes by itself. watch() only tells the map there is
//     something newer; the map offers a Reload button (SC 2.2.2: the visitor stays in control).
(function (root, factory) {
  var api = factory(root);
  if (typeof module === "object" && module && module.exports) { module.exports = api; return; }
  Object.defineProperty(root, "CampusEditsLoader", { value: api, enumerable: true });
})(typeof window !== "undefined" ? window : this, function (root) {
  "use strict";

  var LOAD_WITHIN_MS = 4000;
  var CHECK_EVERY_MS = 5 * 60 * 1000;
  var MAX_BYTES = 512 * 1024; // far above any document the reader's limits allow
  var HASH = /^[0-9a-f]{64}$/;

  // The same words on every map.
  var WORDS = Object.freeze({
    failed: "The latest closures could not be loaded. Directions may cross a closed area.",
    changed: "The map has changed. Reload to see the changes.",
    route: "Your route may now cross a closed area.",
    reload: "Reload map",
  });

  var off = function () { return { status: "off", doc: null, version: null, hash: null }; };
  var failed = function (reason) { return { status: "failed", doc: null, version: null, hash: null, reason: reason }; };

  /**
   * Ask the site for the published edits. Never rejects and never takes longer than timeoutMs.
   * @param {object} opts
   * @param {string|null} opts.url the same-origin address from the build's settings, or null
   * @param {object} opts.edits the CampusEdits reader
   * @param {object} [opts.bounds] the area the map can draw, in metres ({x0, x1, z0, z1})
   * @param {Function} [opts.fetchImpl]
   * @param {number} [opts.timeoutMs]
   * @returns {Promise<{status: "off"|"none"|"ok"|"failed", doc: object|null, version: number|null, hash: string|null, reason?: string}>}
   */
  function load(opts) {
    var url = opts && opts.url;
    if (!url) return Promise.resolve(off());
    var fetchImpl = opts.fetchImpl || root.fetch;
    var timeoutMs = opts.timeoutMs || LOAD_WITHIN_MS;
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;
    var late = new Promise(function (resolve) {
      timer = setTimeout(function () {
        if (controller) controller.abort();
        resolve(failed("no answer in " + timeoutMs + " ms"));
      }, timeoutMs);
    });
    var asked = Promise.resolve()
      .then(function () {
        // no-store: the answer is the live version, never a copy kept by the browser
        return fetchImpl(url, { cache: "no-store", credentials: "same-origin", headers: { Accept: "application/json" }, signal: controller ? controller.signal : undefined });
      })
      .then(function (response) {
        if (response.status === 404) return { status: "none", doc: null, version: null, hash: null };
        if (!response.ok) return failed("HTTP " + response.status);
        return readCapped(response, controller).then(function (body) {
          if (body == null) return failed("too large");
          var value;
          try { value = JSON.parse(body); } catch (e) { return failed("not JSON"); }
          if (!value || typeof value !== "object" || Array.isArray(value)) return failed("not an object");
          if (!Number.isInteger(value.version) || value.version < 0) return failed("no version");
          if (typeof value.hash !== "string" || !HASH.test(value.hash)) return failed("no hash");
          var read = opts.edits.parse(value.doc, { bounds: opts.bounds });
          if (!read.ok) return failed("refused: " + read.errors.slice(0, 3).join("; "));
          return { status: "ok", doc: read.doc, version: value.version, hash: value.hash };
        });
      })
      .catch(function (err) { return failed((err && err.message) || "the request failed"); });
    return Promise.race([asked, late]).then(function (result) {
      clearTimeout(timer);
      return result;
    });
  }

  /**
   * The answer's text, read in pieces and given up as soon as it passes MAX_BYTES (the request
   * is then cancelled): a body far larger than any document, or one that unpacks to it, never
   * fills the browser's memory. Null when it was too large. Where a response cannot be read in
   * pieces (an old browser, a test double) the length it declares is checked first.
   */
  function readCapped(response, controller) {
    var reader = response.body && typeof response.body.getReader === "function" ? response.body.getReader() : null;
    if (!reader) {
      var declared = response.headers && typeof response.headers.get === "function" ? Number(response.headers.get("Content-Length")) : NaN;
      if (declared > MAX_BYTES) return Promise.resolve(null);
      return response.text().then(function (body) { return body.length > MAX_BYTES ? null : body; });
    }
    var decoder = new TextDecoder("utf-8");
    var parts = [];
    var bytes = 0;
    var next = function () {
      return reader.read().then(function (step) {
        if (step.done) { parts.push(decoder.decode()); return parts.join(""); }
        bytes += step.value.byteLength;
        if (bytes > MAX_BYTES) {
          if (controller) controller.abort();
          return Promise.resolve(reader.cancel()).then(function () { return null; }, function () { return null; });
        }
        parts.push(decoder.decode(step.value, { stream: true }));
        return next();
      });
    };
    return next();
  }

  /**
   * What a map is showing, as one comparable string: the published version (when it holds
   * anything), and which closures
   * are in force today. It changes when a new version is published and when a dated closure
   * starts or ends, which are the two things an open map cannot show without a reload.
   * @param {object} result what load() answered
   * @param {Array} closures the combined closures (CampusEdits.combine)
   * @param {object} edits the CampusEdits reader
   * @param {string} [today] the campus day
   */
  function signature(result, closures, edits, today) {
    var inForce = (closures || []).filter(function (z) { return edits.isInForce(z, today); }).map(function (z) { return z.id; }).sort();
    // What is shown, not how the request went: a failed load, edits switched off and an empty
    // published document all show the release's own closures, so they are one signature.
    var doc = result && result.status === "ok" ? result.doc : null;
    var published = doc && ((doc.closures || []).length || (doc.events || []).length) ? "v" + result.version + ":" + result.hash : "release";
    return published + "|" + inForce.join(",");
  }

  /**
   * Tell an open map, once, that what it shows is out of date. Checks when the tab comes back
   * into view and every five minutes while it is in view. A check that fails says nothing.
   * @param {object} opts
   * @param {Function} opts.check () => Promise<string|null>: the signature now, or null if it cannot be known
   * @param {string} opts.showing the signature of what the map loaded
   * @param {Function} opts.onChange called once; watching then stops
   * @param {object} [opts.doc] document (for visibility)
   * @param {number} [opts.everyMs]
   * @returns {{ stop: Function, checkNow: Function }}
   */
  function watch(opts) {
    var doc = opts.doc || root.document;
    var everyMs = opts.everyMs || CHECK_EVERY_MS;
    var done = false;
    var busy = false;
    var visible = function () { return !doc || doc.visibilityState !== "hidden"; };
    var stop = function () {
      done = true;
      clearInterval(timer);
      if (doc && doc.removeEventListener) doc.removeEventListener("visibilitychange", onVisible);
    };
    var checkNow = function () {
      if (done || busy) return Promise.resolve(false);
      busy = true;
      return Promise.resolve()
        .then(opts.check)
        .then(function (now) {
          busy = false;
          if (done || now == null || now === opts.showing) return false;
          stop();
          opts.onChange();
          return true;
        })
        .catch(function () { busy = false; return false; });
    };
    var onVisible = function () { if (visible()) checkNow(); };
    var timer = setInterval(function () { if (visible()) checkNow(); }, everyMs);
    if (doc && doc.addEventListener) doc.addEventListener("visibilitychange", onVisible);
    return { stop: stop, checkNow: checkNow };
  }

  /** The area a map can draw, in metres, from a site data file's 2D frame (meta.frame2d) and its drawing size. */
  function boundsOf(frame2d, width, height) {
    if (!frame2d || !(frame2d.metresPerUnit > 0)) return null;
    return { x0: frame2d.x0, z0: frame2d.z0, x1: frame2d.x0 + width * frame2d.metresPerUnit, z1: frame2d.z0 + height * frame2d.metresPerUnit };
  }

  return Object.freeze({ load: load, watch: watch, signature: signature, boundsOf: boundsOf, WORDS: WORDS, LOAD_WITHIN_MS: LOAD_WITHIN_MS, CHECK_EVERY_MS: CHECK_EVERY_MS });
});
