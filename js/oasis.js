/* Oasis: Tesla Supercharger stops for the electric car.
   Energy per route mile from speed, temperature, wind, wet road and climbs (2024 Model 3 Long Range AWD baseline,
   tuned by the Wh/mi the car shows), then the stops: the least total time (detour + charging + a fixed cost per stop)
   such that every arrival keeps the reserve, and a bad day (+20% energy) still arrives with 5%.
   Sites: data/chargers.json (tools/oasis_sites.py: supercharge.info + OpenStreetMap places within half a mile). */
"use strict";
const OASIS_DEF = {usable:75, wh70:250, start:90, reserve:10, scale:1, speedAdd:0};
const OASIS = {
  set(){ return {...OASIS_DEF, ...store.get("oasis", {})}; },
  save(p){ store.set("oasis", {...store.get("oasis", {}), ...p}); },
  sites:null, loading:null,
};
const BAD_DAY = 1.2, BAD_MIN = 5, STOP_MIN = 10, NEAR_MI = 3, DETOUR_MPH = 30;

function oasisLoad(){
  if (OASIS.sites) return Promise.resolve(OASIS.sites);
  return OASIS.loading ||= fetch("data/chargers.json").then(r => r.json()).then(async j => {
    OASIS.sites = j.sites; OASIS.byId = new Map(j.sites.map(x => [x.id, x]));
    if (typeof notesApply === "function") { notesApply(j.sites, store.get("oasisNotes", [])); notesFetch().then(rows => notesApply(j.sites, rows)); notesFlush(); }
    return j.sites; });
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

/* kWh for each 1-mile bin at the hour the plan reaches it. sim = simulate(m, t0). */
function oasisEnergy(m, route, sim, s = OASIS.set()){
  const zf = route.zf;
  return m.bins.map((b, i) => {
    const r = sim.bins[i] || {}, mi = b.to - b.from;
    const mph = Math.min(80, mi/(b.sec/3600) || 60) + s.speedAdd;
    const air = Math.max(0, mph + (r.wind || 0)*(r.headw || 0));          // head or tail wind changes the drag part
    const drag = 0.032*(air*air - mph*mph);
    let wh = (whFlat(mph, s) + drag) * tempFactor(r.tF) * ((r.rainHr > .01 || r.snowHr > .02 || r.ice > 0) ? 1.10 : 1);
    const za = zf[b.a], zb = zf[b.b];
    const climb = isNaN(za) || isNaN(zb) ? 0 : climbKwh(zb - za);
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
  const c = soc < 15 ? 250 : soc < 30 ? 250 - (soc - 15)*4 : soc < 50 ? 190 - (soc - 30)*3 : soc < 70 ? 130 - (soc - 50)*2.5 : soc < 85 ? 80 - (soc - 70)*2.3 : 45 - (soc - 85)*2;
  return Math.max(8, Math.min(c, siteKw || 150));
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
function niceMin(site){
  site = siteNow(site); let b = 0; const k = new Set((site.places || []).map(p => p.k));
  if (k.has("food")) b += 3; if (k.has("coffee") || k.has("restroom") || k.has("hotel")) b += 2; if (k.has("store")) b += 1;
  if (site.rating) b += (site.rating - 3)*2.5;     // family stars: a 5-star site is worth up to 10 min in all
  return Math.min(10, b);
}

/* Plan the stops. Returns {stops:[{site, mile, arrive, depart, min}], arrive, ok, why}. */
function oasisPlan(route, energy, cands, opt = {}){
  const s = OASIS.set(), U = s.usable, floor = opt.reserve ?? s.reserve, start = opt.start ?? s.start;
  const cum = [0]; for (const e of energy) cum.push(cum[cum.length - 1] + e.kwh);
  const bins = energy.length, miles = route.miles;
  const atMile = mi => { const i = Math.max(0, Math.min(bins, Math.round(mi / (miles/bins)))); return cum[i]; };
  const m0 = opt.fromMile || 0, skip = opt.skip || new Set();
  const pts = [{mile:m0, start:true}, ...cands.filter(c => c.mile > m0 + .5 && !skip.has(c.id)), {mile:miles, end:true}];
  pts.forEach((p, i) => { p.e = atMile(p.mile); p.det = (p.off || 0)*0.25;   // detour: about 0.25 kWh per mile off the road, each way
    const prev = pts.slice(1, -1).filter(q => q !== p);
    p.gap = prev.length ? Math.min(...prev.map(q => Math.abs(q.mile - p.mile))) : 999;
    p.need = p.end ? Math.max(floor, 10) : reserveAt(p.gap, floor); });
  // DP: best[i][soc] = least minutes to arrive at point i with that whole-percent charge
  const N = pts.length, INF = 1e9, best = pts.map(() => new Float64Array(101).fill(INF)), from = pts.map(() => new Array(101).fill(null));
  best[0][Math.round(start)] = 0;
  for (let i = 0; i < N - 1; i++) {
    for (let a = 0; a <= 100; a++) {
      const t0 = best[i][a]; if (t0 >= INF) continue;
      const p = pts[i], deps = p.start ? [a] : [];
      if (!p.start) for (let d = Math.max(a, 50); d <= 100; d += 5) deps.push(d);
      for (const dep of deps) {
        const cm = p.start ? 0 : chargeMin(a, dep, p.kw, U) + STOP_MIN + 2*p.off/DETOUR_MPH*60 - niceMin(p);
        for (let j = i + 1; j < N; j++) {
          const q = pts[j], used = q.e - p.e + p.det + q.det, arr = dep - used/U*100, bad = dep - used*BAD_DAY/U*100;
          if (bad < BAD_MIN || arr < q.need) { if (arr < 0) break; continue; }
          const ar = Math.floor(arr), t = t0 + cm;
          if (t < best[j][ar]) { best[j][ar] = t; from[j][ar] = {i, a, dep, min: p.start ? 0 : chargeMin(a, dep, p.kw, U)}; }
        }
      }
    }
  }
  let ba = -1, bt = INF; for (let a = 0; a <= 100; a++) if (best[N-1][a] < bt - 1e-9 || (best[N-1][a] === bt && a > ba)) { bt = best[N-1][a]; ba = a; }
  if (ba < 0) return {stops:[], ok:false, arrive:null, why:"No set of Superchargers on this route keeps the reserve. Start fuller or lower the arrival target."};
  const stops = []; let j = N - 1, a = ba;
  while (from[j][a]) { const f = from[j][a]; if (!pts[f.i].start) stops.unshift({site:pts[f.i], mile:pts[f.i].mile, arrive:f.a, depart:f.dep, min:Math.round(f.min)}); j = f.i; a = f.a; }
  return {stops, ok:true, arrive:ba, cands, pts};
}

/* Everything for one route and departure: energy, nearby sites, the plan. */
async function oasisForRoute(m, route, sim, opt){
  const sites = await oasisLoad();
  const energy = oasisEnergy(m, route, sim);
  const cands = oasisAlong(route, sites);
  const plan = oasisPlan(route, energy, cands, opt); plan.energy = energy;
  plan.kwh = energy.reduce((x, e) => x + e.kwh, 0); plan.whmi = plan.kwh*1000/route.miles;
  return plan;
}
const KW_CLASS = kw => kw >= 325 ? "fast" : kw >= 250 ? "std" : "slow";    // gold / blue / grey dots
if (typeof module !== "undefined") module.exports = {whFlat, tempFactor, climbKwh, oasisEnergy, oasisAlong, oasisPlan, chargeMin, carKw, reserveAt, KW_CLASS};

/* ---------- trip page: settings, the stops card and map dots ---------- */
const PLACE_ICON = {food:"🌮", coffee:"☕", store:"🛒", restroom:"🚻", hotel:"🏨", park:"🌳"};
const oesc = t => String(t ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;"}[c]));

/* The few places worth a chip: Dave's food first, then coffee, Walmart/Target, a restroom, a hotel. */
function topPlaces(site, n = 4){
  const order = {food:0, coffee:1, store:2, restroom:3, hotel:4, park:5};
  return (site.places || []).slice().sort((a, b) => order[a.k] - order[b.k] || a.mi - b.mi).slice(0, n);
}
function chipsHTML(site, n){ return topPlaces(site, n).map(p => `<span class="o-chip">${PLACE_ICON[p.k] || ""} ${oesc(p.n)} <small>${p.mi.toFixed(1)} mi</small></span>`).join(""); }
function oasisOn(){ const v = document.getElementById("vehicle"), o = document.getElementById("oasis"); return v && o && v.value === "tesla" && o.checked; }

(function wireOasis(){
  const $o = id => document.getElementById(id); if (!$o("oasis")) return;
  const s = OASIS.set();
  $o("oasis").checked = store.get("oasisOn", true); $o("o-start").value = String(s.start); $o("o-res").value = String(s.reserve); $o("o-wh").value = s.wh70;
  const again = () => { if (typeof S !== "undefined" && S.sim) renderOasis(); };
  $o("oasis").addEventListener("change", () => { store.set("oasisOn", $o("oasis").checked); again(); });
  $o("o-start").addEventListener("change", () => { OASIS.save({start:+$o("o-start").value}); again(); });
  $o("o-res").addEventListener("change", () => { OASIS.save({reserve:+$o("o-res").value}); again(); });
  $o("o-notes-url").value = store.get("oasisNotesUrl", typeof NOTES_URL_DEF === "string" ? NOTES_URL_DEF : "");
  $o("o-notes-url").addEventListener("change", () => { const u = $o("o-notes-url").value.trim();
    if (!u || /^https:\/\/script\.google(usercontent)?\.com\//.test(u)) { store.set("oasisNotesUrl", u); OASIS.loading = null; OASIS.sites = null; again(); } });
  $o("o-wh").addEventListener("change", () => { const v = +$o("o-wh").value; if (v >= 150 && v <= 450) { OASIS.save({wh70:v}); again(); } });
})();

let oasisLayer = [], oasisSeq = 0;
async function renderOasis(){
  const card = document.getElementById("oasis-card"), seq = ++oasisSeq;
  for (const l of oasisLayer) l.remove(); oasisLayer = [];
  if (!oasisOn() || !S.route || S.trip) { card.hidden = true; S.oasis = null; return; }   // multi-day trips: one section at a time later
  card.hidden = false; document.getElementById("o-sum").textContent = "Working out stops…";
  let plan;
  try { plan = await oasisForRoute(S.m, S.route, S.sim); }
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
  // map: every Supercharger near the route as a small dot by speed, planned stops as big red numbered dots with names
  if (typeof map === "undefined" || !map) return;
  const planned = new Set(plan.stops.map(s => s.site.id));
  for (const c of plan.cands) if (!planned.has(c.id)) oasisLayer.push(L.circleMarker([c.lat, c.lon], {radius:5, color:"#0f1412", weight:1.5, fillColor:{fast:"#e9c46a", std:"#5aa0ff", slow:"#8d9a94"}[KW_CLASS(c.kw)], fillOpacity:1})
      .bindTooltip(`${oesc(c.name)} · ${c.kw || "?"} kW · ${c.stalls || "?"} stalls · mile ${c.mile.toFixed(0)}`).addTo(map));
  plan.stops.forEach((s, i) => oasisLayer.push(L.marker([s.site.lat, s.site.lon], {icon:L.divIcon({className:"o-pin", html:`<span>${i + 1}</span>`, iconSize:[26, 26], iconAnchor:[13, 13]})})
      .bindTooltip(oesc(s.site.name.replace(/, [A-Z]{2}\b/, "")), {permanent:true, direction:"right", offset:[12, 0], className:"o-label"}).addTo(map)));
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
  ["taco", "Taco or burrito shop"], ["veg", "Vegetarian-friendly"], ["burger", "Burger with veggie options"], ["Panera"], ["Noodles & Company"],
  ["Round Table"], ["Starbucks"], ["Walmart"], ["Target"], ["Costco"], ["restroom", "Restroom or rest area"], ["hotel", "Hotel"], ["park", "Park to walk"],
  ["fast", "Fastest chargers (325 kW+)"], ["loo4", "Lorelie's Loo Review 4+"], ["safe4", "Safety 4+"], ["rated4", "Family favorites (4+ stars)"], ["note", "Family notes contain…"],
];
const VEG_BURGER = /habit|burger king|carl'?s|red robin|five guys|shake shack/i;
function siteMatches(site, q, name){
  const P = site.places || [];
  if (q === "tesla") return name && site.name.toLowerCase().includes(name.toLowerCase());
  if (q === "fast") return site.kw >= 325;
  if (q === "loo4") return site.loo >= 4; if (q === "safe4") return site.safe >= 4; if (q === "rated4") return site.rating >= 4;
  if (q === "note") return name && (site.notes || []).some(n => String(n.text).toLowerCase().includes(name.toLowerCase()));
  if (q === "restroom") return P.some(p => p.k === "restroom") ;
  if (q === "hotel" || q === "park") return P.some(p => p.k === q);
  if (q === "taco") return P.some(p => p.k === "food" && /taco|burrito|taqueria|del taco|chipotle|qdoba/i.test(p.n));
  if (q === "burger") return P.some(p => VEG_BURGER.test(p.n));
  if (q === "veg") return P.some(p => p.k === "food" && !/taco bell|del taco|in-n-out|a&w|burger king|carl/i.test(p.n) && !/taco|burrito/i.test(p.n));
  return P.some(p => p.n.toLowerCase() === q.toLowerCase());
}
function placeFor(site, q){
  const P = site.places || [];
  const f = P.find(p => q === "restroom" ? p.k === "restroom" : q === "hotel" || q === "park" ? p.k === q : q === "taco" ? /taco|burrito|taqueria|chipotle|qdoba/i.test(p.n) : q === "burger" ? VEG_BURGER.test(p.n) : p.n.toLowerCase() === q.toLowerCase());
  return f ? `${f.n} ${f.mi.toFixed(1)} mi` : "";
}

/* The plan as it stands now: from the start, or re-planned from here when "Battery now" or the slider changed it. */
async function odPlan(){
  const s = OASIS.set(), opt = {reserve: OD.reserve ?? s.reserve, skip:OD.skip};
  if (OD.now) { opt.fromMile = OD.now.mile; opt.start = OD.now.soc; }
  const sites = await oasisLoad(), energy = S.oasis && S.oasis.energy || oasisEnergy(S.m, S.route, S.sim);
  const cands = S.oasis && S.oasis.cands || oasisAlong(S.route, sites);
  const p = oasisPlan(S.route, energy, cands, opt); p.energy = energy; p.cands = cands; return p;
}
/* Planned battery at a mile, from the plan (start, minus energy, plus each charge). */
function socAt(plan, mile){
  const s = OASIS.set(), E = plan.energy, per = S.route.miles/E.length;
  let soc = OD.now ? OD.now.soc : s.start, m0 = OD.now ? OD.now.mile : 0;
  const used = (a, b) => { let k = 0; for (let i = Math.floor(a/per); i < Math.min(E.length, Math.floor(b/per)); i++) k += E[i].kwh; return k/s.usable*100; };
  for (const st of plan.stops) { if (st.mile > mile) break; soc = st.depart; m0 = st.mile; }
  return Math.max(0, soc - used(m0, mile));
}
async function renderOasisDriver(k, live, here){
  const box = $id("d-oasis"); OD.k = k; OD.here = here; OD.live = live;
  if (!oasisOn() || !S.route || S.trip) { box.hidden = true; return; }
  const plan = OD.plan = await odPlan(), mile = S.m.bins[k].from;
  box.hidden = false;
  const next = plan.stops.find(st => st.mile >= mile - .3);
  const etaAt = mi => { const i = S.m.bins.findIndex(b => b.to >= mi); return live.bins[Math.max(0, i)]?.t; };
  if (!plan.ok) { box.innerHTML = `<div class="o-next"><div class="o-lab">CHARGING</div><div class="o-big1">No safe plan</div><p>${oesc(plan.why)}</p>${odControls()}</div>`; odWire(); return; }
  if (!next) { box.innerHTML = `<div class="o-next"><div class="o-lab">NO MORE CHARGING NEEDED</div><div class="o-big1">Arrive with ${plan.arrive}%</div>${odControls()}</div>`; odWire(); return; }
  const n = plan.stops.indexOf(next) + 1, togo = Math.max(0, next.mile - mile), eta = etaAt(next.mile);
  // backup: the nearest other site before the stop, for a bad day
  const backup = plan.cands.filter(c => c.mile > mile + 2 && c.mile < next.mile - 3 && c.id !== next.site.id).sort((a, b) => b.mile - a.mile)[0];
  const tight = next.arrive < (OD.reserve ?? OASIS.set().reserve) + 5;
  box.innerHTML = `<div class="o-next">
    <div class="o-lab">NEXT CHARGE</div>
    <button type="button" class="o-name" data-open="${oesc(next.site.id)}"><span class="o-num">${n}</span>${oesc(next.site.name)}</button>
    <div class="o-row"><span class="o-mi">${togo.toFixed(0)} mi</span><span class="o-kw ${KW_CLASS(next.site.kw)}">${next.site.kw || "?"} kW · ${next.site.stalls || "?"} stalls</span></div>
    <div class="o-row"><span>Arrive <b class="o-arr ${next.arrive < 15 ? "low" : ""}">${next.arrive}%</b></span><span class="o-eta">${eta ? "about " + fmtT(eta, false) : ""}</span></div>
    <label class="o-slide"><span>Arrive with at least <b id="o-resv">${OD.reserve ?? OASIS.set().reserve}%</b></span>
      <input type="range" id="o-res-slide" min="10" max="50" step="5" value="${OD.reserve ?? OASIS.set().reserve}" aria-label="Arrive with at least"></label>
    ${typeof ratingHTML === "function" && siteNow(next.site).notes ? ratingHTML(next.site) : ""}
    <div class="o-chips">${chipsHTML(next.site, 4)}</div>
    <div class="o-btns"><a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:next.site.lat, lon:next.site.lon})}">Go to</a>
      <button class="btn ghost" type="button" id="o-skip">Skip</button><button class="btn ghost o-nearest" type="button" id="o-near">⚡ Nearest</button></div>
  </div>
  <div class="o-make ${tight ? "warn" : ""}"><b>Can I make it?</b> ${tight ? "Only just" : "Yes"}, with about ${next.arrive}%${backup ? `. If the A/C or heater runs hard or the wind picks up: backup <b>${oesc(backup.name)}</b>, ${(next.mile - backup.mile).toFixed(0)} mi sooner.` : "."}</div>
  <div id="o-nearlist"></div>
  <button type="button" class="o-mini" id="o-mini" aria-label="Open the charging map">${miniMap(plan, mile)}</button>
  <table class="o-rest">${plan.stops.filter(st => st.mile > next.mile).slice(0, 3).map(st => `<tr><td>${plan.stops.indexOf(st) + 1} ${oesc(st.site.name)}</td><td>mile ${st.mile.toFixed(0)}</td><td>${st.arrive}%</td></tr>`).join("")}
    <tr><td>Arrive ${oesc(oPl(S.route.to) || "destination")}</td><td>mile ${S.route.miles.toFixed(0)}</td><td>${plan.arrive}%</td></tr></table>
  ${odControls()}`;
  odWire();
}
function odControls(){
  const now = OD.now ? OD.now.soc : "";
  return `<div class="o-ctl"><label>Battery now<select id="o-now"><option value="">— set —</option>${Array.from({length:20}, (_, i) => 100 - i*5).map(v => `<option ${v === now ? "selected" : ""}>${v}</option>`).join("")}</select>%</label>
    <button class="btn ghost" type="button" id="o-search-open">🔍 Search</button><button class="btn ghost" type="button" id="o-map-open">Map</button></div>`;
}
function odWire(){
  const re = () => renderOasisDriver(OD.k, OD.live, OD.here);
  const sl = $id("o-res-slide");
  if (sl) { sl.addEventListener("input", () => $id("o-resv").textContent = sl.value + "%"); sl.addEventListener("change", () => { OD.reserve = +sl.value; re(); }); }
  $id("o-skip")?.addEventListener("click", () => { const nx = OD.plan.stops.find(st => st.mile >= S.m.bins[OD.k].from - .3); if (nx) { OD.skip.add(nx.site.id); re(); } });
  $id("o-near")?.addEventListener("click", odNearest);
  $id("o-now").addEventListener("change", e => { const v = +e.target.value; OD.now = v ? {soc:v, mile:S.m.bins[OD.k].from} : null; re(); });
  $id("o-search-open").addEventListener("click", odSearchOpen);
  $id("o-map-open").addEventListener("click", () => odView());
  $id("o-mini")?.addEventListener("click", () => odView());
  document.querySelector("#d-oasis .o-name")?.addEventListener("click", e => odView(e.currentTarget.dataset.open));
}
/* The three closest Superchargers from where you are (GPS, else your spot on the route). */
async function odNearest(){
  const sites = await oasisLoad(), at = OD.here || S.m.bins[OD.k].P;
  const near = sites.map(s => ({s, d:hav(at, [s.lat, s.lon])/M_PER_MI})).sort((a, b) => a.d - b.d).slice(0, 3);
  $id("o-nearlist").innerHTML = `<div class="o-near"><b>Nearest Superchargers (straight-line)</b>${near.map(({s, d}) =>
    `<div class="o-nr"><span><b>${oesc(s.name)}</b><small>${d.toFixed(1)} mi · ${s.kw || "?"} kW · ${s.stalls || "?"} stalls${topPlaces(s, 2).map(p => " · " + oesc(p.n)).join("")}</small></span>
     <a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:s.lat, lon:s.lon})}">Go to</a></div>`).join("")}</div>`;
}
/* Simple schematic map for screen 1: the route line, small dots by speed, big red numbered stops, you. */
function miniMap(plan, mile){
  const P = S.route.P, W = 340, H = 200, pad = 18;
  let lo = [90, 180], hi = [-90, -180]; for (const p of P) { lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])]; }
  const kx = Math.cos((lo[0] + hi[0])/2*Math.PI/180), sx = (W - 2*pad)/Math.max(1e-6, (hi[1] - lo[1])*kx), sy = (H - 2*pad)/Math.max(1e-6, hi[0] - lo[0]), sc = Math.min(sx, sy);
  const xy = (la, lo2) => [pad + (lo2 - lo[1])*kx*sc, H - pad - (la - lo[0])*sc];
  const step = Math.max(1, Math.floor(P.length/300)), line = P.filter((_, i) => i % step === 0).map(p => xy(p[0], p[1]).map(v => v.toFixed(1)).join(",")).join(" ");
  const planned = new Set(plan.stops.map(st => st.site.id));
  const dots = plan.cands.filter(c => !planned.has(c.id)).map(c => { const [x, y] = xy(c.lat, c.lon); return `<circle cx="${x}" cy="${y}" r="4" class="${KW_CLASS(c.kw)}"/>`; }).join("");
  let shown = 0;   // only the next stop gets its name here, so labels never pile up
  const stops = plan.stops.map((st, i) => { const [x, y] = xy(st.site.lat, st.site.lon);
    return `<circle cx="${x}" cy="${y}" r="10" class="pin"/><text x="${x}" y="${y + 4}" class="pn">${i + 1}</text>${st.mile >= mile - .3 && !shown++ ? `<text x="${x + 14}" y="${y + 4}" class="pl">${oesc(st.site.name.replace(/, [A-Z]{2}\b.*/, ""))}</text>` : ""}`; }).join("");
  const me = S.m.bins[OD.k].P, [mx, my] = xy(me[0], me[1]);
  return `<svg viewBox="0 0 ${W} ${H}" class="o-svg"><polyline points="${line}" class="rt"/>${dots}${stops}<circle cx="${mx}" cy="${my}" r="6" class="me"/></svg>`;
}

/* Screen 2 (map with dots and a card) and screen 3 (next stops), side by side: swipe between them. */
function odView(openId){
  $id("o-view").hidden = false; $id("o-panes").scrollLeft = 0;
  const plan = OD.plan, el = $id("o-map");
  const draw = () => {
    // a fresh map each time, made once the view is on screen and sized (a map made while hidden draws its lines in the wrong place)
    if (OD.map) OD.map.remove();
    OD.map = L.map(el, {zoomControl:false, attributionControl:false, zoomAnimation:false});
    // frame where you are and the next two stops (the whole route is one pinch away)
    const mi0 = S.m.bins[OD.k].from, up = plan.stops.filter(st => st.mile >= mi0 - .3).slice(0, 2);
    const fr = [OD.here || S.m.bins[OD.k].P, ...up.map(st => [st.site.lat, st.site.lon])];
    if (fr.length < 2) fr.push(S.route.P[S.route.P.length - 1]);
    OD.map.fitBounds(L.latLngBounds(fr), {paddingTopLeft:[40, 40], paddingBottomRight:[60, 200], maxZoom:12});
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {maxZoom:17}).addTo(OD.map);
    OD.layer = [];
    OD.layer.push(L.polyline(S.route.P.filter((_, i) => i % 6 === 0), {color:"#4fb39a", weight:5}).addTo(OD.map));
    const planned = new Map(plan.stops.map((st, i) => [st.site.id, i + 1])), mile = S.m.bins[OD.k].from;
    const nextId = (plan.stops.find(st => st.mile >= mile - .3) || {}).site?.id;
    for (const c of plan.cands) if (!planned.has(c.id)) OD.layer.push(L.circleMarker([c.lat, c.lon], {radius:7, color:"#0f1412", weight:2, fillColor:{fast:"#e9c46a", std:"#5aa0ff", slow:"#8d9a94"}[KW_CLASS(c.kw)], fillOpacity:1})
        .on("click", () => odCard(c)).addTo(OD.map));
    plan.stops.forEach((st, i) => OD.layer.push(L.marker([st.site.lat, st.site.lon], {icon:L.divIcon({className:"o-pin", html:`<span>${i + 1}</span>`, iconSize:[30, 30], iconAnchor:[15, 15]})})
        .bindTooltip(oesc(st.site.name.replace(/, [A-Z]{2}\b/, "")), {permanent:st.site.id === nextId || plan.stops.length <= 3, direction:"right", offset:[14, 0], className:"o-label"}).on("click", () => odCard(st.site)).addTo(OD.map)));
    const me = OD.here || S.m.bins[OD.k].P; OD.layer.push(L.circleMarker(me, {radius:8, color:"#fff", weight:2, fillColor:"#e9c46a", fillOpacity:1}).addTo(OD.map));
  };
  requestAnimationFrame(() => setTimeout(draw, 60));
  $id("o-vtitle").textContent = `Charge plan · ${plan.stops.length} stop${plan.stops.length === 1 ? "" : "s"}`;
  const site = openId ? plan.cands.find(c => c.id === openId) : null; if (site) odCard(site); else $id("o-card").hidden = true;
  odList();
}
function stopOf(site){ const p = OD.plan; return p.stops.find(st => st.site.id === site.id); }
function odCard(site){
  const st = stopOf(site), c = $id("o-card"), n = st ? OD.plan.stops.indexOf(st) + 1 : 0;
  const arr = st ? st.arrive : Math.round(socAt(OD.plan, site.mile));
  c.hidden = false; OD.sel = site;
  c.innerHTML = `<div class="o-head"><b>${n ? `<span class="o-num">${n}</span>` : ""}${oesc(site.name)}</b><span class="o-kw ${KW_CLASS(site.kw)}">${site.kw || "?"} kW · ${site.stalls || "?"} stalls</span></div>
    <div class="note">${site.host ? oesc(site.host) + " · " : ""}mile ${site.mile.toFixed(0)} · arrive about <b>${arr}%</b>${st ? ` · charge ${st.min} min to ${st.depart}%` : ""}${site.hours ? " · " + oesc(site.hours) : ""}</div>
    ${typeof ratingHTML === "function" ? ratingHTML(site) : ""}
    <div class="o-chips">${chipsHTML(site, 5)}</div>
    <div class="o-btns"><a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:site.lat, lon:site.lon})}">Go to</a><button class="btn ghost" type="button" id="o-cnote">Add note</button>
      ${st ? `<button class="btn ghost" type="button" id="o-cskip">Skip stop</button>` : ""}<button class="btn ghost" type="button" id="o-call">All places</button></div>
    <p class="o-hint">Hold the card for everything within ½ mile</p>`;
  $id("o-cskip")?.addEventListener("click", () => { OD.skip.add(site.id); $id("o-view").hidden = true; renderOasisDriver(OD.k, OD.live, OD.here); });
  $id("o-call").addEventListener("click", () => odAll(site));
  $id("o-cnote").addEventListener("click", () => noteForm(site));
  let tm = null; const start = () => { tm = setTimeout(() => odAll(site), 550); }, stop = () => clearTimeout(tm);
  c.onpointerdown = start; c.onpointerup = stop; c.onpointerleave = stop; c.onpointercancel = stop;
  OD.map && OD.map.panTo([site.lat, site.lon]);
}
/* Long press: the full list of places within half a mile. */
function odAll(site){
  const groups = [["food", "Food"], ["coffee", "Coffee"], ["store", "Stores"], ["restroom", "Restrooms"], ["hotel", "Hotels"], ["park", "Parks"]];
  const P = site.places || [];
  $id("o-sheet-in").innerHTML = `<div class="o-vtop"><b>${oesc(site.name)}</b><button class="btn ghost" type="button" id="o-sheet-close">✕ Close</button></div>
    ${typeof ratingHTML === "function" ? ratingHTML(site, true) : ""}
    <p class="note">${site.addr ? oesc(site.addr) + " · " : ""}${site.kw || "?"} kW · ${site.stalls || "?"} stalls${site.host ? " · at " + oesc(site.host) : ""}. Distances are straight-line from the chargers.</p>
    ${groups.map(([k, t]) => { const g = P.filter(p => p.k === k); return g.length ? `<h3>${PLACE_ICON[k]} ${t}</h3><ul>${g.map(p => `<li>${oesc(p.n)} <small>${p.mi.toFixed(2)} mi</small></li>`).join("")}</ul>` : ""; }).join("") || "<p>Nothing from your list within ½ mile.</p>"}`;
  $id("o-sheet").hidden = false; $id("o-sheet-close").addEventListener("click", () => $id("o-sheet").hidden = true);
}
function odList(){
  const mile = S.m.bins[OD.k].from, plan = OD.plan, up = plan.stops.filter(st => st.mile >= mile - .3).slice(0, 3);
  $id("o-list").innerHTML = `<p class="o-hint">‹ Swipe right for the map</p>` + up.map(st => `<div class="o-lcard"><div class="o-head"><b><span class="o-num">${plan.stops.indexOf(st) + 1}</span>${oesc(st.site.name)}</b><span class="o-kw ${KW_CLASS(st.site.kw)}">${st.site.kw} kW · ${st.site.stalls} stalls</span></div>
    <div class="note">mile ${st.mile.toFixed(0)} · ${Math.max(0, st.mile - mile).toFixed(0)} mi ahead · arrive <b>${st.arrive}%</b> · ${st.min} min to ${st.depart}%</div><div class="o-chips">${chipsHTML(st.site, 4)}</div>
    <a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:st.site.lat, lon:st.site.lon})}">Go to</a></div>`).join("") +
    `<div class="o-lcard dashed"><b>Arrive ${oesc(oPl(S.route.to) || "destination")} · ${plan.arrive}%</b></div>`;
}

/* Search: one big drop-down; results ahead on the route first, then anything within 40 mi. */
function odSearchOpen(){
  const q = $id("o-q"); if (!q.options.length) q.innerHTML = SEARCH.map(([v, t]) => `<option value="${oesc(v)}">${oesc(t || v)}</option>`).join("");
  $id("o-search").hidden = false; odSearch();
}
async function odSearch(){
  const q = $id("o-q").value, name = $id("o-name").value.trim(), typed = q === "tesla" || q === "note"; $id("o-name-row").hidden = !typed;
  $id("o-name-row").firstChild.textContent = q === "note" ? "Words in the note" : "Tesla station name";
  const sites = await oasisLoad(), mile = S.m.bins[OD.k].from, at = OD.here || S.m.bins[OD.k].P;
  if (typed && name.length < 2) { $id("o-results").innerHTML = `<li class='note'>${q === "note" ? "Type a word from a note, e.g. clean." : "Type a few letters of the name the car shows."}</li>`; return; }
  const along = new Map((OD.plan.cands || []).map(c => [c.id, c]));
  const hits = sites.filter(s => siteMatches(s, q, name)).map(s => { const c = along.get(s.id);
    return c && c.mile >= mile - .5 ? {s:c, ahead:c.mile - mile} : {s, away:hav(at, [s.lat, s.lon])/M_PER_MI}; })
    .filter(h => h.ahead != null || h.away <= (q === "tesla" ? 2000 : 40))
    .sort((a, b) => (a.ahead ?? 1e4 + a.away) - (b.ahead ?? 1e4 + b.away)).slice(0, 12);
  $id("o-results").innerHTML = hits.length ? hits.map(h => `<li><span><b>${oesc(h.s.name)}</b><small>${h.ahead != null ? `${h.ahead.toFixed(0)} mi ahead on route` : `${h.away.toFixed(0)} mi away (off route)`} · ${h.s.kw || "?"} kW · ${h.s.stalls || "?"} stalls${/^(tesla|fast|loo4|safe4|rated4|note)$/.test(q) ? (siteNow(h.s).notes ? ` · ★ ${(siteNow(h.s).rating || 0).toFixed(1)}, loo ${(siteNow(h.s).loo || 0).toFixed(1)}` : "") : " · " + oesc(placeFor(h.s, q))}</small></span>
    <a class="btn go" target="_blank" rel="noopener" href="${goToLink({lat:h.s.lat, lon:h.s.lon})}">Go to</a></li>`).join("") : "<li class='note'>Nothing found ahead or within 40 mi.</li>";
}
(function wireOasisDriver(){
  if (!$id("o-view")) return;
  $id("o-vclose").addEventListener("click", () => $id("o-view").hidden = true);
  $id("o-search-btn").addEventListener("click", odSearchOpen);
  $id("o-search-close").addEventListener("click", () => $id("o-search").hidden = true);
  $id("o-q").addEventListener("change", odSearch); $id("o-name").addEventListener("input", odSearch);
})();
function oPl(x){ return x && (x.full || x.name) ? (x.full || x.name).split(",")[0] : ""; }
