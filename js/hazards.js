/* Hodios hazards: wildfire perimeters near the route (NIFC / WFIGS current perimeters), smoke from the air-quality
   forecast at the hour you get there (Open-Meteo, US AQI), and Washington mountain pass restrictions (WSDOT).
   Rules (study of Dec 26, approved by Dave): a fire perimeter on or within 1 mi of the route = Warning, within 10 mi
   = Minor; AQI 151+ (unhealthy) = Caution, 101–150 = Minor. WSDOT: closed = Warning; chains required = Warning
   with a trailer or 2WD, Caution for 4WD/AWD; traction tires required = Warning with a trailer or 2WD (like R-1),
   Minor otherwise; traction tires advised = Minor. A WSDOT report is assumed to hold 6 hours, like Caltrans. */
"use strict";
const NIFC = "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query";
const AQ_API = "https://air-quality-api.open-meteo.com/v1/air-quality";
const WSDOT_CODE = "177321aa-06da-4fef-a982-70f0e0bf2174";   // free WSDOT Traveler API code (Dave's; fine to publish)
const WSDOT_PASS = "https://wsdot.wa.gov/Traffic/api/MountainPassConditions/MountainPassConditionsREST.svc/GetMountainPassConditionsAsJson";
const FIRE_MI = [1, 10], HAZ_HOURS = 6;

function routeBox(route, pad){
  let a = 90, b = 180, c = -90, d = -180;
  for (let i = 0; i < route.P.length; i += 10) { const [la, lo] = route.P[i]; a = Math.min(a, la); c = Math.max(c, la); b = Math.min(b, lo); d = Math.max(d, lo); }
  return [a - pad, b - pad*1.3, c + pad, d + pad*1.3];
}
async function fetchFires(route){
  const [s, w, n, e] = routeBox(route, .2);
  const q = new URLSearchParams({where:"1=1", geometry:`${w},${s},${e},${n}`, geometryType:"esriGeometryEnvelope", inSR:"4326", outSR:"4326",
    spatialRel:"esriSpatialRelIntersects", outFields:"poly_IncidentName,poly_GISAcres,attr_PercentContained,attr_ModifiedOnDateTime_dt",
    maxAllowableOffset:"0.002", f:"geojson"});
  const j = await (await fetch(NIFC + "?" + q)).json();
  return (j.features || []).filter(f => f.geometry).map(f => ({name:noTags(f.properties.poly_IncidentName || "Fire"), acres:f.properties.poly_GISAcres,
    contained:f.properties.attr_PercentContained, polys:f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates}));
}
async function fetchAQ(route, wx){
  const pts = wx.pts; if (!pts.length) return null;
  const q = new URLSearchParams({latitude:pts.map(p => p.lat.toFixed(3)).join(","), longitude:pts.map(p => p.lon.toFixed(3)).join(","),
    hourly:"us_aqi", forecast_days:"5", timezone:"GMT"});
  let j = await (await fetch(AQ_API + "?" + q)).json(); if (!Array.isArray(j)) j = [j];
  return j.map(r => ({t:r.hourly.time.map(s => Date.parse(s + "Z")), v:r.hourly.us_aqi}));
}
/* JSONP: WSDOT's JSON answers without CORS headers, but supports a callback. */
function jsonp(url){
  return new Promise((ok, no) => { const cb = "hodiosCb" + Math.random().toString(36).slice(2), s = document.createElement("script");
    const tm = setTimeout(() => { delete window[cb]; s.remove(); no(new Error("timeout")); }, 20000);
    window[cb] = d => { clearTimeout(tm); delete window[cb]; s.remove(); ok(d); };
    s.src = url + (url.includes("?") ? "&" : "?") + "callback=" + cb; s.onerror = () => { clearTimeout(tm); delete window[cb]; s.remove(); no(new Error("load")); };
    document.head.append(s); });
}
async function fetchWAPasses(route){
  const inWA = route.P.some((p, i) => i % 40 === 0 && p[0] > 45.5 && p[1] < -116.9);
  if (!inWA || typeof document === "undefined") return [];
  const j = await jsonp(`${WSDOT_PASS}?AccessCode=${WSDOT_CODE}`);
  return (j || []).map(p => ({name:noTags(p.MountainPassName.replace(/\s+/g, " ")), p:[p.Latitude, p.Longitude], cond:noTags((p.RoadCondition || "").trim()),
    updated:+((p.DateUpdated || "").match(/\d{10,}/) || [Date.now()])[0],
    rs:[p.RestrictionOne, p.RestrictionTwo].filter(r => r && r.RestrictionText).map(r => ({dir:r.TravelDirection, text:noTags(r.RestrictionText)}))}));
}
/* All three, each allowed to fail on its own (a missing feed just shows nothing). */
async function fetchHazards(route, wx){
  const [fires, aq, wa] = await Promise.all([fetchFires(route).catch(e => { console.warn("fires", e); return null; }),
    fetchAQ(route, wx).catch(e => { console.warn("air quality", e); return null; }), fetchWAPasses(route).catch(e => { console.warn("WSDOT", e); return null; })]);
  return {fires, aq, wa, aqFor:wx.fetchedAt, fetchedAt:Date.now()};
}

/* Miles from a point to a fire perimeter (0 inside). Flat-earth distance to each edge; fine at these scales. */
function fireMiles(pt, polys){
  if (inPoly(pt, polys)) return 0;
  const kx = Math.cos(pt[0]*Math.PI/180)*69.17, ky = 69.17; let best = Infinity;
  for (const poly of polys) for (const r of poly) for (let i = 1; i < r.length; i++) {
    const ax = (r[i-1][0] - pt[1])*kx, ay = (r[i-1][1] - pt[0])*ky, bx = (r[i][0] - pt[1])*kx, by = (r[i][1] - pt[0])*ky;
    const dx = bx - ax, dy = by - ay, L = dx*dx + dy*dy, u = L ? Math.max(0, Math.min(1, -(ax*dx + ay*dy)/L)) : 0;
    best = Math.min(best, Math.hypot(ax + u*dx, ay + u*dy)); }
  return best;
}
const WA_DIR = {Northbound:"North", Southbound:"South", Eastbound:"East", Westbound:"West"};
/* Put each hazard on the miles of the route it touches. */
function applyHazards(bins, route){
  const hz = route.haz; for (const b of bins) b.hz = null; if (!hz) return null;
  const add = (b, x) => (b.hz || (b.hz = [])).push(x);
  for (const f of hz.fires || []) {
    const box = [90, 180, -90, -180]; for (const poly of f.polys) for (const [lo, la] of poly[0]) { box[0] = Math.min(box[0], la); box[1] = Math.min(box[1], lo); box[2] = Math.max(box[2], la); box[3] = Math.max(box[3], lo); }
    for (const b of bins) { const [la, lo] = b.P;
      if (la < box[0] - .16 || la > box[2] + .16 || lo < box[1] - .2 || lo > box[3] + .2) continue;
      let mi = Infinity; for (let i = b.a; i <= b.b; i += Math.max(1, (b.b - b.a) >> 1)) mi = Math.min(mi, fireMiles(route.P[i], f.polys));
      if (mi <= FIRE_MI[1]) add(b, {type:"fire", name:f.name, mi, acres:f.acres, contained:f.contained}); }
  }
  for (const p of hz.wa || []) {
    let bi = -1, bd = 1e18; bins.forEach((b, i) => { const dd = hav(p.p, b.P); if (dd < bd) { bd = dd; bi = i; } });
    if (bi < 0 || bd > 3*M_PER_MI) continue;
    const b = bins[bi]; let dmin = 1e18; for (let i = b.a; i <= b.b; i++) dmin = Math.min(dmin, hav(p.p, route.P[i]));
    if (dmin > 2000) continue;
    const rs = p.rs.filter(r => !WA_DIR[r.dir] || dirOK(WA_DIR[r.dir], b.head));
    for (let k = Math.max(0, bi-2); k <= Math.min(bins.length-1, bi+2); k++) add(bins[k], {type:"wapass", ...p, rs, fetchedAt:hz.fetchedAt});
  }
  return {fires:(hz.fires || []).length, wa:(hz.wa || []).length, aq:!!hz.aq};
}
/* WSDOT restriction text to a level for this vehicle. */
function waLevel(veh, text){
  const t = text.toLowerCase(), strict = veh.trailer || veh.chains;
  if (/closed/.test(t)) return 3;
  if (/chains required on all/.test(t)) return strict ? 3 : 2;
  if (/traction tires required/.test(t)) return strict ? 3 : 1;
  if (/chains required on vehicles over/.test(t)) return veh.trailer ? 2 : 0;
  if (/traction tires advised/.test(t)) return 1;
  return 0;
}
/* Level and reasons from hazards at one mile at time t (called from conditions in planner.js). */
function hazardAt(m, bin, t){
  let lv = 0; const why = [], veh = m.veh;
  for (const h of bin.hz || []) {
    if (h.type === "fire") { const l = h.mi <= FIRE_MI[0] ? 3 : 1; lv = Math.max(lv, l);
      why.push(`${h.name} fire ${h.mi < .1 ? "on the route" : `${h.mi.toFixed(h.mi < 3 ? 1 : 0)} mi from the route`}${h.contained != null ? `, ${Math.round(h.contained)}% contained` : ""}`); }
    if (h.type === "wapass" && t <= h.fetchedAt + HAZ_HOURS*H3) for (const r of h.rs) { const l = waLevel(veh, r.text); if (!l) continue;
      lv = Math.max(lv, l); why.push(`WSDOT ${h.name}: ${r.text.replace(/\.\s*$/, "")} (reported ${fmtT(h.updated, false)})`); }
  }
  const aq = m.haz && m.haz.aq && m.haz.aq[m.wx.pts.indexOf(bin.wp)];
  if (aq) { const k = aq.t.findIndex(x => x > t) - 1, v = k >= 0 ? aq.v[k] : null;
    if (v != null && v > 100) { const l = v > 150 ? 2 : 1; lv = Math.max(lv, l); why.push(`Smoke or haze: air quality ${Math.round(v)} AQI (${v > 300 ? "hazardous" : v > 200 ? "very unhealthy" : v > 150 ? "unhealthy" : "unhealthy for sensitive groups"})`); } }
  return {lv, why};
}
/* Map layers: fire perimeters (red outline) and Washington pass markers. */
function hazardLayers(route){
  const hz = route.haz, out = []; if (!hz || !window.L) return out;
  for (const f of hz.fires || []) out.push(L.geoJSON({type:"MultiPolygon", coordinates:f.polys}, {style:{color:"#b3261e", weight:2, fillColor:"#e4572e", fillOpacity:.25}})
    .bindTooltip(`${f.name} fire · ${Math.round(f.acres || 0).toLocaleString()} acres${f.contained != null ? ` · ${Math.round(f.contained)}% contained` : ""} (NIFC)`));
  for (const p of hz.wa || []) { const near = route.P.some((q, i) => i % 5 === 0 && hav(q, p.p) < 3000); if (!near) continue;
    out.push(L.marker(p.p, {icon:L.divIcon({className:"", html:'<span class="chain-pin" aria-hidden="true">❄</span>', iconSize:[20, 20], iconAnchor:[10, 10]}), keyboard:false})
      .bindTooltip(`WSDOT ${p.name}: ${p.rs.map(r => `${r.dir}: ${r.text}`).join(" · ") || "no restrictions"} · ${p.cond}`)); }
  return out;
}
