/* Hodios advisories: Caltrans road and lane closures and live chain controls on the route (CWWP2 feeds, CORS open,
   no key). Full closures while you'd be there = Warning; lane closures = Minor; chain control R-1 = Warning with a
   trailer or a 2WD/low-clearance car, R-2 = Caution (Warning for those), R-3 = Warning for everyone.
   Other states' 511 feeds come later. CHP incidents are not readable from a browser (no CORS), so they are left out. */
"use strict";
const CWWP = "https://cwwp2.dot.ca.gov/data";
const CC_HOURS = 6;   // a chain control reported now is assumed to hold for the next 6 hours, then the forecast decides

const routeNo = s => ((s || "").match(/\d+/) || [""])[0];
function dirOK(flow, head){
  const want = {North:0, East:90, South:180, West:270}[flow];
  if (want == null) return true;
  return Math.cos((head - want)*Math.PI/180) > -0.2;
}

async function fetchAdvisories(route){
  // only California routes for now; districts the route could touch are all fetched (each feed is small)
  const inCA = route.P.some((p, i) => { if (i % 40) return false; const [la, lo] = p;
    if (la < 32.5 || la > 42 || lo > -114.1) return false;
    const nvEdge = la >= 39 ? -120 : -120 + (39 - la)*1.35;       // the California-Nevada line, roughly
    return lo < nvEdge; });
  if (!inCA) return {closures:[], chains:[], fetchedAt:Date.now(), states:[]};
  const ds = Array.from({length:12}, (_, i) => i + 1), pad = n => String(n).padStart(2, "0");
  const get = async u => { try { const r = await fetch(u); return r.ok ? (await r.json()).data || [] : []; } catch (e) { return []; } };
  const [lcs, cc] = await Promise.all([
    Promise.all(ds.map(d => get(`${CWWP}/d${d}/lcs/lcsStatusD${pad(d)}.json`))).then(a => a.flat()),
    Promise.all(ds.map(d => get(`${CWWP}/d${d}/cc/ccStatusD${pad(d)}.json`))).then(a => a.flat()),
  ]);
  const closures = lcs.map(x => x.lcs).filter(Boolean).filter(c => c.closure && /Mainline/i.test(c.closure.facility || "Mainline")).map(c => {
    const b = c.location.begin, e = c.location.end, t = c.closure.closureTimestamp;
    return {kind:c.closure.typeOfClosure, work:c.closure.typeOfWork, lanes:c.closure.lanesClosed, flow:c.location.travelFlowDirection,
      route:b.beginRoute, a:[+b.beginLatitude, +b.beginLongitude], b:[+e.endLatitude, +e.endLongitude], place:b.beginNearbyPlace || b.beginLocationName,
      start:+t.closureStartEpoch*1000, end:t.isClosureEndIndefinite === "true" ? Infinity : +t.closureEndEpoch*1000, id:c.index};
  }).filter(c => isFinite(c.a[0]) && c.start);
  const chains = cc.map(x => x.cc).filter(c => c && c.inService === "true" && /^R-?[123]/.test(c.statusData.status)).map(c => ({
    level:+c.statusData.status.replace(/\D/g, ""), status:c.statusData.status, text:c.statusData.statusDescription,
    route:c.location.route, p:[+c.location.latitude, +c.location.longitude], place:c.location.locationName || c.location.nearbyPlace, flow:c.location.direction}));
  return {closures, chains, fetchedAt:Date.now(), states:["CA"]};
}

/* Attach each closure and chain control to the miles of the route it sits on (same route number, within ~400 m). */
function applyAdvisories(bins, route){
  const adv = route.adv; if (!adv) return;
  const near = (p, b) => hav(p, b.P) < 1.2*M_PER_MI;
  const onRoute = (p, rn, head) => { let best = -1, bd = 1e18;
    bins.forEach((b, i) => { const d = hav(p, b.P); if (d < bd) { bd = d; best = i; } });
    if (best < 0 || bd > 1.2*M_PER_MI) return -1;
    // confirm with the road name and the exact samples of that mile
    const b = bins[best]; let dmin = 1e18; for (let i = b.a; i <= b.b; i++) dmin = Math.min(dmin, hav(p, route.P[i]));
    if (dmin > 400) return -1;
    if (rn && b.road && routeNo(b.road) && routeNo(b.road) !== rn) return -1;
    return best; };
  for (const b of bins) b.adv = null;
  for (const c of adv.closures) {
    const ia = onRoute(c.a, routeNo(c.route)); if (ia < 0) continue;
    let ib = onRoute(c.b, routeNo(c.route)); if (ib < 0) ib = ia;
    if (!dirOK(c.flow, bins[ia].head)) continue;
    for (let i = Math.min(ia, ib); i <= Math.max(ia, ib); i++) (bins[i].adv || (bins[i].adv = [])).push({type:"closure", ...c});
  }
  for (const c of adv.chains) {
    const i = onRoute(c.p, routeNo(c.route)); if (i < 0) continue;
    for (let k = Math.max(0, i-1); k <= Math.min(bins.length-1, i+1); k++) (bins[k].adv || (bins[k].adv = [])).push({type:"chains", ...c, fetchedAt:adv.fetchedAt});
  }
}

/* Levels from advisories on one bin at time t. */
function advisoryAt(veh, bin, t){
  let lv = 0; const why = [];
  for (const a of bin.adv || []) {
    if (a.type === "closure" && t >= a.start && t <= a.end) {
      const when = `${fmtT(a.start, false)}–${isFinite(a.end) ? fmtT(a.end, false) : "until further notice"}`;
      if (a.kind === "Full") { lv = 3; why.push(`Caltrans: road closed (${a.work || "closure"}) near ${a.place}, ${when}`); }
      else { lv = Math.max(lv, 1); why.push(`Caltrans: ${a.kind.toLowerCase()} closure near ${a.place}, ${when}`); }
    }
    if (a.type === "chains" && t <= a.fetchedAt + CC_HOURS*H3) {
      const strict = veh.trailer || veh.chains, l = a.level >= 3 || strict ? 3 : a.level === 2 ? 2 : 1;
      lv = Math.max(lv, l); why.push(`Caltrans chain control ${a.status} at ${a.place} (reported ${fmtT(a.fetchedAt, false)})`);
    }
  }
  return {lv, why:[...new Set(why)]};
}
