/* Hodios road bar: a yellow bar under the warnings (trip page) and near the top of driver mode when a road on the route
   is closed or chain control is in force at the time you'd get there, with a link to that state's official road
   conditions site and a reroute suggestion when a road is closed. In driver mode the closures and chain controls are
   re-read every 10 minutes (the feeds are small), as well as on Refresh, and anything new since the last check is marked NEW.
   Also: colors for the reason text on the information cards (chains yellow, what made a stretch Caution or Warning
   orange or red, truck-only chain rules plain). */
"use strict";

/* Official current road conditions, by state. */
const ROAD_SITES = {
  CA:["Caltrans QuickMap", "https://quickmap.dot.ca.gov/"], NV:["NVroads", "https://www.nvroads.com/"],
  OR:["TripCheck", "https://www.tripcheck.com/"], WA:["WSDOT travel map", "https://wsdot.com/travel/real-time/map/"],
  ID:["Idaho 511", "https://511.idaho.gov/"], UT:["UDOT Traffic", "https://udottraffic.utah.gov/"],
  AZ:["AZ511", "https://az511.gov/"], NM:["NMRoads", "https://nmroads.com/"], CO:["COtrip", "https://www.cotrip.org/"],
  WY:["WYDOT road info", "https://www.wyoroad.info/"], MT:["MDT travel info", "https://www.mdt.mt.gov/travinfo/"],
};
/* The western state a point is in (rough borders, good to a few miles; enough to pick the right road site). */
function stateAt(p){
  const [la, lo] = p;
  if (la >= 46 && lo <= -116.92 && lo > -124.9) return "WA";
  if (la > 45.75 && la < 46 && lo < -119 && lo > -124.9) return "WA";
  if (la >= 42 && la < 46.3 && lo < -116.95 && lo > -124.7) return "OR";
  const mtEdge = la < 44.5 ? -111.05 : Math.max(-116.05, -113 - (la - 44.5)*1.25);
  if (la >= 42 && la < 49 && lo >= -117.05 && lo < mtEdge) return "ID";
  if (la >= 44.4 && la < 49 && lo >= mtEdge && lo < -104) return "MT";
  if (la >= 41 && la < 45 && lo >= -111.05 && lo < -104.05) return "WY";
  const nvEdge = la >= 39 ? -120 : Math.min(-114.6, -120 + (39 - la)*1.35);
  if (la < 42 && la > 32.5 && lo < nvEdge) return "CA";
  if (la >= 35 && la < 42 && lo >= nvEdge && lo < -114.04) return "NV";
  if (la >= 37 && la < 42 && lo >= -114.05 && lo < -109.05) return "UT";
  if (la >= 37 && la < 41 && lo >= -109.05 && lo < -102.05) return "CO";
  if (la >= 31.3 && la < 37 && lo >= -114.8 && lo < -109.05) return "AZ";
  if (la >= 31.3 && la < 37 && lo >= -109.05 && lo < -103) return "NM";
  return null;
}
/* States the route crosses, in order. */
function routeStates(route){
  const out = []; for (let i = 0; i < route.P.length; i += 25) { const s = stateAt(route.P[i]); if (s && !out.includes(s)) out.push(s); }
  return out;
}
const siteLinks = sts => sts.filter(s => ROAD_SITES[s]).map(s => `<a href="${ROAD_SITES[s][1]}" target="_blank" rel="noopener">${ROAD_SITES[s][0]} (${s})</a>`).join(" · ");

/* Closures and chain controls in force when you reach each mile, from mile index k0 on. Truck-only chain rules
   (MAX/MIN, doubles) and "carry chains" notices are left out: the bar is for a road that is shut or needs chains now. */
const CHAIN_REQ = /chains? (are )?required|chain controls? (are )?(in effect|required)|traction (tires|devices) (are )?required/i;
function roadAlerts(m, sim, k0 = 0){
  const out = new Map(), bound = f => /^(North|South|East|West)$/i.test(f || "") ? ` ${f.toLowerCase()}bound` : "";
  const add = (sev, txt, b, t, extra = {}) => { const key = sev + "|" + txt; if (!out.has(key)) out.set(key, {key, sev, txt, mile:b.from, t, st:stateAt(b.P), ...extra}); };
  for (let i = k0; i < m.bins.length; i++) {
    const b = m.bins[i], r = sim.bins[i]; if (!r) continue; const t = r.t;
    for (const a of b.adv || []) {
      const rt = a.route || (b.road || "").split(",")[0] || "Road", at = a.place ? ` near ${a.place}` : "";
      if (a.type === "closure" && t >= a.start && t <= a.end) {
        if (a.kind === "Full") add("closed", a.text || `${rt}${bound(a.flow)} closed${at}${a.work ? `, ${a.work.toLowerCase()}` : ""}${isFinite(a.end) ? `, until ${fmtT(a.end, false)}` : ""} (Caltrans)`, b, t);
        else if (CHAIN_REQ.test(a.text || "") && !/^carry chains/i.test(a.text)) add("chains", a.text, b, t);
      }
      if (a.type === "chains" && t <= a.fetchedAt + CC_HOURS*H3) {
        const rep = "";
        if (a.kind === "closed") add("closed", `${rt} closed at ${a.place}${rep}`, b, t);
        else if (a.kind === "held") add("closed", `All traffic held on ${rt} at ${a.place}${rep}`, b, t);
        else if (a.kind === "trailers") add("chains", `Trailers turned around on ${rt} at ${a.place}${rep}`, b, t);
        else if (!a.kind) { const key = `chains|cc|${a.status}|${rt}`, g = out.get(key);   // one line for all checkpoints of one control
          if (!g) out.set(key, {key, sev:"chains", mile:b.from, t, st:stateAt(b.P), places:[a.place], txt:`Chain control ${a.status} on ${rt} at ${a.place}${rep}`});
          else if (!g.places.includes(a.place)) { g.places.push(a.place);
            g.txt = `Chain control ${a.status} on ${rt}, ${g.places[0]} to ${a.place}`; } }
      }
    }
    // NWS Blizzard Warning: red for every vehicle, and listed in the bar too (Dave, Jan 1)
    if ((r.alerts || []).some(e => /Blizzard Warning/.test(e))) add("blizzard", `NWS Blizzard Warning${b.wp && b.wp.place ? ` near ${b.wp.place}` : ""}`, b, t, {});
    // Washington pass reports (hazards.js) only come through as reasons
    for (const w of r.why || []) if (/^WSDOT [^:]+:/.test(w)) {
      if (/\bclosed\b/i.test(w)) add("closed", w, b, t); else if (CHAIN_REQ.test(w) && !/vehicles over/i.test(w)) add("chains", w, b, t);
    }
  }
  const vals = [...out.values()], SEV_ORD = {closed:0, blizzard:1, chains:2};
  const bz = vals.filter(x => x.sev === "blizzard").sort((x, y) => x.mile - y.mile).slice(1);   // one blizzard line: where it starts
  return vals.filter(x => !bz.includes(x)).sort((x, y) => SEV_ORD[x.sev] - SEV_ORD[y.sev] || x.mile - y.mile);
}

/* A route option that avoids every closure. Driver mode: only one that passes near where you are now. */
function rerouteFor(here){
  if (!S.opts || S.opts.length < 2 || !S.m) return null;
  const vk = S.ctx && S.ctx.vk || vehKey(), cur = S.opts[S.sel]; let best = null;
  S.opts.forEach((o, j) => {
    if (j === S.sel || !o.route.adv) return;
    if (here && !o.route.P.some((q, i) => i % 3 === 0 && hav(q, here) < 2*M_PER_MI)) return;
    const m = optionModel(o, vk, S.m.veh), sm = simulate(m, S.sim.t0);
    if (roadAlerts(m, sm).some(x => x.sev === "closed")) return;
    const red = redMiles(m, sm);
    if (!best || red < best.red || (red === best.red && sm.hours < best.h)) best = {k:j, red, h:sm.hours, roads:o.route.roads.slice(0, 3).join(", ")};
  });
  if (best) best.extra = Math.round((best.h - S.sim.hours)*60);
  return best;
}

let roadSeen = null;   // keys shown at the last check, so anything new after a refresh can be marked NEW
function roadBarHTML(items, opts){
  const closed = items.filter(x => x.sev === "closed"), chains = items.filter(x => x.sev === "chains"), bliz = items.filter(x => x.sev === "blizzard");
  const parts = [closed.length && "road closed", bliz.length && "blizzard warning", chains.length && "chain controls"].filter(Boolean);
  const joined = parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts[parts.length-1] : parts[0] || "";
  const title = parts.length === 1 && chains.length ? "Chain control in effect ahead" : joined.charAt(0).toUpperCase() + joined.slice(1) + " ahead";
  const line = x => `<li>${opts.isNew(x) ? '<span class="rb-new">NEW</span> ' : ""}${x.txt} · mile ${x.mile.toFixed(0)}, ${fmtT(x.t, false)}</li>`;
  const shown = [...closed.slice(0, bliz.length ? 2 : 3), ...bliz, ...chains].slice(0, 3), more = items.length - shown.length;
  let rr = "";
  if (closed.length) {
    const alt = rerouteFor(opts.here);
    rr = alt ? `<p class="rb-rr"><b>Travel Buddha suggests route ${alt.k + 1}</b> (${alt.roads}): it avoids the closure${alt.extra > 0 ? `, about ${fmtDur(alt.extra/60)} longer` : ""}${alt.red >= .5 ? `, but has ${alt.red.toFixed(0)} mi of red` : ""}. <button type="button" class="btn sm" data-rr="${alt.k}">Use route ${alt.k + 1}</button></p>`
      : opts.driver ? `<p class="rb-rr">None of the planned routes avoid it from here. Check the state's road site below, or plan again from your location.</p>`
      : `<p class="rb-rr">None of the routes shown avoid it. <button type="button" class="btn sm" data-rr="find">Find a way around</button></p>`;
  }
  const sts = [...new Set([...items.map(x => x.st), ...opts.states].filter(Boolean))];
  return `<div class="rb-head">⚠ ${title}</div><ul>${shown.map(line).join("")}${more > 0 ? `<li>and ${more} more on the route</li>` : ""}</ul>${rr}` +
    (sts.length ? `<p class="rb-links">Current conditions: ${siteLinks(sts)}</p>` : "");
}
/* Fill one bar element. driver: from your mile on, with the live times. */
function renderRoadBar(el, linksEl, driver){
  if (!el || !S.m || !S.sim) return;
  const sim = driver && S.live ? S.live : S.sim, k0 = driver ? (S.dk || 0) : 0;
  const items = roadAlerts(S.m, sim, k0), pos = driver && typeof here !== "undefined" ? here : null;
  const keys = new Set(items.map(x => x.key)), loaded = !!(S.route && S.route.adv), prev = driver && loaded ? roadSeen : null;
  const states = driver ? [stateAt(S.m.bins[k0].P)].filter(Boolean) : routeStates(S.route);
  el.hidden = !items.length;
  if (items.length) {
    el.innerHTML = roadBarHTML(items, {driver, here: driver && S.dk > 0 ? pos : null, states, isNew:x => prev && !prev.has(x.key)});
    el.querySelectorAll("[data-rr]").forEach(btn => btn.onclick = () => {
      if (btn.dataset.rr === "find") { $("#reselect").click(); return; }
      S.fitted = false; selectOption(+btn.dataset.rr);
    });
    if (driver && prev && items.some(x => x.sev === "closed" && !prev.has(x.key)) && navigator.vibrate) navigator.vibrate([200, 100, 200]);
  }
  if (driver && loaded) roadSeen = keys;   // nothing is NEW until closures have loaded once
  if (linksEl) { linksEl.hidden = !!items.length || !states.length; linksEl.innerHTML = states.length ? `Official road conditions: ${siteLinks(states)}` : ""; }
  // a closure on the plan with no other option shown: look for a way around once, by itself, when planning has finished
  if (!driver && S.ctx && items.some(x => x.sev === "closed") && !rerouteFor(null) && !S.ctx.closureSearch &&
      !$("#go").disabled && !$("#reselect").disabled && (S.opts || []).every(o => o.route.adv || o.route.advFailed) && !Q.get("fixture")) {
    S.ctx.closureSearch = true; status("A road on this route is closed. Looking for a way around…"); setTimeout(() => $("#reselect").click(), 0);
  }
}
/* Opening driver mode starts fresh: only what changes while it is open is marked NEW. */
document.addEventListener("click", e => { if (e.target.closest && e.target.closest("#drive")) roadSeen = null; }, true);
/* Driver mode: re-read closures and chain controls every 10 minutes while it is open. */
setInterval(() => {
  if ($("#driver").hidden || !S.opts || !navigator.onLine || typeof ensureAdv !== "function") return;
  S.opts.forEach((o, j) => ensureAdv(o, true));
}, 10*60e3);

/* ---------- colored reason text on the information cards ---------- */
/* Class for one reason: "wc" chains (yellow), "w2" caution (orange), "w3" warning (red), "" plain. */
function whyClass(w, veh, lv = 0){
  const f = fireClass(w); if (f != null) return f;
  if (/Truck chain requirement|doubles turned around|chains required on vehicles over/i.test(w)) return "";
  if (/\bclosed\b|held at|traffic held|turned around|never with|don't go|Heavy snow|Freezing rain|Blizzard|Ice Storm|Snow Squall|Dust Storm Warning|Extreme Cold Warning|Flash Flood Warning|Avalanche Warning|Avalanche danger (warning|high|extreme)|fire on the route|Snow or ice on a|Poor conditions on a/i.test(w)) return "w3";
  if (/chain|\bR-?[123]\b|traction tires|traction devices/i.test(w)) return "wc";
  const g = w.match(/^Gusts (?:to )?(\d+)/);
  if (g) { const l = windLevel(veh || {}, +g[1], /crosswind/.test(w)); return l >= 3 ? "w3" : l === 2 ? "w2" : ""; }
  // general wind warnings and advisories are Minor without a trailer: plain text then
  if (/High Wind Warning|Wind Advisory/i.test(w)) return veh && veh.trailer ? (/Warning/.test(w) ? "w3" : "w2") : "";
  if (/Winter Storm Warning|Heavy rain|Avalanche|Blowing Dust|Freezing Fog|Freezing Spray|Flood Warning|Cold Weather Advisory|Wind Chill Warning|ice possible|Low visibility|\(unhealthy\)|very unhealthy|hazardous/i.test(w)) return "w2";
  const gr = w.match(/^(\d+(?:\.\d)?)% (grade|climb|downgrade)/);
  if (gr && veh) { const l = gradeLevel(veh, +gr[1]); return veh.noGrade ? (l ? "wc" : "") : l >= 3 ? "w3" : l === 2 ? "w2" : ""; }
  if (lv >= 2 && /mi between|gas stations? in|no cell signal|hospital/i.test(w) && !/notice only/.test(w)) return "w" + lv;
  return "";
}
/* Fires: within 1 mile of the route is a Warning (red text); farther is Minor (plain). Each gets a Watch Duty link. */
function fireClass(w){ const x = w.match(/ fire (on the route|(\d+(?:\.\d+)?) mi from the route)/); if (!x) return null;
  return x[2] == null || +x[2] <= FIRE_MI[0] ? "w3" : ""; }
const WATCH_DUTY = "https://app.watchduty.org/";
const whySpan = (w, veh, lv) => { const f = fireClass(w), c = f ?? whyClass(w, veh, lv), t = c ? `<span class="wt ${c}">${w}</span>` : w;
  return f == null ? t : `${t} <a class="wd-link" href="${WATCH_DUTY}" target="_blank" rel="noopener" title="Open Watch Duty and search for ${w.split(" fire ")[0].replace(/"/g, "")}">Watch Duty ↗</a>`; };
