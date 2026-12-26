/* Hodios drawing: elevation profile with color layers and clock ruler, departure window charts. Canvas only. */
"use strict";
let CSSEL = document.documentElement;
function cssv(v){ return getComputedStyle(CSSEL).getPropertyValue(v).trim(); }
function setupCanvas(cv){
  const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W*dpr; cv.height = H*dpr; const c = cv.getContext("2d"); c.scale(dpr, dpr); c.clearRect(0, 0, W, H);
  return {c, W, H};
}
function levelOf(layer, bin, r){
  if (layer === "grade") return bin.gl;
  if (!r || r.nodata) return -1;
  return layer === "weather" ? r.wl : layer === "wind" ? r.wd : r.cl;
}
const colOf = lv => lv < 0 ? NODATA : LV_COL[lv];

/* style: "line" (colored line), "ribbon" (grade line + weather ribbon), "fill" (colored area) */
function drawProfile(cv, route, m, sim, layer, style = "line", labels = [], youMile = null){
  CSSEL = cv; const {c, W, H} = setupCanvas(cv);
  const ribbon = style === "ribbon", RB = ribbon ? 16 : 0;
  const L = 40, R = 10, T = 18, B = 46 + RB, mi = route.d[route.d.length-1]/M_PER_MI;
  const zf = route.zf; let lo = Math.min(...zf), hi = Math.max(...zf);
  lo = Math.floor(lo/1000)*1000; hi = Math.ceil((hi + 400)/1000)*1000;
  const X = x => L + (W-L-R)*x/mi, Y = z => T + (H-T-B)*(1-(z-lo)/(hi-lo)), base = H - B;
  const mono = cssv("--mono") || "monospace", muted = cssv("--muted"), line = cssv("--line"), fg = cssv("--fg");
  // night shading
  c.fillStyle = cssv("--night") || "rgba(40,60,90,.08)";
  m.bins.forEach((b, i) => { const r = sim.bins[i]; if (r && r.night) c.fillRect(X(b.from), T, X(b.to)-X(b.from)+.6, base-T); });
  // grid
  c.font = `11px ${mono}`; c.fillStyle = muted; c.strokeStyle = line; c.lineWidth = 1;
  const ys = (hi-lo) > 5000 ? 2000 : 1000;
  for (let z = lo; z <= hi; z += ys) { c.beginPath(); c.moveTo(L, Y(z)); c.lineTo(W-R, Y(z)); c.stroke(); c.fillText((z/1000)+"k ft", 2, Y(z)+4); }
  // per-sample level
  const lvAt = i => { const k = Math.min(m.bins.length-1, Math.floor(i/m.per)); return levelOf(ribbon ? "grade" : layer, m.bins[k], sim.bins[k]); };
  const n = route.d.length, xs = i => X(route.d[i]/M_PER_MI);
  // area
  c.beginPath(); c.moveTo(xs(0), base); for (let i = 0; i < n; i += 2) c.lineTo(xs(i), Y(zf[i])); c.lineTo(xs(n-1), base); c.closePath();
  if (style === "fill") {
    for (let i = 0; i < n-2; i += 2) { c.fillStyle = colOf(lvAt(i)); c.globalAlpha = .75; c.fillRect(xs(i), Y(zf[i]), xs(i+2)-xs(i)+.6, base-Y(zf[i])); }
    c.globalAlpha = 1; c.strokeStyle = fg; c.lineWidth = 1.2; c.beginPath(); for (let i = 0; i < n; i += 2) i ? c.lineTo(xs(i), Y(zf[i])) : c.moveTo(xs(i), Y(zf[i])); c.stroke();
  } else {
    c.fillStyle = cssv("--terrain") || "rgba(120,130,125,.18)"; c.fill();
    c.lineWidth = 4; c.lineCap = "round";
    let prev = null; c.beginPath();
    for (let i = 0; i < n; i += 2) {
      const lv = lvAt(i);
      if (lv !== prev && prev !== null) { c.lineTo(xs(i), Y(zf[i])); c.strokeStyle = colOf(prev); c.stroke(); c.beginPath(); }
      if (lv !== prev) c.moveTo(xs(i), Y(zf[i])); else c.lineTo(xs(i), Y(zf[i]));
      prev = lv;
    }
    c.strokeStyle = colOf(prev); c.stroke();
  }
  // weather ribbon under the profile
  if (ribbon) m.bins.forEach((b, i) => { c.fillStyle = colOf(levelOf(layer === "grade" ? "combined" : layer, b, sim.bins[i])); c.fillRect(X(b.from), base+4, X(b.to)-X(b.from)+.6, RB-6); });
  // labels (passes, summits)
  c.font = `600 11px ${cssv("--body") || "sans-serif"}`; c.fillStyle = fg; c.textAlign = "center";
  let lastX = -1e9;
  for (const lb of labels) { const x = X(lb.mile), y = Y(lb.z); if (x - lastX < 70) continue; lastX = x;
    c.beginPath(); c.arc(x, y, 2.5, 0, 7); c.fill(); c.fillText(lb.name, Math.min(W-40, Math.max(40, x)), Math.max(11, y-7)); }
  c.textAlign = "left";
  if (youMile != null) { let k = 0; while (k < n-1 && route.d[k]/M_PER_MI < youMile) k++;
    c.fillStyle = cssv("--accent") || "#1f6f5c"; c.beginPath(); c.arc(xs(k), Y(zf[k]), 7, 0, 7); c.fill(); c.strokeStyle = "#fff"; c.lineWidth = 2; c.stroke(); c.lineWidth = 1; }
  // mile axis and clock ruler
  const rb = base + RB;
  c.font = `11px ${mono}`; c.fillStyle = muted;
  const step = mi > 300 ? 100 : mi > 120 ? 50 : 20;
  for (let x = 0; x <= mi; x += step) c.fillText(x + " mi", X(x)-10, rb + 13);
  c.strokeStyle = fg; c.beginPath(); c.moveTo(L, rb+22); c.lineTo(W-R, rb+22); c.stroke();
  let lastDay = "", lastHx = -1e9;
  const hours = Math.max(1, Math.round(sim.hours)), every = W < 500 ? (hours > 8 ? 3 : 2) : (hours > 14 ? 2 : 1);
  m.bins.forEach((b, i) => {
    const r = sim.bins[i], prevT = i ? sim.bins[i-1].t : sim.t0 - 1;
    const h0 = Math.floor(prevT/H3), h1 = Math.floor(r.t/H3);
    if (h1 > h0 || i === 0) {
      const t = i ? h1*H3 : sim.t0, x = X(b.from), dt = new Date(t);
      c.strokeStyle = fg; c.beginPath(); c.moveTo(x, rb+18); c.lineTo(x, rb+26); c.stroke();
      if ((i === 0 || dt.getHours() % every === 0) && x - lastHx > (lastDay ? 40 : 70)) {
        const day = dt.toLocaleDateString("en-US", {weekday:"short"});
        const lab = (day !== lastDay ? day + " " : "") + fmtT(t, false).replace(":00", "");
        c.fillStyle = fg; c.textAlign = i === 0 ? "left" : "center"; c.fillText(lab, i === 0 ? x : x, rb+40);
        lastHx = x + (day !== lastDay ? 30 : 0); lastDay = day; c.textAlign = "left";
      }
    }
  });
}

/* Departure window heatmap: rows = departures, columns = 5-mile groups, color = worst level there. */
function drawWindow(cv, m, runs, selT0, opts = {}){
  CSSEL = document.documentElement; const {c, W, H} = setupCanvas(cv);
  const L = 92, R = 8, T = 6, B = 18, nR = runs.length, grp = 5;
  const nC = Math.ceil(m.bins.length/grp), cw = (W-L-R)/nC, rh = (H-T-B)/nR;
  const mono = cssv("--mono") || "monospace";
  c.font = `11px ${mono}`;
  let lastDay = "";
  runs.forEach((run, j) => {
    for (let k = 0; k < nC; k++) {
      let lv = 0; for (let i = k*grp; i < Math.min(m.bins.length, (k+1)*grp); i++) lv = Math.max(lv, run.bins[i].cl);
      c.fillStyle = colOf(run.nodata && lv <= 0 ? -1 : lv); c.fillRect(L + k*cw, T + j*rh, cw + .5, rh + .3);
    }
    const dt = new Date(run.t0), day = dt.toDateString();
    if (day !== lastDay) { lastDay = day; c.fillStyle = cssv("--fg"); c.fillText(dt.toLocaleDateString("en-US", {weekday:"short", month:"short", day:"numeric"}), 2, T + j*rh + 10);
      if (j) { c.fillStyle = cssv("--panel"); c.fillRect(L, T + j*rh, W-L-R, 2); } }
  });
  const sel = runs.findIndex(r => r.t0 === selT0);
  if (sel >= 0) { c.strokeStyle = cssv("--fg"); c.lineWidth = 2; c.strokeRect(L-1, T + sel*rh - 1, W-L-R+2, rh + 2); }
  c.fillStyle = cssv("--muted"); const mi = m.bins[m.bins.length-1].to;
  for (let x = 0; x <= mi; x += mi > 300 ? 100 : 50) c.fillText(x + " mi", L + (W-L-R)*x/mi - 8, H-4);
  return {rowAt: y => runs[Math.max(0, Math.min(nR-1, Math.floor((y-T)/rh)))]};
}

/* Alternative: one bar per departure hour, colored by worst level, height by risk score. */
function drawStrip(cv, runs, selT0){
  CSSEL = document.documentElement; const {c, W, H} = setupCanvas(cv);
  const L = 8, R = 8, T = 8, B = 30, n = runs.length, bw = (W-L-R)/n;
  const finite = runs.filter(r => isFinite(r.score)).map(r => r.score), mx = Math.max(...finite, 1), mn = Math.min(...finite, 0);
  c.font = `11px ${cssv("--mono") || "monospace"}`;
  runs.forEach((r, i) => {
    const h = isFinite(r.score) ? 6 + (H-T-B-6)*(r.score-mn)/(mx-mn || 1) : H-T-B;
    c.fillStyle = colOf(r.nodata ? -1 : r.worst); c.fillRect(L + i*bw, H-B-h, Math.max(1, bw-.6), h);
    const dt = new Date(r.t0);
    if (dt.getHours() === 0) { c.fillStyle = cssv("--muted"); c.fillRect(L + i*bw, T, 1, H-B-T+4);
      c.fillStyle = cssv("--fg"); c.fillText(dt.toLocaleDateString("en-US", {weekday:"short", day:"numeric"}), L + i*bw + 3, H-14); }
    if (r.t0 === selT0) { c.strokeStyle = cssv("--fg"); c.lineWidth = 2; c.strokeRect(L + i*bw - 1, T, bw + 1, H-B-T); }
  });
  c.fillStyle = cssv("--muted"); c.fillText("taller = riskier trip · color = worst stretch · outlined = selected", L, H-2);
  return {runAt: x => runs[Math.max(0, Math.min(n-1, Math.floor((x-L)/bw)))]};
}

/* Alternative: calendar grid, days down, departure hour across. */
function drawCalendar(cv, runs, selT0){
  const {c, W, H} = setupCanvas(cv);
  const days = uniq(runs.map(r => new Date(r.t0).toDateString()));
  const L = 96, T = 18, R = 6, B = 4, cw = (W-L-R)/24, rh = (H-T-B)/days.length;
  c.font = `11px ${cssv("--mono") || "monospace"}`; c.fillStyle = cssv("--muted");
  for (let h = 0; h < 24; h += 3) c.fillText(fmtT(new Date(2026, 0, 1, h).getTime(), false).replace(":00", ""), L + h*cw, 12);
  runs.forEach(r => {
    const dt = new Date(r.t0), j = days.indexOf(dt.toDateString()), h = dt.getHours();
    c.fillStyle = colOf(r.nodata ? -1 : r.worst); c.fillRect(L + h*cw + 1, T + j*rh + 1, cw - 2, rh - 2);
    if (r.t0 === selT0) { c.strokeStyle = cssv("--fg"); c.lineWidth = 2; c.strokeRect(L + h*cw, T + j*rh, cw, rh); }
  });
  c.fillStyle = cssv("--fg");
  days.forEach((d, j) => c.fillText(new Date(d).toLocaleDateString("en-US", {weekday:"short", month:"short", day:"numeric"}), 2, T + j*rh + rh/2 + 4));
}
