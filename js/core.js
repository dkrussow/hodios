/* Hodios core: routing (Valhalla/OSM), USGS 3DEP elevation, grade math. Moved unchanged from v1 trip page. */
"use strict";
const VAL = "https://valhalla1.openstreetmap.de";
const M_PER_MI = 1609.344, FT = 3.28084;
/* ---------- helpers ---------- */
function decode6(s){const o=[];let i=0,la=0,lo=0;while(i<s.length){for(const w of[0,1]){let sh=0,r=0,b;do{b=s.charCodeAt(i++)-63;r|=(b&31)<<sh;sh+=5}while(b>=32);const d=r&1?~(r>>1):r>>1;if(w)lo+=d;else la+=d}o.push([la/1e6,lo/1e6])}return o}
function hav(a,b){const R=6371008.8,r=Math.PI/180,dp=(b[0]-a[0])*r,dl=(b[1]-a[1])*r;const h=Math.sin(dp/2)**2+Math.cos(a[0]*r)*Math.cos(b[0]*r)*Math.sin(dl/2)**2;return 2*R*Math.asin(Math.sqrt(h))}
async function postJSON(url, body){const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const j=await r.json();if(!r.ok)throw new Error(j.error||("HTTP "+r.status));return j}

async function geocode(q){
  const m = q.trim().match(/^(-?\d+(\.\d+)?)\s*,\s*(-?\d+(\.\d+)?)$/);
  if (m) return {lat:+m[1], lon:+m[3], name:q};
  const u = "https://nominatim.openstreetmap.org/search?" + new URLSearchParams({q, format:"json", limit:1, countrycodes:"us"});
  const r = await (await fetch(u)).json();
  if (!r.length) throw new Error(`Couldn't find "${q}". Try adding the state, like "Truckee, CA".`);
  return {lat:+r[0].lat, lon:+r[0].lon, name:r[0].display_name.split(",").slice(0,2).join(",")};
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
async function block(name, t, bx, by){
  const k = `${name}/${bx}/${by}`;
  if (!blocks.has(k)) blocks.set(k, (async () => {
    const c0=bx*BLK, r0=by*BLK, c1=Math.min(t.w,c0+BLK+1), r1=Math.min(t.h,r0+BLK+1);
    const ras = await t.img.readRasters({window:[c0,r0,c1,r1], samples:[0], interleave:true});
    return {c0, r0, w:c1-c0, data:ras};
  })());
  return blocks.get(k);
}
async function elevations(pts, onProgress){
  const out = new Float64Array(pts.length).fill(NaN);
  const jobs = new Map();
  pts.forEach(([la, lo], i) => {
    const name = `n${String(Math.ceil(la)).padStart(2,"0")}w${String(Math.ceil(-lo)).padStart(3,"0")}`;
    (jobs.get(name) || jobs.set(name, []).get(name)).push(i);
  });
  let done = 0;
  for (const [name, idx] of jobs) {
    const t = await tile(name);
    const groups = new Map();
    for (const i of idx) {
      const c = (pts[i][1]-t.x0)/t.rx - .5, r = (t.y1-pts[i][0])/t.ry - .5;
      const bx = Math.floor(Math.floor(c)/BLK), by = Math.floor(Math.floor(r)/BLK);
      const k = bx+","+by; (groups.get(k) || groups.set(k, []).get(k)).push([i, c, r]);
    }
    const keys = [...groups.keys()];
    const pool = 6;
    await Promise.all(Array.from({length:pool}, async (_, w) => {
      for (let n = w; n < keys.length; n += pool) {
        const [bx, by] = keys[n].split(",").map(Number);
        const b = await block(name, t, bx, by);
        for (const [i, c, r] of groups.get(keys[n])) {
          const cc = Math.floor(c)-b.c0, rr = Math.floor(r)-b.r0, fc = c-Math.floor(c), fr = r-Math.floor(r);
          const g = (y, x) => { const v = b.data[(rr+y)*b.w + cc+x]; return v < -1000 || v === undefined ? NaN : v; };
          out[i] = g(0,0)*(1-fc)*(1-fr) + g(0,1)*fc*(1-fr) + g(1,0)*(1-fc)*fr + g(1,1)*fc*fr;
        }
        done++; onProgress && onProgress(done);
      }
    }));
  }
  return out;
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
async function planRoute(from, to, vias, costing, onProgress = () => {}){
  const locs = [{lat:from.lat, lon:from.lon}, ...vias.map(v => ({lat:v.lat, lon:v.lon, type:"through"})), {lat:to.lat, lon:to.lon}];
  onProgress("Routing…");
  const r = await postJSON(VAL+"/route", {locations:locs, costing, costing_options:COSTING[costing], units:"miles"});
  const leg = r.trip.legs[0], shp = decode6(leg.shape);
  const cum = [0]; for (let i = 1; i < shp.length; i++) cum.push(cum[i-1] + hav(shp[i-1], shp[i]));
  const speeds = leg.maneuvers.filter(mn => mn.length > 0).map(mn => [cum[mn.begin_shape_index], mn.length*M_PER_MI/Math.max(mn.time, 1)]);
  const det = await routeDetail(leg.shape, costing, COSTING[costing]);
  const roads = []; for (const mn of leg.maneuvers) { const nm = (mn.street_names||[])[0]; if (nm && /^(I |I-|US |[A-Z]{2} |State Route|CA )/.test(nm) && !roads.includes(nm)) roads.push(nm); }
  const raw = await elevations(det.P, n => onProgress(`Reading USGS elevation… ${n} map blocks`));
  const z = cleanProfile(det.d, raw, det.F);
  await passesReady;
  return {from, to, vias, costing, miles:r.trip.summary.length, minutes:r.trip.summary.time/60, roads, speeds,
          d:det.d, P:det.P, N:det.N, step:det.step, clearances:det.clearances,
          zf:Array.from(z, v => v*FT), g5:Array.from(windowGrade(det.d, z, M_PER_MI/2)), passes:passesNear(det.P)};
}
/* Labels for the profile: known passes first, then unnamed summits. */
function profileLabels(route){
  const out = route.passes.map(h => ({mile:route.d[h.at]/M_PER_MI, z:route.zf[h.at], name:h.p.name.replace(/\b\w+/g, w => w[0]+w.slice(1).toLowerCase())}));
  return out.sort((a,b) => b.z-a.z);
}
