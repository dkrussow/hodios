/* Hodios weather: National Weather Service gridpoint forecasts and active alerts along a route.
   NWS is free, needs no key and allows browser requests. Units from NWS: degC, km/h, mm, m. */
"use strict";
const NWS = "https://api.weather.gov";
const WX_PROPS = ["temperature","windSpeed","windGust","windDirection","snowfallAmount","quantitativePrecipitation",
                  "iceAccumulation","snowLevel","visibility","probabilityOfPrecipitation"];

async function nwsJSON(url, tries = 4){
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetchTimed(url, {headers:{Accept:"application/geo+json"}}, 30000);
      if (r.ok) return await r.json();
      last = new Error(`The National Weather Service didn't answer (error ${r.status}). Try Plan again in a few minutes.`);
      if (r.status === 404) break;
    } catch (e) { last = e; }
    await new Promise(ok => setTimeout(ok, 800 * 2 ** i));
  }
  throw last;
}

/* ISO-8601 "2026-12-26T18:00:00+00:00/PT6H" -> [startMs, endMs] */
function isoSpan(s){
  const [t, dur] = s.split("/"), a = Date.parse(t);
  const m = dur.match(/P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/);
  const ms = ((+m[1]||0)*24 + (+m[2]||0))*3600e3 + (+m[3]||0)*60e3;
  return [a, a + ms];
}
function parseGrid(props){
  const out = {elev_m: props.elevation && props.elevation.value, updated: props.updateTime};
  for (const k of WX_PROPS) {
    const v = props[k] && props[k].values || [];
    out[k] = v.map(x => { const [s, e] = isoSpan(x.validTime); return [s, e, x.value]; });
  }
  return out;
}
/* Value of a series at time t (for amounts: the amount per hour). */
function seriesAt(ser, t, perHour){
  if (!ser || !ser.length) return null;
  let lo = 0, hi = ser.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ser[m][0] <= t) lo = m; else hi = m - 1; }
  const [s, e, v] = ser[lo];
  if (t < s || t >= e || v == null) return null;
  return perHour ? v / ((e - s) / 3600e3) : v;
}
/* Total of an amount series over [t0, t1). */
function seriesSum(ser, t0, t1){
  if (!ser) return 0; let sum = 0;
  for (const [s, e, v] of ser) { if (e <= t0 || s >= t1 || !v) continue;
    sum += v * (Math.min(e, t1) - Math.max(s, t0)) / (e - s); }
  return sum;
}
function seriesEnd(ser){ return ser && ser.length ? ser[ser.length-1][1] : 0; }

/* Pick forecast points: every `every` miles, plus each summit and each pass on the route. */
function wxSampleIdx(route, everyMi = 10){
  const {d, zf} = route, n = d.length, idx = new Set([0, n-1]);
  let next = 0;
  for (let i = 0; i < n; i++) if (d[i]/M_PER_MI >= next) { idx.add(i); next += everyMi; }
  // local maxima of elevation over +-5 miles that rise 800 ft above the low point near them
  const w = Math.round(5*M_PER_MI/route.step);
  for (let i = w; i < n-w; i += Math.max(1, w>>2)) {
    let mx = i; for (let k = i-w; k <= i+w; k++) if (zf[k] > zf[mx]) mx = k;
    if (mx === i) { let mn = Infinity; for (let k = i-w; k <= i+w; k++) mn = Math.min(mn, zf[k]); if (zf[i]-mn > 800) idx.add(i); }
  }
  for (const h of route.passes || []) idx.add(h.at);
  return [...idx].sort((a,b) => a-b);
}

async function pool(items, size, fn){
  const out = new Array(items.length); let k = 0;
  // one failure (or a cancelled plan) stops the other workers from starting new items
  await Promise.all(Array.from({length:size}, async () => { while (k < items.length) { const i = k++;
    try { out[i] = await fn(items[i], i); } catch (e) { k = items.length; throw e; } } }));
  return out;
}

const GRID_CACHE = new Map();   // forecasts already read this visit, reused for alternate routes for up to an hour
/* Forecast-point metadata for a lat/lon (kept on the device), and a gridpoint forecast (kept for an hour). */
async function pointMeta(la, lo){
  const key = `${la.toFixed(3)},${lo.toFixed(3)}`;
  let meta = store.get("pt:"+key, null);
  if (!meta) {
    const p = (await nwsJSON(`${NWS}/points/${key}`)).properties;
    const rl = p.relativeLocation && p.relativeLocation.properties;
    meta = {grid:`${p.gridId}/${p.gridX},${p.gridY}`, zone:(p.forecastZone||"").split("/").pop(), county:(p.county||"").split("/").pop(),
            place: rl ? `${rl.city}, ${rl.state}` : "", tz:p.timeZone};
    store.set("pt:"+key, meta);
  }
  return meta;
}
async function gridData(g){
  const hit = GRID_CACHE.get(g);
  if (hit && Date.now() - hit.at < 3600e3) return hit.v;
  const v = parseGrid((await nwsJSON(`${NWS}/gridpoints/${g}`)).properties);
  GRID_CACHE.set(g, {at:Date.now(), v}); return v;
}
/* Fetch everything the planner needs for a route. Returns a plain object that can be saved as a fixture. */
async function fetchWeather(route, onProgress = () => {}){
  const idx = wxSampleIdx(route);
  let done = 0;
  const pts = await pool(idx, 6, async i => {
    const [la, lo] = route.P[i], meta = await pointMeta(la, lo);
    onProgress(`Finding forecast points… ${++done} of ${idx.length}`);
    return {i, mile: route.d[i]/M_PER_MI, lat:la, lon:lo, ...meta};
  });
  const grids = {}; done = 0;
  const uniq = [...new Set(pts.map(p => p.grid))];
  await pool(uniq, 6, async g => {
    grids[g] = await gridData(g);
    onProgress(`Reading NWS forecasts… ${++done} of ${uniq.length}`);
  });
  const states = [...new Set(pts.map(p => p.zone.slice(0,2)).filter(Boolean))];
  onProgress("Checking NWS warnings…");
  const al = await nwsJSON(`${NWS}/alerts/active?area=${states.join(",")}`);
  const zones = new Set(pts.flatMap(p => [p.zone, p.county]));
  const alerts = al.features.map(f => f.properties)
    .filter(a => (a.geocode && a.geocode.UGC || []).some(z => zones.has(z)) && !/Coastal Flood|Lakeshore Flood|Beach Hazards|High Surf|Rip Current|Hydrologic Outlook/.test(a.event))   // coast and beach alerts don't touch the road
    .map(a => ({event:a.event, severity:a.severity, headline:a.headline, onset:Date.parse(a.onset||a.effective),
                ends:a.ends ? Date.parse(a.ends) : Math.max(Date.parse(a.expires), Date.parse(a.onset||a.effective) + 12*3600e3), /* no end given: expiry is only when NWS reissues it */ ugc:a.geocode.UGC.filter(z => zones.has(z)), url:a["@id"]}));
  onProgress("Checking avalanche centers…");
  const avy = await avalancheZones(route);
  return {fetchedAt: Date.now(), pts, grids, alerts, avy, source:"National Weather Service api.weather.gov"};
}

/* Avalanche danger from the avalanche centers (avalanche.org map layer): zones the route passes through. */
let AVY = null;
async function avalancheZones(route){
  try {
    if (!AVY || Date.now() - AVY.at > 3600e3) AVY = {at:Date.now(), j: await (await fetchRetry("https://api.avalanche.org/v2/public/products/map-layer", {}, 2)).json()};
    const lat = route.P.map(p => p[0]), lon = route.P.map(p => p[1]);
    const bb = [Math.min(...lat), Math.max(...lat), Math.min(...lon), Math.max(...lon)];
    return AVY.j.features.filter(f => f.geometry && f.properties && !f.properties.off_season).map(f => {
      const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates, ring = polys.flat(2);
      const b = [Math.min(...ring.map(c => c[1])), Math.max(...ring.map(c => c[1])), Math.min(...ring.map(c => c[0])), Math.max(...ring.map(c => c[0]))];
      if (b[1] < bb[0] || b[0] > bb[1] || b[3] < bb[2] || b[2] > bb[3]) return null;
      const p = f.properties, utc = x => x ? Date.parse(/Z|[+-]\d\d:?\d\d$/.test(x) ? x : x + "Z") : NaN;
      return {name:p.name, center:p.center, level:+p.danger_level || 0, danger:p.danger, link:p.link, warning:!!(p.warning && p.warning.product),
              start:utc(p.start_date), end:utc(p.end_date), bbox:b, polys};
    }).filter(Boolean);
  } catch (e) { console.warn("avalanche centers unavailable", e); return []; }
}
function inPoly(pt, polys){   // pt [lat, lon]; polys = GeoJSON MultiPolygon coordinates
  const x = pt[1], y = pt[0];
  for (const poly of polys) { let inside = false; const r = poly[0];
    for (let i = 0, j = r.length-1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if ((yi > y) !== (yj > y) && x < (xj-xi)*(y-yi)/(yj-yi) + xi) inside = !inside; }
    if (inside) return true; }
  return false;
}
