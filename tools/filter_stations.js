// Keeps only the gas stations the trip needs: Mosul city, plus stations along the road
// from Bozan through Tel Kaif to Mosul. Runs after build_data.py and rewrites docs/data/stations.json.
// Run: node tools/filter_stations.js
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const DOCS = path.resolve(__dirname, "..", "docs");
const MOSUL_BOX = { south: 36.26, north: 36.44, west: 43.02, east: 43.24 }; // Mosul city and its edge
const ROUTE_VIA = [                      // the trip: Bozan → Tel Kaif → central Mosul
  [36.73452, 43.12915],
  [36.4906, 43.1196],
  [36.345, 43.13],
];
const CORRIDOR_M = 1500;                 // how far from that road a station may be
// Places tagged "fuel" that don't sell petrol: LPG bottling plants, gas-bottle yards, car-LPG outlets and workshops
const NOT_PETROL = /معمل|غاز(?!ي)|\bLPG\b/i; // (?!ي): don't catch the name غازي
const ALSO_KEEP = new Set([
  "osm-n8956425717", // Alqosh (محطة تعبئة القوش): nearest station to Bozan, 2 km off the road
]);

const ctx = { console, Math, Date, performance, window: {}, setTimeout };
vm.createContext(ctx);
for (const f of ["js/router.js", "js/nav.js"]) {
  vm.runInContext(fs.readFileSync(path.join(DOCS, f), "utf8") + "\nthis.Geo = Geo; this.RoadGraph = RoadGraph;", ctx);
}
const buf = fs.readFileSync(path.join(DOCS, "data/graph.bin"));
const G = new ctx.RoadGraph(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
  JSON.parse(fs.readFileSync(path.join(DOCS, "data/graph-ways.json"), "utf8")));

const pts = [];
let km = 0;
for (let i = 0; i + 1 < ROUTE_VIA.length; i++) {
  const start = G.snap(ROUTE_VIA[i][0], ROUTE_VIA[i][1], 1000);
  const goal = G.destNode(G.snap(ROUTE_VIA[i + 1][0], ROUTE_VIA[i + 1][1], 1000));
  const leg = G.path(start, goal);
  if (!leg) throw new Error("No route for leg " + i);
  km += leg.meters / 1000;
  leg.nodes.forEach((v) => pts.push([G.lat[v], G.lon[v]]));
}
const route = { meters: km * 1000 };
const nearRoad = (s) => pts.some(([la, lo]) => ctx.Geo.dist(s.lat, s.lon, la, lo) <= CORRIDOR_M);
const inMosul = (s) => s.lat >= MOSUL_BOX.south && s.lat <= MOSUL_BOX.north && s.lon >= MOSUL_BOX.west && s.lon <= MOSUL_BOX.east;

const file = path.join(DOCS, "data/stations.json");
const all = JSON.parse(fs.readFileSync(file, "utf8"));
const keep = all.filter((s) => ALSO_KEEP.has(s.id) || ((inMosul(s) || nearRoad(s)) && !NOT_PETROL.test([s.name, s.nameAr, s.nameEn].join(" "))));

// Many stations are mapped twice in OpenStreetMap. Merge entries at the same spot, or close by with
// the same name. The other names stay searchable, and all ids are kept so your own marks still apply.
const GENERIC = /محطة|محطه|تعبئة|تعبئه|وقود|بانزينخانة|بانزينخانه|بانزيخانة|بانزين|بنزين|خانة|خانه|النموذجية|الاهلية|الأهلية|المشيدة|gas|fuel|station|petrol/gi;
const core = (t) => String(t || "").toLowerCase().replace(GENERIC, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/[^\p{L}\p{N}]/gu, "").replace(/^(ال|al)/, "");
const sameName = (a, b) => { const x = core(a.name), y = core(b.name); return x.length > 2 && x === y; };
const info = (s) => (s.name ? 4 : 0) + (s.nameEn ? 1 : 0) + (s.nameAr ? 1 : 0) + (s.hours ? 2 : 0) + (s.fuels ? 1 : 0) + (/محط/.test(s.name) ? 1 : 0) + (/[\u0600-\u06ff]/.test(s.name) ? 2 : 0); // Arabic name first: it's what the sign says
const merged = [];
for (const s of keep.slice().sort((a, b) => info(b) - info(a))) {
  const twin = merged.find((m) => {
    const d = ctx.Geo.dist(m.lat, m.lon, s.lat, s.lon);
    return d <= 50 || (d <= 120 && sameName(m, s));
  });
  if (!twin) { merged.push({ ...s }); continue; }
  (twin.ids ||= []).push(s.id);
  for (const n of [s.name, s.nameEn, s.nameAr]) {
    if (n && ![twin.name, twin.nameEn, twin.nameAr, ...(twin.also || [])].some((o) => core(o) === core(n))) (twin.also ||= []).push(n);
  }
  for (const k of ["nameEn", "nameAr", "hours", "street", "brand", "operator", "fuels"]) if (!twin[k] && s[k]) twin[k] = s[k];
}
// A price typed into the name ("…450دینارلتر ٪") makes a messy title: use the clean Arabic name, keep the price as a hint.
for (const s of merged) {
  const price = s.name.match(/(450|٤٥٠)/);
  if (price) { s.hint = "450"; if (s.nameAr) { s.name = s.nameAr; s.nameAr = ""; } }
}
merged.sort((a, b) => b.lat - a.lat || a.lon - b.lon);
fs.writeFileSync(file, JSON.stringify(merged));
console.log(`stations: ${merged.length} real stations from ${keep.length} entries in the area, ${all.length} in the raw data (Mosul + Bozan–Tel Kaif–Mosul road); route ${(route.meters / 1000).toFixed(1)} km`);
