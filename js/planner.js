/* Hodios planner: per-mile risk at the hour you reach each mile, the trip simulation for one departure,
   and the search for the best departure. Thresholds come from the owner's interview (README). */
"use strict";
const LEVEL = ["Clear","Minor","Caution","Warning"];
const LV_COL = ["#2e7d32","#c9a227","#e07b1a","#c0392b"], NODATA = "#a3aca7";
const VEH = {
  tow:    {label:"Towing a trailer",                    trailer:true,  grade:[5,6,8],  costing:"truck", range:200},
  // without a trailer a grade alone is never a Warning (Dave, Dec 29: steeper than 10% = Caution)
  tacoma: {label:"4WD high clearance (Toyota truck)",   trailer:false, grade:[6,8,10], costing:"auto", range:250, gradeMax:2},
  low:    {label:"2WD or low clearance (needs chains)", trailer:false, grade:[6,8,10], costing:"auto", range:300, chains:true, gradeMax:2},
  tesla:  {label:"Electric car",                        trailer:false, grade:[6,8,10], costing:"auto", range:200, ev:true, gradeMax:2},
};
/* Wind levels (Dave, Dec 29, full table answers). cross = the gust blows across the road.
   Towing: 25 mph Minor, 35 mph Caution (kept, the safer level), over 50 mph or a crosswind of 40+ Caution,
   60 mph or a crosswind over 50 mph Warning.
   No trailer: 60 mph or a crosswind over 50 mph Caution; otherwise Minor from 25 mph (electric car) or 35 mph (4WD, 2WD). */
const WIND_STEPS = [25, 35, 50, 60], WIND_CROSS = [40, 50];
function windLevel(veh, gust, cross = false){
  const severe = gust >= WIND_STEPS[3] || (cross && gust > WIND_CROSS[1]);
  if (veh.trailer) return severe ? 3 : gust >= WIND_STEPS[1] || (cross && gust >= WIND_CROSS[0]) ? 2 : gust >= WIND_STEPS[0] ? 1 : 0;
  return severe ? 2 : gust >= (veh.ev ? WIND_STEPS[0] : WIND_STEPS[1]) ? 1 : 0;
}
const H3 = 3600e3;

function bearing(a, b){
  const r = Math.PI/180, y = Math.sin((b[1]-a[1])*r)*Math.cos(b[0]*r),
        x = Math.cos(a[0]*r)*Math.sin(b[0]*r) - Math.sin(a[0]*r)*Math.cos(b[0]*r)*Math.cos((b[1]-a[1])*r);
  return (Math.atan2(y, x)/r + 360) % 360;
}
/* Sun elevation in degrees (NOAA approximation, good to ~0.5 deg). */
function sunAlt(lat, lon, t){
  const r = Math.PI/180, d = t/86400e3 - 10957.5, g = (357.529 + 0.98560028*d)*r, q = 280.459 + 0.98564736*d;
  const L = (q + 1.915*Math.sin(g) + 0.020*Math.sin(2*g))*r, e = (23.439 - 0.00000036*d)*r;
  const ra = Math.atan2(Math.cos(e)*Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e)*Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908*d) % 24, ha = (gmst*15 + lon)*r - ra;
  return Math.asin(Math.sin(lat*r)*Math.sin(dec) + Math.cos(lat*r)*Math.cos(dec)*Math.cos(ha))/r;
}

/* Split the route into 1-mile bins with grade, heading, base driving time and nearest forecast point. */
function buildModel(route, wx, veh){
  const {d, P, zf, g5, step} = route, n = d.length, bins = [];
  const spd = route.speeds; let s = 0;
  const per = Math.max(1, Math.round(M_PER_MI/step));
  for (let a = 0; a < n-1; a += per) {
    const b = Math.min(n-1, a+per);
    let g = 0, zmax = -1e9, sec = 0;
    for (let i = a; i < b; i++) {
      if (!isNaN(g5[i]) && Math.abs(g5[i]) > Math.abs(g)) g = g5[i];
      if (!isNaN(zf[i])) zmax = Math.max(zmax, zf[i]);
      while (s < spd.length-1 && spd[s+1][0] <= d[i]) s++;
      sec += (d[i+1]-d[i]) / spd[s][1];
    }
    const mid = (a+b) >> 1, mile = d[mid]/M_PER_MI;
    let wp = wx.pts[0]; for (const p of wx.pts) if (Math.abs(p.mile-mile) < Math.abs(wp.mile-mile)) wp = p;
    const noZ = zmax < -1e8;   // no elevation for this mile (USGS didn't answer): grade unknown, snow assumed
    const ag = Math.abs(g), gl = gradeLevel(veh, ag);
    const av = (wx.avy || []).find(z => P[mid][0] >= z.bbox[0] && P[mid][0] <= z.bbox[1] && P[mid][1] >= z.bbox[2] && P[mid][1] <= z.bbox[3] && inPoly(P[mid], z.polys)) || null;
    // never-road: a trailer never crosses CA-108 Sonora Pass, even with grade checks off
    const never = veh.trailer && NEVER_TRAILER.some(r => inBox(P[mid], r.box) && (!r.road || r.road.test(route.N[mid] || ""))) ? NEVER_TRAILER.find(r => inBox(P[mid], r.box)).name : null;
    bins.push({a, b, mile, from:d[a]/M_PER_MI, to:d[b]/M_PER_MI, P:P[mid], z:noZ ? NaN : zmax, noZ, grade:g, gl:never ? 3 : gl, never,
               head:bearing(P[a], P[b]), sec, wp, road:route.N[mid]||"", av});
  }
  if (veh.trailer) markTwisty(bins, route);
  const sup = typeof applySupport === "function" ? applySupport(bins, route, veh) : null;
  const cell = typeof applyCell === "function" ? applyCell(bins, route, veh) : null;
  if (typeof applyAdvisories === "function") applyAdvisories(bins, route);
  if (typeof applyHazards === "function") applyHazards(bins, route);
  // forecast end: the shortest forecast among points that have one (a point with no temperature series is a data gap, not "beyond 7 days")
  const ends = Object.values(wx.grids).map(gr => seriesEnd(gr.temperature)).filter(e => e > 0);
  const wxEnd = ends.length ? Math.min(...ends) : 0;
  return {bins, wx, veh, wxEnd, gaps:dataGaps(route, wx, bins), per, sup, cell, haz:route.haz || null, baseSec: bins.reduce((x, b) => x + b.sec, 0)};
}

/* Grade level for one mile. Towing, or "Check grades" ticked: the vehicle's steps (towing: 5% Minor, 6% Caution,
   steeper than 8% Warning (Dave, Dec 29); others 6% Minor, 8% Caution, never a Warning).
   Any other vehicle (grades not checked): steeper than 10% is a yellow notice only; nothing below that counts. */
function gradeLevel(veh, ag){
  if (veh.noGrade) return ag > 10 ? 2 : 0;
  return Math.min(veh.gradeMax ?? 3, ag > veh.grade[2] ? 3 : ag >= veh.grade[1] ? 2 : ag >= veh.grade[0] ? 1 : 0);
}
/* Steep, twisty mountain roads like the west side of CA-108 Sonora Pass (Dave, Dec 29): Warning with a trailer.
   A mile is steep and twisty when its grade is 7% or more and it has 2 or more tight turns (50 degrees within 60 m,
   a radius under about 70 m) or a hairpin (120 degrees within 150 m). Three such miles within 10 miles make the
   whole stretch between them a Warning. Checked on Sierra passes (Dec 29): Sonora Pass west side miles 26 to 42 and
   CA-4 near Ebbetts Pass are caught; I-80 Donner, US-50 Echo, CA-88 Carson, CA-89 Luther and CA-120 Tioga are not. */
const TWIST = {grade:7, tight:[50, 60], hair:[120, 150], need:3, win:10};
function markTwisty(bins, route){
  const {d, P} = route, n = d.length, hd = [];
  for (let i = 0; i < n-1; i++) hd.push(bearing(P[i], P[i+1]));
  const turn = (i, L) => { let s = 0; for (let j = i; j < n-2 && d[j+1]-d[i] < L; j++) s += ((hd[j+1]-hd[j]+540) % 360) - 180; return Math.abs(s); };
  const hit = [];
  bins.forEach((bn, k) => {
    if (bn.noZ || Math.abs(bn.grade) < TWIST.grade) return;
    let tight = 0, hair = 0, lt = -1e9, lh = -1e9;
    for (let i = bn.a; i < bn.b && i < n-2; i++) {
      if (d[i]-lt > 80 && turn(i, TWIST.tight[1]) >= TWIST.tight[0]) { tight++; lt = d[i]; }
      if (d[i]-lh > 200 && turn(i, TWIST.hair[1]) >= TWIST.hair[0]) { hair++; lh = d[i]; }
    }
    if (tight >= 2 || hair >= 1) hit.push(k);
  });
  for (let x = 0; x + TWIST.need - 1 < hit.length; x++) {
    const y = x + TWIST.need - 1;
    if (bins[hit[y]].mile - bins[hit[x]].mile > TWIST.win) continue;
    for (let k = hit[x]; k <= hit[y]; k++) if (!bins[k].never) { bins[k].never = "Steep, twisty mountain road"; bins[k].gl = 3; bins[k].twisty = true; }
  }
}
/* Roads a trailer must never use (Dave's never-roads). box = [latMin, latMax, lonMin, lonMax]. */
const NEVER_TRAILER = [{name:"CA-108 Sonora Pass", box:[38.22, 38.40, -119.85, -119.55], road:/108|Sonora/i}];
const inBox = (p, b) => p[0] >= b[0] && p[0] <= b[1] && p[1] >= b[2] && p[1] <= b[3];

/* Data that didn't load for this route. Missing data must never read as "clear", so each gap is told to the driver. */
function dataGaps(route, wx, bins){
  const out = [], n = bins.length;
  const noZ = bins.filter(b => b.noZ).length;
  if (noZ) out.push(`Elevation didn't load for ${noZ} of ${n} miles: grades there aren't checked and snow is assumed to reach the road.`);
  const pts = wx.pts || [], miss = k => pts.filter(p => { const g = wx.grids[p.grid]; return !g || !g[k] || !g[k].length; });
  const msg = (k, what) => { const m = miss(k); if (m.length) out.push(`NWS sent no ${what} forecast for ${m.length} of ${pts.length} points${m[0].place ? ` (e.g. near ${m[0].place})` : ""}; that part isn't checked.`); };
  msg("temperature", "temperature"); msg("snowfallAmount", "snowfall");
  const nw = pts.filter(p => { const g = wx.grids[p.grid]; return !g || (!(g.windGust || []).length && !(g.windSpeed || []).length); });
  if (nw.length) out.push(`NWS sent no wind forecast for ${nw.length} of ${pts.length} points; that part isn't checked.`);
  const adv = route.adv;
  if (adv && adv.failed && adv.failed.length) out.push(`Couldn't load ${adv.failed.join("; ")}. Check 511 / QuickMap before you go.`);
  if (route.advFailed) out.push("Couldn't load road closures and chain controls. Check 511 / QuickMap before you go.");
  const hz = route.haz;
  if (hz && hz.fires === null) out.push("Couldn't load wildfire perimeters (NIFC).");
  if (route.svcFailed) out.push("Couldn't load gas stations, chargers and hospitals; gaps between them aren't checked.");
  return out;
}

function alertsAt(wx, wp, t){
  return wx.alerts.filter(a => t >= a.onset && t < a.ends && a.ugc.some(z => z === wp.zone || z === wp.county));
}

/* Conditions in one bin at time t. Returns levels for the weather and wind layers plus plain-word reasons. */
function conditions(m, bin, t){
  const veh = m.veh, gr = m.wx.grids[bin.wp.grid];
  if (!gr || t >= m.wxEnd) return {nodata:true, wl:-1, wd:-1, cl:-1, slow:1, why:["Beyond the 7-day forecast"]};
  const tC = seriesAt(gr.temperature, t), tF = tC == null ? null : tC*9/5 + 32;
  // NWS snowfall is trusted. The snow level only softens it: well below the snow level AND above freezing, it falls as rain.
  // No snow level or no elevation for this mile: keep the snow.
  const snowLv = seriesAt(gr.snowLevel, t);
  const above = snowLv == null || isNaN(bin.z) || bin.z > snowLv*FT - 1000 || tF == null || tF <= 35;
  const snowHr = above ? (seriesAt(gr.snowfallAmount, t, true) || 0)/25.4 : 0;
  const snow6 = above ? seriesSum(gr.snowfallAmount, t-6*H3, t)/25.4 : 0;
  const snow12 = above ? seriesSum(gr.snowfallAmount, t-12*H3, t)/25.4 : 0;
  const snow24 = above ? seriesSum(gr.snowfallAmount, t-24*H3, t)/25.4 : 0;   // plow lag: big storms leave roads covered
  const rainHr = (seriesAt(gr.quantitativePrecipitation, t, true) || 0)/25.4;
  const ice = (seriesAt(gr.iceAccumulation, t, true) || 0);
  const vis = seriesAt(gr.visibility, t);
  const gust = ((seriesAt(gr.windGust, t) ?? seriesAt(gr.windSpeed, t)) || 0) * 0.621371;
  const wind = (seriesAt(gr.windSpeed, t) || 0) * 0.621371, dir = seriesAt(gr.windDirection, t);
  const why = []; let wl = 0, wd = 0, slow = 1;
  const cold = tF != null && tF <= 34;
  const heavy = snowHr >= 1 || snow6 >= 4;
  const lag = snow24 >= 6 && snow12 < 2 && snowHr < 0.1;
  const chains = cold && (snowHr >= 0.1 || snow6 >= 0.5 || snow12 >= 2 || snow24 >= 6);
  if (ice > 0) { wl = 3; why.push("Freezing rain"); slow = Math.min(slow, .6); }
  if (heavy) { wl = 3; why.push(`Heavy snow, ${snowHr >= 1 ? snowHr.toFixed(1)+" in/hr" : snow6.toFixed(0)+" in in 6 hr"}`); slow = Math.min(slow, .55); }
  if (chains) {
    if (lag) why.push(`${snow24.toFixed(0)} in of snow in the last 24 hr; road may still be covered`);
    if (veh.trailer) { wl = 3; why.push("Chain control likely (trailer: don't go)"); }
    else if (veh.chains) { wl = 3; why.push("Chain control likely (2WD or low clearance: chains required)"); }
    else if (veh.ev) { wl = 3; why.push("Chain control likely (electric car: chains may be required)"); }   // Dave, Dec 29: Warning for 2WD and electric, Caution for 4WD
    else { wl = Math.max(wl, 2); why.push("Chain control likely (4WD/AWD OK, slower)"); }
    slow = Math.min(slow, .7);
  } else if (snowHr > 0.02) { wl = Math.max(wl, veh.trailer || veh.chains ? 2 : 1); why.push("Light snow"); slow = Math.min(slow, .85); }   // Caution towing or 2WD (Dave, Dec 29)
  if (!chains && !snowHr && cold && rainHr > 0.01) { wl = Math.max(wl, 2); why.push(`Wet road at ${tF.toFixed(0)}°F, ice possible`); }
  const rainLv = !cold && rainHr >= .15 ? 2 : 0;   // heavy rain = Caution (Dave, Dec 29); on its own it doesn't make a steep grade a Warning
  if (rainLv) why.push("Heavy rain");
  if (vis != null && vis < 400) { wl = Math.max(wl, 2); why.push("Low visibility"); }
  const slick = ice > 0 || heavy || chains || snowHr > 0.02 || (cold && rainHr > 0.01);   // something on the road, not just fog
  for (const a of alertsAt(m.wx, bin.wp, t)) {
    const e = a.event;
    if (/Coastal Flood|Lakeshore Flood|Beach Hazards|Hydrologic|Flood Advisory|Flood Watch|Flood Statement/.test(e) && !/Flash Flood/.test(e)) continue;   // roads are rarely affected (Dave, Dec 31); Flood Warning and flash flood alerts still count
    if (/Lake Wind/.test(e)) { if (veh.trailer) { wd = Math.max(wd, 1); why.push("NWS " + e); } }
    else if (/Blizzard Warning|Ice Storm Warning|Snow Squall|Dust Storm Warning|Extreme Cold Warning|Flash Flood Warning/.test(e)) { wl = 3; why.push("NWS " + e); }
    else if (/Winter Storm Warning/.test(e)) { wl = Math.max(wl, 2); why.push("NWS " + e); }   // Caution; the snow itself still raises chains or heavy snow
    else if (/Avalanche Warning/.test(e)) { wl = 3; why.push("NWS " + e); }
    else if (/Avalanche/.test(e)) { wl = Math.max(wl, 2); why.push("NWS " + e); }
    else if (/Blowing Dust|Dust Advisory|Freezing Fog|Freezing Spray|Flood Warning|Cold Weather Advisory|Wind Chill Warning/.test(e)) { wl = Math.max(wl, 2); why.push("NWS " + e); }
    else if (/Winter Storm Watch|Blizzard Watch|Ice Storm Watch|Winter Weather Advisory|Freeze|Dense Fog|Flash Flood Watch|Wind Chill/.test(e)) { wl = Math.max(wl, 1); why.push("NWS " + e); }
    else if (/High Wind Watch|Extreme Wind Watch/.test(e)) { wd = Math.max(wd, 1); why.push("NWS " + e); }
    else if (/Extreme Wind/.test(e)) { wd = Math.max(wd, veh.trailer ? 3 : 2); why.push("NWS " + e); }
    // general wind warnings and advisories are Minor without a trailer (Dave, Dec 29)
    else if (/High Wind Warning/.test(e)) { wd = Math.max(wd, veh.trailer ? 3 : 1); why.push("NWS " + e); }
    else if (/Wind Advisory/.test(e)) { wd = Math.max(wd, veh.trailer ? 2 : 1); why.push("NWS " + e); }
  }
  // Caltrans closures and chain controls on this mile
  if (bin.adv) { const a = advisoryAt(veh, bin, t); if (a.lv) { wl = Math.max(wl, a.lv); if (a.lv >= 3) why.unshift(...a.why); else why.push(...a.why); if (a.lv >= 3) slow = Math.min(slow, .7); } }
  // wildfire near the route, smoke at the hour you get there, Washington pass restrictions (hazards.js)
  if (typeof hazardAt === "function" && (bin.hz || m.haz)) { const h = hazardAt(m, bin, t); if (h.lv) { wl = Math.max(wl, h.lv); why.push(...h.why); } }
  // avalanche center danger while its forecast is valid: High, Extreme or an avalanche warning = red
  const av = bin.av;
  if (av && t >= av.start - 12*H3 && t <= av.end) {
    if (av.level >= 4 || av.warning) { wl = 3; why.push(`Avalanche danger ${av.warning ? "warning" : av.danger} (${av.name})`); }
    else if (av.level === 3) { wl = Math.max(wl, 1); why.push(`Avalanche danger considerable (${av.name})`); }
  }
  let lvw = 0;
  let cross = 0, headw = 0;
  if (dir != null) { const ang = (dir - bin.head) * Math.PI/180; cross = Math.abs(Math.sin(ang)); headw = Math.cos(ang); }
  lvw = windLevel(veh, gust, cross > .7);
  if (lvw) why.push(`Gusts ${gust.toFixed(0)} mph${cross > .7 ? " crosswind" : headw > .5 ? " headwind" : ""}`);
  wd = Math.max(wd, lvw);
  if (wd >= 3) slow = Math.min(slow, .85);
  const night = sunAlt(bin.P[0], bin.P[1], t) < -0.83;
  const wlGrade = wl; wl = Math.max(wl, rainLv);
  // snow on an 8% grade without a trailer = Caution (Dave, Dec 29), even with "Check grades" off
  const snowy = heavy || chains || snowHr > 0.02 || ice > 0;
  if (!veh.trailer && snowy && Math.abs(bin.grade) >= 8 && wl < 2) { wl = 2; why.push(`Snow on a ${Math.abs(bin.grade).toFixed(0)}% grade`); }
  let cl = Math.max(wl, wd);
  if (wlGrade >= 2 && bin.gl >= 2 && !bin.never) { cl = 3; why.push(slick ? `Snow or ice on a ${Math.abs(bin.grade).toFixed(0)}% grade` : `Poor conditions on a ${Math.abs(bin.grade).toFixed(0)}% grade`); }
  if (bin.never) why.push(`${bin.never}: never with a trailer`);
  const alerts = alertsAt(m.wx, bin.wp, t).map(a => a.event);
  return {wl, wd, cl, slow, night, why, tF, gust, wind, dir, cross, headw, snowHr, snow6, snow12, snow24, rainHr, vis, ice, alerts};
}

/* Drive the route from departure t0, mile by mile, slowing for weather. */
function simulate(m, t0){
  let t = t0, score = 0, nodata = false, nightMi = 0; const parts = {weather:0, support:0, grade:0};
  const out = m.bins.map(bin => {
    const c = conditions(m, bin, t);
    const r = {t, ...c};
    if (c.nodata) nodata = true;
    else {
      const mi = bin.to - bin.from, W = [0, 1, 3, 12], wcl = c.cl;
      // support (gas, chargers, help), stricter when the weather is bad or it is dark; per-kind levels for the route search
      r.wcl = wcl; r.wxNoWind = c.cl > Math.max(c.wl, c.wd) ? c.cl : c.wl; r.sg = 0; r.se = 0; r.sc = 0;
      if (bin.sv && m.sup) { const s = supportAt(m.sup, bin.sv, c.cl >= 2 ? "weather" : c.night ? "dark" : null); r.sl = s.lv;
        r.sg = s.lg; r.se = s.le;
        if (s.scored > r.cl) { r.cl = s.scored; r.why = [...s.why.map(w => "Support: " + w), ...r.why]; } }
      // cell signal (Dave's limits: 30 mi without signal = Caution, over 50 = Warning), tightened the same way
      // bad weather for cell gaps (Dave, Dec 29): snow, any NWS alert, heavy rain, or weather Caution or worse
      const wxBad = c.cl >= 2 || c.snowHr > 0.02 || c.rainHr >= .15 || (c.alerts && c.alerts.length);
      if (bin.cg && m.cell) { const k = cellLevel(m.veh, bin, wxBad ? "weather" : c.night ? "dark" : null); r.sl = Math.max(r.sl ?? 0, k.lv);
        r.sc = k.scored; if (k.scored > r.cl) r.cl = k.scored; if (k.scored) r.why = [...k.why.map(w => "Support: " + w), ...r.why]; }
      parts.weather += mi*W[wcl]; parts.support += mi*(W[r.cl] - W[wcl]); parts.grade += mi*W[Math.max(0, bin.gl - 1)]*.5;
      score += mi*W[r.cl]; if (c.night) nightMi += mi;
    }
    t += 1000 * bin.sec / c.slow;
    return r;
  });
  const hours = (t - t0)/H3;
  score += hours*0.6 + nightMi*0.01 + parts.grade;   // night alone is advisory only, never a reason to wait; grade is the same at every hour
  parts.time = hours*0.6 + nightMi*0.01;
  const worst = Math.max(...out.map((r, i) => Math.max(r.cl, m.bins[i].gl)));   // grade counts toward the worst stretch
  return {t0, arrive:t, hours, bins:out, score: nodata ? Infinity : score, worst, nodata, nightMi, parts};
}

/* Every hour from the next whole hour to the last departure the forecast covers. */
function candidates(m, from = Date.now(), to = Infinity){
  const out = [], start = Math.ceil(from/H3)*H3;
  for (let t = start; t + m.baseSec*1000 < m.wxEnd && t <= to; t += H3) out.push(t);
  return out;
}
/* opts: {mode:"depart"|"arrive", earliest, latest, arriveBy} */
function bestTime(m, opts = {}){
  const runs = candidates(m, opts.earliest || Date.now(), opts.latest || Infinity).map(t => simulate(m, t))
    .filter(r => !r.nodata && (opts.mode !== "arrive" || !opts.arriveBy || r.arrive <= opts.arriveBy));
  if (!runs.length) return null;
  if (opts.mode === "arrive" && opts.arriveBy) {           // among the safest, leave as late as possible
    const lo = Math.min(...runs.map(r => r.score));
    return runs.filter(r => r.score <= lo*1.1 + 1).sort((a, b) => b.t0 - a.t0)[0];
  }
  return runs.reduce((a, b) => b.score < a.score ? b : a);
}
