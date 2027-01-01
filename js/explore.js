/* Hodios explore: numbered hazard stretches, hover bubble, the orange time marker shared by profile and map,
   zoom, and the detail box for researching one stretch. Uses the page state S from app.js. */
"use strict";
const COMPASS = ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"];
const compass = d => d == null ? "" : COMPASS[Math.round(((d % 360) + 360) % 360 / 22.5) % 16];
const CURSOR = "#f08a00";

/* Stretches worth a closer look for the shown layer: Caution or Warning, gaps of 2 miles or less merged. */
function hazardMarks(m, sim, layer, minGap = 0){
  const out = []; let cur = null;
  m.bins.forEach((b, i) => {
    const lv = layer === "grade" ? b.gl : levelOf(layer, b, sim.bins[i]);
    if (lv >= 2) {
      // a new mark when the level changes or after a clear gap of more than 2 miles
      if (!cur || i > cur.last + 3 || lv !== cur.lv) { cur = {first:i, last:i, from:b.from, to:b.to, lv}; out.push(cur); }
      cur.last = i; cur.to = b.to;
    }
  });
  // marks closer than about 30 pixels at the current zoom join into one (zoom in to separate them)
  const joined = [];
  for (const h of out) { const p = joined[joined.length-1];
    if (p && (h.from + h.to)/2 - (p.from + p.to)/2 < minGap) { p.last = h.last; p.to = h.to; p.lv = Math.max(p.lv, h.lv); } else joined.push({...h}); }
  // keep the 15 that matter most, then number them in driving order
  const keep = joined.sort((a, b) => (b.lv - a.lv) || ((b.to - b.from) - (a.to - a.from))).slice(0, 15).sort((a, b) => a.from - b.from);
  keep.forEach((s, k) => s.n = k + 1);
  return keep;
}

/* Grade facts between two miles, from the elevation samples. */
function gradeFacts(route, from, to){
  const d = route.d, z = route.zf, n = d.length, a = Math.max(0, d.findIndex(x => x/M_PER_MI >= from)), bRaw = d.findIndex(x => x/M_PER_MI >= to), b = bRaw < 0 ? n-1 : bRaw;
  let up = 0, down = 0, g5 = 0, zmin = 1e9, zmax = -1e9;
  for (let i = a; i < b; i++) { const dz = z[i+1]-z[i]; if (dz > 0) up += dz; else down -= dz;
    if (Math.abs(route.g5[i] || 0) > Math.abs(g5)) g5 = route.g5[i]; zmin = Math.min(zmin, z[i]); zmax = Math.max(zmax, z[i]); }
  // steepest quarter mile (feet over meters converted back to percent)
  let q = 0; const w = M_PER_MI/4;
  for (let i = a, j = a; i < b; i++) { while (j < n-1 && d[j] - d[i] < w) j++; if (d[j] - d[i] >= w*.9) { const g = (z[j]-z[i])/FT/(d[j]-d[i])*100; if (Math.abs(g) > Math.abs(q)) q = g; } }
  const lenMi = (d[b]-d[a])/M_PER_MI, net = (z[b]-z[a]);
  return {lenMi, up, down, net, avg: lenMi > 0 ? net/FT/(d[b]-d[a])*100 : 0, g5, q, zmin, zmax, a, b};
}
/* Miles at or above a grade inside a stretch, using the half-mile grade. */
function milesOver(route, a, b, pct){ let s = 0; for (let i = a; i < b; i++) if (Math.abs(route.g5[i] || 0) >= pct) s += route.d[i+1]-route.d[i]; return s/M_PER_MI; }

const pctTxt = g => `${Math.abs(g).toFixed(1)}% ${g < 0 ? "down" : "up"}`;
function windTxt(r){
  if (r.gust == null || r.nodata) return "";
  const dir = r.dir != null ? ` from the ${compass(r.dir)}` : "", side = r.cross > .7 ? "crosswind" : r.headw > .5 ? "headwind" : r.headw < -.5 ? "tailwind" : "quartering";
  return `Wind ${Math.round(r.wind || 0)} mph${dir}, gusts ${Math.round(r.gust)} mph (${side})`;
}
function wxTxt(r){
  if (r.nodata) return ["Beyond the 7-day forecast"];
  const o = [];
  if (r.tF != null) o.push(`${Math.round(r.tF)}°F`);
  if (r.snowHr > 0.02) o.push(`snow ${r.snowHr.toFixed(1)} in/hr`);
  if (r.snow24 >= 1) o.push(`${r.snow24.toFixed(0)} in of snow in the last 24 hr`);
  if (r.rainHr > 0.01 && !(r.snowHr > 0.02)) o.push(`rain ${r.rainHr.toFixed(2)} in/hr`);
  if (r.ice > 0) o.push("freezing rain");
  if (r.vis != null && r.vis < 1600) o.push(`visibility ${(r.vis/1609).toFixed(1)} mi`);
  return o;
}

/* ---------- hover bubble + shared orange marker ---------- */
var PG = null, curMark = null, hazMarks = [], drag = null;
function binAtMile(mile){ const bs = S.m.bins; let k = bs.findIndex(b => b.to >= mile); return k < 0 ? bs.length-1 : k; }
function sampleAtMile(mile){ const d = S.route.d; let k = d.findIndex(x => x/M_PER_MI >= mile); return k < 0 ? d.length-1 : k; }

function drawCursor(mile){
  const cv = $("#pcur"), {c, W, H} = setupCanvas(cv); if (!PG || mile == null) return;
  if (drag && drag.x1 != null) { c.fillStyle = "rgba(240,138,0,.15)"; c.fillRect(Math.min(drag.x0, drag.x1), PG.T, Math.abs(drag.x1-drag.x0), PG.base-PG.T); }
  if (mile < PG.v0 || mile > PG.v1) return;
  const x = PG.X(mile), y = PG.Y(PG.zAt(mile)), k = binAtMile(mile), t = S.sim.bins[k].t;
  c.strokeStyle = CURSOR; c.lineWidth = 1.5; c.setLineDash([4, 3]); c.beginPath(); c.moveTo(x, PG.T); c.lineTo(x, PG.rb+22); c.stroke(); c.setLineDash([]);
  c.fillStyle = CURSOR; c.beginPath(); c.arc(x, y, 6, 0, 7); c.fill(); c.strokeStyle = "#fff"; c.lineWidth = 2; c.stroke();
  c.beginPath(); c.arc(x, PG.rb+22, 6, 0, 7); c.fill(); c.stroke();
  // time and mile pill on the clock ruler, like a weather-map time slider
  const lab = `${fmtT(t, false)} · mi ${mile.toFixed(1)}`; c.font = `700 11px ${cssv("--mono") || "monospace"}`;
  const tw = c.measureText(lab).width + 12, px = Math.max(2, Math.min(W - tw - 2, x - tw/2));
  c.fillStyle = CURSOR; c.beginPath(); c.roundRect ? c.roundRect(px, PG.rb+30, tw, 17, 8) : c.rect(px, PG.rb+30, tw, 17); c.fill();
  c.fillStyle = "#fff"; c.fillText(lab, px+6, PG.rb+42);
}
function setCursor(mile, from){
  S.cursor = mile; drawCursor(mile);
  if (mile == null) { clearReadout(); if (curMark) curMark.remove(), curMark = null; return; }
  const k = binAtMile(mile), b = S.m.bins[k], r = S.sim.bins[k], i = sampleAtMile(mile), P = S.route.P[i];
  if (window.L && map) {
    if (!curMark) curMark = L.circleMarker(P, {radius:9, color:"#fff", weight:3, fillColor:CURSOR, fillOpacity:1, interactive:false}).addTo(map);
    else curMark.setLatLng(P);
    if (from === "profile" && !map.getBounds().pad(-.05).contains(P)) map.panTo(P, {animate:false});
  }
  // the readout strip above the profile: a header line, then short label/value pairs, so it never covers the chart
  const tip = $("#ptip"), g = S.route.g5[i] || 0;
  const lv = Math.max(r.cl, b.gl), why = tidy(r.why || []).filter(x => !/^NWS/.test(x));
  const head = `<span class="lv l${r.nodata ? -1 : lv}">${r.nodata ? "No data" : LEVEL[lv]}</span><b>Mile ${mile.toFixed(1)}</b><span>${Math.round(S.route.zf[i]).toLocaleString()} ft</span><span>reached ${fmtT(r.t, false)} ${new Date(r.t).toLocaleDateString("en-US", {weekday:"short"})}</span>` + (why.length ? `<span class="why">${why.map(w => typeof whySpan === "function" ? whySpan(w, S.m.veh, lv) : w).join("; ")}</span>` : "");
  const pairs = [["Grade", pctTxt(g)]];
  const w = wxTxt(r); if (w.length) pairs.push(["Weather", w.join(", ")]);
  const wt = windTxt(r); if (wt) pairs.push(["Wind", wt.replace(/^Wind /, "")]);
  if (r.alerts && r.alerts.length) pairs.push(["NWS", uniq(r.alerts).join(", ")]);
  if (b.sv) pairs.push(["Support", supportTxt(b, mile).replace(/^Support: /, "")]);
  if (b.cv != null) { const c = cellTxt(b), k = c.indexOf(": "); pairs.push(k > 0 ? [c.slice(0, k), c.slice(k + 2)] : ["Cell", c]); }
  tip.className = "preadout lv-" + (r.nodata ? "x" : lv);
  tip.innerHTML = `<div class="pr-head">${head}</div>` + pairs.map(([k, v]) => `<span class="pr-c"><i>${k}</i>${v}</span>`).join("");
}
function clearReadout(){
  const tip = $("#ptip"); tip.className = "preadout";
  tip.innerHTML = `<span class="pr-hint">Point at or tap the profile to see grade, weather, wind and services at that mile.</span>`;
}

/* ---------- map: numbered hazard pins and hover on the route ---------- */
function drawHazardPins(marks){
  hazMarks.forEach(x => x.remove()); hazMarks = [];
  if (!window.L || !map) return;
  for (const mk of marks) {
    const b = S.m.bins[Math.round((mk.first + mk.last)/2)];
    const icon = L.divIcon({className:"", html:`<span class="hz l${mk.lv}">${mk.n}</span>`, iconSize:[24, 24], iconAnchor:[12, 12]});
    const p = L.marker(b.P, {icon, keyboard:false}).addTo(map).on("click", () => openDetail(mk));
    p.bindTooltip(`${mk.n}: ${LEVEL[mk.lv]}, miles ${mk.from.toFixed(0)}–${mk.to.toFixed(0)}`); hazMarks.push(p);
  }
}
function hookMap(){
  if (!map || map._hod) return; map._hod = true;
  map.on("mousemove", e => {
    if (!S.m) return; const pt = e.containerPoint; let best = 1e9, bi = -1;
    S.m.bins.forEach((b, i) => { const q = map.latLngToContainerPoint(b.P), dd = (q.x-pt.x)**2 + (q.y-pt.y)**2; if (dd < best) { best = dd; bi = i; } });
    if (best < 30*30) { const b = S.m.bins[bi]; if (PG && (b.mile < PG.v0 || b.mile > PG.v1)) return; setCursor(b.mile, "map"); }
  });
  map.on("click", e => { if (S.cursor != null) { /* keep the readout */ } });
}

/* ---------- detail box for one stretch ---------- */
function openDetail(mk){
  S.detail = mk; const {route, m, sim} = S, gf = gradeFacts(route, mk.from, mk.to);
  const rs = sim.bins.slice(mk.first, mk.last+1), bs = m.bins.slice(mk.first, mk.last+1);
  const ok = rs.filter(r => !r.nodata), mxBy = f => ok.reduce((a, r) => (f(r) ?? -1e9) > (f(a) ?? -1e9) ? r : a, ok[0]);
  const places = uniq(bs.map(b => b.wp.place).filter(Boolean)), roads = uniq(bs.map(b => b.road).filter(Boolean)).slice(0, 3);
  const passes = route.passes.filter(h => { const x = route.d[h.at]/M_PER_MI; return x >= mk.from - 1 && x <= mk.to + 1; }).map(h => h.p);
  const vg = m.veh.grade, ov = k => milesOver(route, gf.a, gf.b, vg[k]);
  const ruleTxt = ov(2) >= .5 ? `${ov(2).toFixed(1)} mi at ${vg[2]}% or more` : ov(1) >= 1 ? `${ov(1).toFixed(1)} mi at ${vg[1]}% or more` : ov(0) > 0 ? `${ov(0).toFixed(1)} mi at ${vg[0]}% or more` : `nothing over ${vg[0]}%`;
  const h = [];
  h.push(`<div class="dh"><span class="hz l${mk.lv}">${mk.n}</span><b>${LEVEL[mk.lv]} · miles ${mk.from.toFixed(1)}–${mk.to.toFixed(1)}</b> (${(mk.to-mk.from).toFixed(1)} mi)<button type="button" class="x" aria-label="Close">×</button></div>`);
  h.push(`<p class="note">${[roads.join(", "), places.join(", ")].filter(Boolean).join(" · ")}${passes.length ? " · " + passes.map(p => p.name).join(", ") : ""}<br>You reach it ${fmtT(rs[0].t)} and leave it about ${fmtT(rs[rs.length-1].t, false)}.</p>`);
  h.push(`<div class="dgrid"><section><h3>Grade (${m.veh.label})</h3><ul>
    <li>Elevation ${Math.round(gf.zmin).toLocaleString()}–${Math.round(gf.zmax).toLocaleString()} ft; climb ${Math.round(gf.up).toLocaleString()} ft, descend ${Math.round(gf.down).toLocaleString()} ft</li>
    <li>Average over the stretch: ${pctTxt(gf.avg)}</li>
    <li>Steepest half mile: <b>${pctTxt(gf.g5)}</b>; steepest quarter mile: <b>${pctTxt(gf.q)}</b></li>
    <li>Your limits ${vg.join(" / ")}%: ${ruleTxt}</li>${passes.map(p => `<li>${p.name}: towing rated ${p.tow}</li>`).join("")}</ul></section>`);
  if (ok.length) {
    const g = mxBy(r => r.gust), cold = ok.reduce((a, r) => (r.tF ?? 99) < (a.tF ?? 99) ? r : a, ok[0]), sn = mxBy(r => r.snowHr), s24 = mxBy(r => r.snow24);
    h.push(`<section><h3>Weather when you're there</h3><ul>
      <li>${windTxt(g) || "Light wind"} at mile ${m.bins[sim.bins.indexOf(g)].mile.toFixed(0)}</li>
      <li>Coldest ${cold.tF != null ? Math.round(cold.tF) + "°F" : "n/a"}${sn.snowHr > .02 ? `; snow up to ${sn.snowHr.toFixed(1)} in/hr` : "; no snow falling"}${s24.snow24 >= 1 ? `; up to ${s24.snow24.toFixed(0)} in in the previous 24 hr` : ""}</li>
      ${uniq(ok.flatMap(r => r.alerts || [])).map(a => `<li>${typeof whySpan === "function" ? whySpan("NWS " + a, m.veh, mk.lv) : "NWS " + a}</li>`).join("")}
      <li>${tidy(ok.flatMap(r => r.why)).filter(x => !/^NWS/.test(x)).map(w => typeof whySpan === "function" ? whySpan(w, m.veh, mk.lv) : w).join("; ") || "No weather concerns"}</li></ul></section>`);
  } else h.push(`<section><h3>Weather</h3><p>Beyond the 7-day forecast.</p></section>`);
  if (bs[0].sv) {
    const gs = uniq(bs.map(b => b.sv.gap)).filter(g => g.len > m.sup.lim[0]), ev = m.veh.ev;
    const stops = route.svc.pois.filter(p => p.off < 2.2 && p.mile >= mk.from - 5 && p.mile <= mk.to + 5 && p.kind !== "food");
    h.push(`<section><h3>Support (gas, chargers, help)</h3><ul>
      ${gs.map(g => `<li>${g.len.toFixed(0)} mi with no ${ev ? "fast charger" : "gas station"}: mile ${g.from.toFixed(0)} to ${g.to.toFixed(0)}</li>`).join("") || `<li>${ev ? "Fast chargers" : "Gas"} within ${m.sup.lim[0]} mi throughout</li>`}
      <li>Whole route: ${m.sup.per100.toFixed(1)} ${ev ? "fast chargers" : "gas stations"} per 100 mi; sparsest 50 mi has ${m.sup.sparse50}</li>
      <li>Nearest hospital: ${bs.reduce((a, b) => Math.max(a, b.sv.er), 0) === Infinity ? "none within 20 mi of the route" : `up to ${bs.reduce((a, b) => Math.max(a, b.sv.er), 0).toFixed(0)} mi away`}</li>
      ${stops.slice(0, 6).map(p => `<li>${SVC_KIND[p.kind]} at mile ${p.mile.toFixed(0)}: ${p.name}${p.town ? ", " + p.town : ""}</li>`).join("")}
      <li class="note">From OpenStreetMap; small stations can be missing and remote ones close early. </li></ul></section>`);
  }
  if (bs[0].cv != null) {
    const cg = uniq(bs.map(b => b.cg).filter(Boolean)), who = m.cell.carrier, nd = bs.filter(b => !b.cv).length;
    h.push(`<section><h3>Cell signal</h3><ul>
      ${cg.map(g => `<li>${g.len.toFixed(0)} mi with no signal: mile ${g.from.toFixed(0)} to ${g.to.toFixed(0)}</li>`).join("") || "<li>No stretch without signal</li>"}
      ${nd ? `<li>${nd} mi outside the states we have coverage data for</li>` : ""}
      <li>Whole route: longest stretch without signal ${m.cell.longest.toFixed(0)} mi</li>
      <li class="note">${cellNote(who)}</li></ul></section>`);
  }
  h.push(`</div>`);
  // mile by mile
  h.push(`<details ${bs.length <= 25 ? "open" : ""}><summary>Mile by mile</summary><table class="mt"><tr><th>Mile</th><th>Time</th><th>Elev</th><th>Grade</th><th>Wind</th><th>Temp</th><th>Snow</th><th></th></tr>` +
    bs.slice(0, 60).map((b, j) => { const r = rs[j], lv = Math.max(r.cl, b.gl);
      return `<tr data-mile="${b.mile.toFixed(2)}"><td>${b.from.toFixed(1)}</td><td>${fmtT(r.t, false)}</td><td>${Math.round(b.z).toLocaleString()}</td><td>${pctTxt(b.grade)}</td>` +
        `<td>${r.nodata ? "" : `${compass(r.dir)} ${Math.round(r.wind || 0)} g${Math.round(r.gust || 0)}`}</td><td>${r.tF != null ? Math.round(r.tF) + "°" : ""}</td>` +
        `<td>${r.snowHr > .02 ? r.snowHr.toFixed(1) + "/hr" : ""}</td><td><i class="dot l${r.nodata ? -1 : lv}"></i></td></tr>`; }).join("") + `</table></details>`);
  const c = route.P[Math.round((gf.a + gf.b)/2)], ll = `${c[0].toFixed(4)},${c[1].toFixed(4)}`;
  h.push(`<div class="actions"><button type="button" class="btn" data-act="zoom">Zoom to this stretch</button>
    <a class="btn ghost" target="_blank" rel="noopener" href="https://forecast.weather.gov/MapClick.php?lat=${c[0].toFixed(4)}&lon=${c[1].toFixed(4)}">NWS forecast here</a>
    <a class="btn ghost" target="_blank" rel="noopener" href="https://www.windy.com/${ll}?${ll},11">Wind forecast here</a>
    <a class="btn ghost" target="_blank" rel="noopener" href="https://www.google.com/maps/@?api=1&map_action=map&center=${ll}&zoom=13&basemap=terrain">Terrain map</a></div>`);
  const box = $("#pdetail"); box.innerHTML = h.join(""); box.hidden = false;
  box.querySelector(".x").onclick = () => { box.hidden = true; S.detail = null; };
  box.querySelector("[data-act=zoom]").onclick = () => zoomTo(Math.max(0, mk.from - Math.max(1, (mk.to-mk.from)*.25)), mk.to + Math.max(1, (mk.to-mk.from)*.25), true);
  box.querySelectorAll("tr[data-mile]").forEach(tr => tr.onmouseenter = tr.onclick = () => setCursor(+tr.dataset.mile, "profile"));
  setCursor((mk.from + mk.to)/2, "profile");
}

/* ---------- zoom ---------- */
function zoomTo(m0, m1, fitMap){
  const mi = S.route.miles; if (m1 - m0 < .5) { const c = (m0+m1)/2; m0 = c-.25; m1 = c+.25; }
  S.view = m0 <= 0.01 && m1 >= mi - .01 ? null : {m0:Math.max(0, m0), m1:Math.min(mi, m1)};
  renderProfile();
  if (fitMap && map && S.view) { const a = sampleAtMile(S.view.m0), b = sampleAtMile(S.view.m1); map.fitBounds(L.latLngBounds(S.route.P.slice(a, b+1)), {padding:[24, 24]}); }
  if (fitMap && map && !S.view) { S.fitted = false; drawMap(); }
}
function zoomBy(f){
  const mi = S.route.miles, v = S.view || {m0:0, m1:mi}, c = S.cursor != null && S.cursor >= v.m0 && S.cursor <= v.m1 ? S.cursor : (v.m0 + v.m1)/2;
  const half = Math.min(mi/2, Math.max(.25, (v.m1 - v.m0)*f/2));
  let a = c - half, b = c + half; if (a < 0) { b -= a; a = 0; } if (b > mi) { a -= b - mi; b = mi; }
  zoomTo(Math.max(0, a), b, true);
}

function renderProfile(){
  const {route, m, sim} = S;
  const span = S.view ? S.view.m1 - S.view.m0 : route.miles, px = Math.max(200, $("#profile").clientWidth - 50);
  S.marks = hazardMarks(m, sim, S.layer, span*30/px);
  PG = drawProfile($("#profile"), route, m, sim, S.layer, S.style, profileLabels(route), null, S.view, S.marks);
  drawHazardPins(S.marks); hookMap();
  $("#zoom-out").disabled = !S.view; $("#zoom-all").hidden = !S.view;
  $("#zoom-note").textContent = S.view ? `Showing miles ${S.view.m0.toFixed(1)}–${S.view.m1.toFixed(1)} of ${route.miles.toFixed(0)}` : "Drag across the profile to zoom. Tap a number for details.";
  if (S.cursor != null) setCursor(S.cursor); else drawCursor(null);
  if (S.detail) { const d = S.marks.find(x => Math.abs(x.from - S.detail.from) < 2); if (d) openDetail(d); else { $("#pdetail").hidden = true; S.detail = null; } }
}

(function wireProfile(){
  const cv = $("#profile"), xy = e => { const r = cv.getBoundingClientRect(), p = e.touches ? e.touches[0] : e; return [p.clientX - r.left, p.clientY - r.top]; };
  const hit = (x, y) => PG && PG.hits.find(h => (h.x-x)**2 + (h.y-y)**2 < h.r*h.r);
  cv.addEventListener("pointerdown", e => { if (!PG) return; const [x, y] = xy(e);
    if (hit(x, y)) return; if (e.pointerType === "mouse" && x > PG.L) drag = {x0:x, x1:null}; });
  cv.addEventListener("pointermove", e => { if (!PG) return; const [x, y] = xy(e);
    cv.style.cursor = hit(x, y) ? "pointer" : "crosshair";
    if (drag) { if (Math.abs(x - drag.x0) > 6) drag.x1 = x; }
    if (x >= PG.L && x <= PG.W - PG.R) setCursor(PG.toMile(x), "profile"); });
  window.addEventListener("pointerup", e => { if (!drag || !PG) return; const d = drag; drag = null;
    if (d.x1 != null && Math.abs(d.x1 - d.x0) > 10) zoomTo(PG.toMile(Math.min(d.x0, d.x1)), PG.toMile(Math.max(d.x0, d.x1)), true); else drawCursor(S.cursor); });
  cv.addEventListener("click", e => { if (!PG) return; const [x, y] = xy(e), h = hit(x, y);
    if (h) openDetail(h.mk); else if (x >= PG.L) setCursor(PG.toMile(x), "profile"); });
  cv.addEventListener("dblclick", e => { if (!PG) return; const [x] = xy(e); S.cursor = PG.toMile(x); zoomBy(1/3); });
  cv.addEventListener("pointerleave", () => { if (!drag && !S.detail) clearReadout(); });
  $("#zoom-in").onclick = () => zoomBy(1/3); $("#zoom-out").onclick = () => zoomBy(3); $("#zoom-all").onclick = () => zoomTo(0, S.route.miles, true);
})();

/* One line for the hover bubble: where the next gas (or charger) and hospital are from this mile. */
function supportTxt(b, mile){
  const ev = S.m.veh.ev, nx = nextSvc(S.route, ev ? "ev" : "fuel", mile), sv = b.sv;
  const gas = nx ? `next ${ev ? "fast charger" : "gas"} ${Math.max(0, nx.mile - mile).toFixed(0)} mi (${nx.name}${nx.town ? ", " + nx.town : ""})` : `no ${ev ? "fast charger" : "gas"} ahead on the route`;
  const er = isFinite(sv.er) ? `hospital ~${sv.er.toFixed(0)} mi` : "no hospital near the route";
  return `Support: ${gas}; ${er}` + (sv.why.length ? ` · <span class="lv l${b.sl}">${LEVEL[b.sl]}</span> ${sv.why.join("; ")}` : "");
}
