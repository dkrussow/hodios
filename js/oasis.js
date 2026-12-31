/* Oasis: Tesla Supercharger stops for the electric car.
   Energy per route mile from speed, temperature, wind, wet road and climbs (2024 Model 3 Long Range AWD baseline,
   tuned by the Wh/mi the car shows), then the stops: the least total time (detour + charging + a fixed cost per stop)
   such that every arrival keeps the reserve, and a bad day (+20% energy) still arrives with 5%.
   Sites: data/chargers.json (tools/oasis_sites.py: supercharge.info + OpenStreetMap places within half a mile). */
"use strict";
const OASIS_DEF = {usable:75, wh70:250, start:90, reserve:10, scale:1, cruise:70, prefer:"fast"};
const OASIS = {
  set(){ return {...OASIS_DEF, ...store.get("oasis", {})}; },
  save(p){ store.set("oasis", {...store.get("oasis", {}), ...p}); },
  sites:null, loading:null,
};
const BAD_DAY = 1.2, BAD_MIN = 5, STOP_MIN = 10, NEAR_MI = 3, DETOUR_MPH = 30;

function oasisLoad(){
  if (OASIS.sites) return Promise.resolve(OASIS.sites);
  return OASIS.loading ||= fetch("data/chargers.json").then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then(async j => {
    // clean every field the page shows or computes with: numbers as numbers, ids as text
    for (const x of j.sites) { x.id = String(x.id); x.kw = +x.kw > 0 ? +x.kw : 150; x.stalls = +x.stalls > 0 ? Math.round(+x.stalls) : null; }
    OASIS.sites = j.sites; OASIS.byId = new Map(j.sites.map(x => [x.id, x]));
    if (typeof notesApply === "function") { notesApply(j.sites, store.get("oasisNotes", [])); notesFetch().then(rows => notesApply(j.sites, rows)); notesFlush(); }
    return j.sites; }).catch(e => { OASIS.loading = null; throw e; });   // a failed load is tried again next time
}

/* Steady-speed Wh/mi on a flat road, 70 °F, no wind, before the owner's scale (about 190 at 55, 250 at 70, 325 at 85 mph). */
function whFlat(mph, s){ return (s.wh70 - 157) + 0.032*mph*mph; }
/* Extra for temperature: heat-pump car, a bit worse than Recurrent's averages on purpose. */
function tempFactor(tF){
  if (tF == null) return 1;
  if (tF >= 105) return 1.10; if (tF >= 90) return 1.05 + (tF - 90)/15*.05;
  if (tF >= 60) return 1;
  if (tF >= 50) return 1 + (60 - tF)/10*.05;
  if (tF >= 25) return 1.05 + (50 - tF)/25*.10;
  if (tF >= 10) return 1.15 + (25 - tF)/15*.07;
  return 1.22 + Math.min(.08, (10 - tF)/20*.08);
}
/* Climb energy: about 2,300 kg with family and luggage, 90% drive efficiency up, 60% back down. */
function climbKwh(dzM){ const e = 2300*9.81*Math.abs(dzM)/3.6e6; return dzM > 0 ? e/.9 : -e*.6; }
const FT_PER_M = 3.28084;   // route heights (route.zf) are in feet

/* kWh for each 1-mile bin at the hour the plan reaches it. sim = simulate(m, t0). */
function oasisEnergy(m, route, sim, s = OASIS.set()){
  const zf = route.zf;
  return m.bins.map((b, i) => {
    const r = sim.bins[i] || {}, mi = b.to - b.from;
    // Valhalla's freeway speeds run low (about 62 mph on I-5): on freeway-speed miles use the speed you actually drive
    const vRoute = Math.min(80, mi/(b.sec/3600) || 60), mph = vRoute >= 55 ? Math.max(vRoute, s.cruise) : vRoute;
    const hw = (r.wind || 0)*(r.headw || 0);
    const air = Math.max(0, mph + (hw < 0 ? hw*.5 : hw));          // headwind counts in full, tailwind only half (safety)
    const drag = 0.032*(air*air - mph*mph);
    let wh = (whFlat(mph, s) + drag) * tempFactor(r.tF) * ((r.rainHr > .01 || r.snowHr > .02 || r.ice > 0) ? 1.10 : 1);
    const za = zf[b.a], zb = zf[b.b];
    const climb = isNaN(za) || isNaN(zb) ? 0 : climbKwh((zb - za)/FT_PER_M);
    return {kwh: Math.max(0, wh*mi/1000*s.scale + climb), mi, tF:r.tF, climb};
  });
}

/* Sites within NEAR_MI of the route, with their mile along it and how far off the road they sit. */
function oasisAlong(route, sites){
  const P = route.P, d = route.d, step = Math.max(1, Math.round(400/route.step)), out = [];
  let lo = [90, 180], hi = [-90, -180];
  for (const p of P) { lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])]; }
  for (const s of sites) {
    if (s.lat < lo[0] - .1 || s.lat > hi[0] + .1 || s.lon < lo[1] - .1 || s.lon > hi[1] + .1) continue;
    let best = Infinity, bi = 0;
    for (let i = 0; i < P.length; i += step) { const x = hav(P[i], [s.lat, s.lon]); if (x < best) { best = x; bi = i; } }
    for (let i = Math.max(0, bi - step); i < Math.min(P.length, bi + step); i++) { const x = hav(P[i], [s.lat, s.lon]); if (x < best) { best = x; bi = i; } }
    const off = best/M_PER_MI;
    if (off <= NEAR_MI) out.push({...s, mile:d[bi]/M_PER_MI, off});
  }
  return out.sort((a, b) => a.mile - b.mile);
}

/* Charging power (kW) the car takes at a state of charge, capped by the site. */
function carKw(soc, siteKw){
  // 2024 Model 3 Long Range AWD: 250 kW peak, about 27-30 min for 10-80% on a V3 (EV Database: 27 min, 124 kW average); this curve gives 29.
  // The car can't take more than 250 kW, so 325 and 500 kW (V4) sites charge it no faster than 250 kW (V3) ones.
  // 150 kW and slower (V2, urban) stalls are shared in pairs, so expect about 85% of the posted power.
  const c = soc < 15 ? 250 : soc < 30 ? 250 - (soc - 15)*5 : soc < 50 ? 175 - (soc - 30)*3.25 : soc < 70 ? 110 - (soc - 50)*2.4 : soc < 85 ? 62 - (soc - 70)*1.33 : 42 - (soc - 85)*1.2;
  const site = (siteKw || 150) <= 150 ? (siteKw || 150)*0.85 : siteKw;
  return Math.max(8, Math.min(c, site));
}
function chargeMin(from, to, siteKw, usable){
  let t = 0; for (let p = Math.floor(from); p < to; p++) t += usable/100 / carKw(p, siteKw) * 60;
  return t;
}
/* Reserve at a stop by how far the nearest other site is (10 / 15 / 20 / 25%), never below the trip's floor. */
function reserveAt(gap, floor){ return Math.max(floor, gap <= 40 ? 10 : gap <= 80 ? 15 : gap <= 120 ? 20 : 25); }
/* A small time bonus (minutes) for a nicer stop: Dave's food, a restroom, a family rating. */
/* The site as loaded (with family notes), for a copy made along a route. */
function siteNow(site){ return OASIS.sites && OASIS.byId ? OASIS.byId.get(site.id) || site : site; }
/* How much a stop is worth to you, in minutes, by the trip's stop choice:
   fast  = shortest time en route; amenities and ratings only break near-ties (a few seconds)
   fav   = favorite stops: family ratings (Overall, Loo Review, Safety) and Dave's food and restrooms count up to 6 min a stop,
           well under the 10-min cost of a stop, so a favorite never adds a stop on its own; a poorly rated site costs up to 10 min
   mix   = half way: half the score, up to 3 min a stop
   A detour or a slower charger still counts in full minutes, so a favorite only wins when it's close in time. */
function favScore(site){
  site = siteNow(site); const k = new Set((site.places || []).map(p => p.k)); let b = 0;
  if (site.rating) b += (site.rating - 3)*3;          // 5 stars: +6, 1 star: -6
  if (site.loo) b += (site.loo - 3)*1.5;              // Lorelie's Loo Review
  if (site.safe) b += (site.safe - 3)*1.5;
  if (k.has("food")) b += 2; if (k.has("restroom") || k.has("coffee")) b += 1.5; if (k.has("store")) b += 1;
  if (site.stalls >= 16) b += .5;
  return b;
}
function niceMin(site){
  const pref = OASIS.set().prefer;
  if (pref === "fav") return Math.max(-10, Math.min(6, favScore(site)));
  if (pref === "mix" || pref === "nice") return Math.max(-5, Math.min(3, favScore(site)/2));
  return Math.max(0, Math.min(.05, favScore(site)*.005));
}

/* Opening hours from the Supercharger list ("8 AM–10 PM", "7:00am - 10:00pm", "10:00 - 19:00", "24/7").
   Returns [open, close] in minutes after midnight (close may be past midnight, e.g. 1 AM = 1500), or null when always open or unreadable. */
const OASIS_HOURS = new Map();
function oasisParseHours(h){
  if (!h) return null; if (OASIS_HOURS.has(h)) return OASIS_HOURS.get(h);
  let out = null; const t = String(h).replace(/\u202f/g, " ").toLowerCase();
  if (!/24\s*\/\s*7|24 hours/.test(t)) {
    const re = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/g, got = [];
    let x; while ((x = re.exec(t)) && got.length < 2) { const hh = +x[1], mm = +(x[2] || 0); if (hh > 24 || mm > 59 || (!x[2] && !x[3])) continue; got.push({hh, mm, ap:x[3]}); }
    if (got.length === 2) {
      if (!got[0].ap && got[1].ap) got[0].ap = got[0].hh <= got[1].hh && got[1].ap === "pm" && got[0].hh < 12 && got[0].hh >= 5 && got[1].hh < got[0].hh ? "am" : (got[1].ap === "pm" && got[0].hh > got[1].hh ? "am" : got[1].ap);
      const mins = g => { let hh = g.hh % 12; if (g.ap === "pm") hh += 12; if (!g.ap) hh = g.hh % 24; return hh*60 + g.mm; };
      const o = mins(got[0]); let c = mins(got[1]); if (c <= o) c += 1440;
      if (c - o < 1440) out = [o, c];
    }
  }
  OASIS_HOURS.set(h, out); return out;
}
/* Open the whole time from arrival (ms) for this many minutes? Uses the phone's clock, which is local time on the trip. */
function oasisOpenAt(h, ms, min){
  const w = oasisParseHours(h); if (!w) return true;
  const d = new Date(ms), m = d.getHours()*60 + d.getMinutes();
  for (const base of [0, -1440]) { const a = m - base; if (a >= w[0] && a + min <= w[1]) return true; }   // also a window that opened yesterday evening
  return false;
}

/* Plan the stops. Returns {stops:[{site, mile, arrive, depart, min}], arrive, ok, why}.
   opt.clockAt(mile) gives the clock time (ms) at that mile without stops; with it, a site that is closed on arrival or closes mid-charge is never picked. */
function oasisPlan(route, energy, cands, opt = {}){
  const s = OASIS.set(), U = s.usable, floor = opt.reserve ?? s.reserve, start = opt.start ?? s.start;
  const cum = [0]; for (const e of energy) cum.push(cum[cum.length - 1] + e.kwh);
  const bins = energy.length, miles = route.miles;
  const atMile = mi => { const i = Math.max(0, Math.min(bins, Math.round(mi / (miles/bins)))); return cum[i]; };
  const m0 = opt.fromMile || 0, skip = opt.skip || new Set();
  const pts = [{mile:m0, start:true}, ...cands.filter(c => c.mile > m0 + .5 && !skip.has(c.id) && c.status !== "CLOSED_TEMP"), {mile:miles, end:true}];
  pts.forEach((p, i) => { p.e = atMile(p.mile); p.det = (p.off || 0)*0.25;   // detour: about 0.25 kWh per mile off the road, each way
    const prev = pts.slice(1, -1).filter(q => q !== p && Math.abs(q.mile - p.mile) > 1);   // a second listing at the same place is not a backup
    p.gap = prev.length ? Math.min(...prev.map(q => Math.abs(q.mile - p.mile))) : 999;
    p.need = p.end ? Math.max(10, s.reserve) : reserveAt(p.gap, floor); });   // the slider is for charging stops; the destination keeps the usual floor
  // DP: best[i][soc] = least minutes to arrive at point i with that whole-percent charge
  // stops the family picked by hand: every leg must end at or before the next one, so the plan goes through it
  const pick = opt.pick || new Set(), nextPick = pts.map((_, i) => { for (let j = i + 1; j < pts.length - 1; j++) if (pick.has(pts[j].id)) return j; return pts.length - 1; });
  const favCap = {fav:6, mix:3, nice:3}[s.prefer] || 0;
  const N = pts.length, INF = 1e9, best = pts.map(() => new Float64Array(101).fill(INF)), from = pts.map(() => new Array(101).fill(null));
  best[0][Math.max(0, Math.min(100, Math.floor(start)))] = 0;   // round down: 15.6% counts as 15
  for (let i = 0; i < N - 1; i++) {
    for (let a = 0; a <= 100; a++) {
      const t0 = best[i][a]; if (t0 >= INF) continue;
      const p = pts[i], deps = p.start ? [a] : [];
      if (!p.start) {
        // charge only as much as some next stop needs (its reserve, or the bad-day margin), or to 100%: the fastest plan never charges a minute more
        const D = new Set([100]); if (pick.has(p.id)) D.add(a);   // a stop you picked may need no charge at all
        for (let j = i + 1; j <= nextPick[i]; j++) {
          const q = pts[j], u = (q.e - p.e + p.det + q.det)/U*100; if (u > 100) break;
          const d = Math.ceil(Math.max(q.need + u, BAD_MIN + u*BAD_DAY) - 1e-9); if (d > a && d < 100) D.add(d);
        }
        deps.push(...[...D].sort((x, y) => x - y));
      }
      for (const dep of deps) {
        if (!p.start && opt.clockAt && p.hours && !oasisOpenAt(p.hours, opt.clockAt(p.mile) + (t0 + (p.off || 0)/DETOUR_MPH*60)*60000, chargeMin(a, dep, p.kw, U) + STOP_MIN)) continue;
        // favorites change which stops, never how many: each stop first pays back the most credit any stop could get
        const cm = p.start ? 0 : chargeMin(a, dep, p.kw, U) + STOP_MIN + 2*p.off/DETOUR_MPH*60 + favCap - niceMin(p);
        for (let j = i + 1; j <= nextPick[i]; j++) {
          const q = pts[j], used = q.e - p.e + p.det + q.det, arr = dep - used/U*100, bad = dep - used*BAD_DAY/U*100;
          if (bad < BAD_MIN || arr < q.need) { if (arr < 0) break; continue; }
          const ar = Math.floor(arr), t = t0 + cm;
          if (t < best[j][ar]) { best[j][ar] = t; from[j][ar] = {i, a, dep, min: p.start ? 0 : chargeMin(a, dep, p.kw, U)}; }
        }
      }
    }
  }
  let ba = -1, bt = INF; for (let a = 0; a <= 100; a++) if (best[N-1][a] < INF && (best[N-1][a] < bt - 1e-9 || (best[N-1][a] === bt && a > ba))) { bt = best[N-1][a]; ba = a; }
  if (ba < 0) {
    let g = 0, ga = null, gb = null; for (let i = 1; i < N; i++) if (pts[i].mile - pts[i-1].mile > g) { g = pts[i].mile - pts[i-1].mile; ga = pts[i-1]; gb = pts[i]; }
    const gtxt = g > 120 ? ` The longest stretch with no Supercharger is ${g.toFixed(0)} mi (${ga.start ? "from here" : oesc0(ga.name)} to ${gb.end ? "the destination" : oesc0(gb.name)}).` : "";
    const ptxt = pick.size ? " A stop you picked may be closed when you'd get there or too far from the others: tap Let Travel Buddha choose." : "";
    return {stops:[], ok:false, arrive:null, cands, pts, gap:g, why:"No set of Superchargers on this route keeps the reserve and a bad-day margin." + gtxt + ptxt + " Start fuller, lower the arrival target, or pick another route."};
  }
  const stops = []; let j = N - 1, a = ba;
  while (from[j][a]) { const f = from[j][a]; if (!pts[f.i].start) stops.unshift({site:pts[f.i], mile:pts[f.i].mile, arrive:f.a, depart:f.dep, min:Math.round(f.min)}); j = f.i; a = f.a; }
  return {stops, ok:true, arrive:ba, cands, pts};
}

/* Charging sites the family chose by tapping "Use this stop"; kept for the current route only. */
const OPICK = new Set(); let OPICK_ROUTE = null;
function oPicks(){ if (typeof S !== "undefined" && S.route !== OPICK_ROUTE) { OPICK.clear(); OPICK_ROUTE = S.route; } return OPICK; }
/* Clock time at a mile, from the departure's simulated drive (no stops). */
function oasisClock(m, sim){
  if (!sim || !sim.bins || !sim.bins.length) return null;
  return mile => { let i = m.bins.findIndex(b => b.to >= mile); if (i < 0) i = m.bins.length - 1; return sim.bins[i].t ?? sim.t0; };
}
const oesc0 = t => String(t ?? "").replace(/,\s*[A-Z]{2}\b.*/, "");
/* Everything for one route and departure: energy, nearby sites, the plan. */
async function oasisForRoute(m, route, sim, opt){
  const sites = await oasisLoad();
  const energy = oasisEnergy(m, route, sim);
  const cands = oasisAlong(route, sites);
  const plan = oasisPlan(route, energy, cands, {clockAt:oasisClock(m, sim), ...opt}); plan.energy = energy;
  plan.kwh = energy.reduce((x, e) => x + e.kwh, 0); plan.whmi = plan.kwh*1000/route.miles;
  return plan;
}
const KW_CLASS = kw => kw >= 325 ? "fast" : kw >= 250 ? "std" : kw >= 100 ? "slow" : "urban";
// charger colours: greens and teals only, so they never look like a road caution (yellow) or warning (orange, red)
// green (325-500 kW) and sky blue (250) stand out; under 250 kW is small faded grey (120-150 filled, 72 a faint ring)
const O_DOT = {fast:"#22c55e", std:"#38bdf8", slow:"#6b7280", urban:"#0f1412"};
// Leaflet style for a charger dot: 72 kW is a hollow light ring; temporarily closed is mid grey with a dashed white edge
function oDotStyle(c, r){
  if (c.status === "CLOSED_TEMP") return {radius:r, color:"#fff", weight:1.5, dashArray:"2 2", fillColor:"#6b7280", fillOpacity:1};
  const k = KW_CLASS(c.kw);
  // under 250 kW: small and faded, so the fast sites stand out (Dave)
  if (k === "urban") return {radius:Math.round(r*.6), color:"#6b7280", weight:1.5, opacity:.45, fillColor:"#0f1412", fillOpacity:.3};
  if (k === "slow") return {radius:Math.round(r*.6), color:"#0f1412", weight:1, opacity:.45, fillColor:"#6b7280", fillOpacity:.45};
  return {radius:r, color:"#0f1412", weight:1.5, fillColor:O_DOT[k], fillOpacity:1};
}
if (typeof module !== "undefined") module.exports = {oasisParseHours, oasisOpenAt, whFlat, tempFactor, climbKwh, oasisEnergy, oasisAlong, oasisPlan, chargeMin, carKw, reserveAt, KW_CLASS};

/* ---------- trip page: settings, the stops card and map dots ---------- */
const PLACE_ICON = {fuel:"⛽", food:"🍴", coffee:"☕", store:"🛒", restroom:"🚻", hotel:"🏨", park:"🌳"};
const oesc = t => String(t ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;"}[c]));

/* The few places worth a chip: Dave's food first, then coffee, Walmart/Target, a restroom, a hotel. */
function topPlaces(site, n = 4){
  const order = {food:0, coffee:1, store:2, restroom:3, hotel:4, park:5};
  return (site.places || []).slice().sort((a, b) => order[a.k] - order[b.k] || a.mi - b.mi).slice(0, n);
}
function chipsHTML(site, n){ return topPlaces(site, n).map(p => `<span class="o-chip">${p.f === "t" || /taco|burrito/i.test(p.n) ? "🌮" : PLACE_ICON[p.k] || ""} ${oesc(p.n)} <small>${p.mi.toFixed(1)} mi</small></span>`).join(""); }
function oasisOn(){ const v = document.getElementById("vehicle"), o = document.getElementById("oasis"); return v && o && v.value === "tesla" && o.checked; }

(function wireOasis(){
  const $o = id => document.getElementById(id); if (!$o("oasis")) return;
  const s = OASIS.set();
  $o("oasis").checked = store.get("oasisOn", true); $o("o-start").value = String(s.start); $o("o-res").value = String(s.reserve); $o("o-wh").value = s.wh70;
  const again = () => { if (typeof S !== "undefined" && S.sim) return renderOasis(); };
  $o("oasis").addEventListener("change", () => { store.set("oasisOn", $o("oasis").checked); again(); });
  $o("o-start").addEventListener("change", () => { OASIS.save({start:+$o("o-start").value}); again(); });
  $o("o-res").addEventListener("change", () => { OASIS.save({reserve:+$o("o-res").value}); again(); });
  $o("o-notes-url").value = store.get("oasisNotesUrl", typeof NOTES_URL_DEF === "string" ? NOTES_URL_DEF : "");
  $o("o-notes-url").addEventListener("change", () => { const u = $o("o-notes-url").value.trim();
    const ok = !u || /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u);
    $o("o-notes-msg").textContent = ok ? (u ? "Family notes address saved." : "") : "That isn't the web app address. In Apps Script use Deploy → New deployment → Web app and copy the URL that ends in /exec.";
    if (ok) { store.set("oasisNotesUrl", u); OASIS.loading = null; OASIS.sites = null; again(); } });
  $o("o-prefer").value = s.prefer === "nice" ? "mix" : s.prefer; $o("o-prefer").addEventListener("change", () => { OASIS.save({prefer:$o("o-prefer").value}); const was = S.oasis ? S.oasis.stops.map(x => x.site.id).join() : "";
    Promise.resolve(again()).then(() => { const n = S.oasis; if (n && typeof status === "function") status(n.stops.map(x => x.site.id).join() === was ? "Re-planned: same stops." : `Re-planned: ${n.stops.length} stop${n.stops.length === 1 ? "" : "s"}, arrive ${n.arrive}%.`); }); });
  $o("o-cruise").value = String(s.cruise); $o("o-cruise").addEventListener("change", () => { OASIS.save({cruise:+$o("o-cruise").value}); again(); });
  $o("o-wh").addEventListener("change", () => { const v = +$o("o-wh").value; if (v >= 150 && v <= 450) { OASIS.save({wh70:v}); again(); } });
})();

let oasisLayer = [], oasisSeq = 0;
async function renderOasis(){
  const card = document.getElementById("oasis-card"), seq = ++oasisSeq;
  for (const l of oasisLayer) l.remove(); oasisLayer = [];
  if (!oasisOn() || !S.route) { card.hidden = true; S.oasis = null; return; }   // multi-day trips: this day's section, from Battery at start
  card.hidden = false; document.getElementById("o-sum").textContent = "Working out stops…";
  let plan;
  try { plan = await oasisForRoute(S.m, S.route, S.sim, {pick:oPicks()}); }
  catch (e) { document.getElementById("o-sum").textContent = "Couldn't load the Supercharger list."; return; }
  if (seq !== oasisSeq) return;
  S.oasis = plan;
  const chargeMin = plan.stops.reduce((x, s) => x + s.min, 0);
  document.getElementById("o-sum").textContent = plan.ok
    ? `${plan.stops.length} stop${plan.stops.length === 1 ? "" : "s"} · about ${Math.round(chargeMin)} min charging · arrive with ${plan.arrive}% · ${Math.round(plan.whmi)} Wh/mi expected`
    : "No safe plan";
  document.getElementById("o-why").textContent = plan.ok ? oasisWhy(plan) : plan.why;
  document.getElementById("o-stops").innerHTML = plan.stops.map((s, i) => `<li><div class="o-head"><b>${i + 1}. ${oesc(s.site.name)}</b>
      <span class="o-kw ${KW_CLASS(s.site.kw)}">${s.site.kw || "?"} kW · ${s.site.stalls || "?"} stalls</span></div>
    <div class="note">mile ${s.mile.toFixed(0)}${s.site.off > .3 ? ` (${s.site.off.toFixed(1)} mi off route)` : ""} · arrive <b>${s.arrive}%</b> · charge about ${s.min} min to ${s.depart}%${s.site.host ? " · " + oesc(s.site.host) : ""}</div>
    ${typeof ratingHTML === "function" && siteNow(s.site).notes ? ratingHTML(s.site) : ""}
    <div class="o-chips">${chipsHTML(s.site, 4) || '<span class="note">No listed food or shops within ½ mile</span>'}</div></li>`).join("");
  // map: every Supercharger near the route as a small dot by speed, planned stops as big teal numbered dots with names
  if (typeof map === "undefined" || !map) return;
  const planned = new Set(plan.stops.map(s => s.site.id));
  // chargers sit in their own layer above the coloured road, with a finger-sized tap area, so a tap near the highway opens the charger, not the road report
  if (!map.getPane("oasis")) { map.createPane("oasis").style.zIndex = 620;
    const lz = () => map.getContainer().classList.toggle("o-lowzoom", map.getZoom() < 8); map.on("zoomend", lz); lz(); }
  const tip = c => `${oesc(c.name)} · ${c.kw} kW · ${c.stalls || "?"} stalls · mile ${c.mile.toFixed(0)}${c.status === "CLOSED_TEMP" ? " · temporarily closed" : ""}`;
  for (const c of plan.cands) if (!planned.has(c.id)) {
    oasisLayer.push(L.circleMarker([c.lat, c.lon], {pane:"oasis", ...oDotStyle(c, 6), interactive:false}).addTo(map));
    oasisLayer.push(L.circleMarker([c.lat, c.lon], {pane:"oasis", radius:16, stroke:false, fillOpacity:0, fillColor:"#000"}).bindTooltip(tip(c))
      .on("click", e => { L.DomEvent.stop(e); oasisPop(c, e.latlng); }).addTo(map));
  }
  plan.stops.forEach((s, i) => oasisLayer.push(L.marker([s.site.lat, s.site.lon], {zIndexOffset:1000, icon:L.divIcon({className:"o-pin", html:`<span>${i + 1}</span>`, iconSize:[26, 26], iconAnchor:[13, 13]})})
      .bindTooltip(oesc(s.site.name.replace(/, [A-Z]{2}\b/, "")), {permanent:true, direction:"right", offset:[12, 0], className:"o-label"})
      .on("click", e => { L.DomEvent.stop(e); oasisPop(s.site, e.latlng); }).addTo(map)));
}
/* Trip map: tap a charger for its card; "Use this stop" re-plans the stops around it. */
function oasisPop(c, at){
  const plan = S.oasis; if (!plan) return;
  const st = plan.stops.find(x => x.site.id === c.id), real = siteNow(c), picked = oPicks().has(c.id);
  const el = document.createElement("div"); el.className = "o-pop";
  el.innerHTML = `<b>${st ? `<span class="o-num">${plan.stops.indexOf(st) + 1}</span>` : ""}${oesc(c.name)}</b><br><span class="o-kw ${KW_CLASS(c.kw)}">${c.kw} kW · ${c.stalls || "?"} stalls</span>
    <div class="note">mile ${c.mile.toFixed(0)}${st ? ` · arrive ${st.arrive}% · charge ${st.min} min to ${st.depart}%` : ""}${real.hours ? " · " + oesc(real.hours) : ""}${c.status === "CLOSED_TEMP" ? " · <b class='bad'>temporarily closed</b>" : ""}</div>
    ${typeof ratingHTML === "function" ? ratingHTML(c) : ""}<div class="o-chips">${chipsHTML(real, 5)}</div>
    <div class="o-btns">${!st && c.status !== "CLOSED_TEMP" ? `<button class="btn o-use" type="button" data-use>Use this stop</button>` : ""}${picked ? `<button class="btn ghost" type="button" data-unpick>Let Travel Buddha choose</button>` : ""}</div>`;
  const pop = L.popup({maxWidth:300, minWidth:220, autoPanPaddingTopLeft:[10, 80], autoPanPaddingBottomRight:[10, 20]}).setLatLng(at).setContent(el).openOn(map);
  const again = () => { map.closePopup(pop); renderOasis().then(() => { const n = S.oasis; if (n) status(n.ok ? `Re-planned: ${n.stops.length} stop${n.stops.length === 1 ? "" : "s"}, arrive ${n.arrive}%.` : "No safe plan with that stop. Tap it and choose Let Travel Buddha choose."); }); };
  el.querySelector("[data-use]")?.addEventListener("click", () => { oPicks().add(c.id); if (typeof OD !== "undefined") OD.skip.delete(c.id); again(); });
  el.querySelector("[data-unpick]")?.addEventListener("click", () => { oPicks().delete(c.id); again(); });
}
/* One line on what shaped the plan: cold, heat, climbs. */
function oasisWhy(plan){
  const e = S.oasisEnergy || null, s = OASIS.set();
  const bits = [`Expected ${Math.round(plan.whmi)} Wh/mi vs ${s.wh70} on a mild flat day at 70 mph`];
  const temps = S.sim.bins.map(r => r.tF).filter(t => t != null);
  if (temps.length) { const lo = Math.min(...temps), hi = Math.max(...temps);
    if (lo < 50) bits.push(`cold down to ${Math.round(lo)} °F`); if (hi > 90) bits.push(`heat up to ${Math.round(hi)} °F`); }
  const climb = S.route.passes && S.route.passes.length ? `passes: ${S.route.passes.slice(0, 2).map(h => h.p.name).join(", ")}` : "";
  if (climb) bits.push(climb);
  return bits.join(" · ") + ".";
}

/* ---------- driver mode: next stop (screen 1), map + card (screen 2), next stops (screen 3), search ---------- */
const OD = {reserve:null, now:null, skip:new Set(), plan:null, k:0, here:null, map:null, layer:[], sel:null};
const $id = id => document.getElementById(id);
const SEARCH = [
  ["tesla", "Tesla station by name"], ["Taco Bell"], ["Del Taco"], ["In-N-Out"], ["A&W"], ["Panda Express"],
  ["taco", "Taco, burrito or Mexican"], ["veg", "Vegetarian-friendly"], ["burger", "Burger with veggie options"], ["Panera"], ["Noodles & Company"],
  ["Round Table"], ["Starbucks"], ["Walmart"], ["Target"], ["Costco"], ["restroom", "Restroom, rest area or travel center"], ["hotel", "Hotel"], ["park", "Park to walk"],
  ["fuel", "Gas station"], ["fast", "Fastest chargers (325 kW+)"], ["loo4", "Lorelie's Loo Review 4+"], ["safe4", "Safety 4+"], ["rated4", "Family favorites (4+ stars)"], ["note", "Family notes contain…"],
];
/* Choices that need the Supercharger list (electric car with charging stops on), and ones only for other vehicles. */
const EV_ONLY = /^(tesla|fast|loo4|safe4|rated4|note|park)$/, ROAD_ONLY = /^(fuel)$/;
/* Driver search works two ways: with a charge plan (chargers and places) or, for any other vehicle, places along the road only. */
const odEV = () => oasisOn() && !!OD.plan;
const VEG_BURGER = /habit burger|\bthe habit\b|burger king|carl'?s|red robin|five guys|shake shack/i;
/* Tesla spells street types out ("Bernard Drive"), supercharge.info abbreviates ("Bernard Dr"): compare in one form. */
const ABBR = {drive:"dr", avenue:"ave", av:"ave", street:"st", road:"rd", lane:"ln", boulevard:"blvd", parkway:"pkwy", highway:"hwy", hiway:"hwy", place:"pl",
  court:"ct", circle:"cir", center:"ctr", centre:"ctr", north:"n", south:"s", east:"e", west:"w", mount:"mt", saint:"st", freeway:"fwy", expressway:"expy", way:"way"};
const normWords = t => String(t || "").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean).map(w => ABBR[w] || w);
function nameHit(site, q){
  const want = normWords(q); if (!want.length) return false;
  const have = new Set(normWords([site.name, site.host, site.city, site.addr].join(" ")));
  return want.every(w => have.has(w) || [...have].some(h => h.startsWith(w) && w.length >= 3));
}
const isTaco = p => p.k === "food" && (p.f === "t" || /taco|burrito|taqueria|chipotle|qdoba|rubio|baja fresh|el pollo loco/i.test(p.n));
function siteMatches(site, q, name){
  site = siteNow(site); const P = site.places || [];
  if (q === "tesla") return nameHit(site, name);
  if (q === "fast") return site.kw >= 325;
  if (q === "loo4") return site.loo >= 4; if (q === "safe4") return site.safe >= 4; if (q === "rated4") return site.rating >= 4;
  if (q === "note") return !!name && (site.notes || []).some(n => String(n.text).toLowerCase().includes(name.toLowerCase()));
  if (q === "restroom") return P.some(p => p.k === "restroom") || /lounge/i.test(site.host || "");
  if (q === "hotel" || q === "park") return P.some(p => p.k === q);
  if (q === "taco") return P.some(isTaco);
  if (q === "burger") return P.some(p => VEG_BURGER.test(p.n));
  if (q === "veg") return P.some(p => p.f === "v" || /panera|noodles|mod pizza|blaze pizza/i.test(p.n));
  return P.some(p => p.n.toLowerCase() === q.toLowerCase()) || (site.host || "").toLowerCase().includes(q.toLowerCase());   // chargers in the brand's own lot
}
function placeFor(site, q){
  site = siteNow(site); const P = site.places || [];
  const f = P.find(p => q === "restroom" ? p.k === "restroom" : q === "hotel" || q === "park" ? p.k === q : q === "taco" ? isTaco(p) : q === "burger" ? VEG_BURGER.test(p.n)
    : q === "veg" ? p.f === "v" || /panera|noodles|mod pizza|blaze pizza/i.test(p.n) : p.n.toLowerCase() === q.toLowerCase());
  return f ? `${f.n} ${f.mi.toFixed(1)} mi` : q === "restroom" && /lounge/i.test(site.host || "") ? "Tesla lounge" : site.host && site.host.toLowerCase().includes(q.toLowerCase()) ? `${site.host}, at the chargers` : "";
}

/* Battery % at a mile on a plan (start, minus energy, plus each charge; a stop behind you counts as charged). */
function socAt(plan, mile, start, m0){
  const s = OASIS.set(), E = plan.energy, per = S.route.miles/E.length;
  let soc = start, mm = m0;
  const used = (a, b) => { let k = 0; for (let i = Math.floor(a/per); i < Math.min(E.length, Math.floor(b/per)); i++) k += E[i].kwh; return k/s.usable*100; };
  for (const st of plan.stops) { if (st.mile > mile || st.mile < m0) continue; soc = st.depart; mm = st.mile; }
  return Math.max(0, soc - used(mm, mile));
}
/* Where the battery is now: "Battery now" carried forward if set, else the trip plan's estimate. Then plan the rest from here. */
async function odPlan(mile){
  const s = OASIS.set();
  const sites = await oasisLoad(), energy = S.oasis && S.oasis.energy || oasisEnergy(S.m, S.route, S.sim);
  const cands = S.oasis && S.oasis.cands || oasisAlong(S.route, sites);
  const base = S.oasis && S.oasis.ok ? S.oasis : null;
  let soc, from;
  if (OD.now && OD.now.mile <= mile + .5) { soc = socAt({energy, stops:[]}, mile, OD.now.soc, OD.now.mile); from = "now"; }
  else if (base) { soc = socAt(base, mile, s.start, 0); from = "plan"; }
  else { soc = socAt({energy, stops:[]}, mile, s.start, 0); from = "start"; }
  soc = Math.round(soc);
  // live: clock times from now, at the pace the drive simulation expects from here
  const clk = oasisClock(S.m, S.sim), off = clk && Date.now() > S.sim.t0 ? Date.now() - clk(mile) : 0;   // before the trip starts, keep the planned times
  const p = oasisPlan(S.route, energy, cands, {reserve: OD.reserve ?? s.reserve, skip:OD.skip, fromMile:mile, start:soc, clockAt: clk && (mi => clk(mi) + off), pick:oPicks()});
  p.energy = energy; p.cands = cands; p.socNow = soc; p.socFrom = from; return p;
}
const odRes = () => OD.reserve ?? OASIS.set().reserve;
function odSliderHTML(){
  return `<label class="o-slide"><span>Arrive with at least <b id="o-resv">${odRes()}%</b></span>
    <input type="range" id="o-res-slide" min="10" max="50" step="5" value="${odRes()}" aria-label="Arrive with at least"></label>`;
}
function odBtnsHTML(next){
  return `<div class="o-btns">${next ? `<a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:next.site.lat, lon:next.site.lon})}">Go to</a>
    <button class="btn ghost" type="button" id="o-skip">Skip</button>` : ""}<button class="btn ghost o-nearest" type="button" id="o-near">⚡ Nearest</button>${odBattBtn()}</div>`;
}
/* Battery shortcut beside Go to / Skip / Nearest: shows the level Oasis is using; tapping opens the phone's number wheel to set it. */
function odBattBtn(){
  const p = OD.plan, cur = p && p.socNow != null ? Math.round(p.socNow) : null, set = p && p.socFrom === "now";
  return `<label class="btn o-batt ${set ? "set" : ""}" title="Set the battery % the car shows now; Travel Buddha re-plans from it">🔋 Battery <span>${cur != null ? cur + "%" : "?"}</span><small>${set ? "set by you · tap to change" : "estimate · tap to set"}</small>
    <select id="o-now2" aria-label="Battery now, percent">${Array.from({length:100}, (_, i) => 100 - i).map(v => `<option value="${v}" ${v === cur ? "selected" : ""}>${v}%</option>`).join("")}</select></label>`;
}
let odKey = "", odBusy = false;
async function renderOasisDriver(k, live, here, force){
  const box = $id("d-oasis"), box2 = $id("d-oasis2"); OD.k = k; OD.here = here; OD.live = live;
  if (!oasisOn() || !S.route) { box.hidden = true; box2.hidden = true; return; }
  // GPS fixes come every second or so: only rebuild when something that changes the plan changed, and never mid-drag
  const key = [S.route.miles, S.sim.t0, k, odRes(), [...OD.skip].join(), [...oPicks()].join(), OD.now ? OD.now.soc + "@" + OD.now.mile : ""].join("|");
  if (!force && (key === odKey || odBusy)) return;
  odKey = key;
  let plan; try { plan = OD.plan = await odPlan(S.m.bins[k].from); }
  catch (e) { box.hidden = false; box2.hidden = true; box.innerHTML = `<div class="o-next"><div class="o-lab">CHARGING</div><div class="o-big1">Couldn't load the Supercharger list</div><p>Check signal; it tries again on the next refresh.</p></div>`; odKey = ""; return; }
  const mile = S.m.bins[k].from; box.hidden = false; box2.hidden = false;
  const nowLine = `<div class="o-soc">Battery now about <b>${plan.socNow}%</b> <small>${plan.socFrom === "now" ? "from your Battery now" : plan.socFrom === "plan" ? "estimated from the plan; set Battery now if it differs" : "estimated; set Battery now"}</small></div>`;
  const next = plan.ok ? plan.stops[0] : null;
  if (!plan.ok) {
    box.innerHTML = `<div class="o-next bad"><div class="o-lab">CHARGING</div><div class="o-big1">No safe plan from here</div><p>${oesc(plan.why)}</p>${oPicks().size ? `<p><button class="btn" type="button" id="o-unpickall">Let Travel Buddha choose (drop the stop${oPicks().size === 1 ? "" : "s"} you picked)</button></p>` : ""}${nowLine}${odSliderHTML()}${odBtnsHTML(null)}</div><div id="o-nearlist"></div>`;
  } else if (!next) {
    box.innerHTML = `<div class="o-next"><div class="o-lab">NO MORE CHARGING NEEDED</div><div class="o-big1">Arrive with about ${plan.arrive}%</div>${nowLine}${odSliderHTML()}${odBtnsHTML(null)}</div><div id="o-nearlist"></div>`;
  } else {
    const togo = Math.max(0, next.mile - mile), i = S.m.bins.findIndex(b => b.to >= next.mile), eta = live.bins[Math.max(0, i)]?.t;
    const ok = next.arrive >= Math.max(15, odRes());
    box.innerHTML = `<div class="o-next">
      <div class="o-lab">NEXT CHARGE</div>
      <button type="button" class="o-name" data-open="${oesc(next.site.id)}"><span class="o-num">1</span>${oesc(next.site.name)}</button>
      <div class="o-row"><span class="o-mi">${togo.toFixed(0)} mi</span><span class="o-kw ${KW_CLASS(next.site.kw)}">${next.site.kw} kW · ${next.site.stalls || "?"} stalls</span></div>
      <div class="o-row"><span>Arrive <b class="o-arr ${next.arrive < 15 ? "low" : ""}">${next.arrive}%</b></span><span class="o-eta">${eta ? "about " + fmtT(eta, false) : ""}</span></div>
      ${odSliderHTML()}
      ${typeof ratingHTML === "function" && siteNow(next.site).notes ? ratingHTML(next.site) : ""}
      <div class="o-chips">${chipsHTML(next.site, 4)}</div>
      ${odBtnsHTML(next)}
    </div><div id="o-nearlist"></div>`;
    const backup = plan.cands.filter(c => c.mile > mile + 2 && c.mile < next.mile - 3 && c.id !== next.site.id && c.status !== "CLOSED_TEMP").sort((a, b) => b.mile - a.mile)[0];
    box2.dataset.make = `<div class="o-make ${ok ? "" : "warn"}"><b>Can I make it?</b> ${ok ? "Yes" : "Close"}: about ${next.arrive}% on arrival${backup ? `. If the A/C or heater runs hard or the wind picks up: backup <b>${oesc(backup.name)}</b>, ${(next.mile - backup.mile).toFixed(0)} mi sooner.` : "."}</div>`;
  }
  // below the road ahead: the rest of the plan, the mini map and the controls
  const rest = plan.ok ? plan.stops.slice(next ? 1 : 0, 4) : [];
  box2.innerHTML = (next ? box2.dataset.make : "") + `${nowLine}
    <button type="button" class="o-mini" id="o-mini" aria-label="Open the charging map">${miniMap(plan, mile)}</button>
    ${plan.ok ? `<table class="o-rest">${rest.map((st, j) => `<tr data-open="${oesc(st.site.id)}"><td>${plan.stops.indexOf(st) + 1} ${oesc(st.site.name)}</td><td>mile ${st.mile.toFixed(0)}</td><td>${st.arrive}%</td></tr>`).join("")}
      <tr><td>Arrive ${oesc(oPl(S.route.to) || "destination")}</td><td>mile ${S.route.miles.toFixed(0)}</td><td>${plan.arrive}%</td></tr></table>` : ""}
    ${odControls()}`;
  odWire();
  if (OD.nearOpen) odNearest();
}
function odControls(){
  const now = OD.now ? OD.now.soc : "";
  return `<div class="o-ctl"><label>Battery now<select id="o-now"><option value="">— set —</option>${Array.from({length:20}, (_, i) => 100 - i*5).map(v => `<option ${v === now ? "selected" : ""}>${v}</option>`).join("")}</select>%</label>
    <button class="btn ghost" type="button" id="o-search-open">🔍 Search</button><button class="btn ghost" type="button" id="o-map-open">Map</button>
    ${OD.skip.size ? `<button class="btn ghost" type="button" id="o-unskip">Undo skip (${OD.skip.size})</button>` : ""}</div>`;
}
function odWire(){
  const re = () => renderOasisDriver(OD.k, OD.live, OD.here, true);
  const sl = $id("o-res-slide");
  if (sl) {
    sl.addEventListener("pointerdown", () => odBusy = true); sl.addEventListener("pointerup", () => odBusy = false); sl.addEventListener("pointercancel", () => odBusy = false);
    sl.addEventListener("input", () => $id("o-resv").textContent = sl.value + "%");
    sl.addEventListener("change", () => { odBusy = false; OD.reserve = +sl.value; re(); });
  }
  $id("o-skip")?.addEventListener("click", () => { const nx = OD.plan.stops[0]; if (nx) { OD.skip.add(nx.site.id); re(); } });
  $id("o-unskip")?.addEventListener("click", () => { OD.skip.clear(); re(); });
  $id("o-unpickall")?.addEventListener("click", () => { oPicks().clear(); re(); if (S.oasis) renderOasis(); });
  $id("o-now2")?.addEventListener("change", e => { const v = +e.target.value; OD.now = v ? {soc:v, mile:S.m.bins[OD.k].from} : null; re(); });
  $id("o-near")?.addEventListener("click", () => { OD.nearOpen = !OD.nearOpen; if (OD.nearOpen) odNearest(); else $id("o-nearlist").innerHTML = ""; });
  $id("o-now").addEventListener("change", e => { const v = +e.target.value; OD.now = v ? {soc:v, mile:S.m.bins[OD.k].from} : null; re(); });
  $id("o-search-open").addEventListener("click", odSearchOpen);
  $id("o-map-open").addEventListener("click", () => odView());
  $id("o-mini")?.addEventListener("click", () => odView());
  document.querySelector("#d-oasis .o-name")?.addEventListener("click", e => odView(e.currentTarget.dataset.open));
  for (const tr of document.querySelectorAll("#d-oasis2 tr[data-open]")) tr.addEventListener("click", () => odView(tr.dataset.open));
}
/* The closest Superchargers from where you are (GPS, else your spot on the route): ahead of you first. */
async function odNearest(){
  const sites = await oasisLoad(), at = OD.here || S.m.bins[OD.k].P, mile = S.m.bins[OD.k].from;
  const along = new Map((OD.plan && OD.plan.cands || []).map(c => [c.id, c]));
  const near = sites.filter(s => s.status !== "CLOSED_TEMP").map(s => { const c = along.get(s.id); return {s, d:hav(at, [s.lat, s.lon])/M_PER_MI, behind: c ? c.mile < mile - 1 : false}; })
    .sort((a, b) => (a.behind - b.behind) || a.d - b.d).slice(0, 3);
  const el = $id("o-nearlist"); if (!el) return;
  el.innerHTML = `<div class="o-near"><b>Nearest Superchargers (straight-line)</b>${near.map(({s, d, behind}) =>
    `<div class="o-nr"><span><b>${oesc(s.name)}</b><small>${d.toFixed(1)} mi${behind ? " behind you" : ""} · ${s.kw} kW · ${s.stalls || "?"} stalls${topPlaces(s, 2).map(p => " · " + oesc(p.n)).join("")}</small></span>
     <a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:s.lat, lon:s.lon})}">Go to</a></div>`).join("")}</div>`;
  el.scrollIntoView({block:"nearest", behavior:"smooth"});
}
/* Simple schematic map for screen 1: the route line, small dots by speed, big teal numbered stops, you. */
function miniMap(plan, mile){
  const P = S.route.P, W = 340, H = 170, pad = 16;
  let lo = [90, 180], hi = [-90, -180]; for (const p of P) { lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])]; }
  const kx = Math.cos((lo[0] + hi[0])/2*Math.PI/180), sx = (W - 2*pad)/Math.max(1e-6, (hi[1] - lo[1])*kx), sy = (H - 2*pad)/Math.max(1e-6, hi[0] - lo[0]), sc = Math.min(sx, sy);
  const ox = (W - 2*pad - (hi[1] - lo[1])*kx*sc)/2, oy = (H - 2*pad - (hi[0] - lo[0])*sc)/2;
  const xy = (la, lo2) => [pad + ox + (lo2 - lo[1])*kx*sc, H - pad - oy - (la - lo[0])*sc];
  const step = Math.max(1, Math.floor(P.length/300)), line = P.filter((_, i) => i % step === 0).map(p => xy(p[0], p[1]).map(v => v.toFixed(1)).join(",")).join(" ");
  const planned = new Set(plan.stops.map(st => st.site.id));
  const dots = plan.cands.filter(c => !planned.has(c.id)).map(c => { const [x, y] = xy(c.lat, c.lon); return `<circle cx="${x}" cy="${y}" r="4" class="${c.status === "CLOSED_TEMP" ? "closed" : KW_CLASS(c.kw)}"/>`; }).join("");
  const stops = plan.stops.map((st, i) => { const [x, y] = xy(st.site.lat, st.site.lon);
    return `<circle cx="${x}" cy="${y}" r="10" class="pin"/><text x="${x}" y="${y + 4}" class="pn">${i + 1}</text>${i === 0 ? `<text x="${x + 14}" y="${y + 4}" class="pl">${oesc(st.site.name.replace(/, [A-Z]{2}\b.*/, ""))}</text>` : ""}`; }).join("");
  const me = OD.here || S.m.bins[OD.k].P, [mx, my] = xy(me[0], me[1]);
  return `<svg viewBox="0 0 ${W} ${H}" class="o-svg"><polyline points="${line}" class="rt"/>${dots}${stops}<rect x="${mx - 6}" y="${my - 6}" width="12" height="12" rx="2" class="me" transform="rotate(45 ${mx} ${my})"/></svg>`;
}

/* Screen 2 (map with dots and a card) and screen 3 (next stops): tabs at the top, swipe on the list. */
function odTab(i){ const q = $id("o-panes"); q.scrollTo({left:i*q.clientWidth, behavior:"smooth"}); for (const b of document.querySelectorAll("#o-tabs button")) b.setAttribute("aria-pressed", +b.dataset.t === i); }
function odView(openId){
  const ev = odEV(); $id("o-view").classList.toggle("road", !ev);   // without a charge plan: just the map, no Next stops tab
  $id("o-view").hidden = false; $id("o-panes").scrollLeft = 0; odTab(0);
  history.pushState({oasis:1}, "");
  requestAnimationFrame(() => setTimeout(() => odDraw(openId), 60));
  odTitle(); if (ev) odList();
}
function odTitle(){ const plan = OD.plan; $id("o-vtitle").textContent = !odEV() ? "Along the road" : plan.ok ? `Charge plan · ${plan.stops.length} stop${plan.stops.length === 1 ? "" : "s"}` : "No safe plan"; }
function odDraw(openId){
    if (!odEV()) return odDrawRoad();
    const plan = OD.plan, el = $id("o-map");
    // a fresh map each time, made once the view is on screen and sized (a map made while hidden draws its lines in the wrong place)
    if (OD.map) OD.map.remove();
    OD.map = L.map(el, {zoomControl:false, attributionControl:false, zoomAnimation:false});
    const mi0 = S.m.bins[OD.k].from, up = plan.stops.slice(0, 2);
    const fr = [OD.here || S.m.bins[OD.k].P, ...up.map(st => [st.site.lat, st.site.lon])];
    const site = openId ? plan.cands.find(c => c.id === openId) : null; if (site) fr.push([site.lat, site.lon]);
    if (fr.length < 2) fr.push(S.route.P[S.route.P.length - 1]);
    OD.map.fitBounds(L.latLngBounds(fr), {paddingTopLeft:[40, 40], paddingBottomRight:[60, Math.round(el.clientHeight*.42)], maxZoom:12});
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {maxZoom:17}).addTo(OD.map);
    OD.layer = [];
    OD.layer.push(L.polyline(S.route.P.filter((_, i) => i % 6 === 0), {color:"#8aa1b4", weight:5, interactive:false}).addTo(OD.map));
    const planned = new Map(plan.stops.map((st, i) => [st.site.id, i + 1]));
    const byStars = store.get("oasisColor", "kw") === "stars";
    for (const c of plan.cands) if (!planned.has(c.id)) {
      OD.layer.push(L.circleMarker([c.lat, c.lon], {...(byStars ? oStarStyle(c, 8) : oDotStyle(c, 8)), interactive:false}).addTo(OD.map));
      OD.layer.push(L.circleMarker([c.lat, c.lon], {radius:20, stroke:false, fillOpacity:0, fillColor:"#000"}).on("click", e => { L.DomEvent.stop(e); odCard(c); }).addTo(OD.map));
    }
    plan.stops.forEach((st, i) => OD.layer.push(L.marker([st.site.lat, st.site.lon], {icon:L.divIcon({className:"o-pin", html:`<span>${i + 1}</span>`, iconSize:[30, 30], iconAnchor:[15, 15]})})
        .bindTooltip(oesc(st.site.name.replace(/, [A-Z]{2}\b/, "")), {permanent:i < 2, direction:"right", offset:[14, 0], className:"o-label"}).on("click", () => odCard(st.site)).addTo(OD.map)));
    // search matches: a red dot with a white ring, on top of the charger
    const marks = OD.marks ? plan.cands.filter(c => OD.marks.has(c.id)) : [];
    for (const c of marks) OD.layer.push(L.marker([c.lat, c.lon], {zIndexOffset:2000, icon:L.divIcon({className:"o-mark", html:"<span></span>", iconSize:[44, 44], iconAnchor:[22, 22]})})
      .on("click", () => odCard(c)).addTo(OD.map));
    // places along the road: smaller red dots (no charger there)
    const pm = OD.marks ? OD.poiMarks || [] : [];
    for (const p of pm) {
      OD.layer.push(L.circleMarker([p.lat, p.lon], {radius:7, color:"#fff", weight:2.5, fillColor:"#ef1f1f", fillOpacity:1, interactive:false}).addTo(OD.map));
      OD.layer.push(L.circleMarker([p.lat, p.lon], {radius:18, stroke:false, fillOpacity:0, fillColor:"#000"}).on("click", e => { L.DomEvent.stop(e); odPoiCard(p); }).addTo(OD.map));
    }
    const all = [...marks.map(c => [c.lat, c.lon]), ...pm.map(p => [p.lat, p.lon])];
    if (all.length && !site) { const me0 = OD.here || S.m.bins[OD.k].P; OD.map.fitBounds(L.latLngBounds([me0, ...all.slice(0, 12)]), {paddingTopLeft:[40, 90], paddingBottomRight:[40, 40], maxZoom:12}); }
    odMapBar(marks.length, pm.length);
    const me = OD.here || S.m.bins[OD.k].P; OD.layer.push(L.marker(me, {icon:L.divIcon({className:"o-me", html:"<span></span>", iconSize:[18, 18], iconAnchor:[9, 9]})}).addTo(OD.map));
    if (site) odCard(site); else $id("o-card").hidden = true;
}
/* The search map for any vehicle without a charge plan: the route, the places you searched for, and you. */
function odDrawRoad(){
    const el = $id("o-map"), me = OD.here || S.m.bins[OD.k].P, pm = OD.marks ? OD.poiMarks || [] : [];
    if (OD.map) OD.map.remove();
    OD.map = L.map(el, {zoomControl:false, attributionControl:false, zoomAnimation:false});
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {maxZoom:17}).addTo(OD.map);
    OD.layer = [L.polyline(S.route.P.filter((_, i) => i % 6 === 0), {color:"#8aa1b4", weight:5, interactive:false}).addTo(OD.map)];
    for (const p of pm) {
      OD.layer.push(L.circleMarker([p.lat, p.lon], {radius:7, color:"#fff", weight:2.5, fillColor:"#ef1f1f", fillOpacity:1, interactive:false}).addTo(OD.map));
      OD.layer.push(L.circleMarker([p.lat, p.lon], {radius:18, stroke:false, fillOpacity:0, fillColor:"#000"}).on("click", e => { L.DomEvent.stop(e); odPoiCard(p); }).addTo(OD.map));
    }
    const fr = pm.length ? [me, ...pm.slice(0, 12).map(p => [p.lat, p.lon])] : [me, S.route.P[S.route.P.length - 1]];
    OD.map.fitBounds(L.latLngBounds(fr), {paddingTopLeft:[40, 90], paddingBottomRight:[40, 40], maxZoom:12});
    odMapBar(0, pm.length);
    OD.layer.push(L.marker(me, {icon:L.divIcon({className:"o-me", html:"<span></span>", iconSize:[18, 18], iconAnchor:[9, 9]})}).addTo(OD.map));
    $id("o-card").hidden = true;
}
/* Family stars colours: grey = not rated yet, then red (1) to green (5). */
const STAR_COL = ["#6b7280", "#dc2626", "#f97316", "#eab308", "#84cc16", "#16a34a"];
function oStarStyle(c, r){
  const v = siteNow(c).rating, k = v ? Math.max(1, Math.min(5, Math.round(v))) : 0;
  return {radius:k ? r : Math.round(r*.7), color:"#0f1412", weight:1.5, fillColor:STAR_COL[k], fillOpacity:k ? 1 : .55, opacity:k ? 1 : .55};
}
/* The strip over the map: colour by speed or by stars, and what the red dots are. */
function odMapBar(nMarks, nPois = 0){
  const byStars = store.get("oasisColor", "kw") === "stars", h = OD.hits;
  const colorBy = !odEV() ? "" : `<div class="seg o-colorby" role="group" aria-label="Colour chargers by"><button type="button" data-c="kw" aria-pressed="${!byStars}">⚡ Speed</button><button type="button" data-c="stars" aria-pressed="${byStars}">★ Stars</button></div>
    ${byStars ? `<span class="o-starkey">${["none", "1", "2", "3", "4", "5"].map((t, i) => `<i style="background:${STAR_COL[i]}"></i>${t}`).join(" ")}</span>` : ""}`;
  $id("o-mapbar").innerHTML = `${colorBy}
    ${nMarks || nPois ? `<span class="o-markkey">${nMarks ? `<i></i> at a charger (${nMarks})` : ""}${nPois ? ` <b class="o-pdot"></b> on the road (${nPois})` : ""} · ${oesc(h && (h.name || h.label) || "")} <button type="button" class="o-x" id="o-unmark" aria-label="Clear search dots">✕</button></span>` : ""}`;
  for (const b of $id("o-mapbar").querySelectorAll("[data-c]")) b.addEventListener("click", () => { store.set("oasisColor", b.dataset.c); odDraw(OD.sel && !$id("o-card").hidden ? OD.sel.id : null); });
  $id("o-unmark")?.addEventListener("click", () => { OD.marks = null; OD.poiMarks = null; odDraw(); });
}
function odClose(){ $id("o-view").hidden = true; $id("o-sheet").hidden = true; $id("o-search").hidden = true; }
window.addEventListener("popstate", () => { if (!$id("o-view").hidden || !$id("o-search").hidden || !$id("o-sheet").hidden) odClose(); });
function stopOf(site){ const p = OD.plan; return p.stops.find(st => st.site.id === site.id); }
function odCard(site){
  const st = stopOf(site), c = $id("o-card"), n = st ? OD.plan.stops.indexOf(st) + 1 : 0, real = siteNow(site);
  const arr = st ? st.arrive : Math.round(socAt(OD.plan, site.mile, OD.plan.socNow, S.m.bins[OD.k].from));
  c.hidden = false; OD.sel = site;
  c.innerHTML = `<div class="o-head"><b>${n ? `<span class="o-num">${n}</span>` : ""}${oesc(site.name)}</b><span class="o-kw ${KW_CLASS(site.kw)}">${site.kw} kW · ${site.stalls || "?"} stalls</span></div>
    <div class="note">${site.status === "CLOSED_TEMP" ? "<b class='bad'>Temporarily closed</b> · " : ""}${real.host ? oesc(real.host) + " · " : ""}mile ${site.mile.toFixed(0)} · arrive about <b>${arr}%</b>${st ? ` · charge ${st.min} min to ${st.depart}%` : ""}${real.hours ? " · " + oesc(real.hours) : ""}</div>
    ${typeof ratingHTML === "function" ? ratingHTML(site) : ""}
    <div class="o-chips">${chipsHTML(real, 5)}</div>
    <div class="o-btns"><a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:site.lat, lon:site.lon})}">Go to</a><button class="btn ghost" type="button" id="o-cnote">Add note</button>
      <button class="btn ghost" type="button" id="o-call">All places</button>${st ? `<button class="btn ghost o-skipc" type="button" id="o-cskip">Skip stop</button>` : site.status === "CLOSED_TEMP" ? "" : `${OD.plan.stops.length ? `<button class="btn ghost" type="button" id="o-cswap">Replace stop ${odNearStop(site).n}</button>` : ""}<button class="btn o-use" type="button" id="o-cuse">Use this stop</button>`}${oPicks().has(site.id) ? `<button class="btn ghost" type="button" id="o-cunpick">Let Travel Buddha choose</button>` : ""}</div>
    ${!st && real.hours && !oasisOpenAt(real.hours, odClockAt(site.mile), 20) ? `<p class="note"><b class="bad">Likely closed when you get there</b> (${oesc(real.hours)})</p>` : ""}
    <p class="o-hint">Hold the card for everything within ½ mile</p>`;
  $id("o-cskip")?.addEventListener("click", () => { OD.skip.add(site.id); odClose(); renderOasisDriver(OD.k, OD.live, OD.here, true); });
  $id("o-cuse")?.addEventListener("click", () => odUse(site));
  $id("o-cswap")?.addEventListener("click", () => { const ns = odNearStop(site); OD.skip.add(ns.st.site.id); oPicks().delete(ns.st.site.id); odUse(site); });
  $id("o-cunpick")?.addEventListener("click", () => { oPicks().delete(site.id); odReplan(site); });
  $id("o-call").addEventListener("click", () => odAll(real));
  $id("o-cnote").addEventListener("click", () => noteForm(real));
  // long press on the card body (not on its buttons) opens the full list
  let tm = null; const stop = () => clearTimeout(tm);
  c.onpointerdown = e => { if (e.target.closest("a,button")) return; tm = setTimeout(() => odAll(real), 550); };
  c.onpointerup = stop; c.onpointerleave = stop; c.onpointercancel = stop; c.onpointermove = e => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) stop(); };
  OD.map && OD.map.panTo([site.lat, site.lon]);
}
/* The planned stop closest to a site along the route (what "Replace stop N" swaps out). */
function odNearStop(site){ const st = OD.plan.stops.reduce((b, x) => Math.abs(x.mile - site.mile) < Math.abs(b.mile - site.mile) ? x : b); return {st, n:OD.plan.stops.indexOf(st) + 1}; }
/* "Use this stop": make it a stop, then re-plan the stops after it, and reopen its card to show the new plan. */
function odUse(site){ OD.skip.delete(site.id); oPicks().add(site.id); odReplan(site); }
async function odReplan(site){
  await renderOasisDriver(OD.k, OD.live, OD.here, true);
  if (S.oasis) renderOasis();   // keep the trip page in step
  if (!$id("o-view").hidden) { odDraw(); odTitle(); odList(); const now = OD.plan && OD.plan.cands.find(c => c.id === site.id) || site; odCard(now);
    const ok = OD.plan && OD.plan.ok; $id("o-card").insertAdjacentHTML("afterbegin", `<p class="o-flash ${ok ? "" : "bad"}">${ok ? `Plan updated: ${OD.plan.stops.length} stop${OD.plan.stops.length === 1 ? "" : "s"}, arrive ${OD.plan.arrive}%` : "No safe plan with this stop. Tap Let Travel Buddha choose."}</p>`); $id("o-card").scrollTop = 0; }
}
function odClockAt(mile){ const clk = oasisClock(S.m, S.sim); if (!clk) return Date.now(); const off = Date.now() > S.sim.t0 ? Date.now() - clk(S.m.bins[OD.k].from) : 0; return clk(mile) + off; }
/* Long press: the full list of places within half a mile. */
function odAll(site){
  site = siteNow(site);
  const groups = [["food", "Food"], ["coffee", "Coffee"], ["store", "Stores"], ["restroom", "Restrooms"], ["hotel", "Hotels"], ["park", "Parks"]];
  const P = site.places || [];
  $id("o-sheet-in").innerHTML = `<div class="o-vtop"><b>${oesc(site.name)}</b><button class="btn ghost sm" type="button" id="o-sheet-close">✕ Close</button></div>
    ${typeof ratingHTML === "function" ? ratingHTML(site, true) : ""}
    <p class="note">${site.addr ? oesc(site.addr) + " · " : ""}${site.kw} kW · ${site.stalls || "?"} stalls${site.host ? " · at " + oesc(site.host) : ""}${site.hours ? " · " + oesc(site.hours) : ""}.
      Distances are straight-line from the chargers; a freeway may be in between. <a href="https://www.tesla.com/findus/location/supercharger/${encodeURIComponent(site.id)}" target="_blank" rel="noopener">Tesla's page</a></p>
    ${groups.map(([k, t]) => { const g = P.filter(p => p.k === k); return g.length ? `<h3>${PLACE_ICON[k]} ${t}</h3><ul>${g.map(p => `<li>${oesc(p.n)} <small>${p.mi.toFixed(2)} mi</small></li>`).join("")}</ul>` : ""; }).join("") || "<p>Nothing from your list within ½ mile.</p>"}`;
  $id("o-sheet").hidden = false; $id("o-sheet-close").addEventListener("click", () => $id("o-sheet").hidden = true);
}
function odList(){
  const plan = OD.plan, mile = S.m.bins[OD.k].from, up = plan.ok ? plan.stops.slice(0, 3) : [];
  $id("o-list").innerHTML = up.map((st, i) => `<div class="o-lcard" data-open="${oesc(st.site.id)}"><div class="o-head"><b><span class="o-num">${i + 1}</span>${oesc(st.site.name)}</b><span class="o-kw ${KW_CLASS(st.site.kw)}">${st.site.kw} kW · ${st.site.stalls || "?"} stalls</span></div>
    <div class="note">mile ${st.mile.toFixed(0)} · ${Math.max(0, st.mile - mile).toFixed(0)} mi ahead · arrive <b>${st.arrive}%</b> · ${st.min} min to ${st.depart}%</div>
    ${typeof ratingHTML === "function" && siteNow(st.site).notes ? ratingHTML(st.site) : ""}<div class="o-chips">${chipsHTML(siteNow(st.site), 4)}</div>
    <a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:st.site.lat, lon:st.site.lon})}">Go to</a></div>`).join("") +
    (plan.ok ? `<div class="o-lcard dashed"><b>Arrive ${oesc(oPl(S.route.to) || "destination")} · ${plan.arrive}%</b></div>` : `<div class="o-lcard"><b>No safe plan from here.</b> ${oesc(plan.why || "")}</div>`);
  for (const c of document.querySelectorAll("#o-list .o-lcard[data-open]")) c.addEventListener("click", e => { if (e.target.closest("a")) return; odTab(0); const s = OD.plan.cands.find(x => x.id === c.dataset.open); if (s) odCard(s); });
}

/* Places anywhere along the route (not only near a Supercharger), for driver search. Looked up from OpenStreetMap
   only when you search, for the next OP_AHEAD miles within half a mile of the road, in small boxes like the bathroom
   button uses, then reused until you get near the end of that stretch. Nothing is fetched unless you search. */
const OP_AHEAD = 100, OP_OFF = .5;
let opQ = null;
function routePois(mile){
  const r = S.route, st = r.oPois;
  if (st && mile >= st.from && (mile + 25 <= st.to || st.to >= r.miles - .5)) return Promise.resolve(st);
  if (opQ) return opQ;
  if (r.oPoisFail && Date.now() - r.oPoisFail < 2*60e3) return Promise.reject(new Error("busy"));
  const from = Math.max(0, mile - 1), to = Math.min(r.miles, mile + OP_AHEAD), d = r.d, P = r.P;
  let a = 0; while (a < d.length - 1 && d[a]/M_PER_MI < from) a++;
  let b = a; while (b < d.length - 1 && d[b]/M_PER_MI < to) b++;
  const per = Math.max(1, Math.round(10*M_PER_MI/r.step)), boxes = [];
  for (let i = a; i < b; i += per) {
    const seg = P.slice(i, Math.min(b, i + per) + 1), la = seg.map(p => p[0]), lo = seg.map(p => p[1]);
    boxes.push(`${(Math.min(...la) - .009).toFixed(4)},${(Math.min(...lo) - .012).toFixed(4)},${(Math.max(...la) + .009).toFixed(4)},${(Math.max(...lo) + .012).toFixed(4)}`);
  }
  const q = "[out:json][timeout:60];(" + boxes.map(bb => `nwr["amenity"~"^(fast_food|restaurant|cafe|toilets|fuel)$"](${bb});nwr["shop"~"^(supermarket|department_store|wholesale)$"](${bb});nwr["highway"="rest_area"](${bb});nwr["tourism"~"^(hotel|motel)$"](${bb});`).join("") + ");out center tags;";
  opQ = overpass(q).then(j => {
    const out = [], seen = new Set();
    for (const e of j.elements || []) {
      const t = e.tags || {}, lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon; if (lat == null) continue;
      if (t.amenity === "toilets" && (t.access === "private" || t.access === "no" || t.access === "customers")) continue;
      const n = (t.brand && !(t.name || "").toLowerCase().includes(t.brand.toLowerCase()) ? t.brand : t.name || t.brand || (t.amenity === "toilets" ? "Public restroom" : t.highway === "rest_area" ? "Rest area" : t.amenity === "fuel" ? "Gas station" : "")).replace(/\u2019/g, "'");
      if (!n) continue;
      let bi = a, bd = 1e18; for (let i = a; i <= b; i++) { const dd = hav([lat, lon], P[i]); if (dd < bd) { bd = dd; bi = i; } }
      const off = bd/M_PER_MI; if (off > OP_OFF) continue;
      const k = t.amenity === "toilets" || t.highway === "rest_area" ? "restroom" : t.amenity === "fuel" ? "fuel" : t.amenity === "cafe" ? "coffee" : t.shop ? "store" : t.tourism ? "hotel" : "food";
      const key = n + "@" + Math.round(d[bi]/M_PER_MI*4); if (seen.has(key)) continue; seen.add(key);
      out.push({n, k, cuisine:(t.cuisine || "").toLowerCase(), veg:/yes|only/.test(t["diet:vegetarian"] || t["diet:vegan"] || ""), lat, lon, mile:d[bi]/M_PER_MI, off, town:t["addr:city"] || ""});
    }
    out.sort((x, y) => x.mile - y.mile); r.oPois = {from, to, list:out}; opQ = null; return r.oPois;
  }).catch(e => { opQ = null; r.oPoisFail = Date.now(); throw e; });
  return opQ;
}
/* Does a place along the road match the search? Same choices as for chargers. */
function poiMatches(p, q){
  const n = p.n.toLowerCase(), c = p.cuisine;
  if (q === "restroom") return p.k === "restroom";
  if (q === "hotel") return p.k === "hotel";
  if (q === "fuel") return p.k === "fuel";
  if (q === "taco") return p.k === "food" && (/mexican|tex-mex|taco|burrito/.test(c) || /taco|burrito|taqueria|chipotle|qdoba|rubio|baja fresh|el pollo loco/i.test(n));
  if (q === "burger") return VEG_BURGER.test(p.n);
  if (q === "veg") return p.k === "food" && (p.veg || /vegetarian|vegan|indian|mediterranean|falafel/.test(c) || /panera|noodles|mod pizza|blaze pizza/i.test(n));
  if (EV_ONLY.test(q)) return false;
  const want = q.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, ""), have = n.replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
  return have.includes(want);
}
/* Search: one big drop-down; matches are Superchargers with that place within ½ mile, ahead on your route
   (off-route ones within 40 mi only when nothing ahead matches). "See on map" marks them with red dots. */
function odSearchOpen(){
  const q = $id("o-q"), ev = odEV(), mode = ev ? "ev" : "road";
  if (q.dataset.mode !== mode) {   // the choices depend on the vehicle: no Supercharger choices without a charge plan, no gas for an electric car
    const was = q.value; q.dataset.mode = mode;
    const list = SEARCH.filter(([v]) => !(ev ? ROAD_ONLY : EV_ONLY).test(v));
    if (!ev) list.sort((x, y) => ROAD_ONLY.test(y[0]) - ROAD_ONLY.test(x[0]));   // gas first when it's not an electric car
    q.innerHTML = list.map(([v, t]) => `<option value="${oesc(v)}">${oesc(t || v)}</option>`).join("");
    if ([...q.options].some(o => o.value === was)) q.value = was; else if (!ev) q.value = "fuel";
  }
  $id("o-search-title").textContent = ev ? "Search chargers and places" : "Search along the road";
  $id("o-search").hidden = false; history.pushState({oasis:1}, ""); odSearch();
}
async function odSearch(){
  const q = $id("o-q").value, name = $id("o-name").value.trim(), typed = q === "tesla" || q === "note"; $id("o-name-row").hidden = !typed;
  $id("o-name-row").firstChild.textContent = q === "note" ? "Words in the note" : "Tesla station name";
  const mile = S.m.bins[OD.k].from;
  if (!odEV()) {   // any vehicle without a charge plan: places along the road only
    OD.hits = {q, label:(SEARCH.find(x => x[0] === q) || [q])[1] || q, name:"", ids:[]}; $id("o-search-map").hidden = true; $id("o-results").innerHTML = "";
    return odSearchRoad(q, mile, false);
  }
  const sites = await oasisLoad(), at = OD.here || S.m.bins[OD.k].P;
  if (typed && name.length < 2) { $id("o-results").innerHTML = `<li class='note'>${q === "note" ? "Type a word from a note, e.g. clean." : "Type a few letters of the name the car shows, e.g. Kettleman Bernard."}</li>`; return; }
  const along = new Map((OD.plan && OD.plan.cands || []).map(c => [c.id, c]));
  const hits = sites.filter(s => siteMatches(s, q, name)).map(s => { const c = along.get(s.id);
    return c && c.mile >= mile - .5 ? {s:c, ahead:c.mile - mile} : {s, away:hav(at, [s.lat, s.lon])/M_PER_MI}; })
    .filter(h => h.ahead != null || h.away <= (typed ? 2000 : 40));
  // focused on your route: chargers ahead within 3 mi of it; off-route ones only when nothing ahead matches (or for a typed name)
  const ahead = hits.filter(h => h.ahead != null);
  const shown = (ahead.length && !typed ? ahead : hits).sort((a, b) => (a.ahead ?? 1e4 + a.away) - (b.ahead ?? 1e4 + b.away));
  hits.length = 0; hits.push(...shown.slice(0, typed ? 12 : 25));
  OD.hits = {q, label:(SEARCH.find(x => x[0] === q) || [q])[1] || q, name, ids:hits.filter(h => h.ahead != null).map(h => h.s.id)};
  $id("o-search-map").hidden = !OD.hits.ids.length;
  $id("o-results").innerHTML = hits.length ? hits.map(h => `<li data-open="${h.ahead != null ? oesc(h.s.id) : ""}"><span><b>${oesc(h.s.name)}</b><small>${h.ahead != null ? `${h.ahead.toFixed(0)} mi ahead on route` : `${h.away.toFixed(0)} mi away (off route)`} · ${h.s.kw} kW · ${h.s.stalls || "?"} stalls${h.s.status === "CLOSED_TEMP" ? " · temporarily closed" : ""}${/^(tesla|fast|loo4|safe4|rated4|note)$/.test(q) ? (siteNow(h.s).notes ? ` · ★ ${(siteNow(h.s).rating || 0).toFixed(1)}, loo ${(siteNow(h.s).loo || 0).toFixed(1)}` : "") : " · " + oesc(placeFor(h.s, q))}</small></span>
    <a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:h.s.lat, lon:h.s.lon})}">Go to</a></li>`).join("") : "<li class='note'>Nothing found ahead on your route or within 40 mi.</li>";
  for (const li of document.querySelectorAll("#o-results li[data-open]")) if (li.dataset.open) li.addEventListener("click", e => { if (e.target.closest("a")) return;
    $id("o-search").hidden = true; odView(li.dataset.open); });
  // then anywhere along the road ahead (not only near a charger)
  OD.poiHits = [];
  if (typed || EV_ONLY.test(q)) { document.querySelectorAll("#o-road").forEach(x => x.remove()); return; }
  return odSearchRoad(q, mile, true);
}
/* The places along the road ahead that match, with Go to; tapping one shows it on the map. */
async function odSearchRoad(q, mile, ev){
  const head = ev ? `<h3 class="o-rh">Along the road ahead</h3>` : "";
  const box = document.createElement("div"); box.id = "o-road"; box.innerHTML = `${head}<p class="note">Looking along the next ${OP_AHEAD} mi…</p>`;
  $id("o-results").after(box); document.querySelectorAll("#o-road").forEach(x => x !== box && x.remove());
  const seq = OD.searchSeq = (OD.searchSeq || 0) + 1;
  let st; try { st = await routePois(mile); } catch (e) { if (seq === OD.searchSeq) box.innerHTML = `${head}<p class="note">Couldn't look along the road (no signal or the map server is busy). Try again in a minute.</p>`; return; }
  if (seq !== OD.searchSeq) return;
  const ph = st.list.filter(p => p.mile >= mile - .3 && poiMatches(p, q)).slice(0, 25);
  OD.poiHits = ph;
  const span = st.to < S.route.miles ? `, next ${Math.round(st.to - mile)} mi` : "";
  box.innerHTML = (ev ? `<h3 class="o-rh">Along the road ahead <small>(${ph.length}${span})</small></h3>` : ph.length ? `<p class="note">${ph.length} ahead within ½ mi of the road${span}. Tap one to see it on the map.</p>` : "") + (ph.length ? `<ol class="o-results">${ph.map((p, i) => `<li data-poi="${i}"><span><b>${oesc(p.n)}</b><small>${Math.max(0, p.mile - mile).toFixed(0)} mi ahead · ${p.off <= .1 ? "at the exit" : p.off <= .3 ? "¼ mi off" : "½ mi off"}${p.town ? " · " + oesc(p.town) : ""}</small></span>
    <a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:p.lat, lon:p.lon})}">Go to</a></li>`).join("")}</ol>` : `<p class="note">None within ½ mi of the road in the next ${Math.round(st.to - mile)} mi.</p>`);
  for (const li of box.querySelectorAll("li[data-poi]")) li.addEventListener("click", e => { if (e.target.closest("a")) return;
    OD.marks = new Set(OD.hits ? OD.hits.ids : []); OD.poiMarks = OD.poiHits; $id("o-search").hidden = true; const p = OD.poiHits[+li.dataset.poi];
    if ($id("o-view").hidden) odView(); else { odTab(0); odDraw(); } setTimeout(() => odPoiCard(p), 500); });
  $id("o-search-map").hidden = !(OD.hits && OD.hits.ids.length) && !ph.length;
}
/* Card for a place along the road: what it is, where, and Go to. The nearest charging stop is named so you can plan around it. */
function odPoiCard(p){
  const c = $id("o-card"), mile = S.m.bins[OD.k].from, near = !odEV() ? null : OD.plan.cands.filter(x => x.status !== "CLOSED_TEMP").reduce((b, x) => !b || Math.abs(x.mile - p.mile) < Math.abs(b.mile - p.mile) ? x : b, null);
  c.hidden = false; OD.sel = null;
  c.innerHTML = `<div class="o-head"><b>${PLACE_ICON[p.k] || "📍"} ${oesc(p.n)}</b></div>
    <div class="note">${Math.max(0, p.mile - mile).toFixed(0)} mi ahead (mile ${p.mile.toFixed(0)}) · ${p.off <= .1 ? "at the exit" : p.off.toFixed(1) + " mi off the road"}${p.town ? " · " + oesc(p.town) : ""}</div>
    ${near ? `<p class="note">Nearest Supercharger: <b>${oesc(near.name)}</b>, ${Math.abs(near.mile - p.mile) < 1 ? "right there" : Math.abs(near.mile - p.mile).toFixed(0) + " mi " + (near.mile >= p.mile ? "farther on" : "before it")}.</p>` : ""}
    <div class="o-btns"><a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:p.lat, lon:p.lon})}">Go to</a>${near ? `<button class="btn ghost" type="button" id="o-pnear">Charger card</button>` : ""}</div>`;
  $id("o-pnear")?.addEventListener("click", () => odCard(near));
  c.onpointerdown = null;
  OD.map && OD.map.panTo([p.lat, p.lon]);
}
(function wireOasisDriver(){
  if (!$id("o-view")) return;
  $id("o-vclose").addEventListener("click", odClose);
  $id("o-search-btn").addEventListener("click", odSearchOpen);
  $id("d-search")?.addEventListener("click", odSearchOpen);   // driver mode, top: any vehicle
  $id("o-search-close").addEventListener("click", () => $id("o-search").hidden = true);
  $id("o-search-map").addEventListener("click", () => { if (!OD.hits) return; OD.marks = new Set(OD.hits.ids); OD.poiMarks = OD.poiHits || []; $id("o-search").hidden = true;
    if ($id("o-view").hidden) odView(); else { odTab(0); odDraw(); } });
  $id("o-q").addEventListener("change", odSearch); $id("o-name").addEventListener("input", odSearch);
  for (const b of document.querySelectorAll("#o-tabs button")) b.addEventListener("click", () => odTab(+b.dataset.t));
  $id("o-panes").addEventListener("scroll", () => { const q = $id("o-panes"), i = Math.round(q.scrollLeft/q.clientWidth); for (const b of document.querySelectorAll("#o-tabs button")) b.setAttribute("aria-pressed", +b.dataset.t === i); });
})();
function oPl(x){ return x && (x.full || x.name) ? (x.full || x.name).split(",")[0] : ""; }
