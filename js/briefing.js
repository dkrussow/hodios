/* Hodios briefing: the short verdict and the hour-by-hour written trip briefing. */
"use strict";
const fmtT = (t, day = true) => new Date(t).toLocaleString("en-US",
  day ? {weekday:"short", month:"short", day:"numeric", hour:"numeric", minute:"2-digit", timeZoneName:"short"}
      : {hour:"numeric", minute:"2-digit"});
const fmtDur = h => { const m = Math.round(h*60); return `${Math.floor(m/60)} h ${String(m % 60).padStart(2,"0")} min`; };
const uniq = a => [...new Set(a)];
/* Merge "Gusts N mph ..." reasons into one line with the highest gust. */
function tidy(why){
  why = mergeFires(mergeChains(why));
  if (why.some(w => /^Chain control |Chain control likely|chains? required/i.test(w))) why = why.filter(w => !/^Truck chain requirement|^Trucks with doubles/.test(w));
  const lag = why.filter(w => /in of snow in the last 24/.test(w));
  why = why.filter(w => !/in of snow in the last 24/.test(w));
  if (lag.length) why.unshift(`${Math.max(...lag.map(w => +w.match(/\d+/)[0]))} in of snow in the last 24 hr; road may still be covered`);
  // support lines repeat for every mile with a different number ("nearest hospital about 31 mi", "32 mi"…): keep one, the worst
  const SUPX = /(nearest hospital about |^(?:Support: )?)(\d+)( mi (?:away|between (?:fast chargers|gas stations)))/;
  const sup = new Map(); why = why.filter(w => { const x = w.match(SUPX); if (!x || !/hospital|between/.test(w)) return true;
    const k = w.replace(SUPX, "$1#$3"), o = sup.get(k); if (!o || +x[2] > o.n) sup.set(k, {n:+x[2], w}); return false; });
  for (const [, o] of sup) why.push(o.w);
  const g = why.filter(w => /^Gusts /.test(w)), rest = uniq(why.filter(w => !/^Gusts /.test(w)));
  if (!g.length) return rest;
  const mx = Math.max(...g.map(w => +w.match(/\d+/)[0])), cross = g.some(w => /crosswind/.test(w)), head = g.some(w => /headwind/.test(w));
  return [...rest, `Gusts to ${mx} mph${cross ? " crosswind" : head ? " headwind" : ""}`];
}

/* A fire is reported once per mile with a slightly different distance ("5-3 fire 0.9 mi", "0.7 mi"…): keep one line per fire, the closest. */
const FIRE_RX = /^(.+?) fire (on the route|(\d+(?:\.\d+)?) mi from the route)(.*)$/;
function mergeFires(why){
  const best = new Map(), out = [];
  for (const w of why) {
    const x = w.match(FIRE_RX); if (!x) { out.push(w); continue; }
    const d = x[3] == null ? 0 : +x[3], o = best.get(x[1]);
    if (!o) { best.set(x[1], {d, w, at:out.length}); out.push(null); } else if (d < o.d) { o.d = d; o.w = w; }
  }
  for (const o of best.values()) out[o.at] = o.w;
  return out;
}
/* Caltrans lists every checkpoint of one chain control (Drum, Yuba Gap, Kingvale… Truckee): one line per status,
   "Chain control R-2, Drum to Truckee", trucks on their own plain line. */
function mergeChains(why){
  const RX = [[/^Chain control (\S+) at (.+)$()/, (s, pl) => `Chain control ${s}, ${pl}`],
              [/^Truck chain requirement (\S+) at (.+)$()/, (s, pl) => `Truck chain requirement ${s}, ${pl}`]];
  const groups = new Map(), out = [];
  for (const w of why) {
    const k = RX.findIndex(([rx]) => rx.test(w)); if (k < 0) { out.push(w); continue; }
    const [, s, place, t] = w.match(RX[k][0]), key = k + s;
    if (!groups.has(key)) { groups.set(key, {k, s, places:[], t, at:out.length, first:w}); out.push(null); }
    const g = groups.get(key); if (!g.places.includes(place)) g.places.push(place); g.t = t;
  }
  for (const g of groups.values()) out[g.at] = g.places.length < 2 ? g.first
    : RX[g.k][1](g.s, `${g.places[0]} to ${g.places[g.places.length-1]}`, g.places.length, g.t);
  return out;
}
/* Consecutive bins at or above a level, as stretches with places and times. */
function stretches(m, sim, minLevel, key = "cl"){
  const out = []; let cur = null;
  sim.bins.forEach((r, i) => {
    const b = m.bins[i];
    if (r[key] >= minLevel) {
      if (!cur || i > cur.last + 2) { cur = {first:i, last:i, from:b.from, to:b.to, t0:r.t, t1:r.t, lv:r[key], why:[], places:[]}; out.push(cur); }
      cur.last = i; cur.to = b.to; cur.t1 = r.t; cur.lv = Math.max(cur.lv, r[key]);
      cur.why.push(...r.why); if (b.wp.place) cur.places.push(b.wp.place);
    }
  });
  const pri = w => /closed|held|turned around|never with/i.test(w) ? 0 : 1;   // closures first: the short briefing shows only 3 reasons
  for (const s of out) { s.why = tidy(s.why).sort((a, b) => pri(a) - pri(b)); s.places = uniq(s.places); }
  return out;
}

/* Short reason text for the verdict box: no "Support:" prefix, no after-dark notes (night has its own line). */
const hiWhy = ws => ws.map(w => w.replace(/^Support: /, "").replace(/,? ?stricter (limits )?after dark/i, "").trim()).filter(w => w && !/^stricter/i.test(w));
function shortBriefing(m, sim){
  const lines = [], items = [];   // items: the same lines, split into level, highlighted reasons, and where/when, for the verdict box
  const lv = sim.worst;
  const day = t => new Date(t).toLocaleDateString("en-US", {weekday:"short"}), same = day(sim.t0) === day(sim.arrive);
  lines.push(`Leave ${day(sim.t0)} ${fmtT(sim.t0, false)}, arrive about ${same ? "" : day(sim.arrive) + " "}${fmtT(sim.arrive, false)} (${fmtDur(sim.hours)} driving).`); items.push({text:lines[0]});
  if (sim.nodata) { lines.push("Part of this trip is beyond the 7-day forecast."); items.push({text:lines[1]}); return {lv:-1, lines, items}; }
  const wlv = Math.max(...sim.bins.map(r => r.cl));   // weather, wind and support only; grade is listed on its own below
  const bad = stretches(m, sim, Math.max(2, wlv));
  if (wlv <= 1) { lines.push("No snow, ice or strong wind expected along the route" + (lv === 1 ? "; only minor weather (light gusts or rain)." : ".")); items.push({text:lines[lines.length-1]}); }
  for (const s of bad.slice(0, 3)) {
    lines.push(`${LEVEL[s.lv]}: ${s.why.slice(0, 3).join(", ")}, near ${s.places[0] || "mile " + s.from.toFixed(0)}` +
               ` (miles ${s.from.toFixed(0)}–${s.to.toFixed(0)}, ${fmtT(s.t0, false)}${fmtT(s.t1, false) !== fmtT(s.t0, false) ? "–" + fmtT(s.t1, false) : ""}).`);
    items.push({lv:s.lv, why:hiWhy(s.why), where:`near ${s.places[0] || "mile " + s.from.toFixed(0)}`,
                span:`miles ${s.from.toFixed(0)}–${s.to.toFixed(0)}, ${fmtT(s.t0, false)}${fmtT(s.t1, false) !== fmtT(s.t0, false) ? "–" + fmtT(s.t1, false) : ""}`}); }
  // steep grades that set the verdict get their own reason line (towing rule)
  const runs = []; let cur = null;
  m.bins.forEach(bn => { if (bn.gl >= 2) { if (!cur || bn.from > cur.to + 1) runs.push(cur = {from:bn.from, to:bn.to, gl:bn.gl, g:0, place:bn.wp.place, never:bn.never});
    cur.to = bn.to; cur.gl = Math.max(cur.gl, bn.gl); cur.g = Math.max(cur.g, Math.abs(bn.grade)); cur.never = cur.never || bn.never; } });
  runs.sort((x, y) => y.gl - x.gl || y.g - x.g);
  for (const r of runs.slice(0, 2)) if (r.gl >= Math.max(2, lv > wlv ? lv : 3)) {
    const w = r.never ? r.never + " (never with a trailer)" : `${r.g.toFixed(0)}% grade${m.veh.trailer ? " (towing)" : ""}`;
    lines.push(`${LEVEL[r.gl]}: ${w}, near ${r.place || "mile " + r.from.toFixed(0)} (miles ${r.from.toFixed(0)}–${r.to.toFixed(0)}).`);
    items.push({lv:r.gl, why:[w], where:`near ${r.place || "mile " + r.from.toFixed(0)}`, span:`miles ${r.from.toFixed(0)}–${r.to.toFixed(0)}`}); }
  // red that comes only from gaps in gas, chargers, help or signal: the same at any hour, so say so
  const fixed = lv >= 3 && Math.max(...sim.bins.map((r, i) => Math.max(r.wcl ?? r.cl, m.bins[i].gl))) < 3;
  if (fixed) { lines.push("The red on this route is from long gaps in gas, chargers, help or cell signal. Waiting won't change it: plan fuel and check-ins, or pick another route."); items.push({text:lines[lines.length-1]}); }
  if (sim.nightMi > 1) { lines.push(`${sim.nightMi.toFixed(0)} mi after dark.`); items.push({text:lines[lines.length-1]}); }
  return {lv, lines, items, fixed};
}

/* Two-hour blocks from departure: where you are, the high point, temperature, and what to expect. */
function fullBriefing(m, sim){
  const blocks = []; let cur = null;
  sim.bins.forEach((r, i) => {
    const b = m.bins[i], k = Math.floor((r.t - sim.t0)/(2*H3));
    if (!cur || cur.k !== k) { cur = {k, t0:r.t, t1:r.t, from:b.from, to:b.to, top:b, rs:[], bs:[]}; blocks.push(cur); }
    cur.t1 = r.t; cur.to = b.to; if (b.z > cur.top.z) cur.top = b; cur.rs.push(r); cur.bs.push(b);
  });
  return blocks.map(bl => {
    const lv = Math.max(...bl.rs.map(r => r.cl));
    const temps = bl.rs.map(r => r.tF).filter(v => v != null), gusts = bl.rs.map(r => r.gust || 0);
    const steep = Math.max(...bl.bs.map(b => Math.abs(b.grade)));
    const placeA = bl.bs[0].wp.place, placeB = bl.bs[bl.bs.length-1].wp.place;
    const why = tidy(bl.rs.flatMap(r => r.why)).filter(w => !/^Gusts /.test(w));
    const parts = [];
    if (bl.top.z - bl.bs[0].z > 1500 || bl.top.z > 5000) parts.push(`top ${Math.round(bl.top.z).toLocaleString()} ft`);
    if (steep >= 5) parts.push(`grades to ${steep.toFixed(0)}%`);
    if (temps.length) parts.push(`${Math.min(...temps).toFixed(0)}–${Math.max(...temps).toFixed(0)}°F`);
    const cross = bl.rs.some(r => r.why.some(w => /crosswind/.test(w)));
    if (Math.max(...gusts) >= 25) parts.push(`gusts to ${Math.max(...gusts).toFixed(0)} mph${cross ? " (crosswind)" : ""}`);
    return {lv, when:`${fmtT(bl.t0, false)}–${fmtT(bl.t1, false)}`,
            where: placeA === placeB ? `near ${placeA}` : `${placeA} → ${placeB}`,
            miles:`miles ${bl.from.toFixed(0)}–${bl.to.toFixed(0)}`,
            text: (parts.length ? parts.join(", ").replace(/^./, c => c.toUpperCase()) + ". " : "") + (why.length ? why.slice(0, 3).join("; ") + "." : "No concerns.")};
  });
}

/* A few plain-word suggestions comparing departures. */
function suggestions(m, sim, best){
  const out = [];
  // waiting only helps with weather; gas, charger and no-signal gaps are the same at every hour
  const wxWorst = (r, i) => Math.max(r.wcl ?? r.cl, m.bins[i].gl);
  const simWx = Math.max(...sim.bins.map(wxWorst)), bestWx = best ? Math.max(...best.bins.map(wxWorst)) : 9;
  if (best && best.t0 !== sim.t0 && best.score < sim.score - 5 && bestWx < simWx)
    out.push(`Safer option: leave ${fmtT(best.t0)} (${LEVEL[best.worst]} at worst, arrive ${fmtT(best.arrive, false)}).`);
  const s = stretches(m, sim, 3, "wcl")[0];   // weather red only
  if (s && s.t0 - sim.t0 > 2*H3) out.push(`If you leave now, consider waiting before ${s.places[0] || "mile " + s.from.toFixed(0)} until conditions improve; check the slider for when it clears.`);
  if (m.veh.trailer && sim.bins.some(r => /Chain control/.test(r.why.join()))) out.push("Trailer: chain control expected. Wait it out or drop the trailer plan.");
  return out;
}
