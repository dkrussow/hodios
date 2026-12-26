/* Hodios app: wires the form, map, profile, departure slider, best time, briefing, sharing and driver mode. */
"use strict";
const $ = s => document.querySelector(s);
const Q = new URLSearchParams(location.search);
const S = {route:null, wx:null, m:null, sim:null, runs:[], cand:[], layer:"combined", style:Q.get("style")||"fill", now:Date.now()};
const status = (msg, err) => { const s = $("#status"); s.textContent = msg; s.classList.toggle("err", !!err); };

/* ---------- disclaimer, shown once per device ---------- */
(function gate(){
  if (store.get("ack", null) || Q.get("ack")) return;
  $("#gate").hidden = false;
  $("#gate-ok").addEventListener("change", e => $("#gate-go").disabled = !e.target.checked);
  $("#gate-go").addEventListener("click", () => { store.set("ack", new Date().toISOString()); $("#gate").hidden = true; });
})();

function vehKey(){ return $("#vehicle").value === "tesla" ? "tesla" : $("#trailer").checked ? "tow" : "tacoma"; }
$("#vehicle").addEventListener("change", () => { $("#trailer").closest("label").hidden = $("#vehicle").value === "tesla"; replan(); });
$("#trailer").addEventListener("change", replan);

/* ---------- map ---------- */
let map, mapLines = [], mapMarks = [];
function drawMap(){
  if (!window.L) return;
  if (!map) { map = L.map("map", {zoomControl:true, attributionControl:true});
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {maxZoom:17, attribution:"© OpenStreetMap contributors"}).addTo(map); }
  mapLines.forEach(l => l.remove()); mapMarks.forEach(l => l.remove()); mapLines = []; mapMarks = [];
  const {route, m, sim} = S;
  (S.opts || []).forEach((o, k) => { if (k === S.sel) return;
    const l = L.polyline(o.route.P.filter((_, i) => i % 6 === 0), {color:"#6b7570", weight:5, opacity:.55, dashArray:"6 6"}).addTo(map);
    l.bindTooltip(`Route ${k+1}: ${o.label}`); l.on("click", () => selectOption(k)); mapLines.push(l); });
  m.bins.forEach((b, i) => {
    const pts = route.P.slice(b.a, b.b+1).filter((_, k) => k % 3 === 0).concat([route.P[b.b]]);
    mapLines.push(L.polyline(pts, {color:colOf(levelOf(S.layer, b, sim.bins[i])), weight:6, opacity:.9}).addTo(map));
  });
  for (const h of route.passes) mapMarks.push(L.circleMarker(route.P[h.at], {radius:5, color:"#1d2420", weight:2, fillColor:"#fff", fillOpacity:1})
    .bindTooltip(`${h.p.name} · towing: ${h.p.tow}`).addTo(map));
  if (S.layer === "support" && route.svc) for (const p of route.svc.pois) {
    if (p.kind === "food" || p.off > (p.kind === "er" ? 20 : 2.2)) continue;
    const col = p.kind === "fuel" ? "#1d2420" : p.kind === "ev" ? "#1f5fbf" : "#c0392b";
    mapMarks.push(L.circleMarker([p.lat, p.lon], {radius:p.kind === "er" ? 6 : 4, color:"#fff", weight:1.5, fillColor:col, fillOpacity:1})
      .bindTooltip(`${SVC_KIND[p.kind]}: ${p.name}${p.town ? ", " + p.town : ""} · mile ${p.mile.toFixed(0)}${p.off > .3 ? `, ${p.off.toFixed(1)} mi off route` : ""}${p.hours ? " · " + p.hours : ""}`).addTo(map));
  }
  mapMarks.push(L.circleMarker(route.P[0], {radius:7, color:"#1f6f5c", fillOpacity:1}).addTo(map));
  mapMarks.push(L.circleMarker(route.P[route.P.length-1], {radius:7, color:"#1d2420", fillOpacity:1}).addTo(map));
  if (!S.fitted) { map.invalidateSize(); map.fitBounds(L.latLngBounds((S.opts || [{route}]).flatMap(o => o.route.P.filter((_, i) => i % 40 === 0))), {padding:[16,16]}); S.fitted = true; }
}

/* ---------- render everything for the selected departure ---------- */
function renderOpts(){
  const vk = vehKey();
  $("#opts").replaceChildren(...(S.opts || []).map((o, k) => {
    const m = optionModel(o, vk), sim = simulate(m, S.sim.t0), rm = redMiles(m, sim), lv = sim.nodata ? -1 : Math.max(sim.worst, rm > 0 ? 3 : 0);
    const b = document.createElement("button"); b.type = "button"; b.className = "opt-card l" + lv; b.setAttribute("aria-pressed", k === S.sel);
    b.innerHTML = "<b></b><span class=a></span><span class=c></span>";
    b.querySelector("b").textContent = `Route ${k+1} · ${o.label}`;
    b.querySelector(".a").textContent = `${o.route.miles.toFixed(0)} mi · ${fmtDur(sim.hours)} · ${o.route.roads.slice(0, 4).join(", ")}`;
    b.querySelector(".c").textContent = rm > 0.5 ? `${LEVEL[3]}: ${rm.toFixed(0)} mi of red at this departure` : `${LEVEL[Math.max(0, lv)]} at this departure`;
    b.onclick = () => selectOption(k); return b; }));
}
function selectOption(k){
  const o = S.opts[k]; S.sel = k; S.route = o.route; S.wx = o.wx; S.fitted = true; S.view = null; S.detail = null; S.cursor = null;
  replan(S.sim ? S.sim.t0 : null);
}
function renderAll(){
  const {route, m, sim} = S;
  renderOpts();
  drawMap();
  renderProfile();
  $("#p-dur").textContent = fmtDur(sim.hours); $("#dur").textContent = fmtDur(sim.hours);
  $("#p-when").textContent = `driving, no stops · leave ${fmtT(sim.t0, false)} ${new Date(sim.t0).toLocaleDateString("en-US", {weekday:"short"})} → arrive ${fmtT(sim.arrive, false)} ${new Date(sim.arrive).toLocaleDateString("en-US", {weekday:"short"})}`;
  const sb = shortBriefing(m, sim);
  $("#verdict").className = "panel verdict l" + sb.lv;
  $("#v-title").textContent = sb.lv < 0 ? "Beyond the forecast" : sb.lv >= 3 ? "Don't go at this time" : sb.lv === 2 ? "Go with caution" : "Good to go";
  $("#v-pill").className = "lv l" + sb.lv; $("#v-pill").textContent = sb.lv < 0 ? "No data" : LEVEL[sb.lv];
  $("#v-lines").replaceChildren(...sb.lines.map(t => Object.assign(document.createElement("li"), {textContent:t})));
  $("#v-sugg").replaceChildren(...suggestions(m, sim, S.best).map(t => Object.assign(document.createElement("li"), {textContent:t})));
  $("#dep-t").textContent = fmtT(sim.t0); $("#arr-t").textContent = fmtT(sim.arrive);
  $("#brief").replaceChildren(...fullBriefing(m, sim).map(b => {
    const d = document.createElement("div"); d.className = "blk l" + b.lv;
    d.innerHTML = `<span class="t"></span><span class="w"></span><span class="x"></span>`;
    d.querySelector(".t").textContent = b.when; d.querySelector(".w").textContent = `${b.where} · ${b.miles}`; d.querySelector(".x").textContent = b.text;
    return d; }));
  const bm = S.bars || "hours";
  $("#barnote").innerHTML = "One bar per departure hour for the next 7 days. " + (bm === "risk"
    ? "<b>Bar height = risk score</b>: miles in Caution and Warning weigh most, plus a little for driving time and darkness. Shorter is safer. "
    : "<b>Bar height = driving time</b> (no stops; snow and wind slow you down, so stormy hours run longer). ") +
    "<b>Color = the worst stretch</b> on that trip. Tap a bar to pick that departure.";
  const win = drawStrip($("#win"), S.runs, sim.t0, bm);
  $("#win").onclick = e => pick(win.runAt(e.offsetX).t0);
  $("#win").onmousemove = e => { const r = win.runAt(e.offsetX), tip = $("#wtip");
    tip.innerHTML = `<div><b>Leave ${fmtT(r.t0)}</b></div><div>${fmtDur(r.hours)} driving, arrive ${fmtT(r.arrive, false)}${isFinite(r.score) ? ` · risk ${Math.round(r.score)}` : ""}</div><div><span class="lv l${r.nodata ? -1 : r.worst}">${r.nodata ? "No data" : LEVEL[r.worst]}</span> worst stretch</div>`;
    tip.hidden = false; tip.style.left = Math.min(e.offsetX + 12, $("#win").clientWidth - tip.offsetWidth) + "px"; tip.style.top = "0px"; };
  $("#win").onmouseleave = () => $("#wtip").hidden = true;
  const lg = S.layer === "grade"
    ? [`under ${m.veh.grade[0]}%`, `${m.veh.grade[0]}–${m.veh.grade[1]}%`, `${m.veh.grade[1]}–${m.veh.grade[2]}%`, `${m.veh.grade[2]}% and over`]
    : S.layer === "support" ? (route.svc ? [`stops within ${m.sup.lim[0]} mi`, "", `${m.veh.ev ? "fast-charger" : "gas"} gap over ${m.sup.lim[0]} mi or ER over 60 mi`, `${m.veh.ev ? "charger" : "gas"} gap over ${Math.round(m.sup.lim[1])} mi or ER over 100 mi`]
                                         : ["", "", "", "loading gas stations, chargers and hospitals…"])
    : S.layer === "wind" ? ["gusts under 25 mph", "25–35: fuel, annoyance", "35–45: affects driving", "45+ or trailer crosswind 35+"]
    : ["clear", "minor", "caution (chains for 4WD, wet near freezing)", "warning (chains with trailer, heavy snow)"];
  $("#legend").innerHTML = lg.map((t, i) => t ? `<span><i style="background:${LV_COL[i]}"></i>${t}</span>` : "").join("") +
    (S.layer === "support" && route.svc ? `<span>Map dots: <b>black</b> gas, <b style="color:#1f5fbf">blue</b> fast charger, <b style="color:#c0392b">red</b> hospital.</span>` : "") +
    `<span><i style="background:${NODATA}"></i>beyond forecast</span><span><i class="night"></i>dark</span><span>Clock times below the miles: when you reach each point.</span>`;
  $("#route-sum").textContent = `${route.miles.toFixed(0)} mi · ${route.roads.slice(0, 5).join(" → ")}`;
  $("#sources").textContent = `Forecast and warnings: National Weather Service, fetched ${fmtT(S.wx.fetchedAt)}. Reopen the page to refresh. ` +
    `Elevation: USGS 3DEP. Routing, map, gas stations, chargers and hospitals: © OpenStreetMap contributors via Valhalla and Overpass (small rural stations may be missing; call ahead). Travel times assume no stops.`;
  $("#gmaps").href = gmapsLink();
  if (!$("#driver").hidden) renderDriver();
}
function pick(t0){
  const k = S.cand.indexOf(t0); if (k >= 0) $("#slider").value = k;
  S.sim = S.runs.find(r => r.t0 === t0) || simulate(S.m, t0); renderAll();
}
$("#slider").addEventListener("input", e => pick(S.cand[+e.target.value]));
$("#layers").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return;
  for (const x of $("#layers").children) x.setAttribute("aria-pressed", x === b); S.layer = b.dataset.l; renderAll(); });
S.bars = store.get("bars", "hours");
for (const x of $("#barmode").children) x.setAttribute("aria-pressed", x.dataset.b === S.bars);
$("#barmode").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return;
  for (const x of $("#barmode").children) x.setAttribute("aria-pressed", x === b); S.bars = b.dataset.b; store.set("bars", S.bars); if (S.sim) renderAll(); });
$("#now").addEventListener("click", () => pick(S.cand[0]));
$("#reselect").addEventListener("click", async () => {
  if (!S.ctx) { $("#plan-form").scrollIntoView({behavior:"smooth"}); return; }
  $("#reselect").disabled = true; S.ctx.vk = vehKey();
  try { const o = await findClear(S.opts, S.ctx, S.sim.t0, m => status(m));
    status(o ? "" : "Every route already shown is free of red at this departure.");
    if (o) { S.fitted = false; selectOption(S.opts.indexOf(o)); }
  } catch (e) { status(e.message || String(e), true); }
  finally { $("#reselect").disabled = false; }
});
$("#best").addEventListener("click", () => {
  const mode = document.querySelector("input[name=mode]:checked").value, v = id => $(id).value ? Date.parse($(id).value) : undefined;
  const b = bestTime(S.m, {mode, earliest: v("#earliest") || S.now, latest: v("#latest"), arriveBy: v("#arriveby")});
  if (!b) { status("No departure in the forecast meets those limits.", true); return; }
  S.best = b; pick(b.t0);
});

/* ---------- Google Maps link: anchor points hold Google on this route ---------- */
function gmapsLink(){
  const {route} = S, P = route.P, n = P.length;
  const p = new URLSearchParams({api:"1", destination:`${route.to.lat.toFixed(5)},${route.to.lon.toFixed(5)}`, travelmode:"driving"});
  if (!route.from.here) p.set("origin", `${route.from.lat.toFixed(5)},${route.from.lon.toFixed(5)}`);
  p.set("waypoints", [.25, .5, .75].map(f => P[Math.floor(n*f)]).map(a => `${a[0].toFixed(5)},${a[1].toFixed(5)}`).join("|"));
  return "https://www.google.com/maps/dir/?" + p;
}

/* ---------- share: link + short briefing, by text, WhatsApp or email ---------- */
function shareURL(){
  const u = new URL(location.href.split("?")[0]);
  u.searchParams.set("from", $("#from").value || `${S.route.from.lat.toFixed(4)},${S.route.from.lon.toFixed(4)}`);
  u.searchParams.set("to", $("#to").value); if ($("#vias").value) u.searchParams.set("via", $("#vias").value);
  u.searchParams.set("veh", vehKey()); u.searchParams.set("dep", S.sim.t0);
  return u.toString();
}
$("#share").addEventListener("click", async () => {
  const sb = shortBriefing(S.m, S.sim), text = `Hodios trip plan: ${$("#from").value || "my location"} to ${$("#to").value}\n${LEVEL[sb.lv] || ""}\n` + sb.lines.join("\n");
  const url = shareURL();
  if (navigator.share) { try { await navigator.share({title:"Hodios trip plan", text, url}); return; } catch (e) { if (e.name === "AbortError") return; } }
  const body = encodeURIComponent(text + "\n" + url);
  const box = document.createElement("div"); box.className = "actions";
  box.innerHTML = `<a class="btn ghost" href="sms:?&body=${body}">Text</a><a class="btn ghost" href="https://wa.me/?text=${body}" target="_blank" rel="noopener">WhatsApp</a>` +
    `<a class="btn ghost" href="mailto:?subject=${encodeURIComponent("Hodios trip plan")}&body=${body}">Email</a>`;
  $("#share").parentElement.after(box);
  try { await navigator.clipboard.writeText(text + "\n" + url); status("Plan copied. Or pick Text, WhatsApp or Email."); } catch (e) {}
});

/* ---------- driver mode: where you are, what's in the next hour, big type ---------- */
let watch = null, here = null;
function renderDriver(){
  const {route, m, sim} = S;
  let k = 0;
  if (here) { let best = 1e18; m.bins.forEach((b, i) => { const dd = hav(here, b.P); if (dd < best) { best = dd; k = i; } }); }
  else if (Q.get("atmile")) k = Math.min(m.bins.length-1, +Q.get("atmile"));
  const t = Date.now() > sim.t0 && !Q.get("atmile") ? Date.now() : sim.bins[k].t;
  const live = simulate(m, t - (sim.bins[k].t - sim.t0));   // same plan, shifted to now
  // stretches over the next 2 hours; runs shorter than 3 miles fold into the next one so the list stays short
  const raw = [];
  for (let i = k; i < m.bins.length && live.bins[i].t - live.bins[k].t < 2*H3; i++) {
    const r = live.bins[i], b = m.bins[i], lv = Math.max(r.cl, b.gl >= 2 ? b.gl - 1 : 0);
    raw.push({lv, b, t:r.t, why:[...r.why, ...(b.gl >= 2 ? [`${Math.abs(b.grade).toFixed(0)}% ${b.grade < 0 ? "downgrade" : "climb"}`] : [])]});
  }
  const ahead = []; let cur = null;
  for (const x of raw) {
    if (!cur || (x.lv !== cur.lv && cur.to - cur.from >= 3)) { cur = {lv:x.lv, from:x.b.from, to:x.b.to, t:x.t, t1:x.t, why:[], b:x.b}; ahead.push(cur); }
    cur.lv = Math.max(cur.lv, x.lv); cur.to = x.b.to; cur.t1 = x.t; cur.why.push(...x.why);
  }
  const worst = Math.max(...ahead.map(a => a.lv));
  $("#d-clock").textContent = fmtT(t, false);
  $("#d-now").innerHTML = "";
  $("#d-now").append(worst >= 3 ? "Warning ahead" : worst === 2 ? "Caution ahead" : "Clear ahead",
    Object.assign(document.createElement("small"), {textContent:`Next 2 hours from mile ${m.bins[k].from.toFixed(0)} · arrive ${fmtT(live.arrive, false)}`}));
  $("#d-ahead").replaceChildren(...ahead.slice(0, 4).map(a => {
    const d = document.createElement("div"); d.className = "row";
    d.innerHTML = `<i style="background:${colOf(a.lv)}"></i><span></span><b></b>`;
    d.querySelector("span").textContent = `${LEVEL[a.lv]}: ` + (tidy(a.why).filter(w => !/^NWS/.test(w)).slice(0, 2).join(", ") || "nothing significant") + ` · ${a.b.wp.place || ""}`;
    d.querySelector("b").textContent = `${fmtT(a.t, false)}`;
    return d; }));
  if (route.svc) {
    const kind = m.veh.ev ? "ev" : "fuel", nx = nextSvc(route, kind, m.bins[k].from), sv = m.bins[k].sv;
    const after = nx ? m.sup.gaps.find(g => g.from >= nx.mile - .01) : null;
    const msg = !nx ? `No ${m.veh.ev ? "fast charger" : "gas"} listed before the end of the route`
      : `Next ${m.veh.ev ? "fast charger" : "gas"}: ${nx.name}${nx.town ? ", " + nx.town : ""} in ${Math.max(0, nx.mile - m.bins[k].from).toFixed(0)} mi` +
        (after && after.len > m.sup.lim[0] ? `. After it, none for ${after.len.toFixed(0)} mi.` : "");
    const d = document.createElement("div"); d.className = "row"; const lv = after ? lvOf(after.len, m.sup.lim) : 0;
    d.innerHTML = `<i style="background:${colOf(Math.max(lv, sv ? sv.lg : 0))}"></i><span></span><b></b>`; d.querySelector("span").textContent = msg;
    $("#d-ahead").prepend(d);
  }
  const cv = $("#d-prof"), sub = {...route};
  drawProfile(cv, route, m, live, "combined", "fill", [], m.bins[k].from);
}
$("#drive").addEventListener("click", () => {
  $("#driver").hidden = false; renderDriver(); renderAge();
  if (navigator.geolocation && !Q.get("atmile")) watch = navigator.geolocation.watchPosition(p => { here = [p.coords.latitude, p.coords.longitude]; renderDriver(); }, () => {}, {enableHighAccuracy:true});
});
/* refresh the forecast during a trip; the page suggests it every hour */
function renderAge(){
  if (!S.wx) return; const min = Math.round((Date.now() - S.wx.fetchedAt)/60e3), stale = min >= 60;
  $(".d-refresh").classList.toggle("stale", stale);
  $("#d-age").textContent = `Forecast from ${fmtT(S.wx.fetchedAt, false)}` + (stale ? ` (${min} min old). Please refresh.` : ". Refresh about every hour on the road.");
}
setInterval(() => { if (!$("#driver").hidden) renderAge(); }, 60e3);
$("#d-ref").addEventListener("click", async () => {
  const b = $("#d-ref"); b.disabled = true; b.textContent = "Refreshing…";
  try {
    GRID_CACHE.clear && GRID_CACHE.clear();
    const wx = await fetchWeather(S.route); S.wx = wx; if (S.opts && S.opts[S.sel]) { S.opts[S.sel].wx = wx; S.opts[S.sel].models = {}; }
    S.now = Date.now(); replan(S.sim ? S.sim.t0 : null); renderDriver();
  } catch (e) { $("#d-age").textContent = "Couldn't refresh (no signal?). Try again in a few minutes."; b.textContent = "Refresh forecast"; b.disabled = false; return; }
  b.textContent = "Refresh forecast"; b.disabled = false; renderAge();
});
$("#d-exit").addEventListener("click", () => { $("#driver").hidden = true; if (watch != null) navigator.geolocation.clearWatch(watch); });

/* ---------- planning ---------- */
async function geoOrHere(q){ return q.trim() ? geocode(q) : myLocation(); }
async function plan(){
  $("#go").disabled = true;
  try {
    const fx = Q.get("fixture");
    if (fx) {
      status("Loading saved test snapshot…");
      const j = await (await fetch(`fixtures/${fx}.json`)).json();
      await passesReady; S.route = j.route; S.wx = j.wx; S.now = j.wx.fetchedAt; S.opts = [{label:"Fastest", route:j.route, wx:j.wx, models:{}}]; S.sel = 0;
      $("#from").value = j.fromQ; $("#to").value = j.toQ;
    } else {
      status("Finding places…");
      const from = await geoOrHere($("#from").value), to = await geocode($("#to").value);
      const vias = []; for (const v of $("#vias").value.split(";").map(s => s.trim()).filter(Boolean).slice(0, 3)) vias.push(await geocode(v));
      S.now = Date.now();
      S.ctx = {from, to, vias, costing:VEH[vehKey()].costing, vk:vehKey()};
      const t0 = Q.get("dep") ? +Q.get("dep") : Math.ceil(S.now/H3)*H3, tA = performance.now();
      S.ctx.onAdd = opts => {          // show route 1 as soon as it's ready; later routes appear as cards when found
        S.opts = opts;
        if (opts.length === 1) { S.sel = 0; S.route = opts[0].route; S.wx = opts[0].wx; S.fitted = false; S.view = null; S.detail = null; S.cursor = null; $("#out").hidden = false; replan(t0); }
        else { renderOpts(); drawMap(); }
      };
      S.opts = null;
      const calc = m => { const n = S.opts ? S.opts.length : 0;
        if (!n) { status(m); return; }
        status(""); $("#calcbar").hidden = false;
        $("#calc-main").textContent = `Route ${n} is ready to use. Calculating alternate route ${n + 1}…`;
        $("#calc-sub").textContent = (n >= 2 ? "Looking for a route with no warnings. This can take a few minutes. " : "") + m; };
      try { S.opts = await buildOptions(S.ctx, t0, calc); } finally { $("#calcbar").hidden = true; }
      console.info("hodios-timing all-options", Math.round(performance.now() - tA), "ms", S.opts.map(o => o.label).join(" | "));
      store.set("last", {from:$("#from").value, to:$("#to").value, vias:$("#vias").value});
    }
    S.fitted = false; replan(Q.get("dep") ? +Q.get("dep") : null);
    status(""); $("#out").hidden = false;
  } catch (e) { console.error(e); status(e.message || String(e), true); }
  finally { $("#go").disabled = false; }
}
/* Gas stations, chargers and hospitals for the shown route: fetched once in the background, then the page redraws. */
function ensureSvc(o){
  if (!o || o.route.svc || o.route.svcP) return;
  o.route.svcP = fetchServices(o.route).then(svc => {
    o.route.svc = svc; o.models = {};
    if (S.route === o.route) replan(S.sim ? S.sim.t0 : null);
  }).catch(e => { console.warn("services", e); o.route.svcP = null; if (S.route === o.route && S.layer === "support") status("Couldn't load gas stations and chargers. Try again later.", true); });
}
function replan(dep){
  if (!S.route) return;
  ensureSvc(S.opts && S.opts[S.sel]);
  S.m = buildModel(S.route, S.wx, VEH[vehKey()]);
  S.cand = candidates(S.m, S.now);
  if (!S.cand.length) S.cand = [Math.ceil(S.now/H3)*H3];
  S.runs = S.cand.map(t => simulate(S.m, t));
  S.best = bestTime(S.m, {earliest:S.now});
  $("#slider").max = S.cand.length - 1;
  const want = dep && S.cand.includes(dep) ? dep : Q.get("pick") === "best" && S.best ? S.best.t0 : S.cand[0];
  $("#out").hidden = false; pick(want);
}
$("#plan-form").addEventListener("submit", e => { e.preventDefault(); plan(); });
$("#sample").addEventListener("click", () => { $("#from").value = "Colfax, CA"; $("#to").value = "Salt Lake City, UT"; $("#vias").value = ""; plan(); });

/* Dev hook: save the current route and forecast as a test fixture. */
window.hodiosSnapshot = () => JSON.stringify({fromQ:$("#from").value, toQ:$("#to").value, route:S.route, wx:S.wx});

(function boot(){
  if (Q.get("nosticky")) document.querySelector(".depart").style.position = "static";
  if (Q.get("veh")) { const v = Q.get("veh"); $("#vehicle").value = v === "tesla" ? "tesla" : "tacoma"; $("#trailer").checked = v === "tow"; }
  $("#trailer").closest("label").hidden = $("#vehicle").value === "tesla";
  if (Q.get("fixture")) return plan();
  if (Q.get("to")) { $("#from").value = Q.get("from") || ""; $("#to").value = Q.get("to"); $("#vias").value = Q.get("via") || ""; return plan(); }
  const last = store.get("last", null); if (last) { $("#from").value = last.from; $("#to").value = last.to; $("#vias").value = last.vias || ""; }
})();
