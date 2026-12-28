/* Hodios route options: the fastest route, a distinct alternate, and when both carry red at the chosen
   departure, a search through western gateway towns for a route with no red, however much longer. */
"use strict";
const GATEWAYS = [
  ["Tehachapi, CA",35.132,-118.449],["Barstow, CA",34.898,-117.023],["Las Vegas, NV",36.170,-115.140],["Bakersfield, CA",35.373,-119.019],
  ["Fresno, CA",36.737,-119.787],["Bishop, CA",37.364,-118.395],["Tonopah, NV",38.067,-117.230],["Ely, NV",39.248,-114.889],
  ["Redding, CA",40.587,-122.392],["Weed, CA",41.422,-122.386],["Quincy, CA",39.937,-120.947],["Susanville, CA",40.416,-120.653],
  ["South Lake Tahoe, CA",38.934,-119.984],["Klamath Falls, OR",42.225,-121.782],["Medford, OR",42.327,-122.873],["Bend, OR",44.058,-121.315],
  ["Portland, OR",45.515,-122.679],["Pendleton, OR",45.672,-118.789],["Boise, ID",43.615,-116.202],["Winnemucca, NV",40.973,-117.736],
  ["Wells, NV",41.111,-114.964],["Twin Falls, ID",42.563,-114.461],["Kingman, AZ",35.190,-114.053],["Flagstaff, AZ",35.198,-111.651],
  ["Needles, CA",34.848,-114.614],["St. George, UT",37.096,-113.568],["Cedar City, UT",37.677,-113.062],["Phoenix, AZ",33.448,-112.074],
  ["Blythe, CA",33.610,-114.596],["Spokane, WA",47.659,-117.426],["Yakima, WA",46.602,-120.506],["Alturas, CA",41.487,-120.542],
  ["Lakeview, OR",42.189,-120.345],["Burns, OR",43.586,-119.054],["Elko, NV",40.832,-115.763],["Salt Lake City, UT",40.761,-111.891],
  ["Oroville, CA",39.514,-121.556],["Chico, CA",39.728,-121.837],   // low way into the Feather River canyon (CA-70) instead of Donner
].map(([n, lat, lon]) => ({name:n, lat, lon}));

/* Fraction of route a's points that lie within `km` of route b. */
function overlap(a, b, km = 3){
  const bs = b.filter((_, i) => i % 8 === 0), as = a.filter((_, i) => i % 25 === 0); let near = 0;
  for (const p of as) { for (const q of bs) if (hav(p, q) < km*1000) { near++; break; } }
  return near / Math.max(1, as.length);
}
/* Miles of red at departure t0: weather/wind warning at the time you get there, or a red grade for this vehicle. */
/* Kinds of warning the route search may ignore (ticked under Find a route with no warnings). */
const IGNORE_KINDS = [["cell", "Cell signal"], ["gas", "Gas or charger gaps"], ["er", "Hospital distance notices"], ["grade", "Steep grades"], ["wind", "Wind"]];
/* Level of one mile, leaving out the ignored kinds. Without ignores it is the All risks level. */
function levelIgnoring(b, r, ign){
  if (!ign || !ign.size || r.wcl == null) return Math.max(r.cl, b.gl);
  return Math.max(ign.has("wind") ? r.wxNoWind : r.wcl, ign.has("gas") ? 0 : r.sg, ign.has("er") ? 0 : r.se,
                  ign.has("cell") ? 0 : r.sc, b.never ? 3 : ign.has("grade") ? 0 : b.gl);
}
function redMiles(m, sim, ign){
  let mi = 0; m.bins.forEach((b, i) => { if (levelIgnoring(b, sim.bins[i], ign) >= 3) mi += b.to - b.from; }); return mi;
}
function optionModel(o, vk, veh = VEH[vk]){ const k = vk + (veh.noGrade ? "-ng" : ""); return o.models[k] || (o.models[k] = buildModel(o.route, o.wx, veh)); }

async function evaluate(raw, ctx, label, via, say){
  say(`${label}: reading elevation…`);
  const route = await prepareRoute(raw, ctx.from, ctx.to, via, ctx.costing, m => say(`${label}: ${m}`));
  say(`${label}: reading NWS forecasts…`);
  const wx = await fetchWeather(route, m => say(`${label}: ${m}`));
  return {label, via, route, wx, models:{}};
}

/* Quick weather check of a raw route at departure t0: forecast every ~30 miles at the time you'd get there,
   using the forecast cell's own elevation. No USGS elevation needed. Returns the red checkpoints. */
async function screenRaw(raw, t0, veh, stopped = () => false){
  const shp = raw.shape, cum = [0]; for (let i = 1; i < shp.length; i++) cum.push(cum[i-1] + hav(shp[i-1], shp[i]));
  const total = cum[cum.length-1], secPerM = raw.minutes*60/total, picks = [];
  for (let x = 15*M_PER_MI, i = 0; x < total; x += 30*M_PER_MI) { while (cum[i] < x) i++; picks.push(i); }
  const red = [];
  await pool(picks, 6, async i => {
    if (stopped()) return;
    try {
      const meta = await pointMeta(shp[i][0], shp[i][1]), gr = await gridData(meta.grid);
      const k = i < shp.length-1 ? i+1 : i-1;
      const bin = {z:(gr.elev_m || 0)*FT, P:shp[i], head:bearing(shp[Math.min(i,k)], shp[Math.max(i,k)]), gl:0, grade:0, wp:{grid:meta.grid, zone:meta.zone, county:meta.county}};
      const m = {veh, wx:{grids:{[meta.grid]:gr}, alerts:[]}, wxEnd:seriesEnd(gr.temperature)};
      const c = conditions(m, bin, t0 + cum[i]*secPerM*1000*1.1);
      if (c.cl >= 3) red.push(shp[i]);
    } catch (e) {}
  });
  return red;
}

/* Tell the page each time an option is added, so cards appear as routes are found. */
function watchAdds(opts, ctx){
  if (opts.watched || !ctx.onAdd) return; opts.watched = true;
  const push = Array.prototype.push.bind(opts); opts.push = o => { const r = push(o); ctx.onAdd(opts); return r; };
}

/* Builds the route options. t0 = departure the red check uses. */
async function buildOptions(ctx, t0, say){
  const locs = [{lat:ctx.from.lat, lon:ctx.from.lon}, ...ctx.vias.map(v => ({lat:v.lat, lon:v.lon, type:"through"})), {lat:ctx.to.lat, lon:ctx.to.lon}];
  say("Routing…");
  const raws = await routeRaw(locs, ctx.costing, ctx.vias.length ? 0 : 2);
  const opts = [await evaluate(raws[0], ctx, "Fastest", ctx.vias, say)];
  watchAdds(opts, ctx); ctx.onAdd && ctx.onAdd(opts);
  // Routes 2 and 3 can be stopped by the driver (ctx.cancel): every progress message checks it and throws, which
  // ends the work at the next step; routes already found stay.
  try {
    const alt = raws.slice(1).find(r => overlap(r.shape, raws[0].shape) < .75 && r.minutes < raws[0].minutes*1.6);
    if (alt) opts.push(await evaluate(alt, ctx, "Alternate", ctx.vias, say));
    if (ctx.maxFt && !ctx.vias.length) opts.low = await findLow(opts, ctx, say);   // through-towns the driver picked are kept as given
    await findClear(opts, ctx, t0, say, opts.length < 2);
  } catch (e) { if (!e.cancelled) throw e; opts.cancelled = true; }
  return opts;
}

/* Gateway towns to route through: one or two, away from the start, the end and the known trouble spots
   (hotS, within skip metres), at most 2.3 times the straight-line distance. Each has r = that ratio. */
function gatewayCands(ctx, hotS, skip){
  const D = hav([ctx.from.lat, ctx.from.lon], [ctx.to.lat, ctx.to.lon]);
  const f = [ctx.from.lat, ctx.from.lon], t = [ctx.to.lat, ctx.to.lon], g = x => [x.lat, x.lon];
  const ok = x => hav(f, g(x)) > 40e3 && hav(g(x), t) > 40e3 && !hotS.some(p => hav(p, g(x)) < skip);
  const gw = GATEWAYS.filter(ok);
  const singles = gw.map(x => ({via:[x], r:(hav(f, g(x)) + hav(g(x), t))/D})).filter(c => c.r <= 2.3);
  const pairs = [];
  for (const a of gw) for (const b of gw)
    if (a !== b && hav(f, g(a)) < hav(f, g(b)) && hav(g(a), g(b)) > 60e3) {
      const r = (hav(f, g(a)) + hav(g(a), g(b)) + hav(g(b), t))/D; if (r <= 2.3) pairs.push({via:[a, b], r}); }
  return [...singles, ...pairs];
}
/* 1 when the straight lines from start through a candidate's gateways to the end pass near a trouble spot. */
function lineHotFn(ctx, hotS){
  const f = [ctx.from.lat, ctx.from.lon], t = [ctx.to.lat, ctx.to.lon], g = x => [x.lat, x.lon];
  return c => { const P = [f, ...c.via.map(g), t];
    for (let i = 0; i < P.length-1; i++) for (let k = 0; k <= 20; k++) { const q = [P[i][0] + (P[i+1][0]-P[i][0])*k/20, P[i][1] + (P[i+1][1]-P[i][1])*k/20];
      if (hav(q, f) > 70e3 && hav(q, t) > 70e3 && hotS.some(p => hav(p, q) < 45e3)) return 1; }
    return 0; };
}

/* Adds an option with no red at t0 when every current option has red. When needAlt, also adds the first
   distinct reasonable route as the second option even if it has red. */
async function findClear(opts, ctx, t0, say, needAlt = false){
  watchAdds(opts, ctx);
  const mo = o => optionModel(o, ctx.vk, ctx.veh || VEH[ctx.vk]), red = o => redMiles(mo(o), simulate(mo(o), t0), ctx.ign);
  if (!needAlt) { const c = opts.find(o => red(o) < 0.5); if (c) return c; }   // a route already shown is clear: that one
  // red places already known: gateways near them are skipped, routes that pass near them are tried last
  const hot = [];
  for (const o of opts) { const m = mo(o), sm = simulate(m, t0); m.bins.forEach((b, i) => { if (levelIgnoring(b, sm.bins[i], ctx.ign) >= 3) hot.push(b.P); }); }
  const hotS = hot.filter((_, i) => i % 3 === 0);
  const lineHot = lineHotFn(ctx, hotS);
  // Adaptive search, three at a time: take the candidates whose straight path stays farthest from known red
  // (shortest first among equals), route them together, run the quick forecast check, and add any red found
  // to the known red before the next batch. Stops at 3 clear routes, or 1 clear route after 60 seconds.
  let left = gatewayCands(ctx, hotS, 80e3);
  const fastest = opts[0].route.minutes, seen = opts.map(o => o.route.P), raws = [], tS = Date.now();
  let calls = 0;
  const clear = () => raws.filter(r => !r.red).length;
  while (left.length && calls < 30 && clear() < 3 && !(clear() >= 1 && Date.now() - tS > 60e3)) {
    left.forEach(c => c.lh = lineHot(c)); left.sort((a, b) => (a.lh - b.lh) || (a.r - b.r));
    const batch = left.splice(0, 3); calls += batch.length;
    say(`Looking for a shorter route with no warnings… checked ${calls}`);
    const got = await Promise.all(batch.map(async c => {
      const locs = [{lat:ctx.from.lat, lon:ctx.from.lon}, ...c.via.map(v => ({lat:v.lat, lon:v.lon, type:"through"})), {lat:ctx.to.lat, lon:ctx.to.lon}];
      try { return {raw:(await routeRaw(locs, ctx.costing))[0], via:c.via}; } catch (e) { return null; }
    }));
    const fresh = [];
    for (const g of got) {
      if (!g || g.raw.minutes > fastest*2.6) continue;
      if ([...seen, ...raws.map(r => r.raw.shape), ...fresh.map(r => r.raw.shape)].some(sh => overlap(g.raw.shape, sh) > .8)) continue;
      fresh.push(g);
    }
    await Promise.all(fresh.map(async g => { const redPts = await screenRaw(g.raw, t0, VEH[ctx.vk], () => ctx.cancel); hotS.push(...redPts); raws.push({...g, red:redPts.length}); }));
  }
  raws.sort((a, b) => (a.red - b.red) || (a.raw.minutes - b.raw.minutes));
  console.info("hodios-routes tried", calls, "kept", raws.map(r => `${r.via.map(v => v.name.split(",")[0]).join("+")} ${Math.round(r.raw.minutes)}min red=${r.red}`).join(" | "));
  if (needAlt && raws.length) {
    const r = raws.shift(); const o = await evaluate(r.raw, ctx, "Alternate", r.via, say); opts.push(o);
    if (opts.some(o => red(o) < 0.5)) return o;
  }
  let best = null, bestRed = Infinity;
  for (const r of raws.slice(0, 3)) {
    const o = await evaluate(r.raw, ctx, `Via ${r.via.map(v => v.name.split(",")[0]).join(" and ")}`, r.via, say);
    const rm = red(o);
    if (rm < 0.5) { o.label = `No warnings · via ${r.via.map(v => v.name.split(",")[0]).join(", ")}`; opts.push(o); return o; }
    if (rm < bestRed) { best = o; bestRed = rm; }
  }
  if (best) { best.label = `Fewest warnings · via ${best.via.map(v => v.name.split(",")[0]).join(", ")}`; opts.push(best); }
  return best;
}

/* ---------- avoid high passes (optional, "Avoid high passes" on the plan form) ---------- */
const HIGH_FT_DEFAULT = 7000;   // above Donner (I-80), Echo (US-50) and Carson; below the Feather River route and I-80 across Nevada
const fmtFt = ft => Math.round(ft).toLocaleString("en-US");
/* Highest point of a prepared route: feet, mile and a name (a known pass within 3 miles, else the road). */
function routeSummit(route){
  if (route.summit) return route.summit;
  const z = route.zf; let k = -1;
  for (let i = 0; i < z.length; i++) if (!isNaN(z[i]) && (k < 0 || z[i] > z[k])) k = i;
  if (k < 0) return route.summit = {ft:NaN, mile:0, name:""};
  const near = (route.passes || []).filter(h => Math.abs(route.d[h.at] - route.d[k]) < 3*M_PER_MI)[0];
  const name = near ? near.p.name.replace(/\b\w+/g, w => w[0] + w.slice(1).toLowerCase()) : (route.N[k] || "").split(",")[0];
  return route.summit = {ft:z[k], mile:route.d[k]/M_PER_MI, P:route.P[k], name};
}
/* Quick elevation check of a raw route: samples about every 400 m (stored highways first, then USGS).
   A stretch counts as high only when 3 samples in a row are above maxFt, so a road cut doesn't count.
   Returns the highest such stretch's top in feet (or the route's top when none is high) and the high points. */
async function screenHigh(raw, maxFt){
  const shp = raw.shape, pts = [shp[0]]; let acc = 0;
  for (let i = 1; i < shp.length; i++) { acc += hav(shp[i-1], shp[i]); if (acc >= 400) { pts.push(shp[i]); acc = 0; } }
  const z = await elevations(pts), ft = Array.from(z, v => v*FT), high = [];
  let top = -1e9, run = 0;
  for (let i = 0; i < ft.length; i++) {
    if (isNaN(ft[i])) { run = 0; continue; }
    run = ft[i] > maxFt ? run + 1 : 0;
    const m = i > 0 && i < ft.length-1 ? [ft[i-1], ft[i], ft[i+1]].sort((a, b) => a - b)[1] : ft[i];   // median of 3: no spikes
    if (!isNaN(m)) top = Math.max(top, m);
    if (run >= 3) high.push(pts[i]);
  }
  return {top, high};
}
/* When every option crosses a summit above ctx.maxFt, look through the gateway towns for a route that stays
   below it, however much longer (up to 2.6 times the fastest time). Adds it as an option.
   Returns {o, found} (o = the low option, or the lowest one found when none stays below), or null. */
async function findLow(opts, ctx, say){
  const maxFt = ctx.maxFt; if (!maxFt) return null;
  watchAdds(opts, ctx);
  const top = o => routeSummit(o.route).ft;
  const ok = opts.find(o => !(top(o) > maxFt)); if (ok) return {o:ok, found:true, already:true};
  // high places already known: gateways within 30 km are skipped, routes whose line passes near them go last
  const hotS = [];
  for (const o of opts) o.route.zf.forEach((z, i) => { if (z > maxFt && i % 20 === 0) hotS.push(o.route.P[i]); });
  const lineHot = lineHotFn(ctx, hotS);
  let left = gatewayCands(ctx, hotS, 30e3);
  const fastest = opts[0].route.minutes, seen = opts.map(o => o.route.P), raws = [];
  let calls = 0;
  while (left.length && calls < 18 && !raws.some(r => !r.high)) {
    left.forEach(c => c.lh = lineHot(c)); left.sort((a, b) => (a.lh - b.lh) || (a.r - b.r));
    const batch = left.splice(0, 3); calls += batch.length;
    say(`Looking for a route below ${fmtFt(maxFt)} ft… checked ${calls}`);
    const got = await Promise.all(batch.map(async c => {
      const locs = [{lat:ctx.from.lat, lon:ctx.from.lon}, ...c.via.map(v => ({lat:v.lat, lon:v.lon, type:"through"})), {lat:ctx.to.lat, lon:ctx.to.lon}];
      try { return {raw:(await routeRaw(locs, ctx.costing))[0], via:c.via}; } catch (e) { return null; }
    }));
    for (const g of got) {
      if (!g || g.raw.minutes > fastest*2.6) continue;
      if ([...seen, ...raws.map(r => r.raw.shape)].some(sh => overlap(g.raw.shape, sh) > .8)) continue;
      let s; try { s = await screenHigh(g.raw, maxFt); } catch (e) { continue; }
      hotS.push(...s.high.filter((_, i) => i % 5 === 0));
      raws.push({...g, top:s.top, high:s.high.length > 0});
    }
  }
  raws.sort((a, b) => (a.high - b.high) || (a.high ? a.top - b.top : a.raw.minutes - b.raw.minutes));
  console.info("hodios-low tried", calls, "kept", raws.map(r => `${r.via.map(v => v.name.split(",")[0]).join("+")} ${Math.round(r.raw.minutes)}min top=${Math.round(r.top)}`).join(" | "));
  const r = raws[0], lowest = Math.min(...opts.map(top));
  if (!r || (r.high && r.top > lowest - 300)) return {o:null, found:false};   // nothing meaningfully lower than what's shown
  const via = r.via.map(v => v.name.split(",")[0]).join(", ");
  const o = await evaluate(r.raw, ctx, `Below ${fmtFt(maxFt)} ft · via ${via}`, r.via, say);
  const found = !(top(o) > maxFt);
  if (!found) o.label = `Lowest passes · via ${via}`;
  if (!found && top(o) > lowest - 300) return {o:null, found:false};
  opts.push(o); return {o, found};
}
/* One line on the high-pass search for the status bar, or "" when the option is off. */
function lowNote(opts, maxFt){
  if (!maxFt) return "";
  const {o, found, already} = opts.low || (o => ({o, found:!!o, already:true}))(opts.find(x => !(routeSummit(x.route).ft > maxFt))), k = o ? opts.indexOf(o) + 1 : 0;
  const s = o && routeSummit(o.route);
  if (found && already) return `Route ${k} stays below ${fmtFt(maxFt)} ft (highest point ${fmtFt(s.ft)} ft).`;
  if (found) return `Route ${k} stays below ${fmtFt(maxFt)} ft (highest point ${fmtFt(s.ft)} ft${s.name ? ", " + s.name : ""}); showing it.`;
  const lo = opts.reduce((a, b) => routeSummit(a.route).ft <= routeSummit(b.route).ft ? a : b), ls = routeSummit(lo.route);
  return `No route below ${fmtFt(maxFt)} ft found for this trip. The lowest is Route ${opts.indexOf(lo) + 1}, topping out at ${fmtFt(ls.ft)} ft${ls.name ? " (" + ls.name + ")" : ""}.`;
}
