/* Hodios cell coverage: 4G LTE coverage tiles built from the FCC National Broadband Map (data/cell/).
   Each 1-degree tile holds 100 x 100 cells of 0.01 degree (about 1 km), 2 bits each:
   0 no data (outside the states we have), 1 no signal, 2 signal outdoors only, 3 signal in a moving car.
   Dave (Dec 29): 30 mi or more with no signal = Minor (20 in bad weather or after dark); Caution at 30 mi in bad weather (snow, NWS alerts, heavy rain), over 50 mi after dark.
   index.json says whose coverage each tile shows: tiles listed in "vz" come from Verizon's own files, the rest
   from all carriers combined (states without a Verizon file yet). Rebuild the tiles to swap data. */
"use strict";
// two data sets: "vz" = Verizon's own coverage (any carrier where Verizon's file is missing), "any" = all carriers combined
let CELL_SET = (typeof store !== "undefined" && store.get("cellset")) || "vz";
const cellDir = () => `data/cell/${CELL_SET}/`;
const CELL_LIM = [30, 50], CELL_FLOOR = [20, 35];
const CELL_TXT = ["no data", "no signal", "signal outdoors only", "signal in the car"];
let CELL_IDX = null, CELL_IDXP = null;
const CELL_T = new Map();     // tile key -> Uint8Array, or a promise while loading

function cellIndex(){
  return CELL_IDXP || (CELL_IDXP = fetch(cellDir() + "index.json").then(r => { if (!r.ok) throw new Error("coverage index " + r.status); return r.json(); })
    .then(j => { j.set = new Set(j.tiles); j.vzSet = new Set(j.vz || []); CELL_IDX = j; return j; }).catch(e => { CELL_IDXP = null; throw e; }));
}
const cellKey = (lat, lon) => `${Math.floor(lat)}_${Math.floor(lon)}`;
function cellTile(k){
  if (CELL_T.has(k)) return Promise.resolve(CELL_T.get(k));
  const p = fetch(cellDir() + k + ".bin").then(r => r.ok ? r.arrayBuffer() : null).then(b => { const t = b ? new Uint8Array(b) : null; CELL_T.set(k, t); return t; })
    .catch(() => { CELL_T.delete(k); return null; });
  CELL_T.set(k, p); return p;
}
/* Switch between the Verizon and any-carrier data; the caller re-plans and redraws. */
function cellUse(set, map){
  if (set === CELL_SET) return false;
  CELL_SET = set; if (typeof store !== "undefined") store.set("cellset", set);
  CELL_IDX = null; CELL_IDXP = null; CELL_T.clear(); cellImg.clear();
  if (map && map._cellG) { map._cellG.clearLayers(); if (map._cellOn) cellShow(map); }
  return true;
}
/* Whose coverage the data shows at a point. */
function cellWho(lat, lon){
  if (!CELL_IDX) return "any carrier";
  return CELL_IDX.vzSet.has(cellKey(lat, lon)) ? "Verizon" : "any carrier";
}
/* Coverage at a point: 0..3 as above. Tiles must be loaded first (fetchCoverage or the map layer). */
function cellAt(lat, lon){
  if (!CELL_IDX) return 0;
  const k = cellKey(lat, lon); if (!CELL_IDX.set.has(k)) return 0;
  const t = CELL_T.get(k); if (!(t instanceof Uint8Array)) return 0;
  const R = CELL_IDX.res, r = Math.min(R-1, Math.floor((lat - Math.floor(lat))*R)), c = Math.min(R-1, Math.floor((lon - Math.floor(lon))*R)), i = r*R + c;
  return (t[i >> 2] >> ((i & 3)*2)) & 3;
}
/* Load the tiles a route passes through. Resolves to {carrier, source}. */
async function fetchCoverage(route){
  const idx = await cellIndex(), keys = new Set();
  for (let i = 0; i < route.P.length; i += 5) { const k = cellKey(route.P[i][0], route.P[i][1]); if (idx.set.has(k)) keys.add(k); }
  await Promise.all([...keys].map(cellTile));
  return {carrier:idx.carrier, source:idx.source, tiles:keys.size};
}

/* Per bin: coverage (worst of a few points, "no data" wins over "no signal"), and the no-signal stretch it sits in. */
function applyCell(bins, route, veh){
  if (!route.cov) return null;
  const {P} = route;
  for (const b of bins) {
    const vs = []; for (let i = b.a; i <= b.b; i += Math.max(1, Math.floor((b.b - b.a)/4))) vs.push(cellAt(P[i][0], P[i][1]));
    b.cv = vs.some(v => v >= 2) ? Math.max(...vs) : vs.includes(0) ? 0 : 1;
  }
  const gaps = []; let run = null;
  for (const b of bins) {
    if (b.cv === 1) { if (!run) gaps.push(run = {from:b.from, to:b.to, len:0}); run.to = b.to; run.len = run.to - run.from; b.cg = run; }
    else { run = null; b.cg = null; }
  }
  for (const b of bins) if (b.cv) b.sl = Math.max(b.sl ?? 0, cellLevel(veh, b, null).lv);
  const known = bins.filter(b => b.cv).length;
  const whos = [...new Set(bins.filter(b => b.cv).map(b => cellWho(b.P[0], b.P[1])))].sort().reverse();
  return {gaps, carrier: whos.join(" and ") || "any carrier", known: known/Math.max(1, bins.length), longest: gaps.reduce((a, g) => Math.max(a, g.len), 0)};
}
/* Cell level at a bin; bad = "weather" or "dark" tightens the limits like the gas limits. */
function cellLevel(veh, b, bad){
  if (!b.cg) return {lv:0, why:[], scored:0};
  const strict = !!bad, bf = BAD_F[bad] || 1;
  const lim = CELL_LIM.map((x, i) => strict ? Math.max(CELL_FLOOR[i], x*bf) : x);
  // Caution (Dave, Dec 29): 30 mi or more in bad weather (snow, NWS alerts, heavy rain), over 50 mi after dark
  const len = b.cg.len, lv = (bad === "weather" && len >= CELL_LIM[0]) || (bad === "dark" && len > CELL_LIM[1]) ? 2 : len >= lim[0] ? 1 : 0;
  const who = cellWho(b.P[0], b.P[1]);
  const why = lv ? [`${len.toFixed(0)} mi with no cell signal (${who})` + (strict ? (bad === "dark" ? ", stricter after dark" : ", stricter in bad weather") : "")] : [];
  return {lv, why, scored:lv};
}
/* Words for the hover bubble. */
function cellTxt(b){
  if (b.cv == null) return "";
  const who = cellWho(b.P[0], b.P[1]);
  if (!b.cv) return "Cell: no coverage data here";
  return `Cell (${who}): ${CELL_TXT[b.cv]}` + (b.cg ? `, ${b.cg.len.toFixed(0)} mi without signal (mile ${b.cg.from.toFixed(0)} to ${b.cg.to.toFixed(0)})` : "");
}

/* Map layer: no signal in red, outdoors only in amber, in-car coverage left clear. One image per 1-degree tile. */
const CELL_RGBA = [null, [200, 40, 40, 120], [230, 150, 30, 90], null];
const cellImg = new Map();
function cellOverlay(k){
  if (cellImg.has(k)) return cellImg.get(k);
  const t = CELL_T.get(k); if (!(t instanceof Uint8Array)) return null;
  const R = CELL_IDX.res, cv = document.createElement("canvas"); cv.width = cv.height = R;
  const cx = cv.getContext("2d"), im = cx.createImageData(R, R);
  for (let r = 0; r < R; r++) for (let c = 0; c < R; c++) {
    const i = r*R + c, v = (t[i >> 2] >> ((i & 3)*2)) & 3, col = CELL_RGBA[v]; if (!col) continue;
    const o = ((R-1-r)*R + c)*4; im.data.set(col, o);
  }
  cx.putImageData(im, 0, 0);
  const [la, lo] = k.split("_").map(Number);
  const ov = L.imageOverlay(cv.toDataURL(), [[la, lo], [la+1, lo+1]], {opacity:1, interactive:false, className:"cell-ov"});
  cellImg.set(k, ov); return ov;
}
/* Turn the coverage layer on a Leaflet map on or off; it loads the tiles in view as the map moves. */
function cellLayer(map, on){
  if (!map._cellG) { map._cellG = L.layerGroup(); map.on("moveend", () => { if (map._cellOn) cellShow(map); }); }
  map._cellOn = on;
  if (on) { map._cellG.addTo(map); cellShow(map); } else map._cellG.remove();
}
async function cellShow(map){
  const idx = await cellIndex(), b = map.getBounds();
  if (map.getZoom() < 4) return;
  const ks = [];
  for (let la = Math.floor(b.getSouth()); la <= Math.floor(b.getNorth()); la++)
    for (let lo = Math.floor(b.getWest()); lo <= Math.floor(b.getEast()); lo++) if (idx.set.has(`${la}_${lo}`)) ks.push(`${la}_${lo}`);
  if (ks.length > 250) return;
  await Promise.all(ks.map(cellTile));
  if (!map._cellOn || CELL_IDX !== idx) return;
  for (const k of ks) { const ov = cellOverlay(k); if (ov && !map._cellG.hasLayer(ov)) map._cellG.addLayer(ov); }
}
/* What the coverage data is, in one sentence for the page. */
function cellNote(){
  const st = CELL_IDX && CELL_IDX.states || {}, vz = Object.keys(st).filter(k => st[k] === "Verizon"), other = Object.keys(st).filter(k => st[k] !== "Verizon");
  const list = a => a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length-1];
  const tail = " From the FCC National Broadband Map; real signal can be weaker in canyons, under trees and in storms.";
  if (vz.length && !other.length) return "Shows Verizon 4G LTE coverage only. Other carriers differ." + tail;
  if (vz.length) return `Shows Verizon 4G LTE coverage only in ${list(vz)}. In ${list(other)} it shows any carrier combined until Verizon's files for those states are added, so a Verizon phone can have less signal there.` + tail;
  return "Shows 4G LTE coverage from any carrier combined, not Verizon only: a Verizon phone can have no signal where another carrier has some." + tail;
}
