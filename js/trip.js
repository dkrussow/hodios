/* Hodios trip tools: send the route to a navigation app (Google Maps, Apple Maps, GPX file), a trip plan for family
   with expected times and check-in points, a one-tap check-in text in driver mode, and fuel cost per route.
   Plain script, loaded after app.js; uses S, $, fmtT, fmtDur, LEVEL, store and the model from planner.js. */
"use strict";

/* ---------- hold points: where the route turns onto a new road ----------
   Navigation apps re-route between the points they are given, so a few points placed well into each road the
   chosen route uses keep Google or Apple on that road (for example the longer road around a steep pass). */
const HOLD_MAX = 8;
function holdPoints(route){
  const P = route.P, d = route.d, N = route.N || [], n = P.length, total = d[n-1];
  const runs = []; let a = 0;
  const key = s => (s || "").split(",")[0].replace(/\s+(North|South|East|West|N|S|E|W|BUS|Business)$/i, "").trim();
  for (let i = 1; i <= n; i++) if (i === n || key(N[i]) !== key(N[a])) { runs.push({a, b:i-1, road:key(N[a]), len:d[i-1]-d[a]}); a = i; }
  // a run counts when it is at least 8 miles; runs of the same road on either side of a short break are one run
  const big = [];
  for (const r of runs.filter(r => r.road && r.len >= 8*M_PER_MI)) { const p = big[big.length-1];
    if (p && p.road === r.road) { p.b = r.b; p.len = d[r.b] - d[p.a]; } else big.push({...r}); }
  // one point a few miles into each road, not in the first or last 3 miles (those are the start and end)
  let pick = big.map(r => {
    const mid = d[r.a] + Math.min(r.len/2, 5*M_PER_MI); let i = r.a; while (i < r.b && d[i] < mid) i++;
    return {i, len:r.len, road:r.road}; }).filter(p => d[p.i] > 3*M_PER_MI && d[p.i] < total - 3*M_PER_MI);
  if (pick.length > HOLD_MAX) pick = pick.sort((x, y) => y.len - x.len).slice(0, HOLD_MAX).sort((x, y) => x.i - y.i);
  // long stretches on one road still get a point every ~200 miles, so a parallel road can't take over
  const out = [];
  for (const p of pick) { if (out.length && d[p.i] - d[out[out.length-1].i] < 15*M_PER_MI) continue; out.push(p); }
  for (let k = 0; out.length < HOLD_MAX; k++) {
    const xs = [0, ...out.map(p => d[p.i]), total]; let gi = -1, gl = 200*M_PER_MI;
    for (let j = 1; j < xs.length; j++) if (xs[j] - xs[j-1] > gl) { gl = xs[j] - xs[j-1]; gi = j; }
    if (gi < 0) break;
    const mid = (xs[gi-1] + xs[gi])/2; let i = 0; while (i < n-1 && d[i] < mid) i++;
    out.push({i, len:0, road:key(N[i])}); out.sort((x, y) => x.i - y.i);
  }
  return out.map(p => ({lat:P[p.i][0], lon:P[p.i][1], road:p.road, mile:d[p.i]/M_PER_MI}));
}
const ll = p => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;

/* Google Maps: directions with the hold points as stops (Google allows up to 9). */
function gmapsLink(){
  const {route} = S, p = new URLSearchParams({api:"1", destination:ll(route.to), travelmode:"driving"});
  if (!route.from.here) p.set("origin", ll(route.from));
  const h = holdPoints(route); if (h.length) p.set("waypoints", h.map(ll).join("|"));
  return "https://www.google.com/maps/dir/?" + p;
}
/* Apple Maps (iOS 18.4 and later): multistop directions, one waypoint parameter per hold point. */
function appleLink(){
  const {route} = S, p = new URLSearchParams();
  if (!route.from.here) p.set("source", ll(route.from));
  p.set("destination", ll(route.to));
  for (const h of holdPoints(route)) p.append("waypoint", ll(h));
  p.set("mode", "driving");
  return "https://maps.apple.com/directions?" + p;
}
/* GPX 1.1: the exact road line as a track (for Gaia, onX, Garmin, OsmAnd and RV GPS apps), and a route made of the
   start, hold points and end for apps that compute their own route between points. */
function gpxText(){
  const {route, sim} = S, P = route.P, d = route.d, esc = s => String(s || "").replace(/[<>&"]/g, c => ({"<":"&lt;", ">":"&gt;", "&":"&amp;", '"':"&quot;"})[c]);
  const name = `${$("#from").value || route.from.name || "Start"} to ${$("#to").value || route.to.name || "End"}`;
  const trk = []; let last = -1e9;
  for (let i = 0; i < P.length; i++) if (d[i] - last >= 400 || i === P.length-1) { trk.push(`<trkpt lat="${P[i][0].toFixed(6)}" lon="${P[i][1].toFixed(6)}"/>`); last = d[i]; }
  const pt = (p, nm) => `<rtept lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><name>${esc(nm)}</name></rtept>`;
  const rte = [pt(route.from, route.from.name || "Start"), ...holdPoints(route).map(h => pt(h, `${h.road || "Via"} (mile ${h.mile.toFixed(0)})`)), pt(route.to, route.to.name || "End")];
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Hodios" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${esc(name)}</name><desc>${esc(`Hodios route, ${route.miles.toFixed(0)} mi, planned to leave ${fmtT(sim.t0)}. Check that your navigation app follows the same roads.`)}</desc><time>${new Date().toISOString()}</time></metadata>
<rte><name>${esc(name)}</name>${rte.join("")}</rte>
<trk><name>${esc(name)}</name><trkseg>${trk.join("")}</trkseg></trk>
</gpx>`;
}
function downloadGPX(){
  const blob = new Blob([gpxText()], {type:"application/gpx+xml"}), a = document.createElement("a");
  const nm = `${($("#from").value || "start").split(",")[0]}-${($("#to").value || "end").split(",")[0]}`.replace(/[^\w-]+/g, "_");
  a.href = URL.createObjectURL(blob); a.download = `hodios-${nm}.gpx`; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function renderNav(){
  if (!S.route) return;
  $("#gmaps").href = gmapsLink(); $("#amaps").href = appleLink();
  const h = holdPoints(S.route);
  $("#navnote").textContent = h.length
    ? `The link adds ${h.length} stop${h.length > 1 ? "s" : ""} on ${[...new Set(h.map(x => x.road).filter(Boolean))].slice(0, 4).join(", ") || "the route"} so the app keeps to this route. Check that its line matches the map here before you leave, and skip a stop in the app once you pass it.`
    : "Check that your navigation app's line matches the map here before you leave.";
}

/* ---------- trip plan for family ---------- */
/* Expected times at towns about every hour, and check-in points before long stretches without gas or cell signal. */
function familyPlan(){
  const {m, sim, route} = S, rows = [], seen = new Set();
  const at = i => ({t:sim.bins[i].t, mile:m.bins[i].from, place:m.bins[i].wp.place || `mile ${m.bins[i].from.toFixed(0)}`});
  rows.push({...at(0), place:$("#from").value || route.from.name || "Start"});
  let lastT = sim.t0;
  m.bins.forEach((b, i) => { const pl = b.wp.place; if (!pl || seen.has(pl)) return; seen.add(pl);
    if (sim.bins[i].t - lastT >= 50*60e3 && b.from > 10 && b.from < route.miles - 15) { rows.push(at(i)); lastT = sim.bins[i].t; } });
  rows.push({t:sim.arrive, mile:route.miles, place:$("#to").value || route.to.name || "End"});
  // check-ins: the start of each long stretch without signal or gas (30+ mi without signal, gas gaps over the Caution limit)
  const checks = [];
  const binAt = mile => { const i = m.bins.findIndex(b => b.to >= mile); return i < 0 ? m.bins.length-1 : i; };
  for (const g of (m.cell && m.cell.gaps) || []) if (g.len >= 30) { const i = Math.max(0, binAt(g.from) - 1);
    checks.push({...at(i), why:`no cell signal for about ${g.len.toFixed(0)} mi after this`}); }
  for (const g of (m.sup && m.sup.gaps) || []) if (g.len > m.sup.lim[0] && g.from > 1) { const i = binAt(g.from);
    checks.push({...at(i), why:`last ${m.veh.ev ? "fast charger" : "gas"} for ${g.len.toFixed(0)} mi`}); }
  checks.sort((a, b) => a.mile - b.mile);
  const ck = []; for (const c of checks) { const p = ck[ck.length-1]; if (p && c.mile - p.mile < 15) { p.why += "; " + c.why; continue; } ck.push(c); }
  return {rows, checks:ck};
}
function familyText(){
  const {sim, m} = S, f = familyPlan(), sb = shortBriefing(m, sim), day = t => new Date(t).toLocaleDateString("en-US", {weekday:"short"});
  const veh = $("#vehicle").selectedOptions[0].textContent.replace(/\s*\(.*\)/, "") + ($("#trailer").checked ? ", towing a trailer" : "");
  const L = [`Trip plan: ${$("#from").value || "my location"} to ${$("#to").value}`, veh,
    `Leave ${fmtT(sim.t0)}, arrive about ${fmtT(sim.arrive, false)} ${day(sim.arrive)} (${fmtDur(sim.hours)} driving; add time for stops).`,
    `Conditions: ${sb.lv < 0 ? "beyond the forecast" : LEVEL[sb.lv]}.`, "", "Expected times (without stops):"];
  for (const r of f.rows) L.push(`  ${fmtT(r.t, false)} ${day(r.t)}  ${r.place}${r.mile > 0.5 ? ` (mile ${r.mile.toFixed(0)})` : ""}`);
  if (f.checks.length) { L.push("", "I'll text from:"); for (const c of f.checks) L.push(`  ${c.place}, about ${fmtT(c.t, false)}: ${c.why}`); }
  L.push("", "If you hear nothing within an hour of a time above, call. Out of signal is normal on remote stretches.", "", "Live plan: " + shareURL());
  return L.join("\n");
}
function sendBox(anchor, text, subject){
  const old = anchor.parentElement.querySelector(".sendbox"); if (old) old.remove();
  const body = encodeURIComponent(text), box = document.createElement("div"); box.className = "actions sendbox";
  box.innerHTML = `<a class="btn ghost" href="sms:?&body=${body}">Text</a><a class="btn ghost" href="https://wa.me/?text=${body}" target="_blank" rel="noopener">WhatsApp</a>` +
    `<a class="btn ghost" href="mailto:?subject=${encodeURIComponent(subject)}&body=${body}">Email</a>`;
  anchor.after(box);
}
async function shareText(text, title, anchor){
  if (navigator.share) { try { await navigator.share({title, text}); return; } catch (e) { if (e.name === "AbortError") return; } }
  sendBox(anchor, text, title);
  try { await navigator.clipboard.writeText(text); status("Copied. Or pick Text, WhatsApp or Email."); } catch (e) {}
}
function renderFamily(){
  const f = familyPlan(), day = t => new Date(t).toLocaleDateString("en-US", {weekday:"short"});
  $("#fam-rows").replaceChildren(...f.rows.map(r => { const li = document.createElement("li");
    li.textContent = `${fmtT(r.t, false)} ${day(r.t)} · ${r.place}${r.mile > 0.5 ? ` · mile ${r.mile.toFixed(0)}` : ""}`; return li; }));
  $("#fam-checks").replaceChildren(...(f.checks.length ? f.checks : [{place:"No long stretches without signal or gas on this route", why:"", t:null}]).map(c => {
    const li = document.createElement("li"); li.textContent = c.t ? `${c.place}, about ${fmtT(c.t, false)}: ${c.why}` : c.place; return li; }));
}

/* ---------- check-in from driver mode: where I am, next gas, arrival ---------- */
function checkinText(){
  const {m, route} = S, k = S.dk || 0, b = m.bins[k];
  const live = S.live || S.sim, kind = m.veh.ev ? "ev" : "fuel", nx = route.svc ? nextSvc(route, kind, b.from) : null;
  return [`Check-in ${fmtT(Date.now(), false)}: near ${b.wp.place || "mile " + b.from.toFixed(0)}, mile ${b.from.toFixed(0)} of ${route.miles.toFixed(0)}.`,
    nx ? `Next ${m.veh.ev ? "charger" : "gas"}: ${nx.name}${nx.town ? ", " + nx.town : ""} in ${Math.max(0, nx.mile - b.from).toFixed(0)} mi.` : "",
    `Arriving ${$("#to").value || "destination"} about ${fmtT(live.arrive, false)}.`].filter(Boolean).join(" ");
}

/* ---------- fuel cost per route ---------- */
const FUEL_DEF = {mpgTow:11, mpg:19, gal:4.50, kwhMi:.27, kwh:.45};
function fuelSet(){ return {...FUEL_DEF, ...store.get("fuel", {})}; }
/* Cost for a route: miles over mpg, plus about 1% more fuel per 100 ft of climb per 10 miles when towing
   is too fine to claim, so climbs are left out and the figure is labelled "about". */
function fuelCost(route, vk = vehKey()){
  const f = fuelSet();
  if (vk === "tesla") return route.miles*f.kwhMi*f.kwh;
  return route.miles/(vk === "tow" ? f.mpgTow : f.mpg)*f.gal;
}
function fuelTxt(route){ const c = fuelCost(route); return isFinite(c) && c > 0 ? ` · about $${Math.round(c)} ${vehKey() === "tesla" ? "charging" : "fuel"}` : ""; }
function renderFuelForm(){
  const f = fuelSet(), ev = vehKey() === "tesla";
  $("#fuel-gas").hidden = ev; $("#fuel-ev").hidden = !ev;
  $("#f-mpgtow").value = f.mpgTow; $("#f-mpg").value = f.mpg; $("#f-gal").value = f.gal.toFixed(2); $("#f-kwhmi").value = f.kwhMi; $("#f-kwh").value = f.kwh.toFixed(2);
  $("#fuel-sum").textContent = ev ? `Charging cost: ${f.kwhMi} kWh/mi at $${f.kwh.toFixed(2)}/kWh` : `Fuel cost: ${f.mpgTow} mpg towing, ${f.mpg} mpg not towing, $${f.gal.toFixed(2)}/gal`;
}

/* ---------- wiring ---------- */
(function wireTrip(){
  $("#gpx").addEventListener("click", downloadGPX);
  $("#gmaps").addEventListener("click", () => store.set("navapp", "google")); $("#amaps").addEventListener("click", () => store.set("navapp", "apple"));
  $("#family").addEventListener("click", () => { const p = $("#fampanel"); p.hidden = !p.hidden; if (!p.hidden) { renderFamily(); p.scrollIntoView({behavior:"smooth", block:"nearest"}); } });
  $("#fam-send").addEventListener("click", () => shareText(familyText(), "Hodios trip plan", $("#fam-send").parentElement));
  $("#d-checkin").addEventListener("click", () => shareText(checkinText(), "Hodios check-in", $("#d-checkin").parentElement));
  for (const id of ["f-mpgtow", "f-mpg", "f-gal", "f-kwhmi", "f-kwh"]) $("#" + id).addEventListener("change", () => {
    const v = id => parseFloat($("#" + id).value), f = fuelSet();
    for (const [k, id2] of [["mpgTow", "f-mpgtow"], ["mpg", "f-mpg"], ["gal", "f-gal"], ["kwhMi", "f-kwhmi"], ["kwh", "f-kwh"]]) if (v(id2) > 0) f[k] = v(id2);
    store.set("fuel", f); renderFuelForm(); if (S.sim) renderOpts(); });
  renderFuelForm();
  $("#vehicle").addEventListener("change", renderFuelForm); $("#trailer").addEventListener("change", renderFuelForm);
})();

/* ---------- next stops in driver mode: food, rest area, hospital ahead ----------
   Food and rest areas come from OpenStreetMap for the next ~80 miles only (a whole route's restaurants would be a
   heavy query for the free servers); fetched when driver mode opens and again when you near the end of that stretch. */
const STOPS_AHEAD = 80;
let stopsQ = null;
function ensureStops(route, mile){
  const st = route.stops;
  if (stopsQ || (st && mile >= st.from && mile + 20 <= st.to) || (st && st.to >= route.miles)) return;
  const from = Math.max(0, mile - 2), to = Math.min(route.miles, mile + STOPS_AHEAD), d = route.d, P = route.P;
  let a = 0; while (a < d.length-1 && d[a]/M_PER_MI < from) a++;
  let b = a; while (b < d.length-1 && d[b]/M_PER_MI < to) b++;
  const boxes = []; for (let i = a; i < b; i += Math.max(1, Math.round(20*M_PER_MI/route.step))) {
    const seg = P.slice(i, Math.min(b, i + Math.round(20*M_PER_MI/route.step)) + 1), la = seg.map(p => p[0]), lo = seg.map(p => p[1]);
    boxes.push(`${(Math.min(...la)-.02).toFixed(3)},${(Math.min(...lo)-.025).toFixed(3)},${(Math.max(...la)+.02).toFixed(3)},${(Math.max(...lo)+.025).toFixed(3)}`); }
  const q = `[out:json][timeout:60];(` + boxes.map(bb => `nwr["amenity"~"^(restaurant|fast_food|cafe)$"](${bb});nwr["highway"~"^(rest_area|services)$"](${bb});`).join("") + `);out center tags;`;
  stopsQ = overpass(q).then(j => {
    const out = [];
    for (const e of j.elements || []) { const t = e.tags || {}, lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon; if (lat == null) continue;
      const kind = t.highway ? "rest" : "food"; let bi = a, bd = 1e18;
      for (let i = a; i <= b; i += 3) { const dd = hav([lat, lon], P[i]); if (dd < bd) { bd = dd; bi = i; } }
      if (bd > (kind === "rest" ? .3 : 1)*M_PER_MI) continue;
      out.push({kind, name:t.name || (kind === "rest" ? "Rest stop" : "Food"), town:t["addr:city"] || "", lat, lon, mile:d[bi]/M_PER_MI, off:bd/M_PER_MI, hours:t.opening_hours || ""}); }
    out.sort((x, y) => x.mile - y.mile); route.stops = {from, to, pois:out}; stopsQ = null;
    if (!$("#driver").hidden) renderDriver();
  }).catch(e => { console.warn("stops", e); stopsQ = null; });
}
/* Driver mode: the next food, rest area and hospital, each on its own line with an icon, miles from here and a
   Go to button that starts navigation there. */
const STOP_KINDS = [["food", "Food", "🍴"], ["rest", "Rest stop", "🚻"], ["er", "Hospital", "🏥"]];
/* Navigation app for Go to: the one last used from "Send to navigation", else Apple Maps on iPhone and iPad, Google elsewhere. */
function navApp(){
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  return store.get("navapp", ios ? "apple" : "google");
}
function goToLink(p){
  const at = `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  return navApp() === "apple" ? `https://maps.apple.com/?daddr=${at}&dirflg=d`
    : "https://www.google.com/maps/dir/?" + new URLSearchParams({api:"1", destination:at, travelmode:"driving", dir_action:"navigate"});
}
function goToButton(p){
  const a = document.createElement("a"); a.className = "btn go"; a.textContent = "Go to"; a.href = goToLink(p);
  a.target = "_blank"; a.rel = "noopener"; a.setAttribute("aria-label", `Navigate to ${p.name || "this stop"}`); return a;
}
function stopLine(icon, title, sub, p){
  const d = document.createElement("div"); d.className = "stop";
  d.innerHTML = `<span class="ic" aria-hidden="true"></span><span class="tx"><b></b><small></small></span>`;
  d.querySelector(".ic").textContent = icon; d.querySelector("b").textContent = title; d.querySelector("small").textContent = sub;
  if (p && p.lat != null) d.append(goToButton(p)); return d;
}
function renderStops(route, mile){
  ensureStops(route, mile);
  const fromSvc = kind => kind === "er" || kind === "tesla";
  const pick = kind => { const src = fromSvc(kind) ? (route.svc ? route.svc.pois : []) : (route.stops ? route.stops.pois : []);
    return src.find(p => (kind === "tesla" ? p.kind === "ev" && /tesla|supercharger/i.test(p.name + " " + p.brand) && p.off < 2.2 : p.kind === kind) && p.mile >= mile - .2) || null; };
  // electric car: the next Tesla Supercharger too (the line above already shows the next fast charger of any network)
  const kinds = S.m && S.m.veh.ev ? [...STOP_KINDS, ["tesla", "Tesla Supercharger", "⚡"]] : STOP_KINDS;
  const rows = kinds.map(([kind, label, icon]) => {
    const p = pick(kind), loading = fromSvc(kind) ? !route.svc : !route.stops;
    if (!p) return stopLine(icon, label, loading ? "Looking it up…" : fromSvc(kind) ? "None listed ahead on this route" : `None listed in the next ${STOPS_AHEAD} mi`, null);
    const name = p.name && p.name !== label ? p.name + (p.town ? ", " + p.town : "") : (p.town || "");
    return stopLine(icon, `${label} · ${Math.max(0, p.mile - mile).toFixed(0)} mi`, name, p);
  });
  $("#d-stops").replaceChildren(...rows);
}
