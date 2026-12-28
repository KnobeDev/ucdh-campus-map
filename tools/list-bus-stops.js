#!/usr/bin/env node
// Prints the rows of data.jsx's BUS_STOPS: the OpenStreetMap stops that stand by the campus
// (tools/lib/bus-stops.js). Run it after a new OpenStreetMap extract, paste the rows into
// data.jsx, then regenerate the data (tools/gen-3d-data.js, tools/site-data.js).
"use strict";

const fs = require("fs");
const path = require("path");
const { campusBusStops } = require("./lib/bus-stops");

const ROOT = path.join(__dirname, "..");
const osm = JSON.parse(fs.readFileSync(path.join(ROOT, "ucdh-data", "osm-sac.json"), "utf8"));
const data = JSON.parse(fs.readFileSync(path.join(ROOT, "3d", "campus-data.json"), "utf8"));

for (const s of campusBusStops(osm, data.buildings)) {
  console.log(`  { id: ${JSON.stringify(s.id)}, osmId: ${s.osmId}, name: ${JSON.stringify(s.name)}, x: ${s.x.toFixed(1)}, y: ${s.y.toFixed(1)} },`);
}
