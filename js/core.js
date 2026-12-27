/* Hodios core: routing (Valhalla/OSM), USGS 3DEP elevation, grade math. Moved unchanged from v1 trip page. */
"use strict";
const VAL = "https://valhalla1.openstreetmap.de";
const M_PER_MI = 1609.344, FT = 3.28084;
/* ---------- helpers ---------- */
function decode6(s){const o=[];let i=0,la=0,lo=0;while(i<s.length){for(const w of[0,1]){let sh=0,r=0,b;do{b=s.charCodeAt(i++)-63;r|=(b&31)<<sh;sh+=5}while(b>=32);const d=r&1?~(r>>1):r>>1;if(w)lo+=d;else la+=d}o.push([la/1e6,lo/1e6])}return o}
function hav(a,b){const R=6371008.8,r=Math.PI/180,dp=(b[0]-a[0])*r,dl=(b[1]-a[1])*r;const h=Math.sin(dp/2)**2+Math.cos(a[0]*r)*Math.cos(b[0]*r)*Math.sin(dl/2)**2;return 2*R*Math.asin(Math.sqrt(h))}
/* fetch with retries: a dropped connection or a busy server (429, 5xx) gets up to 3 more tries */
/* Names and texts from outside feeds (OpenStreetMap, NIFC, DOT feeds) go into map tooltips as HTML: drop angle brackets. */
const noTags = s => s == null ? s : String(s).replace(/[<>]/g, "");
/* fetch that gives up after `ms` (a service that never answers would otherwise hold the plan at "75%" for good). */
async function fetchTimed(url, opts = {}, ms = 45000){
  const ac = new AbortController(), tm = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, {...opts, signal:opts.signal || ac.signal}); }
  catch (e) { if (ac.signal.aborted) throw new Error(`${new URL(url).hostname} didn't answer in ${ms/1000} s`); throw e; }
  finally { clearTimeout(tm); }
}
async function fetchRetry(url, opts = {}, tries = 4){
  for (let k = 0; ; k++) {
    try { const r = await fetchTimed(url, opts); if ((r.status === 429 || r.status >= 500) && k < tries-1) throw new Error("HTTP " + r.status); return r; }
    catch (e) { if (k >= tries-1) throw e; await new Promise(ok => setTimeout(ok, 1200*(k+1))); }
  }
}
async function postJSON(url, body){const r=await fetchRetry(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const j=await r.json();if(!r.ok)throw new Error(j.error||("HTTP "+r.status));return j}

async function geocode(q){
  const m = q.trim().match(/^(-?\d+(\.\d+)?)\s*,\s*(-?\d+(\.\d+)?)$/);
  if (m) return {lat:+m[1], lon:+m[3], name:q};
  const ck = "geo2:" + q.trim().toLowerCase(), hit = store.get(ck, null);   // places looked up once are kept on the device ("geo2": older answers could be a county centre)
  if (hit) return hit;
  // Nominatim first (with retries); if it stays busy, Photon (also OpenStreetMap data) as a backup.
  // Several answers are read and a town or city wins over a county or region of the same name ("Walla Walla, WA"
  // is also a county, whose centre is 13 mi out on farm roads). The western states are preferred, not required.
  const WEST = [-125, 49.5, -102, 31];
  const AREA = /^(county|state|region|country)$/;
  let out = null, reached = false;
  try {
    const u = "https://nominatim.openstreetmap.org/search?" + new URLSearchParams({q, format:"jsonv2", limit:6, countrycodes:"us", viewbox:WEST.join(",")});
    const r = await (await fetchRetry(u, {}, 3)).json(); reached = true;
    const best = r.find(x => !AREA.test(x.addresstype || "")) || r[0];
    if (best) out = {lat:+best.lat, lon:+best.lon, name:best.display_name.split(",").slice(0,2).join(","), full:best.display_name};
  } catch (e) {}
  if (!out) try {
    const u = "https://photon.komoot.io/api/?" + new URLSearchParams({q, limit:6, lat:40, lon:-117});
    const fs = ((await (await fetchRetry(u, {}, 2)).json()).features || []).filter(f => f.properties.countrycode === "US"); reached = true;
    const f = fs.find(f => !AREA.test(f.properties.type || "")) || fs[0];
    if (f) out = {lat:f.geometry.coordinates[1], lon:f.geometry.coordinates[0], name:[f.properties.name, f.properties.state].filter(Boolean).join(", "),
                  full:[f.properties.name, f.properties.county, f.properties.state].filter(Boolean).join(", ")};
  } catch (e) {}
  if (!out && !reached) throw new Error("The place search didn't answer after several tries. Check the connection and press Plan again, or type coordinates like 39.10,-120.95.");
  if (!out) throw new Error(`Couldn't find "${q}". Try adding the state, like "Truckee, CA".`);
  store.set(ck, out); return out;
}
function myLocation(){
  return new Promise((ok, no) => {
    if (!navigator.geolocation) return no(new Error("This browser can't share location. Type a starting place instead."));
    navigator.geolocation.getCurrentPosition(p => ok({lat:p.coords.latitude, lon:p.coords.longitude, name:"My location", here:true}),
      () => no(new Error("Location is off for this page. Type a starting place instead.")), {enableHighAccuracy:true, timeout:15000});
  });
}

/* ---------- USGS 3DEP 1/3 arc-second tiles, read in place (cloud-optimized GeoTIFF) ---------- */
const tiles = new Map(), blocks = new Map(), BLK = 256;
async function tile(name){
  if (!tiles.has(name)) tiles.set(name, (async () => {
    const url = `https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/${name}/USGS_13_${name}.tif`;
    const tif = await GeoTIFF.fromUrl(url, {allowFullFile:false});
    const img = await tif.getImage();
    const [x0, , , y1] = img.getBoundingBox();
    const [rx, ry] = img.getResolution();
    return {img, x0, y1, rx, ry:Math.abs(ry), w:img.getWidth(), h:img.getHeight()};
  })());
  return tiles.get(name);
}
/* Elevation blocks already read are kept on this device (IndexedDB), so a road seen once loads instantly next time. */
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});   // ask the browser not to clear saved elevation
const idb = (() => { let db = null;
  const open = () => db || (db = new Promise(ok => { try { const r = indexedDB.open("hodios", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("blk"); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); } catch (e) { ok(null); } }));
  return {
    async get(k){ const d = await open(); if (!d) return null; return new Promise(ok => { try { const q = d.transaction("blk").objectStore("blk").get(k); q.onsuccess = () => ok(q.result || null); q.onerror = () => ok(null); } catch (e) { ok(null); } }); },
    async put(k, v){ const d = await open(); if (!d) return; try { d.transaction("blk", "readwrite").objectStore("blk").put(v, k); } catch (e) {} },
  };
})();
async function block(name, tileP, bx, by){
  const k = `${name}/${bx}/${by}`;
  if (!blocks.has(k)) blocks.set(k, (async () => {
    const hit = await idb.get(k); if (hit) return hit;
    const t = await tileP;
    const c0=bx*BLK, r0=by*BLK, c1=Math.min(t.w,c0+BLK+1), r1=Math.min(t.h,r0+BLK+1);
    const ras = await t.img.readRasters({window:[c0,r0,c1,r1], samples:[0], interleave:true});
    const v = {c0, r0, w:c1-c0, data:Float32Array.from(ras)}; idb.put(k, v); return v;
  })());
  return blocks.get(k);
}
/* Tile geometry is fixed (1x1 degree, 10812 px + 6 px overlap), so block ids can be found without opening the tile. */
const T13 = {px:10812, ov:6};
async function elevations(pts, onProgress){
  const out = new Float64Array(pts.length).fill(NaN);
  const fromPack = await packElevations(pts, out);
  const groups = new Map();
  pts.forEach(([la, lo], i) => {
    if (!isNaN(out[i])) return;
    const name = `n${String(Math.ceil(la)).padStart(2,"0")}w${String(Math.ceil(-lo)).padStart(3,"0")}`;
    const rx = 1/10800, x0 = Math.floor(lo) - T13.ov*rx, y1 = Math.ceil(la) + T13.ov*rx;
    const c = (lo-x0)/rx - .5, r = (y1-la)/rx - .5;
    const bx = Math.floor(Math.floor(c)/BLK), by = Math.floor(Math.floor(r)/BLK), k = `${name}|${bx}|${by}`;
    (groups.get(k) || groups.set(k, []).get(k)).push([i, c, r]);
  });
  const keys = [...groups.keys()]; let done = 0, n = 0;
  onProgress && onProgress(`${fromPack} of ${pts.length} points from stored highways; ${keys.length} map blocks to read`);
  await Promise.all(Array.from({length:8}, async () => {
    while (n < keys.length) {
      const key = keys[n++], [name, bx, by] = key.split("|"), tp = tile(name);
      let b; try { b = await block(name, tp, +bx, +by); } catch (e) { continue; }
      for (const [i, c, r] of groups.get(key)) {
        const cc = Math.floor(c)-b.c0, rr = Math.floor(r)-b.r0, fc = c-Math.floor(c), fr = r-Math.floor(r);
        const g = (y, x) => { const v = b.data[(rr+y)*b.w + cc+x]; return v < -1000 || v === undefined ? NaN : v; };
        out[i] = g(0,0)*(1-fc)*(1-fr) + g(0,1)*fc*(1-fr) + g(1,0)*(1-fc)*fr + g(1,1)*fc*fr;
      }
      done++; try { onProgress && onProgress(`Reading USGS elevation… ${done} of ${keys.length} map blocks`); } catch (e) { n = keys.length; throw e; }
    }
  }));
  return out;
}

/* ---------- stored highway elevation (data/elev/*.json, built by tools/build-pack.html) ---------- */
const PACK = {index:null, loaded:new Map()};
async function packIndex(){
  if (!PACK.index) PACK.index = fetch("data/elev/index.json").then(r => r.ok ? r.json() : []).catch(() => []);
  return PACK.index;
}
async function packLoad(name){
  if (!PACK.loaded.has(name)) PACK.loaded.set(name, (async () => {
    const j = await (await fetch(`data/elev/${name}.json`)).json(), n = j.n;
    const la = new Float64Array(n), lo = new Float64Array(n), z = new Float64Array(n), grid = new Map();
    let a = 0, b = 0, c = 0;
    for (let i = 0; i < n; i++) { a += j.d[3*i]; b += j.d[3*i+1]; c += j.d[3*i+2];
      la[i] = a/1e5; lo[i] = b/1e5; z[i] = c === -9999 ? NaN : c/10;
      const k = Math.floor(la[i]/.002) + "," + Math.floor(lo[i]/.002); (grid.get(k) || grid.set(k, []).get(k)).push(i); }
    return {la, lo, z, grid, n};
  })());
  return PACK.loaded.get(name);
}
/* Fill out[i] from stored highways where the route runs within 40 m of one. Returns how many were filled. */
async function packElevations(pts, out){
  const idx = await packIndex(); if (!idx.length) return 0;
  let s = 90, w = 180, nn = -90, e = -180; for (const p of pts) { s = Math.min(s,p[0]); nn = Math.max(nn,p[0]); w = Math.min(w,p[1]); e = Math.max(e,p[1]); }
  const packs = await Promise.all(idx.filter(c => c.bbox[0] < nn && c.bbox[2] > s && c.bbox[1] < e && c.bbox[3] > w).map(c => packLoad(c.name).catch(() => null)));
  let filled = 0;
  pts.forEach((p, i) => {
    const ci = Math.floor(p[0]/.002), cj = Math.floor(p[1]/.002); let best = 40, val = NaN;
    for (const pk of packs) { if (!pk) continue;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const l = pk.grid.get((ci+di) + "," + (cj+dj)); if (!l) continue;
        for (const k of l) { const dd = hav(p, [pk.la[k], pk.lo[k]]); if (dd < best) {
          // interpolate between this point and the closer neighbour along the highway
          const k2 = k+1 < pk.n && (k === 0 || hav(p, [pk.la[k+1], pk.lo[k+1]]) < hav(p, [pk.la[k-1], pk.lo[k-1]])) ? k+1 : k-1;
          const d2 = hav(p, [pk.la[k2], pk.lo[k2]]), t = dd/(dd+d2 || 1);
          best = dd; val = pk.z[k]*(1-t) + pk.z[k2]*t; } }
      } }
    if (!isNaN(val)) { out[i] = val; filled++; }
  });
  return filled;
}

/* ---------- route geometry → evenly spaced samples with bridge flags ---------- */
async function routeDetail(shape, costing, opts){
  // The public Valhalla server matches at most 200 km per request, so long routes go in ~150 km pieces.
  const all = decode6(shape), pieces = [[]]; let run = 0;
  for (let i = 0; i < all.length; i++) {
    if (i) run += hav(all[i-1], all[i]);
    pieces[pieces.length-1].push(all[i]);
    if (run > 150000 && i < all.length-1) { pieces.push([all[i]]); run = 0; }
  }
  const pts = [], flag = [], name = [], clear = [];
  for (const pc of pieces) {
    const ta = await postJSON(VAL+"/trace_attributes", {shape:pc.map(([lat, lon]) => ({lat, lon})), shape_match:"map_snap", costing, costing_options:opts,
      filters:{attributes:["edge.names","edge.bridge","edge.tunnel","edge.begin_shape_index","edge.end_shape_index","edge.max_height","shape"],action:"include"}});
    const sp = decode6(ta.shape), off = pts.length ? pts.length - 1 : 0;
    const f = new Uint8Array(sp.length), nm = new Array(sp.length).fill("");
    for (const e of ta.edges) {
      for (let i = e.begin_shape_index; i < e.end_shape_index; i++) { if (e.bridge||e.tunnel) f[i]=1; nm[i]=(e.names||[]).slice(0,2).join(", "); }
      if (e.max_height) clear.push({i:off + e.begin_shape_index, h:e.max_height});
    }
    sp.forEach((p, i) => { if (pts.length && i === 0) return; pts.push(p); flag.push(f[i]); name.push(nm[i]); });
  }
  const cum=[0]; for (let i=1;i<pts.length;i++) cum.push(cum[i-1]+hav(pts[i-1],pts[i]));
  const total = cum[cum.length-1], step = Math.max(25, total/5000);
  const d=[], P=[], F=[], N=[]; let s=0;
  for (let x=0; x<=total; x+=step) {
    while (s < pts.length-2 && cum[s+1] < x) s++;
    const t = (x-cum[s])/Math.max(cum[s+1]-cum[s],1e-9);
    d.push(x); P.push([pts[s][0]+t*(pts[s+1][0]-pts[s][0]), pts[s][1]+t*(pts[s+1][1]-pts[s][1])]); F.push(flag[s]); N.push(name[s]);
  }
  const clearances = clear.map(c => ({mile:cum[c.i]/M_PER_MI, ft:c.h*FT, at:pts[c.i]}));
  return {d, P, F, N, step, shape:pts, clearances};
}
function cleanProfile(d, z, F){
  const n=z.length, bad=new Uint8Array(n);
  for (let i=0;i<n;i++) if (F[i]||isNaN(z[i])) { for (let k=-1;k<=1;k++) if (i+k>=0&&i+k<n) bad[i+k]=1; }
  const good=[]; for (let i=0;i<n;i++) if(!bad[i]) good.push(i);
  const y=Float64Array.from(z);
  if (good.length) { let g=0; for (let i=0;i<n;i++) if (bad[i]) {
    while (g<good.length-1 && good[g+1]<i) g++;
    const a=good[g], b=good[Math.min(g+1,good.length-1)];
    y[i] = (b===a||i<a) ? z[a] : (i>b ? z[b] : z[a]+(z[b]-z[a])*(d[i]-d[a])/(d[b]-d[a]));
  }}
  const med=Float64Array.from(y); for (let i=1;i<n-1;i++){const t=[y[i-1],y[i],y[i+1]].sort((a,b)=>a-b);med[i]=t[1]}
  const sm=Float64Array.from(med); for (let i=1;i<n-1;i++) sm[i]=(med[i-1]+med[i]+med[i+1])/3;
  return sm;
}
function windowGrade(d, z, L){
  const g=new Float64Array(d.length).fill(NaN); let j=0;
  for (let i=0;i<d.length;i++){ while(j<d.length&&d[j]<d[i]+L) j++; if(j<d.length) g[i]=100*(z[j]-z[i])/(d[j]-d[i]); }
  return g;
}
function steepRuns(d, z, g, thr){
  const runs=[]; let i=0;
  while (i<g.length) {
    if (Math.abs(g[i])>=thr) { const s=Math.sign(g[i]); let j=i; while (j<g.length && Math.abs(g[j])>=thr && Math.sign(g[j])===s) j++;
      const end=Math.min(d.length-1, d.findIndex(x=>x>=d[j-1]+M_PER_MI/2)===-1?d.length-1:d.findIndex(x=>x>=d[j-1]+M_PER_MI/2));
      let mx=0; for (let k=i;k<j;k++) mx=Math.max(mx,Math.abs(g[k]));
      const prev = runs[runs.length-1];
      if (prev && Math.sign(prev.max)===s && i<=prev.end) { prev.end=Math.max(prev.end,end); prev.to=d[prev.end]/M_PER_MI; prev.avg=100*(z[prev.end]-z[prev.i])/(d[prev.end]-d[prev.i]); prev.max=s*Math.max(Math.abs(prev.max),mx); i=j; continue; }
      runs.push({i, end, from:d[i]/M_PER_MI, to:d[end]/M_PER_MI, avg:100*(z[end]-z[i])/(d[end]-d[i]), max:mx*s}); i=j;
    } else i++;
  }
  return runs;
}


const store = {get(k,d){try{const v=localStorage.getItem("hodios."+k);return v==null?d:JSON.parse(v)}catch(e){return d}},
               set(k,v){try{localStorage.setItem("hodios."+k,JSON.stringify(v))}catch(e){}}};

/* ---------- pass database (passes.json, phase 1) ---------- */
let PASSES = [];
const passesReady = fetch("passes.json").then(r => r.ok ? r.json() : []).then(p => PASSES = p).catch(() => []);
function passesNear(P, km = 1.0){
  const hits = [];
  for (const p of PASSES) { if (!p.lat) continue;
    let best = 1e9, at = 0; for (let i = 0; i < P.length; i += 4) { const dd = hav([p.lat,p.lon], P[i]); if (dd < best) { best = dd; at = i; } }
    if (best < km*1000) hits.push({p, at});
  }
  return hits.sort((a,b) => a.at-b.at);
}

/* ---------- one route, fully prepared: geometry, speeds, elevation, grades, passes ---------- */
const COSTING = {
  truck: {truck:{height:3.96,length:12.5,weight:4.1,axle_load:2.5,use_highways:1,use_tracks:0,exclude_unpaved:true}},
  auto:  {auto:{use_highways:1,use_tracks:0,exclude_unpaved:true}},
};
/* Ask the router for a route through the given points. With alternates>0 (and no via points) also returns its alternatives. */
async function routeRaw(locs, costing, alternates = 0){
  const body = {locations:locs, costing, costing_options:COSTING[costing], units:"miles"};
  if (alternates && locs.length === 2) body.alternates = alternates;
  const r = await postJSON(VAL+"/route", body);
  const one = t => ({shape:t.legs.map(l => decode6(l.shape)).flat(), maneuvers:t.legs.flatMap((l, li) => l.maneuvers.map(m => ({...m, leg:li}))),
                     legs:t.legs.map(l => decode6(l.shape).length), miles:t.summary.length, minutes:t.summary.time/60});
  return [one(r.trip), ...(r.alternates || []).map(a => one(a.trip))];
}
function encode6(pts){
  let out = "", pla = 0, plo = 0;
  const enc = v => { v = v < 0 ? ~(v << 1) : v << 1; let s = ""; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const [la, lo] of pts) { const a = Math.round(la*1e6), b = Math.round(lo*1e6); out += enc(a-pla) + enc(b-plo); pla = a; plo = b; }
  return out;
}
/* Turn a raw route into everything the planner needs: samples, speeds, elevation, grades, passes. */
async function prepareRoute(raw, from, to, vias, costing, onProgress = () => {}){
  const shp = raw.shape, cum = [0];
  for (let i = 1; i < shp.length; i++) cum.push(cum[i-1] + hav(shp[i-1], shp[i]));
  // maneuver shape indexes are per leg; convert to indexes in the joined shape
  const legStart = []; let acc = 0; for (const n of raw.legs) { legStart.push(acc); acc += n; }
  const speeds = raw.maneuvers.filter(mn => mn.length > 0).map(mn => [cum[legStart[mn.leg] + mn.begin_shape_index], mn.length*M_PER_MI/Math.max(mn.time, 1)]);
  const det = await routeDetail(encode6(shp), costing, COSTING[costing]);
  const roads = []; for (const mn of raw.maneuvers) { const nm = (mn.street_names||[])[0]; if (nm && /^(I |I-|US |[A-Z]{2} |State Route|CA )/.test(nm) && !roads.includes(nm)) roads.push(nm); }
  const tE = performance.now();
  const rawZ = await elevations(det.P, onProgress);
  console.info("hodios-timing elevation", Math.round(performance.now() - tE), "ms");
  const z = cleanProfile(det.d, rawZ, det.F);
  await passesReady;
  return {from, to, vias, costing, miles:raw.miles, minutes:raw.minutes, roads, speeds,
          d:det.d, P:det.P, N:det.N, step:det.step, clearances:det.clearances,
          zf:Array.from(z, v => v*FT), g5:Array.from(windowGrade(det.d, z, M_PER_MI/2)), passes:passesNear(det.P)};
}
async function planRoute(from, to, vias, costing, onProgress = () => {}){
  onProgress("Routing…");
  const locs = [{lat:from.lat, lon:from.lon}, ...vias.map(v => ({lat:v.lat, lon:v.lon, type:"through"})), {lat:to.lat, lon:to.lon}];
  return prepareRoute((await routeRaw(locs, costing))[0], from, to, vias, costing, onProgress);
}
/* Labels for the profile: known passes first, then unnamed summits. */
function profileLabels(route){
  const out = route.passes.map(h => ({mile:route.d[h.at]/M_PER_MI, z:route.zf[h.at], name:h.p.name.replace(/\b\w+/g, w => w[0]+w.slice(1).toLowerCase())}));
  return out.sort((a,b) => b.z-a.z);
}
