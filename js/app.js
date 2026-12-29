/* Hodios app: wires the form, map, profile, departure slider, best time, briefing, sharing and driver mode. */
"use strict";
const $ = s => document.querySelector(s);
const Q = new URLSearchParams(location.search);
const S = {route:null, wx:null, m:null, sim:null, runs:[], cand:[], layer:"combined", style:Q.get("style")||"fill", now:Date.now(), camsOn:store.get("cams", false)};
const status = (msg, err) => { const s = $("#status"); s.textContent = msg; s.classList.toggle("err", !!err); };

/* ---------- disclaimer, shown once per device ---------- */
(function gate(){
  if (store.get("ack", null) || Q.get("ack")) return;
  $("#gate").hidden = false;
  $("#gate-ok").addEventListener("change", e => $("#gate-go").disabled = !e.target.checked);
  $("#gate-go").addEventListener("click", () => { store.set("ack", new Date().toISOString()); $("#gate").hidden = true; });
})();

function vehKey(){ const v = $("#vehicle").value; return v === "tesla" ? "tesla" : $("#trailer").checked ? "tow" : v === "low" ? "low" : "tacoma"; }
/* The vehicle as the planner sees it: grades only count when towing or when "Check grades" is ticked. */
function vehNow(){ return {...VEH[vehKey()], noGrade: !$("#grades").checked}; }
function saveVeh(){ store.set("veh", {v:$("#vehicle").value, t:$("#trailer").checked, g:$("#grades").checked}); }
function syncVehUI(){
  $("#trailer").closest("label").hidden = $("#vehicle").value === "tesla";
  for (const e of document.querySelectorAll(".oasis-on")) e.hidden = $("#vehicle").value !== "tesla";
  if ($("#vehicle").value === "tesla") $("#trailer").checked = false;
  const g = $("#layers [data-l=grade]"); if (g) g.hidden = !$("#grades").checked;
  if (!$("#grades").checked && S.layer === "grade") { S.layer = "combined"; for (const x of $("#layers").children) x.setAttribute("aria-pressed", x.dataset.l === "combined"); }
}
$("#vehicle").addEventListener("change", () => { syncVehUI(); saveVeh(); replan(); });
$("#trailer").addEventListener("change", () => { $("#grades").checked = $("#trailer").checked; syncVehUI(); saveVeh(); replan(); });
$("#grades").addEventListener("change", () => { syncVehUI(); saveVeh(); replan(); });

/* ---------- map ---------- */
let map, mapLines = [], mapMarks = [];
function drawMap(){
  if (!window.L) return;
  if (!map) { map = L.map("map", {zoomControl:true, attributionControl:true});
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {maxZoom:17, attribution:"© OpenStreetMap contributors"}).addTo(map);
    // cell coverage toggle: red = no signal, amber = outdoors only (FCC data; see cellNote for which carrier)
    const CellBtn = L.Control.extend({options:{position:"topright"}, onAdd(){
      const w = L.DomUtil.create("div", "cell-ctl"), b = L.DomUtil.create("button", "cell-btn", w), sel = L.DomUtil.create("select", "cell-sel", w);
      b.type = "button"; b.textContent = "Cell coverage"; b.setAttribute("aria-pressed", "false");
      b.title = "Show where there is no cell signal (red) or signal outdoors only (amber).";
      sel.setAttribute("aria-label", "Whose cell coverage"); sel.innerHTML = `<option value="vz">Verizon</option><option value="any">Any carrier</option>`; sel.value = CELL_SET;
      L.DomEvent.disableClickPropagation(w);
      const note = () => { const n = $("#cellnote"); if (!n) return; n.hidden = b.getAttribute("aria-pressed") !== "true";
        cellIndex().then(() => n.textContent = "Cell coverage: red = no signal, amber = signal outdoors only. " + cellNote()).catch(() => {}); };
      b.onclick = () => { const on = b.getAttribute("aria-pressed") !== "true"; b.setAttribute("aria-pressed", String(on)); cellLayer(map, on); note(); };
      sel.onchange = () => { if (!cellUse(sel.value, map)) return; note();
        (S.opts || []).forEach(o => { o.route.cov = null; o.route.covP = null; o.models = {}; }); if (S.route) replan(S.sim ? S.sim.t0 : null); };
      // travel cameras: pins on the route; a click shows the latest picture and, for Caltrans, live video
      const cb = L.DomUtil.create("button", "cell-btn", w); cb.type = "button"; cb.textContent = "Cameras"; cb.setAttribute("aria-pressed", String(!!S.camsOn));
      cb.title = "Show traffic cameras along the route";
      cb.onclick = () => { S.camsOn = !S.camsOn; cb.setAttribute("aria-pressed", String(S.camsOn)); store.set("cams", S.camsOn); if (S.camsOn) ensureCams(); if (S.m) drawMap(); };
      return w; }});
    new CellBtn().addTo(map);
    map.on("popupopen", e => { const btn = e.popup.getElement().querySelector("[data-cam]");
      if (btn) btn.onclick = () => { const c = S.route.cams[+btn.dataset.cam]; if (c) camPlay(c); }; }); }
  mapLines.forEach(l => l.remove()); mapMarks.forEach(l => l.remove()); mapLines = []; mapMarks = [];
  const {route, m, sim} = S;
  (S.opts || []).forEach((o, k) => { if (k === S.sel) return;
    const l = L.polyline(o.route.P.filter((_, i) => i % 6 === 0), {color:"#6b7570", weight:5, opacity:.55, dashArray:"6 6"}).addTo(map);
    l.bindTooltip(`Route ${k+1}: ${o.label}`); l.on("click", () => selectOption(k)); mapLines.push(l); });
  m.bins.forEach((b, i) => {
    const pts = route.P.slice(b.a, b.b+1).filter((_, k) => k % 3 === 0).concat([route.P[b.b]]);
    const ln = L.polyline(pts, {color:colOf(levelOf(S.layer, b, sim.bins[i])), weight:6, opacity:.9}).addTo(map);
    ln.on("click", e => L.popup({maxWidth:300}).setLatLng(e.latlng).setContent(whyHTML(i)).openOn(map));
    mapLines.push(ln);
  });
  for (const h of route.passes) mapMarks.push(L.circleMarker(route.P[h.at], {radius:5, color:"#1d2420", weight:2, fillColor:"#fff", fillOpacity:1})
    .bindTooltip(`${h.p.name} · towing: ${h.p.tow}`).addTo(map));
  if (S.layer === "support" && route.svc) for (const p of route.svc.pois) {
    if (p.kind === "food" || p.off > (p.kind === "er" ? 20 : 2.2)) continue;
    const col = p.kind === "fuel" ? "#1d2420" : p.kind === "ev" ? "#1f5fbf" : "#c0392b";
    mapMarks.push(L.circleMarker([p.lat, p.lon], {radius:p.kind === "er" ? 6 : 4, color:"#fff", weight:1.5, fillColor:col, fillOpacity:1})
      .bindTooltip(`${SVC_KIND[p.kind]}: ${p.name}${p.town ? ", " + p.town : ""} · mile ${p.mile.toFixed(0)}${p.off > .3 ? `, ${p.off.toFixed(1)} mi off route` : ""}${p.hours ? " · " + p.hours : ""}`).addTo(map));
  }
  if (S.camsOn && route.cams) route.cams.forEach((c, k) => mapMarks.push(L.marker([c.lat, c.lon], {icon:L.divIcon({className:"cam-pin", html:"", iconSize:[18, 18]}), title:c.name, keyboard:true})
    .bindPopup(() => camHTML(c, k), {maxWidth:340, minWidth:260}).addTo(map)));
  const advSeen = new Set();
  for (const b of m.bins) for (const a of b.adv || []) { const id = a.type + (a.id || a.place); if (advSeen.has(id)) continue; advSeen.add(id);
    const full = a.type === "closure" && a.kind === "Full", col = a.type === "chains" ? "#1f5fbf" : full ? "#c0392b" : "#e07b1a";
    const txt = a.type === "chains" ? `Chain control ${a.status} at ${a.place}: ${a.text}` :
      a.text ? `${a.src}: ${a.text}` : `${a.kind} closure near ${a.place} (${a.work}), ${fmtT(a.start)} to ${isFinite(a.end) ? fmtT(a.end) : "until further notice"}`;
    mapMarks.push((a.type === "chains" ? L.marker(a.p, {icon:L.divIcon({className:"", html:'<span class="chain-pin" aria-hidden="true">❄</span>', iconSize:[20, 20], iconAnchor:[10, 10]}), keyboard:false})
      : L.circleMarker(a.a, {radius:7, color:"#fff", weight:2, fillColor:col, fillOpacity:1})).bindTooltip("Caltrans: " + txt).addTo(map)); }
  if (typeof hazardLayers === "function") for (const l of hazardLayers(route)) mapMarks.push(l.addTo(map));
  mapMarks.push(L.circleMarker(route.P[0], {radius:7, color:"#1f6f5c", fillOpacity:1}).addTo(map));
  mapMarks.push(L.circleMarker(route.P[route.P.length-1], {radius:7, color:"#1d2420", fillOpacity:1}).addTo(map));
  if (!S.fitted) { map.invalidateSize(); map.fitBounds(L.latLngBounds((S.opts || [{route}]).flatMap(o => o.route.P.filter((_, i) => i % 40 === 0))), {padding:[16,16]}); S.fitted = true; }
}

/* One line of the verdict box: the level, the reasons that set it highlighted, then where and when in quiet text. */
function verdictLine(it){
  const li = document.createElement("li");
  if (it.lv == null) { li.textContent = it.text; return li; }
  li.className = "vi l" + it.lv;
  const lab = Object.assign(document.createElement("span"), {className:"vl", textContent:LEVEL[it.lv]});
  li.append(lab, " ");
  const why = document.createElement("span"); why.className = "vwhy";
  // the reasons that set this level first (same rules as the information cards), two at most; each box takes its own level's color
  const rank = {w3:3, w2:2, wc:2}, cls = w => typeof whyClass === "function" ? whyClass(w, S.m && S.m.veh, it.lv) : "";
  const top = it.why.map((w, j) => ({w, j, c:cls(w)})).sort((a, b) => (rank[b.c] || 0) - (rank[a.c] || 0) || a.j - b.j).slice(0, 2);
  if (top.length && !rank[top[0].c]) top[0].c = it.lv >= 3 ? "w3" : "w2";   // never leave the pill unexplained: box the first reason in the line's color
  top.forEach(({w, c}, j) => { const m = w.match(/^(.*?)\s*(\([^)]*\))?$/), mk = Object.assign(document.createElement("mark"), {textContent:m[1], className:c ? "m" + (rank[c] || 0) : ""});
    if (j) why.append(Object.assign(document.createElement("span"), {className:"sep", textContent:" · "})); why.append(mk); if (m[2]) why.append(Object.assign(document.createElement("small"), {textContent:" " + m[2]})); });
  li.append(why, " ", Object.assign(document.createElement("span"), {className:"vw", textContent:`${it.where} · ${it.span}`}));
  return li;
}
/* Under the verdict title: how the other route options look at this departure; tap one to switch. */
function renderOtherRoutes(){
  const el = $("#v-routes"), sum = S.optSum || [], word = lv => lv < 0 ? "no forecast yet" : lv >= 3 ? "also has warnings" : lv === 2 ? "OK with cautions" : lv === 1 ? "minor notes only" : "no cautions";
  const others = sum.map((o, k) => ({...o, k})).filter(o => o && o.k !== (S.sel || 0));
  el.hidden = !others.length;
  el.replaceChildren(...others.flatMap((o, j) => { const b = Object.assign(document.createElement("button"), {type:"button", className:"vr l" + o.lv});
    b.innerHTML = "<b></b> <span></span>"; b.querySelector("b").textContent = `Route ${o.k + 1}`;
    b.querySelector("span").textContent = word(o.lv) + (o.lv >= 2 && o.why[0] ? ` (${o.why[0].replace(/\s*\([^)]*\)/g, "")})` : "");
    b.onclick = () => selectOption(o.k); return j ? [" · ", b] : [b]; }));
}
/* ---------- render everything for the selected departure ---------- */
function renderOpts(){
  const vk = vehKey(); S.optSum = [];
  $("#opts").replaceChildren(...(S.opts || []).map((o, k) => {
    const m = optionModel(o, vk, vehNow()), sim = simulate(m, S.sim.t0), rm = redMiles(m, sim), lv = sim.nodata ? -1 : Math.max(sim.worst, rm > 0 ? 3 : 0);
    const b = document.createElement("button"); b.type = "button"; b.className = "opt-card l" + lv; b.setAttribute("aria-pressed", k === S.sel);
    b.innerHTML = "<b></b><span class=a></span><span class=c></span>";
    b.querySelector("b").textContent = `Route ${k+1} · ${o.label}`;
    b.querySelector(".a").textContent = `${o.route.miles.toFixed(0)} mi · ${fmtDur(sim.hours)}${typeof fuelTxt === "function" ? fuelTxt(o.route) : ""} · ${o.route.roads.slice(0, 4).join(", ")}`;
    const top = routeSummit(o.route), cap = lowFt();
    if (!isNaN(top.ft)) b.querySelector(".a").textContent += ` · top ${fmtFt(top.ft)} ft${top.name ? " (" + top.name + ")" : ""}${cap && top.ft > cap ? `, above your ${fmtFt(cap)} ft limit` : ""}`;
    S.optSum[k] = {lv, why:lv >= 2 ? routeWhy(m, sim) : []};
    b.querySelector(".c").textContent = (rm > 0.5 ? `${LEVEL[3]}: ${rm.toFixed(0)} mi of red at this departure` : `${LEVEL[Math.max(0, lv)]} at this departure`) +
      (lv >= 2 ? ". Why: " + routeWhy(m, sim).join("; ") : "") + (o.route.svc ? "" : " (gas and help still loading)");
    b.onclick = () => selectOption(k); return b; }));
  renderOtherRoutes();
}
/* The main reasons a route is yellow or red at this departure: the worst stretches, one reason each, with the place. */
function routeWhy(m, sim){
  const seen = new Set(), out = [];
  const idx = sim.bins.map((r, i) => i).filter(i => sim.bins[i].cl >= 2 || m.bins[i].gl >= 3).sort((a, b) => Math.max(sim.bins[b].cl, m.bins[b].gl) - Math.max(sim.bins[a].cl, m.bins[a].gl));
  for (const i of idx) { const r = sim.bins[i], b = m.bins[i];
    const w = (tidy(r.why || []).find(x => !/stricter limits|^Light /.test(x)) || (b.gl >= 3 ? `${Math.abs(b.grade).toFixed(0)}% grade` : "")).replace(/^Support: /, "");
    const key = w.replace(/\d+/g, "#"); if (!w || seen.has(key)) continue; seen.add(key);
    out.push(w + (b.wp.place ? ` near ${b.wp.place}` : "")); if (out.length >= 2) break; }
  return out;
}
/* Popup for one mile of the shown route: its level and every reason, weather and support. */
function whyHTML(i){
  const b = S.m.bins[i], r = S.sim.bins[i], lv = r.nodata ? -1 : Math.max(r.cl, b.gl), why = tidy(r.why || []).map(w => w.replace(/^Support: /, ""));
  if (b.gl >= 2 || (b.gl && S.m.veh.noGrade)) why.push(`${Math.abs(b.grade).toFixed(1)}% grade`);
  if (b.sv && !why.some(w => /gas|charger|hospital/.test(w))) why.push(supportTxt(b, b.mile).replace(/<[^>]+>/g, ""));
  if (b.cv != null && !why.some(w => /cell signal/.test(w))) why.push(cellTxt(b));
  return `<b>Mile ${b.mile.toFixed(0)}${b.wp.place ? " near " + b.wp.place : ""}</b> · reached ${fmtT(r.t, false)}<br>` +
    `<span class="lv l${lv}">${lv < 0 ? "No data" : LEVEL[lv]}</span><ul style="margin:6px 0 0;padding-left:16px">${why.map(w => `<li>${typeof whySpan === "function" ? whySpan(w, S.m.veh, lv) : w}</li>`).join("") || "<li>Nothing of note</li>"}</ul>`;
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
  const gaps = m.gaps || [];
  const many = (S.opts || []).length > 1, rn = `Route ${(S.sel || 0) + 1}`;
  $("#v-title").textContent = (sb.lv >= 0 ? "Recommended: " : "") + (sb.lv < 0 ? (gaps.length ? "Forecast data missing" : "Beyond the forecast") : sb.lv >= 3 ? (sb.fixed ? "Long gaps on this route" : "Don't go at this time") : sb.lv === 2 ? "Go with caution" : gaps.length ? "Looks OK, but some data is missing" : "Good to go") + (many ? ` on ${rn}` : "");
  $("#v-pill").className = "lv l" + sb.lv; $("#v-pill").textContent = sb.lv < 0 ? "No data" : LEVEL[sb.lv];
  $("#v-lines").replaceChildren(...sb.items.map(verdictLine),
    ...gaps.map(t => Object.assign(document.createElement("li"), {className:"gap", textContent:"Not checked: " + t})));
  if (typeof renderRoadBar === "function") renderRoadBar($("#v-road"), $("#v-sites"), false);
  $("#v-sugg").replaceChildren(...suggestions(m, sim, S.best).map(t => Object.assign(document.createElement("li"), {textContent:t})));
  // a long day (over 10 h of driving with no stops): offer to plan it as two days, each with its own weather
  if (sim.hours > 10 && !S.trip && S.lastPts && !Q.get("fixture")) {
    const half = sim.bins.find(r => r.t - sim.t0 >= (sim.arrive - sim.t0)/2), hb = half ? m.bins[sim.bins.indexOf(half)] : null;
    const li = document.createElement("li"); li.textContent = `About ${fmtDur(sim.hours)} of driving with no stops, more with breaks${hb && hb.wp.place ? `; halfway is near ${hb.wp.place}` : ""}. `;
    const btn = Object.assign(document.createElement("button"), {type:"button", className:"btn ghost", textContent:"Plan as 2 days"});
    btn.onclick = async () => { if ($("#go").disabled) return; const {from, to, vias} = S.lastPts;
      try { status("Splitting the trip into days…"); S.trip = {...(await tripSections(from, to, vias, 2)), k:0}; planSection(0); }
      catch (e) { S.trip = null; status(planError(e), true); } };
    li.append(btn); $("#v-sugg").append(li);
  }
  $("#dep-t").textContent = fmtT(sim.t0); $("#arr-t").textContent = fmtT(sim.arrive);
  $("#brief").replaceChildren(...fullBriefing(m, sim).map(b => {
    const d = document.createElement("div"); d.className = "blk l" + b.lv;
    d.innerHTML = `<span class="t"></span><span class="w"></span><span class="x"></span>`;
    d.querySelector(".t").textContent = b.when; d.querySelector(".w").textContent = `${b.where} · ${b.miles}`; d.querySelector(".x").textContent = b.text;
    return d; }));
  const bm = S.bars || "hours";
  $("#barnote").innerHTML = "One bar per departure hour for the next 7 days. " + (bm === "risk"
    ? "<b>Bar height = risk score</b>, split by cause: driving time, grade, weather and wind, and gas, chargers and help. Miles in Caution and Warning weigh most. Shorter is safer. "
    : "<b>Bar height = driving time</b> (no stops; snow and wind slow you down, so stormy hours run longer). ") +
    "<b>Color = the worst stretch</b> on that trip. Tap a bar to pick that departure.";
  const win = drawStrip($("#win"), S.runs, sim.t0, bm);
  $("#win").onclick = e => pick(win.runAt(e.offsetX).t0);
  $("#win").onmousemove = e => { const r = win.runAt(e.offsetX), tip = $("#wtip");
    tip.innerHTML = `<div><b>Leave ${fmtT(r.t0)}</b></div><div>${fmtDur(r.hours)} driving, arrive ${fmtT(r.arrive, false)}${isFinite(r.score) ? ` · risk ${Math.round(r.score)}` : ""}</div>${bm === "risk" && r.parts && isFinite(r.score) ? `<div>${RISK_PARTS.map(([k, , n]) => `${n} ${Math.round(r.parts[k])}`).join(", ")}</div>` : ""}<div><span class="lv l${r.nodata ? -1 : r.worst}">${r.nodata ? "No data" : LEVEL[r.worst]}</span> worst stretch</div>`;
    tip.hidden = false; tip.style.left = Math.min(e.offsetX + 12, $("#win").clientWidth - tip.offsetWidth) + "px"; tip.style.top = "0px"; };
  $("#win").onmouseleave = () => $("#wtip").hidden = true;
  const L = m.sup ? m.sup.lim : [], gl3 = L.length === 3, wc = m.veh.trailer;
  const lg = S.layer === "grade"
    ? (m.veh.noGrade ? ["10% or less", "", "steeper than 10%", ""]
       : [`under ${m.veh.grade[0]}%`, `${m.veh.grade[0]}–${m.veh.grade[1]}%`, `${m.veh.grade[1]}%${(m.veh.gradeMax ?? 3) >= 3 ? `–${m.veh.grade[2]}%` : " and over"}`, (m.veh.gradeMax ?? 3) >= 3 ? `over ${m.veh.grade[2]}%, or steep and twisty` : ""])
    : S.layer === "support" ? (route.svc ? [`stops within ${L[0]} mi`, gl3 ? `gas gap over ${L[0]} mi` : "",
        (m.veh.ev ? `fast-charger gap over ${L[0]} mi or ER over 60 mi` : `gas gap over ${L[1]} mi, 2 or fewer stations in 50 mi, or ER over 60 mi`),
        (m.veh.ev ? `charger gap over ${Math.round(L[1])} mi or ER over 100 mi` : `gas gap over ${Math.round(L[2])} mi, 1 or no station in 80 mi, or ER over 100 mi`)]
                                         : ["", "", "", "loading gas stations, chargers and hospitals…"])
    : S.layer === "wind" ? (wc ? ["gusts under 25 mph", "25–35 mph", "35 mph and up, or crosswind 40+", "60 mph and up, or crosswind over 50"]
                               : ["calm or light gusts", `${m.veh.ev ? 25 : 35} mph and up, wind advisories`, "60 mph and up, or crosswind over 50", ""])
    : ["clear", "minor", "caution (chain control likely, heavy rain, winter storm warning)", "warning (chains required, road closed, heavy snow)"];
  $("#legend").innerHTML = lg.map((t, i) => t ? `<span><i style="background:${LV_COL[i]}"></i>${t}</span>` : "").join("") +
    (S.layer === "support" && m.cell ? `<span>Cell signal: minor at 30 mi or more without signal (${m.cell.carrier}).</span>` : "") +
    (S.layer === "support" && route.svc ? `<span>Map dots: <b>black</b> gas, <b style="color:#1f5fbf">blue</b> fast charger, <b style="color:#c0392b">red</b> hospital.</span>` : "") +
    `<span><i style="background:${NODATA}"></i>beyond forecast</span><span><i class="night"></i>dark</span><span>Clock times below the miles: when you reach each point.</span>`;
  const pl = x => x && (x.full || x.name) ? (x.full || x.name).split(",").slice(0, 3).join(",") : "";
  $("#route-sum").textContent = `${pl(route.from) && pl(route.to) ? `${pl(route.from)} to ${pl(route.to)} · ` : ""}${route.miles.toFixed(0)} mi · ${route.roads.slice(0, 5).join(" → ")}`;
  $("#sources").textContent = `Forecast and warnings: National Weather Service, fetched ${fmtT(S.wx.fetchedAt)}. Reopen the page to refresh. ` +
    `Road closures and chain controls: Caltrans (California only for now). Washington passes: WSDOT. Wildfire perimeters: NIFC. Smoke: Open-Meteo air-quality forecast (CAMS). Elevation: USGS 3DEP. Routing, map, gas stations, chargers and hospitals: © OpenStreetMap contributors via Valhalla and Overpass (small rural stations may be missing; call ahead). Travel times assume no stops.`;
  if (typeof renderNav === "function") renderNav();
  if (typeof renderOasis === "function") renderOasis();
  if (typeof renderFamily === "function" && !$("#fampanel").hidden) renderFamily();
  if (!$("#driver").hidden) renderDriver();
}
function pick(t0){
  const k = S.cand.indexOf(t0); if (k >= 0) $("#slider").value = k;
  S.sim = S.runs.find(r => r.t0 === t0) || simulate(S.m, t0);
  if (S.trip && S.route && S.trip.sections[S.trip.k]) { const sec = S.trip.sections[S.trip.k]; sec.dep = S.sim.t0; sec.arrive = S.sim.arrive;
    // a later day that hasn't been planned yet moves with this one
    for (let j = S.trip.k + 1; j < S.trip.sections.length; j++) if (!S.trip.sections[j].planned) S.trip.sections[j].dep = null;
    sec.planned = true; renderDays(); }
  renderAll();
}
$("#slider").addEventListener("input", e => pick(S.cand[+e.target.value]));
$("#layers").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return;
  for (const x of $("#layers").children) x.setAttribute("aria-pressed", x === b); S.layer = b.dataset.l; renderAll(); });
S.bars = store.get("bars", "hours");
for (const x of $("#barmode").children) x.setAttribute("aria-pressed", x.dataset.b === S.bars);
$("#barmode").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return;
  for (const x of $("#barmode").children) x.setAttribute("aria-pressed", x === b); S.bars = b.dataset.b; store.set("bars", S.bars); if (S.sim) renderAll(); });
$("#now").addEventListener("click", () => pick(S.cand[0]));
/* Avoid high passes: off, or the height (ft) the route's highest point should stay below. Kept on this device. */
function lowFt(){ return $("#lowpass").checked ? +$("#lowpass-ft").value : 0; }
{ const lp = store.get("lowpass", null); if (lp) { $("#lowpass").checked = !!lp.on; if (lp.ft) $("#lowpass-ft").value = lp.ft; } }
if (Q.get("lowpass")) { $("#lowpass").checked = Q.get("lowpass") !== "0"; if (+Q.get("lowpass") >= 1000) $("#lowpass-ft").value = Q.get("lowpass"); }
$("#lowpass-ft").closest("label").hidden = !$("#lowpass").checked;
$("#lowpass").addEventListener("change", () => { $("#lowpass-note").hidden = !$("#lowpass").checked; });
$("#lowpass-ok").onclick = () => { $("#lowpass-note").hidden = true; };
for (const id of ["#lowpass", "#lowpass-ft"]) $(id).addEventListener("change", () => {
  $("#lowpass-ft").closest("label").hidden = !$("#lowpass").checked;
  store.set("lowpass", {on:$("#lowpass").checked, ft:+$("#lowpass-ft").value}); if (S.opts) renderOpts(); });
/* Ignore boxes for the route search; the route's colors still show everything. */
const IGN = new Set(store.get("ignore", []));
$("#ignore").insertAdjacentHTML("beforeend", IGNORE_KINDS.map(([k, t]) => `<label class="check"><input type="checkbox" value="${k}" ${IGN.has(k) ? "checked" : ""}> ${t}</label>`).join(""));
$("#ignore").addEventListener("change", e => { e.target.checked ? IGN.add(e.target.value) : IGN.delete(e.target.value); store.set("ignore", [...IGN]);
  if (e.target.value === "er" && S.sim) { for (const o of S.opts || []) o.models = {}; replan(S.sim.t0); } });   // hospital notices are worked out per mile, so redraw
$("#reselect").addEventListener("click", async () => {
  if (!S.ctx) { $("#plan-form").scrollIntoView({behavior:"smooth"}); return; }
  $("#reselect").disabled = true; S.ctx.cancel = false; S.ctx.vk = vehKey(); S.ctx.veh = vehNow(); S.ctx.ign = new Set(IGN);
  const ignTxt = IGN.size ? ` (ignoring ${IGNORE_KINDS.filter(([k]) => IGN.has(k)).map(([, t]) => t.toLowerCase()).join(", ")})` : "";
  try { const o = await findClear(S.opts, S.ctx, S.sim.t0, m => status(m));
    const k = o ? S.opts.indexOf(o) : -1;
    status(!o ? `No route without warnings found at this departure${ignTxt}. Try another departure time, or tick more warnings to ignore.` : k === S.sel ? `This route already has no warnings at this departure${ignTxt}.` : `Route ${k+1} has no warnings at this departure${ignTxt}; showing it now.`);
    if (o && k !== S.sel) { S.fitted = false; selectOption(k); }
  } catch (e) { status(e.message || String(e), true); }
  finally { $("#reselect").disabled = false; }
});
$("#best").addEventListener("click", () => {
  const mode = document.querySelector("input[name=mode]:checked").value, v = id => $(id).value ? Date.parse($(id).value) : undefined;
  const b = bestTime(S.m, {mode, earliest: v("#earliest") || S.now, latest: v("#latest"), arriveBy: v("#arriveby")});
  if (!b) { status("No departure in the forecast meets those limits.", true); return; }
  S.best = b; pick(b.t0);
});

/* Google Maps, Apple Maps and GPX links: js/trip.js */

/* ---------- share: link + short briefing, by text, WhatsApp or email ---------- */
function shareURL(){
  const u = new URL(location.href.split("?")[0]);
  u.searchParams.set("from", $("#from").value || `${S.route.from.lat.toFixed(4)},${S.route.from.lon.toFixed(4)}`);
  u.searchParams.set("to", $("#to").value);
  // route 2 or 3: pin it with points along its roads, so the person opening the link gets the same road, not route 1
  let via = $("#vias").value;
  if (!via && S.sel > 0 && S.route) { const P = S.route.P; via = [.25, .5, .75].map(f => P[Math.floor(f*(P.length-1))]).map(p => `${p[0].toFixed(4)},${p[1].toFixed(4)}`).join("; "); }
  if (via) u.searchParams.set("via", via);
  u.searchParams.set("veh", vehKey()); u.searchParams.set("grades", $("#grades").checked ? 1 : 0); u.searchParams.set("dep", S.sim.t0);
  if (lowFt()) u.searchParams.set("lowpass", lowFt());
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
let watch = null, here = null, gpsErr = null;
const OFF_ROUTE_MI = 2;   // farther than this from the route: say so instead of pretending to be on it
function renderDriver(){
  const {route, m, sim} = S;
  let k = 0, off = 0;
  if (here) { let best = 1e18; m.bins.forEach((b, i) => { const dd = hav(here, b.P); if (dd < best) { best = dd; k = i; } }); off = best/M_PER_MI; }
  else if (Q.get("atmile")) k = Math.min(m.bins.length-1, +Q.get("atmile"));
  const t = Date.now() > sim.t0 && !Q.get("atmile") ? Date.now() : sim.bins[k].t;
  const live = simulate(m, t - (sim.bins[k].t - sim.t0));   // same plan, shifted to now
  S.dk = k; S.live = live;
  // stretches over the next 2 hours; runs shorter than 3 miles fold into the next one so the list stays short
  const raw = [];
  for (let i = k; i < m.bins.length && live.bins[i].t - live.bins[k].t < 2*H3; i++) {
    const r = live.bins[i], b = m.bins[i], lv = Math.max(r.cl, b.gl >= 2 ? b.gl : 0);   // same grade level as the plan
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
  // where we think you are: GPS on the route, GPS off the route, or no GPS (then the plan from the start, said plainly)
  const atm = Q.get("atmile"), lost = !here && !atm, away = here && off > OFF_ROUTE_MI;
  const head = worst >= 3 ? "Warning ahead" : worst === 2 ? "Caution ahead" : "Clear ahead";
  const where = lost ? `Location ${gpsErr ? "off" : "not found yet"}: showing the plan from the start (mile 0). ${gpsErr ? "Turn on location for this site to see the road ahead of you." : ""}`
    : away ? `You're about ${off.toFixed(0)} mi from this route. Showing the nearest point, mile ${m.bins[k].from.toFixed(0)}; plan again from here if you changed roads.`
    : `Next 2 hours from mile ${m.bins[k].from.toFixed(0)} · arrive ${fmtT(live.arrive, false)}`;
  $("#d-now").append(lost ? (worst >= 2 ? head + " (from the start)" : "Location unknown") : away ? "Off this route" : head,
    Object.assign(document.createElement("small"), {textContent:where}));
  $("#d-ahead").replaceChildren(...ahead.slice(0, 4).map(a => {
    const d = document.createElement("div"); d.className = "row";
    d.innerHTML = `<i style="background:${colOf(a.lv)}"></i><span></span><b></b>`;
    const top = tidy(a.why).filter(w => !/^NWS/.test(w)).sort((x, y) => /closed|held|turned around|never with/i.test(y) - /closed|held|turned around|never with/i.test(x)).slice(0, 2);
    d.querySelector("span").innerHTML = `${LEVEL[a.lv]}: ` + (top.map(w => typeof whySpan === "function" ? whySpan(w, m.veh, a.lv) : w).join(", ") || "nothing significant") + ` · ${a.b.wp.place || ""}`;
    d.querySelector("b").textContent = `${fmtT(a.t, false)}`;
    return d; }));
  if (route.svc) {
    const kind = m.veh.ev ? "ev" : "fuel", nx = nextSvc(route, kind, m.bins[k].from), sv = m.bins[k].sv;
    const after = nx ? m.sup.gaps.find(g => g.from >= nx.mile - .01) : null;
    const msg = !nx ? `No ${m.veh.ev ? "fast charger" : "gas"} listed before the end of the route`
      : `Next ${m.veh.ev ? "fast charger" : "gas"}: ${nx.name}${nx.town ? ", " + nx.town : ""} in ${Math.max(0, nx.mile - m.bins[k].from).toFixed(0)} mi` +
        (after && after.len > m.sup.lim[0] ? `. After it, none for ${after.len.toFixed(0)} mi.` : "");
    const d = document.createElement("div"); d.className = "row"; const lv = after ? lvOf(after.len, m.sup.lim) : 0;
    d.innerHTML = `<i style="background:${colOf(Math.max(lv, sv ? sv.lg : 0))}"></i><span></span><b></b>`; d.querySelector("span").textContent = (m.veh.ev ? "🔌 " : "⛽ ") + msg;
    if (nx && nx.lat != null && typeof goToButton === "function") d.querySelector("b").replaceWith(goToButton(nx));
    $("#d-ahead").prepend(d);
  }
  if (typeof renderStops === "function") renderStops(route, m.bins[k].from);
  if (typeof renderLoo === "function") renderLoo(route, m, live, m.bins[k].from);
  if (typeof renderOasisDriver === "function") renderOasisDriver(k, live, here);
  const cv = $("#d-prof"), sub = {...route};
  drawProfile(cv, route, m, live, "combined", "fill", [], m.bins[k].from);
  if (typeof renderRoadBar === "function") renderRoadBar($("#d-road"), $("#d-sites"), true);
}
/* Keep the screen on in driver mode (Screen Wake Lock: Chrome and Android, Safari on iOS 16.4+). On by default; the
   choice is kept on the device. The browser drops the lock when the page is hidden, so it is taken again on return. */
let wakeLock = null;
async function setWake(){
  const want = !$("#driver").hidden && $("#d-wake").checked, note = $("#d-wake-note");
  if (!("wakeLock" in navigator)) { note.textContent = want ? "(not supported here: turn off Auto-Lock in phone settings)" : ""; return; }
  try {
    if (want && (!wakeLock || wakeLock.released)) { wakeLock = await navigator.wakeLock.request("screen"); }
    if (!want && wakeLock) { await wakeLock.release(); wakeLock = null; }
    note.textContent = "";
  } catch (e) { note.textContent = "(the phone refused; try again, or turn off Auto-Lock in settings)"; }
}
$("#d-wake").checked = store.get("wake", true);
$("#d-wake").addEventListener("change", () => { store.set("wake", $("#d-wake").checked); setWake(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") setWake(); });
$("#drive2").addEventListener("click", () => $("#drive").click());   // second Driver mode button on the departure bar
$("#drive").addEventListener("click", () => {
  $("#driver").hidden = false; renderDriver(); renderAge(); setWake();
  if (navigator.geolocation && !Q.get("atmile")) watch = navigator.geolocation.watchPosition(p => { here = [p.coords.latitude, p.coords.longitude]; gpsErr = null; renderDriver(); },
    e => { gpsErr = e.message || "location error"; if (e.code === 1) here = null; renderDriver(); }, {enableHighAccuracy:true, maximumAge:30e3});
  else if (!navigator.geolocation) { gpsErr = "no location on this device"; renderDriver(); }
});
/* refresh the forecast during a trip; the page suggests it every hour */
function renderAge(){
  if (!S.wx) return; const min = Math.round((Date.now() - S.wx.fetchedAt)/60e3), stale = min >= 60;
  $(".d-refresh").classList.toggle("stale", stale);
  $("#d-age").textContent = `Forecast from ${fmtT(S.wx.fetchedAt, false)}` + (stale ? ` (${min} min old). Please refresh.` : ". Refresh about every hour on the road.");
}
setInterval(() => { if (!$("#driver").hidden) { renderAge(); renderDriver(); } }, 60e3);   // clock and times move on when parked or without GPS
$("#d-ref").addEventListener("click", async () => {
  const b = $("#d-ref"); b.disabled = true; b.textContent = "Refreshing…";
  try {
    GRID_CACHE.clear && GRID_CACHE.clear();
    const wx = await fetchWeather(S.route); S.wx = wx; if (S.opts && S.opts[S.sel]) await Promise.all(S.opts.map(o => ensureAdv(o, true))); if (S.opts && S.opts[S.sel]) { S.opts[S.sel].wx = wx; await ensureHaz(S.opts[S.sel], true); } if (S.opts && S.opts[S.sel]) { S.opts[S.sel].wx = wx; S.opts[S.sel].models = {}; }
    S.now = Date.now(); replan(S.sim ? S.sim.t0 : null); renderDriver();
  } catch (e) { $("#d-age").textContent = "Couldn't refresh (no signal?). Try again in a few minutes."; b.textContent = "Refresh forecast"; b.disabled = false; return; }
  b.textContent = "Refresh forecast"; b.disabled = false; renderAge();
});
$("#d-exit").addEventListener("click", () => { $("#driver").hidden = true; if (watch != null) navigator.geolocation.clearWatch(watch); setWake(); });

/* ---------- place names fill in as you type (Photon, OpenStreetMap data; 3+ letters, after a short pause) ---------- */
function suggestPlaces(inp, list, multi = false){
  let tm = null, ctl = null;
  inp.addEventListener("input", () => {
    // Go through holds several places separated by ";": suggest for the last one and keep the ones before it
    const parts = inp.value.split(";"), head = multi && parts.length > 1 ? parts.slice(0, -1).map(x => x.trim()).join("; ") + "; " : "";
    clearTimeout(tm); const q = (multi ? parts[parts.length-1] : inp.value).trim();
    if (q.length < 3 || /^-?\d/.test(q) || [...list.options].some(o => o.value === inp.value)) return;
    tm = setTimeout(async () => {
      try {
        if (ctl) ctl.abort(); ctl = new AbortController();
        const u = "https://photon.komoot.io/api/?" + new URLSearchParams({q, limit:8, lat:39, lon:-110});
        const fs = ((await (await fetch(u, {signal:ctl.signal})).json()).features || []).filter(f => f.properties.countrycode === "US");
        const seen = new Set(); list.replaceChildren();
        for (const f of fs) { const p = f.properties;
          const street = p.street ? [p.housenumber, p.street].filter(Boolean).join(" ") : "";
          const place = p.city && p.city !== p.name ? p.city : p.county && p.type !== "city" ? p.county : "";
          const label = [p.name && p.name !== street ? p.name : "", street, place, p.state].filter(Boolean).join(", ");
          if (!label || seen.has(label)) continue; seen.add(label);
          // remember where each suggestion is, so picking one needs no second lookup
          store.set("geo:" + label.toLowerCase(), {lat:f.geometry.coordinates[1], lon:f.geometry.coordinates[0], name:label});
          list.append(Object.assign(document.createElement("option"), {value:head + label}));
        }
      } catch (e) {}
    }, 350);
  });
}
suggestPlaces($("#from"), $("#from-list")); suggestPlaces($("#to"), $("#to-list")); suggestPlaces($("#vias"), $("#vias-list"), true);

/* ---------- planning ---------- */
const HERE_TXT = "My location";
async function geoOrHere(q){ return q.trim() && q.trim().toLowerCase() !== HERE_TXT.toLowerCase() ? geocode(q) : myLocation(); }
/* Start from my current location: asks for location now, so a refusal shows before planning; the place itself is
   read again when Plan your trip is pressed. */
$("#here").addEventListener("click", async () => {
  const b = $("#here"); b.disabled = true; b.textContent = "Finding you…";
  try { await myLocation(); $("#from").value = HERE_TXT; status("Starting from your current location. Enter a destination and press Plan your trip.");
    if (!$("#to").value.trim()) $("#to").focus(); }
  catch (e) { status(e.message, true); }
  finally { b.disabled = false; b.textContent = "📍 Start from my current location"; }
});
/* ---------- long trips: day sections ----------
   The free Valhalla server refuses routes over 1,500 km, so a longer trip is split at points about 500 road miles
   apart on a whole-trip route from OSRM, and each section is planned on its own. The next section leaves 8 AM the
   morning after the previous one arrives, unless the driver picks another departure. */
const SECTION_MI = 500, ONE_PLAN_KM = 1300;
async function tripSections(from, to, vias, days){
  const pts = [from, ...vias, to], u = "https://router.project-osrm.org/route/v1/driving/" + pts.map(p => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(";") + "?overview=full&geometries=geojson";
  const j = await (await fetchRetry(u, {}, 3)).json();
  if (!j.routes || !j.routes.length) throw new Error("No road route found for this trip.");
  const g = j.routes[0].geometry.coordinates.map(([lo, la]) => [la, lo]), cum = [0];
  for (let i = 1; i < g.length; i++) cum.push(cum[i-1] + hav(g[i-1], g[i]));
  const total = cum[cum.length-1]/M_PER_MI, n = days || Math.ceil(total/SECTION_MI), cuts = [from];
  for (let k = 1; k < n; k++) { const x = k*total/n*M_PER_MI; let i = cum.findIndex(c => c >= x); const [lat, lon] = g[i];
    let name = `Mile ${Math.round(x/M_PER_MI)}`;
    try { const r = await (await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=10&lat=${lat}&lon=${lon}`)).json(), ad = r.address || {};
      const town = ad.city || ad.town || ad.village || ad.county; if (town) name = [town, ad.state].filter(Boolean).join(", "); } catch (e) {}
    cuts.push({lat, lon, name}); }
  cuts.push(to);
  return {total, sections:cuts.slice(1).map((c, k) => ({from:cuts[k], to:c, miles:total/n}))};
}
function renderDays(){
  const T = S.trip; $("#days").hidden = !T;
  if (!T) return;
  $("#days").replaceChildren(...T.sections.map((s, k) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "opt-card"; b.setAttribute("aria-pressed", k === T.k);
    b.innerHTML = "<b></b><span class=a></span><span class=c></span>";
    b.querySelector("b").textContent = `Day ${k+1}: ${s.from.name} → ${s.to.name}`;
    b.querySelector(".a").textContent = `about ${Math.round(s.miles)} mi`;
    b.querySelector(".c").textContent = s.dep ? `leave ${fmtT(s.dep)}` : "tap to plan";
    b.onclick = () => { if (k !== T.k && !$("#go").disabled) planSection(k); }; return b; }));
}
async function planSection(k){
  const T = S.trip, s = T.sections[k], prev = T.sections[k-1];
  T.k = k;
  if (!s.dep && prev && prev.arrive) { const d = new Date(prev.arrive + 8*H3); d.setHours(8, 0, 0, 0); if (d.getTime() < prev.arrive + 8*H3) d.setDate(d.getDate()+1); s.dep = d.getTime(); }
  renderDays(); status(`Planning day ${k+1} of ${T.sections.length}…`);
  await planLeg(s.from, s.to, [], s.dep || null);
}
/* Progress bar while route 1 is worked out, read from the step messages: routing, elevation, forecasts, warnings. */
let progPct = 0;
function progress(m){
  if (m == null) { $("#prog").hidden = true; return; }
  if (m === "start") progPct = 0;
  const f = (m.match(/(\d+) of (\d+)/) || []).slice(1).map(Number), frac = f.length && f[1] ? f[0]/f[1] : 0;
  const p = /^Routing/.test(m) ? 4 : /reading elevation/.test(m) ? 8 : /stored highways/.test(m) ? 12 : /USGS elevation/.test(m) ? 12 + 48*frac
          : /reading NWS forecasts…$/.test(m) ? 60 : /forecast points/.test(m) ? 60 + 15*frac : /Reading NWS forecasts/.test(m) ? 75 + 20*frac
          : /warnings/.test(m) ? 96 : /avalanche/.test(m) ? 98 : progPct;
  progPct = Math.max(progPct, Math.min(99, p));
  $("#prog").hidden = false; $("#prog-fill").style.width = progPct.toFixed(0) + "%";
  $("#prog-pct").textContent = `Route 1: ${progPct.toFixed(0)}%`;
}
async function planLeg(from, to, vias, dep){
  $("#go").disabled = true;
  try {
    S.now = Date.now();
    S.ctx = {from, to, vias, costing:VEH[vehKey()].costing, vk:vehKey(), veh:vehNow()};
    S.ctx.maxFt = lowFt();
    const t0 = dep || (Q.get("dep") ? +Q.get("dep") : Math.ceil(S.now/H3)*H3), tA = performance.now();
    S.ctx.onAdd = opts => {          // show route 1 as soon as it's ready; later routes appear as cards when found
      S.opts = opts;
      if (opts.length === 1) { S.sel = 0; S.route = opts[0].route; S.wx = opts[0].wx; S.fitted = false; S.view = null; S.detail = null; S.cursor = null; $("#out").hidden = false; replan(Math.ceil(t0/H3)*H3); }
      else { renderOpts(); drawMap(); }
    };
    S.opts = null;
    const ctx = S.ctx;
    const calc = m => { const n = S.opts ? S.opts.length : 0;
      if (ctx.cancel) throw Object.assign(new Error("Stopped"), {cancelled:true});
      if (!n) { status(m); progress(m); return; }
      progress(null);
      status(""); if ($("#calcbar").hidden) $("#calc-stop").disabled = false; $("#calcbar").hidden = false;
      $("#calc-main").textContent = `Route ${n} is ready to use. Calculating alternate route ${n + 1}…`;
      $("#calc-sub").textContent = (n >= 2 ? "Looking for a route with no warnings. This can take a few minutes. " : "") + m; };
    progress("start");
    try { S.opts = await buildOptions(ctx, t0, calc); } finally { $("#calcbar").hidden = true; progress(null); }
    console.info("hodios-timing all-options", Math.round(performance.now() - tA), "ms", S.opts.map(o => o.label).join(" | "));
    if (S.opts.cancelled) { renderOpts(); drawMap();   // keep the driver's place on the slider and map; only the cards change
      status(`Stopped looking for more routes. ${S.opts.length === 1 ? "Route 1 is" : `Routes 1 to ${S.opts.length} are`} ready to use.`); }
    else { S.fitted = false;
      const lk = S.opts.low && S.opts.low.found && !S.opts.low.already ? S.opts.indexOf(S.opts.low.o) : -1;   // the low route, when one was added for "Avoid high passes"
      if (lk > 0) { const o = S.opts[lk]; S.sel = lk; S.route = o.route; S.wx = o.wx; S.view = null; S.detail = null; S.cursor = null; }
      replan(Math.ceil(t0/H3)*H3); status(lowNote(S.opts, ctx.maxFt)); }
    $("#out").hidden = false;
  } catch (e) { console.error(e); status(planError(e), true);
    if (!S.opts || !S.opts.length) $("#out").hidden = true; }   // never leave the last trip's verdict under a new From/To
  finally { $("#go").disabled = false; renderDays(); }
}
async function plan(){
  $("#go").disabled = true;
  try {
    const fx = Q.get("fixture");
    S.trip = null; renderDays();
    if (fx) {
      status("Loading saved test snapshot…");
      const j = await (await fetch(`fixtures/${fx}.json`)).json();
      await passesReady; S.route = j.route; S.wx = j.wx; S.now = j.wx.fetchedAt; S.opts = [{label:"Fastest", route:j.route, wx:j.wx, models:{}}]; S.sel = 0;
      $("#from").value = j.fromQ; $("#to").value = j.toQ;
      S.fitted = false; replan(Q.get("dep") ? +Q.get("dep") : null);
      status(""); $("#out").hidden = false; $("#go").disabled = false; return;
    }
    status("Finding places…");
    const from = await geoOrHere($("#from").value), to = await geocode($("#to").value);
    const vias = []; for (const v of $("#vias").value.split(";").map(s => s.trim()).filter(Boolean).slice(0, 3)) vias.push(await geocode(v));
    store.set("last", {from:$("#from").value, to:$("#to").value, vias:$("#vias").value});
    S.lastPts = {from, to, vias};
    from.name = from.name || $("#from").value || "Start"; to.name = to.name || $("#to").value;
    const pts = [from, ...vias, to]; let km = 0; for (let i = 1; i < pts.length; i++) km += hav([pts[i-1].lat, pts[i-1].lon], [pts[i].lat, pts[i].lon])/1000;
    if (km > ONE_PLAN_KM*0.75) {
      status("Long trip: splitting it into day sections…");
      try { S.trip = {...(await tripSections(from, to, vias)), k:0}; } catch (e) { if (km > ONE_PLAN_KM) throw e; }
      if (S.trip && S.trip.total > 900 && S.trip.sections.length > 1) { $("#go").disabled = false; return planSection(0); }
      S.trip = null;
    }
    $("#go").disabled = false;
    await planLeg(from, to, vias, null);
  } catch (e) { console.error(e); status(planError(e), true); $("#out").hidden = true; $("#go").disabled = false; }
}
/* Plain words for a failed plan (the services answer with things like "Internal" or "Failed to fetch"). */
function planError(e){
  const m = (e && e.message) || String(e);
  if (/^(Internal|HTTP \d+|Failed to fetch|Load failed|NetworkError)/i.test(m)) return `A map or weather service had a problem (${m}). Nothing was planned. Check the connection and press Plan again in a minute.`;
  return m;
}
/* Gas stations, chargers and hospitals for the shown route: fetched once in the background, then the page redraws. */
function ensureSvc(o){
  if (!o || o.route.svc || o.route.svcP || o.route.svcFailed) return;   // one try per plan; a failure is shown as a data gap
  o.route.svcP = fetchServices(o.route).then(svc => {
    o.route.svc = svc; o.models = {};
    if (S.route === o.route) replan(S.sim ? S.sim.t0 : null); else if (S.sim) renderOpts();
  }).catch(e => { console.warn("services", e); o.route.svcP = null; o.route.svcFailed = true; o.models = {}; if (S.route === o.route) replan(S.sim ? S.sim.t0 : null); if (S.route === o.route && S.layer === "support") status("Couldn't load gas stations and chargers. Try again later.", true); });
}
/* Caltrans closures and chain controls for every route option, fetched in the background. */
function ensureAdv(o, force){
  if (!o || (!force && (o.route.adv || o.route.advP || o.route.advFailed))) return;
  o.route.advP = fetchAdvisories(o.route).then(adv => {
    o.route.adv = adv; o.route.advP = null; o.route.advFailed = false; o.models = {};
    if (S.route === o.route) replan(S.sim ? S.sim.t0 : null); else if (S.sim) renderOpts();
  }).catch(e => { console.warn("advisories", e); o.route.advP = null; o.route.advFailed = true; o.models = {}; if (S.route === o.route) replan(S.sim ? S.sim.t0 : null); });
  return o.route.advP;
}
/* Wildfire perimeters, smoke forecast and Washington pass reports for every route option (hazards.js). */
function ensureHaz(o, force){
  if (!o || typeof fetchHazards !== "function" || (!force && (o.route.haz || o.route.hazP))) return;
  o.route.hazP = fetchHazards(o.route, o.wx).then(hz => {
    o.route.haz = hz; o.route.hazP = null; o.models = {};
    if (S.route === o.route) replan(S.sim ? S.sim.t0 : null); else if (S.sim) renderOpts();
  }).catch(e => { console.warn("hazards", e); o.route.hazP = null; });
  return o.route.hazP;
}
/* Traffic cameras along the shown route, loaded when the Cameras button is on. */
function ensureCams(){
  const r = S.route; if (!r || r.cams || r.camsP) return;
  status("Loading traffic cameras along the route…");
  r.camsP = fetchCameras(r).then(c => { r.cams = c; r.camsP = null; if (S.route === r) { drawMap(); status(c.length ? `${c.length} traffic camera${c.length === 1 ? "" : "s"} along the route. Tap a camera pin to see it.` : "No traffic cameras found along this route."); } })
    .catch(e => { r.camsP = null; console.warn("cameras", e); status("Couldn't load traffic cameras. Try again later.", true); });
}
/* Cell coverage tiles along every route option (static files in data/cell). */
function ensureCov(o){
  if (!o || o.route.cov || o.route.covP) return;
  o.route.covP = fetchCoverage(o.route).then(cov => {
    o.route.cov = cov; o.models = {};
    if (S.route === o.route) replan(S.sim ? S.sim.t0 : null); else if (S.sim) renderOpts();
  }).catch(e => { console.warn("coverage", e); o.route.covP = null; });
}
function replan(dep){
  if (!S.route) return;
  if (S.camsOn) ensureCams();
  (S.opts || []).forEach(ensureCov);
  (S.opts || []).forEach(o => ensureAdv(o));
  (S.opts || []).forEach(o => ensureHaz(o));
  ensureSvc(S.opts && S.opts[S.sel]); (S.opts || []).forEach(ensureSvc);
  S.m = buildModel(S.route, S.wx, vehNow());
  S.cand = candidates(S.m, S.now);
  if (!S.cand.length) S.cand = [Math.ceil(S.now/H3)*H3];
  S.runs = S.cand.map(t => simulate(S.m, t));
  S.best = bestTime(S.m, {earliest:S.now});
  $("#slider").max = S.cand.length - 1;
  const want = dep && S.cand.includes(dep) ? dep : Q.get("pick") === "best" && S.best ? S.best.t0 : S.cand[0];
  $("#out").hidden = false; pick(want);
}
$("#plan-form").addEventListener("submit", e => { e.preventDefault(); plan(); });
/* Stop working out routes 2 and 3: the driver is happy with what is shown. */
$("#calc-stop").addEventListener("click", () => {
  if (!S.ctx || S.ctx.cancel) return; S.ctx.cancel = true;
  $("#calc-main").textContent = "Stopping…"; $("#calc-sub").textContent = ""; $("#calc-stop").disabled = true;
});

/* Dev hook: save the current route and forecast as a test fixture. */
window.hodiosSnapshot = () => JSON.stringify({fromQ:$("#from").value, toQ:$("#to").value, route:S.route, wx:S.wx});

(function boot(){
  if (Q.get("nosticky")) document.querySelector(".depart").style.position = "static";
  const sv = store.get("veh", null); if (sv) { $("#vehicle").value = sv.v; $("#trailer").checked = sv.t; $("#grades").checked = sv.g; }
  if (Q.get("veh")) { const v = Q.get("veh"); $("#vehicle").value = v === "tesla" ? "tesla" : v === "low" ? "low" : "tacoma"; $("#trailer").checked = v === "tow"; $("#grades").checked = v === "tow"; }
  if (Q.get("grades")) $("#grades").checked = Q.get("grades") === "1";
  syncVehUI();
  if (Q.get("fixture")) return plan();
  if (Q.get("to")) { $("#from").value = Q.get("from") || ""; $("#to").value = Q.get("to"); $("#vias").value = Q.get("via") || ""; return plan(); }
  const last = store.get("last", null); if (last) { $("#from").value = last.from; $("#to").value = last.to; $("#vias").value = last.vias || ""; }
})();
