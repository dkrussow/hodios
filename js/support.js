/* Hodios support: gas stations, fast chargers, and hospitals along the route (OpenStreetMap via Overpass),
   and per-mile support levels from the gaps between them. Limits are Dave's (proposal, Dec 26):
   gas gap over 60 mi = Caution, over 100 mi (or 40% of the vehicle's range) = Warning;
   fast-charger gap over 100 / 150 mi; nearest ER over 60 / 100 mi. Cell coverage comes in a later step. */
"use strict";
const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
const SUP = {gas:[60, 100], ev:[100, 150], er:[60, 100], rangeFrac:.4,
             // density (Dave, Dec 26): 2 or fewer stations in a 50-mile stretch = Caution, 1 or none in 80 miles = Warning
             dens:[{win:50, max:2, lv:2}, {win:80, max:1, lv:3}]};
const SVC_KIND = {fuel:"Gas", ev:"Fast charger", food:"Food", er:"Hospital"};

/* A DC fast charger, judged from OpenStreetMap tags (many stations carry no socket tags, so names count too). */
function isFastCharger(t){
  if (Object.keys(t).some(k => /^socket:(type2_combo|ccs|chademo|tesla_supercharger|nacs)/.test(k) && t[k] !== "no")) return true;
  const txt = [t.name, t.brand, t.operator, t.network].filter(Boolean).join(" ");
  return /supercharger|electrify america|evgo|ionna|rivian adventure|dc fast|francis energy/i.test(txt) && !/destination/i.test(txt);
}
function svcKind(t){
  if (t.amenity === "fuel") return "fuel";
  if (t.amenity === "charging_station") return isFastCharger(t) ? "ev" : null;
  if (t.amenity === "hospital" || t.healthcare === "hospital") return t.emergency === "no" ? null : "er";
  return null;
}

/* Public Overpass servers turn queries away when busy (429/504), so try each server, then wait and go round again. */
async function overpass(q, say){
  let last;
  for (let round = 0; round < 3; round++) {
    if (round) await new Promise(r => setTimeout(r, 5000*round));
    for (const url of OVERPASS) {
      try {
        const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 90e3);
        const r = await fetch(url, {method:"POST", body:"data=" + encodeURIComponent(q), signal:ctl.signal,
          headers:{"Content-Type":"application/x-www-form-urlencoded"}});
        clearTimeout(tm);
        if (!r.ok) throw new Error(`Overpass ${r.status}`);
        return await r.json();
      } catch (e) { last = e; say && say("Gas and charger lookup: server busy, trying another…"); }
    }
  }
  throw last || new Error("Overpass unavailable");
}

/* Fetch services in a corridor along the route and place each at its route mile. Returns {pois, fetchedAt}. */
let SVC_Q = Promise.resolve();
function fetchServices(route, say){ const p = SVC_Q.then(() => fetchServicesNow(route, say)); SVC_Q = p.catch(() => {}); return p; }
async function fetchServicesNow(route, say){
  const {P, d} = route, n = P.length, step = 2*M_PER_MI, pick = [0];
  for (let i = 1; i < n; i++) if (d[i] - d[pick[pick.length-1]] >= step) pick.push(i);
  if (pick[pick.length-1] !== n-1) pick.push(n-1);
  // boxes around each ~30-mile piece (a box query is far cheaper for the public servers than a buffer around a line);
  // places farther than the corridor are dropped below. One request per ~300 miles.
  const boxes = [];
  for (let c = 0; c < pick.length - 1; c += 15) {
    const seg = pick.slice(c, c + 16).map(i => P[i]), la = seg.map(p => p[0]), lo = seg.map(p => p[1]);
    boxes.push([Math.min(...la), Math.min(...lo), Math.max(...la), Math.max(...lo)]);
  }
  const bb = (b, pad) => `${(b[0]-pad).toFixed(3)},${(b[1]-pad*1.4).toFixed(3)},${(b[2]+pad).toFixed(3)},${(b[3]+pad*1.4).toFixed(3)}`;
  const els = [];
  for (let c = 0; c < boxes.length; c += 10) {
    const part = boxes.slice(c, c + 10);
    const q = `[out:json][timeout:90];(` + part.map(b => `nwr["amenity"~"^(fuel|charging_station)$"](${bb(b, .04)});` +
              `nwr["amenity"="hospital"](${bb(b, .25)});nwr["healthcare"="hospital"](${bb(b, .25)});`).join("") + `);out center tags;`;
    say && say(`Gas stations and chargers: part ${c/10 + 1} of ${Math.ceil(boxes.length/10)}…`);
    els.push(...((await overpass(q, say)).elements || []));
  }
  const seen = new Set(), pois = [];
  // nearest route sample for each place; a coarse pass over every ~0.5 mile, then refine around it
  const coarse = []; for (let i = 0; i < n; i += Math.max(1, Math.round(M_PER_MI/2/route.step))) coarse.push(i);
  for (const e of els) {
    const t = e.tags || {}, kind = svcKind(t); if (!kind) continue;
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon; if (lat == null) continue;
    const key = kind + (t.name || t.brand || "") + lat.toFixed(2) + lon.toFixed(2); if (seen.has(key)) continue; seen.add(key);   // one entry per station, not per charger post
    const p = [lat, lon]; let bi = 0, bd = 1e18;
    for (const i of coarse) { const dd = hav(p, P[i]); if (dd < bd) { bd = dd; bi = i; } }
    for (let i = Math.max(0, bi-30); i < Math.min(n, bi+30); i++) { const dd = hav(p, P[i]); if (dd < bd) { bd = dd; bi = i; } }
    if (bd/M_PER_MI > (kind === "er" ? 20 : 2.5)) continue;
    pois.push({kind, name:t.name || t.brand || SVC_KIND[kind], brand:t.brand || "", lat, lon, mile:d[bi]/M_PER_MI, off:bd/M_PER_MI,
               hours:t.opening_hours || "", town:t["addr:city"] || "",
               tesla:kind === "ev" && (/tesla|supercharger/i.test([t.name, t.brand, t.operator, t.network].filter(Boolean).join(" ")) || (t["socket:tesla_supercharger"] && t["socket:tesla_supercharger"] !== "no"))});
  }
  pois.sort((a, b) => a.mile - b.mile);
  return {pois, fetchedAt:Date.now()};
}

/* Gaps between consecutive stops of one kind; trip start and end count as stops (fill up before you leave). */
function gapsOf(miles, total){
  const xs = [0, ...miles.filter(x => x > 0 && x < total), total], out = [];
  for (let i = 1; i < xs.length; i++) out.push({from:xs[i-1], to:xs[i], len:xs[i]-xs[i-1]});
  return out;
}
const lvOf = (x, lim) => x > lim[1] ? 3 : x > lim[0] ? 2 : 0;

/* Stations inside the window of `win` miles around a mile, the window slid to stay inside the route. */
function countIn(sorted, mile, win, total){
  let a = mile - win/2, b = mile + win/2;
  if (total >= win) { if (a < 0) { b -= a; a = 0; } if (b > total) { a -= b - total; b = total; } }
  let n = 0; for (const x of sorted) { if (x > b) break; if (x >= a) n++; } return n;
}

/* Per-bin support: gas or charger gap the bin sits in, distance to the nearest ER, and the level (0, 2, 3). */
/* Trip presets (proposal, Dec 26). f scales every limit; mult makes them stricter in bad weather or darkness;
   counts=false shows support but leaves it out of the trip's color, except a gap over 80% of the vehicle's range. */
const PRESETS = {
  cautious: {label:"Cautious (new drivers, bad weather)", f:.75, mult:true, counts:true},
  standard: {label:"Standard", f:1, mult:true, counts:true},
  self:     {label:"Self-reliant (shown, not scored)", f:1, mult:false, counts:false},
};
// stricter limits: weather Caution or worse x0.6, darkness alone x0.8, never below these floors
const BAD_F = {weather:.6, dark:.8}, BAD_FLOOR = {gas:[45, 70], ev:[70, 110], er:[45, 75]};

/* Per-bin support facts (gap, density, nearest ER) and the level in good daylight for the trip's preset. */
function applySupport(bins, route, veh){
  const svc = route.svc; if (!svc) return null;
  const total = route.miles, ev = !!veh.ev;
  const energy = svc.pois.filter(p => p.kind === (ev ? "ev" : "fuel") && p.off < 2.2).map(p => p.mile);
  const gaps = gapsOf(energy, total);
  const lim = ev ? SUP.ev : [SUP.gas[0], Math.min(SUP.gas[1], veh.range*SUP.rangeFrac)];
  const ers = svc.pois.filter(p => p.kind === "er");
  const sup = {gaps, lim, ev, range:veh.range, preset:PRESETS[veh.preset] || PRESETS.standard};
  let g = 0;
  for (const b of bins) {
    while (g < gaps.length-1 && gaps[g].to < b.mile) g++;
    let er = Infinity, erP = null; for (const p of ers) { const x = Math.abs(p.mile - b.mile) + p.off; if (x < er) { er = x; erP = p; } }
    let ld = 0, dn = null;
    if (!ev) for (const r of SUP.dens) { if (total < r.win*.8) continue; const c = countIn(energy, b.mile, r.win, total);
      if (c <= r.max && r.lv > ld) { ld = r.lv; dn = {win:r.win, n:c}; } }
    b.sv = {gap:gaps[g], er, erP, ld, dn};
    const s = supportAt(sup, b.sv, false); b.sv.lg = s.lg; b.sv.why = s.why; b.sl = s.lv;
  }
  // route score: stations per 100 miles and the sparsest 50-mile stretch
  let sparse = Infinity; for (const b of bins) sparse = Math.min(sparse, countIn(energy, b.mile, 50, total));
  return {...sup, per100: energy.length/Math.max(1, total)*100, sparse50: isFinite(sparse) ? sparse : 0};
}

/* Support level at one bin; bad = weather Caution or worse, or dark, when you get there. */
function supportAt(sup, sv, bad){
  const P = sup.preset, strict = !!bad && P.mult, k = sup.ev ? "ev" : "gas", bf = BAD_F[bad] || 1;
  const L = (base, floor) => base.map((x, i) => strict ? Math.max(floor[i], x*P.f*bf) : x*P.f);
  const lim = L(sup.lim, BAD_FLOOR[k]), elim = L(SUP.er, BAD_FLOOR.er), why = [];
  let lg = lvOf(sv.gap.len, lim), ld = sv.ld;
  const le = lvOf(sv.er, elim);
  if (lg) why.push(`${sv.gap.len.toFixed(0)} mi between ${sup.ev ? "fast chargers" : "gas stations"}`);
  if (ld > lg) why.push(`only ${sv.dn.n === 0 ? "no" : sv.dn.n} gas station${sv.dn.n === 1 ? "" : "s"} in ${sv.dn.win} mi`);
  lg = Math.max(lg, ld);
  if (le) why.push(isFinite(sv.er) ? `nearest hospital about ${sv.er.toFixed(0)} mi away` : "no hospital within 20 mi of the route");
  let lv = Math.max(lg, le);
  if (lv && strict) why.push(bad === "dark" ? "stricter limits after dark" : "stricter limits in bad weather");
  const scored = P.counts ? lv : sv.gap.len > .8*sup.range ? 3 : 0;
  return {lv, lg, le, why, scored};
}

/* Next stop of a kind at or after a mile. */
function nextSvc(route, kind, mile){ return route.svc ? route.svc.pois.find(p => p.kind === kind && p.mile >= mile && p.off < 2.2) || null : null; }
