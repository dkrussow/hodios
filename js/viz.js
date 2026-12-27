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
  if (layer === "support") return r && r.sl != null ? r.sl : bin.sl ?? -1;
  if (!r || r.nodata) return -1;
  return layer === "weather" ? r.wl : layer === "wind" ? r.wd : Math.max(r.cl, bin.gl);   // All risks includes grade
}
const colOf = lv => lv < 0 ? NODATA : LV_COL[lv];
function mixHex(a, b, f){ const p = h => [1, 3, 5].map(i => parseInt(h.slice(i, i+2), 16)), x = p(a), y = p(b);
  return "#" + x.map((v, i) => Math.round(v*(1-f) + y[i]*f).toString(16).padStart(2, "0")).join(""); }

/* style: "line" (colored line), "ribbon" (grade line + weather ribbon), "fill" (colored area).
   view: {m0, m1} mile range to show (zoom), marks: numbered hazard stretches [{n, from, to, lv}].
   Returns the drawing geometry so the page can place a cursor, a hover bubble and clickable marks. */
function drawProfile(cv, route, m, sim, layer, style = "line", labels = [], youMile = null, view = null, marks = []){
  CSSEL = cv; const {c, W, H} = setupCanvas(cv);
  const ribbon = style === "ribbon", RB = ribbon ? 16 : 0;
  const L = 40, R = 10, T = marks.length ? 30 : 18, B = 60 + RB, mi = route.d[route.d.length-1]/M_PER_MI;
  const v0 = view ? Math.max(0, view.m0) : 0, v1 = view ? Math.min(mi, view.m1) : mi, span = Math.max(.2, v1 - v0);
  const zoomed = span < mi*0.98;
  const zf = route.zf, n = route.d.length, dmi = i => route.d[i]/M_PER_MI;
  // sample range in view
  let i0 = 0; while (i0 < n-1 && dmi(i0+1) < v0) i0++;
  let i1 = n-1; while (i1 > 0 && dmi(i1-1) > v1) i1--;
  let lo = 1e9, hi = -1e9; for (let i = i0; i <= i1; i++) { lo = Math.min(lo, zf[i]); hi = Math.max(hi, zf[i]); }
  const rnd = (hi-lo) > 3000 ? 1000 : (hi-lo) > 1200 ? 500 : 200;
  lo = Math.floor((lo - rnd*.3)/rnd)*rnd; hi = Math.ceil((hi + rnd*.6)/rnd)*rnd;
  const X = x => L + (W-L-R)*(x-v0)/span, Y = z => T + (H-T-B)*(1-(z-lo)/(hi-lo)), base = H - B;
  const mono = cssv("--mono") || "monospace", muted = cssv("--muted"), line = cssv("--line"), fg = cssv("--fg");
  const binOf = mile => Math.max(0, Math.min(m.bins.length-1, m.bins.findIndex(b => b.to >= mile)));
  // grid
  c.font = `11px ${mono}`; c.fillStyle = muted; c.strokeStyle = line; c.lineWidth = 1;
  const ys = (hi-lo) > 5000 ? 2000 : (hi-lo) > 2400 ? 1000 : (hi-lo) > 1000 ? 500 : 200;
  for (let z = lo; z <= hi; z += ys) { c.beginPath(); c.moveTo(L, Y(z)); c.lineTo(W-R, Y(z)); c.stroke();
    c.fillText(ys < 1000 ? (z/1000).toFixed(1)+"k" : (z/1000)+"k ft", 2, Y(z)+4); }
  c.save(); c.beginPath(); c.rect(L, 0, W-L-R, H); c.clip();
  // night shading
  c.fillStyle = cssv("--night") || "rgba(40,60,90,.08)";
  m.bins.forEach((b, i) => { const r = sim.bins[i]; if (r && r.night && b.to >= v0 && b.from <= v1) c.fillRect(X(b.from), T, X(b.to)-X(b.from)+.6, base-T); });
  // per-sample level; zoomed in on grade, use each sample's own half-mile grade so the color sits exactly where the grade is
  const gs = m.veh.grade, sampleGL = i => { const g = m.veh.noGrade ? 0 : Math.abs(route.g5[i] || 0); return Math.min(m.veh.gradeMax ?? 3, g >= gs[2] ? 3 : g >= gs[1] ? 2 : g >= gs[0] ? 1 : 0); };
  const lvAt = i => { if (zoomed && (ribbon || layer === "grade") && span < 60) return sampleGL(i);
    const k = Math.min(m.bins.length-1, Math.floor(i/m.per)); return levelOf(ribbon ? "grade" : layer, m.bins[k], sim.bins[k]); };
  const stp = Math.max(1, Math.floor((i1-i0)/(W*1.3))), xs = i => X(dmi(i));
  const idx = []; for (let i = i0; i < i1; i += stp) idx.push(i); idx.push(i1);
  if (style === "fill") {
    // runs of one color as one shape each, in an opaque tint, so no seams show between samples
    const tint = {}; const tintOf = lv => tint[lv] || (tint[lv] = mixHex(colOf(lv), "#ffffff", .2));
    let k0 = 0;
    for (let k = 1; k <= idx.length-1; k++) {
      if (k < idx.length-1 && lvAt(idx[k]) === lvAt(idx[k0])) continue;
      c.fillStyle = tintOf(lvAt(idx[k0])); c.beginPath(); c.moveTo(xs(idx[k0]), base);
      for (let q = k0; q <= k; q++) c.lineTo(xs(idx[q]), Y(zf[idx[q]]));
      c.lineTo(xs(idx[k]), base); c.closePath(); c.fill(); k0 = k;
    } c.strokeStyle = fg; c.lineWidth = 1.2; c.beginPath(); idx.forEach((i, k) => k ? c.lineTo(xs(i), Y(zf[i])) : c.moveTo(xs(i), Y(zf[i]))); c.stroke();
  } else {
    c.beginPath(); c.moveTo(xs(i0), base); idx.forEach(i => c.lineTo(xs(i), Y(zf[i]))); c.lineTo(xs(i1), base); c.closePath();
    c.fillStyle = cssv("--terrain") || "rgba(120,130,125,.18)"; c.fill();
    c.lineWidth = 4; c.lineCap = "round";
    let prev = null; c.beginPath();
    for (const i of idx) {
      const lv = lvAt(i);
      if (lv !== prev && prev !== null) { c.lineTo(xs(i), Y(zf[i])); c.strokeStyle = colOf(prev); c.stroke(); c.beginPath(); }
      if (lv !== prev) c.moveTo(xs(i), Y(zf[i])); else c.lineTo(xs(i), Y(zf[i]));
      prev = lv;
    }
    c.strokeStyle = colOf(prev); c.stroke();
  }
  if (ribbon) m.bins.forEach((b, i) => { c.fillStyle = colOf(levelOf(layer === "grade" ? "combined" : layer, b, sim.bins[i])); c.fillRect(X(b.from), base+4, X(b.to)-X(b.from)+.6, RB-6); });
  // labels (passes, summits)
  c.font = `600 11px ${cssv("--body") || "sans-serif"}`; c.fillStyle = fg; c.textAlign = "center";
  let lastX = -1e9;
  for (const lb of labels) { if (lb.mile < v0 || lb.mile > v1) continue; const x = X(lb.mile), y = Y(lb.z); if (x - lastX < 70) continue; lastX = x;
    c.beginPath(); c.arc(x, y, 2.5, 0, 7); c.fill(); c.fillText(lb.name, Math.min(W-40, Math.max(40, x)), Math.max(T+11, y-7)); }
  c.textAlign = "left";
  if (youMile != null) { let k = 0; while (k < n-1 && dmi(k) < youMile) k++;
    c.fillStyle = cssv("--accent") || "#1f6f5c"; c.beginPath(); c.arc(xs(k), Y(zf[k]), 7, 0, 7); c.fill(); c.strokeStyle = "#fff"; c.lineWidth = 2; c.stroke(); c.lineWidth = 1; }
  c.restore();
  // numbered hazard marks above the profile, with a bracket under the stretch
  const hits = [];
  c.font = `700 11px ${cssv("--body") || "sans-serif"}`; c.textAlign = "center";
  for (const mk of marks) {
    if (mk.to < v0 || mk.from > v1) continue;
    const xa = Math.max(L, X(mk.from)), xb = Math.min(W-R, X(mk.to)), x = (xa + xb)/2, y = 13;
    c.strokeStyle = colOf(mk.lv); c.lineWidth = 3; c.beginPath(); c.moveTo(xa, T-4); c.lineTo(xb, T-4); c.stroke();
    c.fillStyle = colOf(mk.lv); c.beginPath(); c.arc(x, y, 10, 0, 7); c.fill(); c.strokeStyle = "#fff"; c.lineWidth = 2; c.stroke();
    c.fillStyle = "#fff"; c.fillText(String(mk.n), x, y+4);
    hits.push({x, y, r:13, mk});
  }
  c.textAlign = "left"; c.lineWidth = 1;
  // mile axis and clock ruler
  const rb = base + RB;
  c.font = `11px ${mono}`; c.fillStyle = muted;
  const step = span > 300 ? 100 : span > 120 ? 50 : span > 50 ? 20 : span > 20 ? 5 : span > 8 ? 2 : span > 3 ? 1 : .5;
  for (let x = Math.ceil(v0/step)*step; x <= v1 + 1e-6; x += step) c.fillText((step < 1 ? x.toFixed(1) : x) + " mi", X(x)-10, rb + 13);
  c.strokeStyle = fg; c.beginPath(); c.moveTo(L, rb+22); c.lineTo(W-R, rb+22); c.stroke();
  let lastDay = "", lastHx = -1e9;
  const bA = binOf(v0), bB = binOf(v1), hours = Math.max(1, Math.round((sim.bins[bB].t - sim.bins[bA].t)/H3));
  const every = W < 500 ? (hours > 8 ? 3 : 2) : (hours > 14 ? 2 : 1);
  for (let i = bA; i <= bB; i++) {
    const b = m.bins[i], r = sim.bins[i], prevT = i > bA ? sim.bins[i-1].t : -1;
    const h0 = Math.floor(prevT/H3), h1 = Math.floor(r.t/H3);
    if (h1 > h0 || i === bA) {
      const t = i > bA ? h1*H3 : r.t, x = i > bA ? X(b.from) : L, dt = new Date(t);
      c.strokeStyle = fg; c.beginPath(); c.moveTo(x, rb+18); c.lineTo(x, rb+26); c.stroke();
      if ((i === bA || dt.getHours() % every === 0) && x - lastHx > (lastDay ? 40 : 70)) {
        const day = dt.toLocaleDateString("en-US", {weekday:"short"});
        const lab = (day !== lastDay ? day + " " : "") + (i === bA ? fmtT(t, false) : fmtT(t, false).replace(":00", ""));
        c.fillStyle = fg; c.textAlign = i === bA ? "left" : "center"; c.fillText(lab, x, rb+40);
        lastHx = x + (day !== lastDay ? 30 : 0); lastDay = day; c.textAlign = "left";
      }
    }
  }
  return {W, H, L, R, T, base, rb, v0, v1, X, Y, hits, zoomed,
          toMile: px => Math.max(v0, Math.min(v1, v0 + (px-L)*span/(W-L-R))),
          zAt: mile => { let k = 0; while (k < n-1 && dmi(k) < mile) k++; return zf[k]; }};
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

const RISK_PARTS = [["time", "#b9c2bd", "driving time"], ["grade", "#9a7a4e", "grade"], ["weather", "#3d7ab8", "weather and wind"], ["support", "#7d5fa8", "gas, chargers, help"]];
/* One bar per departure hour. Height = driving hours (no stops), color = worst stretch on that trip. */
function drawStrip(cv, runs, selT0, mode = "hours"){
  const risk = mode === "risk", val = r => risk ? (isFinite(r.score) ? r.score : NaN) : r.hours;
  CSSEL = document.documentElement; const {c, W, H} = setupCanvas(cv);
  const L = 40, R = 8, T = 26, B = 34, n = runs.length, bw = (W-L-R)/n;
  const hrs = runs.map(val).filter(isFinite);
  const mn = risk ? 0 : Math.max(0, Math.floor(Math.min(...hrs) - 1)), mx = risk ? Math.max(1, Math.ceil(Math.max(...hrs)/10)*10) : Math.ceil(Math.max(...hrs));
  const Y = h => H-B - (H-T-B)*(h-mn)/Math.max(1, mx-mn);
  const mono = cssv("--mono") || "monospace"; c.font = `11px ${mono}`;
  const st = risk ? Math.max(10, Math.ceil(mx/5/10)*10) : mx - mn > 8 ? 2 : 1;
  c.strokeStyle = cssv("--line"); c.fillStyle = cssv("--muted"); c.lineWidth = 1;
  for (let h = Math.ceil(mn/st)*st; h <= mx; h += st) { c.beginPath(); c.moveTo(L, Y(h)); c.lineTo(W-R, Y(h)); c.stroke(); c.fillText(risk ? String(h) : h + " h", 4, Y(h)+4); }
  runs.forEach((r, i) => {
    const y = isFinite(val(r)) ? Y(val(r)) : T;
    if (risk && r.parts && isFinite(r.score)) {
      // stacked: driving time, grade, weather, support; a cap in the worst-stretch color on top
      let y0 = H-B; for (const [k, col] of RISK_PARTS) { const h = Y(0) - Y(r.parts[k] || 0); if (h <= 0) continue;
        c.fillStyle = col; c.fillRect(L + i*bw, y0 - h, Math.max(1, bw-.6), h); y0 -= h; }
      c.fillStyle = colOf(r.worst); c.fillRect(L + i*bw, Math.max(T, y - 4), Math.max(1, bw-.6), 4);
    } else { c.fillStyle = colOf(r.nodata ? -1 : r.worst); c.fillRect(L + i*bw, y, Math.max(1, bw-.6), H-B-y); }
    const dt = new Date(r.t0);
    if (dt.getHours() === 0) { c.fillStyle = cssv("--muted"); c.fillRect(L + i*bw, T, 1, H-B-T+4);
      c.fillStyle = cssv("--fg"); c.fillText(dt.toLocaleDateString("en-US", {weekday:"short", day:"numeric"}), L + i*bw + 3, H-B+14); }
  });
  const sel = runs.findIndex(r => r.t0 === selT0);
  if (sel >= 0) { const r = runs[sel], y = isFinite(val(r)) ? Y(val(r)) : T; c.strokeStyle = cssv("--fg"); c.lineWidth = 2; c.strokeRect(L + sel*bw - 1, y - 1, bw + 1, H-B-y+1);
    c.font = `700 12px ${mono}`; const lab = risk ? (isFinite(r.score) ? "risk " + Math.round(r.score) : "no data") : fmtDur(r.hours), tw = c.measureText(lab).width + 10;
    const lx = Math.max(L, Math.min(W-R-tw, L + sel*bw + bw/2 - tw/2)), ly = Math.max(0, y - 22);
    c.fillStyle = cssv("--fg"); c.fillRect(lx, ly, tw, 17); c.fillStyle = cssv("--panel") || "#fff"; c.fillText(lab, lx + 5, ly + 13); }
  c.font = `11px ${mono}`; c.fillStyle = cssv("--muted");
  if (risk) { let x = L; for (const [k, col, name] of RISK_PARTS) { c.fillStyle = col; c.fillRect(x, H-12, 10, 10); c.fillStyle = cssv("--muted"); c.fillText(name, x + 14, H-3); x += c.measureText(name).width + 30; }
    c.fillText("· top edge = worst stretch", x, H-3); }
  else c.fillText(risk ? "" : "bar height = driving hours, no stops · color = worst stretch · outlined = selected", L, H-3);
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
