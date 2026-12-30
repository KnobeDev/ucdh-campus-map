// Published edits to a campus map: closures (construction) and events an admin adds on the
// site, and how a map combines them with the closures its own release ships.
//
// SHARED, WORD FOR WORD, by every map that takes edits (the UC Davis Health map and the UC
// Davis campus map) and by the site's server and editor, so that all of them accept, refuse
// and combine a document the same way. It therefore knows nothing of any one map: positions
// are metres ([x east, z south]) in the map's own open frame, and the caller says what area
// that frame covers. Pure: no DOM, no network, no storage, and no input is ever modified.
//
// A classic script (window.CampusEdits) and a CommonJS module (node tests, build tools).
//
// The document (schema 1):
//   { schema: 1,
//     closures: [ { id, name, notes, startDate, endDate, endYearOnly, affects: [codes],
//                   ring: [[x, z], ...], replaces: { id, shippedHash } }      an added closure, or a
//                 { id, replaces: { id, shippedHash }, removed: true } ],     shipped one changed / switched off
//     events:   [ { id, title, note, starts, ends, place } ] }
//
// Dates are campus calendar days ("2027-02-01"); event times are campus wall-clock minutes
// ("2027-03-14T09:00"). A closure is in force when start <= today <= end.
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module && module.exports) { module.exports = api; return; }
  Object.defineProperty(root, "CampusEdits", { value: api, enumerable: true }); // not reassignable
})(typeof window !== "undefined" ? window : this, function () {
  "use strict";

  var SCHEMA = 1;
  var CAMPUS_ZONE = "America/Los_Angeles"; // both campuses
  var PACIFIC_STANDARD_MS = -8 * 3600 * 1000; // used only where the zone cannot be named
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var INSIDE_FRACTION = 0.5; // of a building outline's corners and centre inside a closure: it is a building site

  var LIMITS = Object.freeze({
    closures: 40,
    events: 60,
    corners: 200,        // per closure
    cornersTotal: 2000,
    minArea: 25,         // square metres, per closure
    maxArea: 20000,
    maxAreaTotal: 60000,
    maxPerimeter: 1500,  // metres, per closure: a fence is drawn along every metre of it
    maxPerimeterTotal: 8000,
    affects: 12,
    name: 80,            // characters
    notes: 300,
  });

  var CLOSURE_ID = /^cz_[a-z0-9]{3,24}$/;
  var SHIPPED_ID = /^cz_[a-z0-9_]{1,40}$/;
  var EVENT_ID = /^ev_[a-z0-9]{3,24}$/;
  var CODE = /^[A-Za-z0-9_-]{1,12}$/;
  var PLACE = /^[A-Za-z0-9_-]{1,40}$/;
  var HASH = /^[0-9a-f]{16}$/;
  var DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
  var MINUTE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
  // Control characters, and the marks that reorder or hide text (a name must read as it is stored).
  // Never in a name, a note or a title: control characters, every format character (the
  // direction overrides and marks, zero-width characters, the soft hyphen, tag characters), line
  // and paragraph separators, lone surrogates, private-use code points, the code points that are
  // never characters, and the letters that draw as blank space. What is stored is then what is
  // seen and what is read out. Not "unassigned" (Cn): that depends on how new the browser is, and
  // an older one would refuse a whole document for a letter or an emoji the server knows.
  var UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Noncharacter_Code_Point}\u115f\u1160\u2800\u3164\uffa0]/u;
  var SOME_TEXT = /[\p{L}\p{N}]/u; // a needed text has a letter or a digit in it

  var isObject = function (v) { return !!v && typeof v === "object" && !Array.isArray(v); };

  // ---------- calendar ----------

  function validDay(s) {
    var m = typeof s === "string" && DAY.exec(s);
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1) return false;
    return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
  }

  function validMinute(s) {
    var m = typeof s === "string" && MINUTE.exec(s);
    return !!m && validDay(s.slice(0, 10)) && +m[4] <= 23 && +m[5] <= 59;
  }

  var campusClock = null;
  /** Now on the campus's own clock, as "YYYY-MM-DDTHH:MM", wherever the visitor is. */
  function campusNow(now) {
    now = now || new Date();
    try {
      campusClock = campusClock || new Intl.DateTimeFormat("en-CA", {
        timeZone: CAMPUS_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      });
      var part = {};
      campusClock.formatToParts(now).forEach(function (p) { part[p.type] = p.value; });
      return part.year + "-" + part.month + "-" + part.day + "T" + part.hour + ":" + part.minute;
    } catch (e) {
      return new Date(now.getTime() + PACIFIC_STANDARD_MS).toISOString().slice(0, 16);
    }
  }
  /** Today on the campus's own calendar, as "YYYY-MM-DD". */
  function campusToday(now) { return campusNow(now).slice(0, 10); }

  /** "2027-02-01" -> "1 February 2027"; anything else -> null. */
  function longDate(day) {
    if (!validDay(day)) return null;
    return +day.slice(8, 10) + " " + MONTHS[+day.slice(5, 7) - 1] + " " + day.slice(0, 4);
  }

  /** "2027-03-14T09:00" -> "14 March 2027, 9:00 am"; anything else -> null. */
  function longMinute(minute) {
    if (!validMinute(minute)) return null;
    var h = +minute.slice(11, 13);
    return longDate(minute.slice(0, 10)) + ", " + (h % 12 || 12) + ":" + minute.slice(14, 16) + (h < 12 ? " am" : " pm");
  }

  /**
   * Where a closure stands on a campus day: "upcoming" (not started: it blocks nothing),
   * "active" (in force: start <= today <= end) or "ended". No start means already started; no
   * end means until it is removed.
   */
  function closureState(zone, today) {
    today = today || campusToday();
    if (zone && zone.endDate && zone.endDate < today) return "ended";
    if (zone && zone.startDate && zone.startDate > today) return "upcoming";
    return "active";
  }
  var isInForce = function (zone, today) { return closureState(zone, today) === "active"; };

  /** Where an event stands at a campus minute: "upcoming", "on" or "ended" (at its end minute). */
  function eventState(event, now) {
    now = now || campusNow();
    if (event.ends <= now) return "ended";
    return event.starts > now ? "upcoming" : "on";
  }

  /** When a closure ends, as visitors read it: "30 June 2027", the year alone, or null for no end. */
  function untilText(zone) {
    if (!zone || !validDay(zone.endDate)) return null;
    return zone.endYearOnly ? zone.endDate.slice(0, 4) : longDate(zone.endDate);
  }

  /** One line on a closure's dates: "Starts on 1 February 2027, until 30 June 2027", "until 2030", "until further notice". */
  function datesText(zone, today) {
    var until = untilText(zone);
    if (closureState(zone, today) === "upcoming") return "Starts on " + longDate(zone.startDate) + (until ? ", until " + until : "");
    return "until " + (until || "further notice");
  }

  /** One line on an event's times: "14 March 2027, 9:00 am to 3:00 pm", or to the full end when it ends another day. */
  function eventTimesText(event) {
    var from = longMinute(event.starts);
    var to = longMinute(event.ends);
    if (!from || !to) return "";
    return from + " to " + (event.starts.slice(0, 10) === event.ends.slice(0, 10) ? to.slice(to.indexOf(", ") + 2) : to);
  }

  // ---------- geometry (rings are [[x, z], ...] in metres, not closed) ----------

  function area(ring) {
    var a = 0;
    for (var i = 0; i < ring.length; i++) {
      var p = ring[i], q = ring[(i + 1) % ring.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return Math.abs(a) / 2;
  }

  function centroid(ring) {
    var a = 0, cx = 0, cz = 0, n = ring.length;
    for (var i = 0; i < n; i++) {
      var p = ring[i], q = ring[(i + 1) % n];
      var f = p[0] * q[1] - q[0] * p[1];
      a += f; cx += (p[0] + q[0]) * f; cz += (p[1] + q[1]) * f;
    }
    if (Math.abs(a) < 1e-9) {
      return [ring.reduce(function (s, p) { return s + p[0]; }, 0) / n, ring.reduce(function (s, p) { return s + p[1]; }, 0) / n];
    }
    return [cx / (3 * a), cz / (3 * a)];
  }

  function contains(ring, point) {
    var px = point[0], pz = point[1], inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], zi = ring[i][1], xj = ring[j][0], zj = ring[j][1];
      if (zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  }

  var turn = function (a, b, c) { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); };
  var within = function (a, b, p) {
    return Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
  };
  /** Do the segments a-b and c-d meet at all (crossing, touching or overlapping)? */
  function segmentsMeet(a, b, c, d) {
    var d1 = turn(c, d, a), d2 = turn(c, d, b), d3 = turn(a, b, c), d4 = turn(a, b, d);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    return (d1 === 0 && within(c, d, a)) || (d2 === 0 && within(c, d, b)) || (d3 === 0 && within(a, b, c)) || (d4 === 0 && within(a, b, d));
  }

  /** Does the outline cross or touch itself anywhere but where neighbouring sides share a corner? */
  function selfCrossing(ring) {
    var n = ring.length;
    for (var i = 0; i < n; i++) {
      for (var j = i + 1; j < n; j++) {
        var neighbours = j === i + 1 || (i === 0 && j === n - 1);
        var a = ring[i], b = ring[(i + 1) % n], c = ring[j], d = ring[(j + 1) % n];
        if (neighbours) {
          // sides that share a corner may only share that corner: one folded back along the other is a crossing
          var shared = j === i + 1 ? b : a;
          var far1 = j === i + 1 ? a : b;
          var far2 = j === i + 1 ? d : c;
          if (turn(shared, far1, far2) === 0 && (far1[0] - shared[0]) * (far2[0] - shared[0]) + (far1[1] - shared[1]) * (far2[1] - shared[1]) > 0) return true;
        } else if (segmentsMeet(a, b, c, d)) return true;
      }
    }
    return false;
  }

  // ---------- the strict reader ----------

  function onlyKeys(value, allowed, where, errors) {
    Object.keys(value).forEach(function (k) {
      if (allowed.indexOf(k) < 0) errors.push(where + ": unknown key \"" + k + "\"");
    });
  }

  function text(value, max, required, where, errors) {
    if (value == null && !required) return "";
    if (typeof value !== "string") { errors.push(where + ": must be text"); return ""; }
    var trimmed = value.trim();
    if (trimmed !== value) errors.push(where + ": no space at the start or end");
    if (required && !SOME_TEXT.test(trimmed)) errors.push(where + ": is needed");
    if (Array.from(value).length > max) errors.push(where + ": at most " + max + " characters");
    if (UNSAFE_TEXT.test(value)) errors.push(where + ": no control or hidden characters");
    return value;
  }

  function readReplaces(value, where, errors) {
    if (!isObject(value)) { errors.push(where + ": must be { id, shippedHash }"); return null; }
    onlyKeys(value, ["id", "shippedHash"], where, errors);
    if (typeof value.id !== "string" || !SHIPPED_ID.test(value.id)) errors.push(where + ".id: not a closure id");
    if (typeof value.shippedHash !== "string" || !HASH.test(value.shippedHash)) errors.push(where + ".shippedHash: not a hash");
    return { id: value.id, shippedHash: value.shippedHash };
  }

  /** The length of a ring's outline, in the units of its corners (metres). */
  function perimeter(ring) {
    var total = 0;
    for (var i = 0; i < ring.length; i++) {
      var q = ring[(i + 1) % ring.length];
      total += Math.hypot(q[0] - ring[i][0], q[1] - ring[i][1]);
    }
    return total;
  }

  function readRing(value, bounds, where, errors) {
    if (!Array.isArray(value) || value.length < 3) { errors.push(where + ": at least 3 corners"); return null; }
    if (value.length > LIMITS.corners) { errors.push(where + ": at most " + LIMITS.corners + " corners"); return null; }
    var ring = [];
    for (var i = 0; i < value.length; i++) {
      var p = value[i];
      if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || typeof p[0] !== "number" || typeof p[1] !== "number") {
        errors.push(where + "[" + i + "]: a corner is [x, z] in metres"); return null;
      }
      if (Math.round(p[0] * 100) / 100 !== p[0] || Math.round(p[1] * 100) / 100 !== p[1]) { errors.push(where + "[" + i + "]: at most 2 decimal places"); return null; }
      if (bounds && (p[0] < bounds.x0 || p[0] > bounds.x1 || p[1] < bounds.z0 || p[1] > bounds.z1)) { errors.push(where + "[" + i + "]: outside the map"); return null; }
      ring.push([p[0], p[1]]);
    }
    for (var k = 0; k < ring.length; k++) {
      var q = ring[(k + 1) % ring.length];
      if (ring[k][0] === q[0] && ring[k][1] === q[1]) { errors.push(where + ": a corner is given twice in a row"); return null; }
    }
    if (selfCrossing(ring)) { errors.push(where + ": the outline crosses itself"); return null; }
    var a = area(ring);
    if (a < LIMITS.minArea) errors.push(where + ": smaller than " + LIMITS.minArea + " square metres");
    if (a > LIMITS.maxArea) errors.push(where + ": larger than " + LIMITS.maxArea + " square metres");
    if (perimeter(ring) > LIMITS.maxPerimeter) errors.push(where + ": more than " + LIMITS.maxPerimeter + " metres round");
    return ring;
  }

  function readClosure(value, bounds, where, errors) {
    if (!isObject(value)) { errors.push(where + ": must be an object"); return null; }
    if (typeof value.id !== "string" || !CLOSURE_ID.test(value.id)) errors.push(where + ".id: not a closure id");
    if (value.removed != null && value.removed !== true && value.removed !== false) errors.push(where + ".removed: true or false");
    if (value.removed === true) {
      // a shipped closure switched off: nothing but which one
      onlyKeys(value, ["id", "replaces", "removed"], where, errors);
      if (value.replaces == null) { errors.push(where + ": only a closure of the release can be switched off"); return null; }
      return { id: value.id, replaces: readReplaces(value.replaces, where + ".replaces", errors), removed: true };
    }
    onlyKeys(value, ["id", "name", "notes", "startDate", "endDate", "endYearOnly", "affects", "ring", "replaces", "removed"], where, errors);
    var out = { id: value.id, name: text(value.name, LIMITS.name, true, where + ".name", errors), notes: text(value.notes, LIMITS.notes, false, where + ".notes", errors) };
    ["startDate", "endDate"].forEach(function (key) {
      if (value[key] != null && !validDay(value[key])) errors.push(where + "." + key + ": not a date (YYYY-MM-DD)");
      out[key] = value[key] == null ? null : value[key];
    });
    if (validDay(out.startDate) && validDay(out.endDate) && out.endDate < out.startDate) errors.push(where + ": ends before it starts");
    if (value.endYearOnly != null && typeof value.endYearOnly !== "boolean") errors.push(where + ".endYearOnly: true or false");
    out.endYearOnly = value.endYearOnly === true;
    if (out.endYearOnly && !(validDay(out.endDate) && out.endDate.slice(5) === "12-31")) errors.push(where + ".endYearOnly: the end date must be 31 December of that year");
    var affects = value.affects == null ? [] : value.affects;
    if (!Array.isArray(affects) || affects.length > LIMITS.affects || affects.some(function (c) { return typeof c !== "string" || !CODE.test(c); }) || new Set(affects).size !== affects.length) {
      errors.push(where + ".affects: up to " + LIMITS.affects + " different building codes");
      affects = [];
    }
    out.affects = affects.slice();
    out.ring = readRing(value.ring, bounds, where + ".ring", errors);
    if (value.replaces != null) out.replaces = readReplaces(value.replaces, where + ".replaces", errors);
    return out;
  }

  function readEvent(value, where, errors) {
    if (!isObject(value)) { errors.push(where + ": must be an object"); return null; }
    onlyKeys(value, ["id", "title", "note", "starts", "ends", "place"], where, errors);
    if (typeof value.id !== "string" || !EVENT_ID.test(value.id)) errors.push(where + ".id: not an event id");
    var out = { id: value.id, title: text(value.title, LIMITS.name, true, where + ".title", errors), note: text(value.note, LIMITS.notes, false, where + ".note", errors) };
    ["starts", "ends"].forEach(function (key) {
      if (!validMinute(value[key])) errors.push(where + "." + key + ": not a time (YYYY-MM-DDTHH:MM)");
      out[key] = value[key];
    });
    if (validMinute(out.starts) && validMinute(out.ends) && out.ends <= out.starts) errors.push(where + ": must end after it starts");
    if (typeof value.place !== "string" || !PLACE.test(value.place)) errors.push(where + ".place: not a place");
    out.place = value.place;
    return out;
  }

  /**
   * Read a published document strictly: anything not exactly right is refused, never repaired.
   * @param {*} value the parsed JSON
   * @param {object} [opts]
   * @param {{x0:number,x1:number,z0:number,z1:number}} [opts.bounds] the area the map can draw, in metres;
   *        every corner must be inside it. The server always gives it.
   * @returns {{ ok: true, doc: object } | { ok: false, errors: string[] }} doc is a fresh, frozen-shape copy
   */
  function parse(value, opts) {
    var bounds = (opts && opts.bounds) || null;
    var errors = [];
    if (!isObject(value)) return { ok: false, errors: ["the document must be an object"] };
    onlyKeys(value, ["schema", "closures", "events"], "document", errors);
    if (value.schema !== SCHEMA) return { ok: false, errors: ["schema: this reader knows schema " + SCHEMA + " only"] };
    if (!Array.isArray(value.closures) || !Array.isArray(value.events)) return { ok: false, errors: ["closures and events must be lists"] };
    if (value.closures.length > LIMITS.closures) return { ok: false, errors: ["at most " + LIMITS.closures + " closures"] };
    if (value.events.length > LIMITS.events) return { ok: false, errors: ["at most " + LIMITS.events + " events"] };

    var closures = value.closures.map(function (c, i) { return readClosure(c, bounds, "closures[" + i + "]", errors); });
    var events = value.events.map(function (e, i) { return readEvent(e, "events[" + i + "]", errors); });
    if (errors.length) return { ok: false, errors: errors };

    var ids = closures.map(function (c) { return c.id; }).concat(events.map(function (e) { return e.id; }));
    if (new Set(ids).size !== ids.length) errors.push("an id is used twice");
    var replaced = closures.filter(function (c) { return c.replaces; }).map(function (c) { return c.replaces.id; });
    if (new Set(replaced).size !== replaced.length) errors.push("a closure of the release is changed twice");
    var drawn = closures.filter(function (c) { return c.ring; });
    if (drawn.reduce(function (n, c) { return n + c.ring.length; }, 0) > LIMITS.cornersTotal) errors.push("at most " + LIMITS.cornersTotal + " corners in all");
    if (drawn.reduce(function (n, c) { return n + area(c.ring); }, 0) > LIMITS.maxAreaTotal) errors.push("at most " + LIMITS.maxAreaTotal + " square metres closed in all");
    if (drawn.reduce(function (n, c) { return n + perimeter(c.ring); }, 0) > LIMITS.maxPerimeterTotal) errors.push("at most " + LIMITS.maxPerimeterTotal + " metres of outline in all");
    if (errors.length) return { ok: false, errors: errors };
    return { ok: true, doc: { schema: SCHEMA, closures: closures, events: events } };
  }

  /** The document with nothing in it: what version 0 holds. */
  var empty = function () { return { schema: SCHEMA, closures: [], events: [] }; };

  // ---------- combining with a release ----------

  /** FNV-1a over UTF-16 code units, twice with different seeds: 16 hex digits. Not a secret, only a fingerprint. */
  function fingerprint(str) {
    var h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x9e3779b9;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ c, 0x85ebca6b);
      h2 ^= h2 >>> 13;
    }
    var hex = function (h) { return ("0000000" + (h >>> 0).toString(16)).slice(-8); };
    return hex(h1) + hex(h2);
  }

  /**
   * The fingerprint of a closure as a release ships it. An edit that changes or switches off a
   * shipped closure records this; if a later release ships it differently, the edit no longer
   * applies (combine reports it) rather than overriding newer release data for ever.
   */
  function shippedHash(zone) {
    return fingerprint(JSON.stringify([
      zone.id, zone.name || "", zone.notes || "", zone.startDate || null, zone.endDate || null, !!zone.endYearOnly,
      (zone.affects || []).slice(), (zone.ring || []).map(function (p) { return [p[0], p[1]]; }),
    ]));
  }

  /**
   * The closures and events a map shows: its release's own closures with the published document
   * applied. A closure keeps the release's shape ({ id, name, notes, startDate, endDate,
   * endYearOnly?, affects, ring, ... }) and gains `source`: "release" or "edit".
   *
   * @param {Array} shipped the release's closures (data.construction)
   * @param {object|null} doc a document parse() accepted, or null for none
   * @returns {{ closures: Array, events: Array, skipped: Array<{id:string, reason:string}> }}
   *   skipped: edits to a shipped closure that no longer apply ("gone": the release no longer
   *   has it; "changed": the release ships it differently now). The shipped closure stands.
   */
  function combine(shipped, doc) {
    var byId = new Map((shipped || []).map(function (z) { return [z.id, z]; }));
    var swap = new Map();
    var added = [];
    var skipped = [];
    ((doc && doc.closures) || []).forEach(function (c) {
      if (!c.replaces) { added.push(c); return; }
      var target = byId.get(c.replaces.id);
      if (!target) { skipped.push({ id: c.id, reason: "gone" }); return; }
      if (shippedHash(target) !== c.replaces.shippedHash) { skipped.push({ id: c.id, reason: "changed" }); return; }
      swap.set(target.id, c);
    });
    var fromEdit = function (c, id) {
      return {
        id: id, name: c.name, notes: c.notes || null, startDate: c.startDate || null, endDate: c.endDate || null,
        ...(c.endYearOnly ? { endYearOnly: true } : {}),
        affects: c.affects.slice(), ring: c.ring.map(function (p) { return [p[0], p[1]]; }), coversHeight: 0, ringSource: "edit", source: "edit",
      };
    };
    var closures = [];
    (shipped || []).forEach(function (z) {
      var c = swap.get(z.id);
      if (!c) closures.push({ ...z, source: "release" });
      else if (!c.removed) closures.push(fromEdit(c, z.id)); // keeps the release's id: what refers to it still does
    });
    var taken = new Set(closures.map(function (z) { return z.id; }));
    added.forEach(function (c) {
      if (taken.has(c.id)) { skipped.push({ id: c.id, reason: "id" }); return; }
      taken.add(c.id);
      closures.push(fromEdit(c, c.id));
    });
    var events = ((doc && doc.events) || []).map(function (e) { return { ...e }; });
    return { closures: closures, events: events, skipped: skipped };
  }

  /**
   * Which buildings a closure in force covers. A footprint that lies mostly inside one is a
   * building site: it gains `underConstruction` ({ zoneId, endDate, endYearOnly? }) and the
   * closure's `coversHeight` is the tallest footprint it covers (0 for none), so a sign can
   * clear it. Anything a release worked out beforehand is worked out again, for today and for
   * the closures as combined. Buildings drawn from their own floor plan (`renderedBy`) are left.
   * @returns {{ buildings: Array, closures: Array }} copies
   */
  function markUnderConstruction(buildings, closures, today) {
    today = today || campusToday();
    var active = closures.filter(function (z) { return z.ring && z.ring.length >= 3 && isInForce(z, today); });
    var covers = new Map(active.map(function (z) { return [z.id, 0]; }));
    var fraction = function (ring, zoneRing) {
      var pts = ring.concat([centroid(ring)]);
      return pts.filter(function (p) { return contains(zoneRing, p); }).length / pts.length;
    };
    var outBuildings = buildings.map(function (b) {
      if (b.renderedBy) return b;
      return {
        ...b,
        footprints: (b.footprints || []).map(function (f) {
          var { underConstruction, ...plain } = f;
          if (!(f.height > 0)) return plain;
          var zone = active.find(function (z) { return fraction(f.ring, z.ring) >= INSIDE_FRACTION; });
          if (!zone) return plain;
          covers.set(zone.id, Math.max(covers.get(zone.id), f.height));
          return { ...plain, underConstruction: { zoneId: zone.id, endDate: zone.endDate || null, ...(zone.endYearOnly ? { endYearOnly: true } : {}) } };
        }),
      };
    });
    return { buildings: outBuildings, closures: closures.map(function (z) { return { ...z, coversHeight: covers.get(z.id) || 0 }; }) };
  }

  return Object.freeze({
    SCHEMA: SCHEMA, LIMITS: LIMITS, CAMPUS_ZONE: CAMPUS_ZONE, INSIDE_FRACTION: INSIDE_FRACTION,
    parse: parse, empty: empty, combine: combine, shippedHash: shippedHash, markUnderConstruction: markUnderConstruction,
    closureState: closureState, isInForce: isInForce, eventState: eventState,
    campusNow: campusNow, campusToday: campusToday, longDate: longDate, longMinute: longMinute,
    untilText: untilText, datesText: datesText, eventTimesText: eventTimesText,
    area: area, perimeter: perimeter, contains: contains, selfCrossing: selfCrossing,
  });
});
