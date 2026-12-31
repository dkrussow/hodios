/* Hodios advisories: Caltrans road and lane closures and live chain controls on the route (CWWP2 feeds, CORS open,
   no key). Full closures while you'd be there = Warning; lane closures = Minor; chain control R-1 = Warning with a
   trailer or a 2WD/low-clearance car, R-2 = Caution (Warning for those), R-3 = Warning for everyone.
   Washington: WSDOT highway alerts (Traveler Information API, JSONP because the service sends no CORS headers):
   a road or pass closed while you'd be there = Warning, other high-priority alerts = Caution, lane work = Minor.
   Oregon: ODOT TripCheck incidents, copied every 15 minutes by a GitHub job (.github/workflows/oregon.yml) to the
   oregon-data branch, because TripCheck can't be read from a browser. Closures = Warning, 20 min to 2 h delays = Caution.
   Utah: UDOT Traffic events, copied by the same job (no CORS, ten calls a minute per key): full closures = Warning,
   major or moderate incidents = Caution, other work = Minor. CHP incidents are not readable from a browser, so they are left out. */
"use strict";
const CWWP = "https://cwwp2.dot.ca.gov/data";
const CC_HOURS = 6;   // a chain control reported now is assumed to hold for the next 6 hours, then the forecast decides

/* Caltrans chain-control checkpoint statuses (cc feed). level = chain level for the R-codes; kind for the others.
   RC road closed, HT all traffic held, TTA truck-trailer combinations turned around, TTSD trucks pulling doubles
   turned around, MAX / MIN truck chain requirements in effect (chains are up at that checkpoint). */
const CC_STATUS = {R1:{level:1}, R2:{level:2}, R3:{level:3}, RC:{kind:"closed"}, HT:{kind:"held"},
                   TTA:{kind:"trailers"}, TTSD:{kind:"doubles"}, MAX:{kind:"truckmax", level:1}, MIN:{kind:"truckmin", level:1}};
const CC_AREA_MI = 15;   // a checkpoint sits at the start of its control area, which often runs 15–25 mi past it

const routeNo = s => { const m = (s || "").match(/\d+/); return m ? String(+m[0]) : ""; };
const WSDOT_KEY = "177321aa-06da-4fef-a982-70f0e0bf2174";   // free WSDOT access code; the owner agreed keys can be public

/* JSONP: load a script that calls back with the data (for services that don't allow cross-site reads). */
function jsonp(url, ms = 20000){
  return new Promise((res, rej) => {
    const cb = "hodiosCb" + Math.random().toString(36).slice(2), s = document.createElement("script");
    const done = () => { delete window[cb]; s.remove(); clearTimeout(tm); };
    const tm = setTimeout(() => { done(); rej(new Error("timeout")); }, ms);
    window[cb] = d => { done(); res(d); };
    s.onerror = () => { done(); rej(new Error("load failed")); };
    s.src = url + (url.includes("?") ? "&" : "?") + "callback=" + cb; document.head.appendChild(s);
  });
}
const wsDate = x => { const m = /Date\((-?\d+)/.exec(x || ""); return m ? +m[1] : null; };
const WS_DIR = {N:"North", S:"South", E:"East", W:"West"};
const OREGON_URL = "https://raw.githubusercontent.com/dkrussow/hodios/oregon-data/oregon.json";
/* Oregon (TripCheck) and Utah (UDOT) items, copied by the GitHub job; each reason says how fresh the copy is. */
async function fetchCopied(file, who){
  const r = await fetch(OREGON_URL.replace("oregon.json", file), {cache:"no-cache"}); if (!r.ok) throw new Error(`${who} data ${r.status}`);
  const j = await r.json(), old = Date.now() - j.fetchedAt > 2*H3;
  return j.closures.map(c => ({...c, end:c.end ?? Infinity, text:shortText(c.text) + (old ? " (may be out of date)" : "")}));
}
const fetchOregon = () => fetchCopied("oregon.json", "TripCheck"), fetchUtah = () => fetchCopied("utah.json", "UDOT");
/* WSDOT highway alerts in the same shape as Caltrans closures. */
async function fetchWSDOT(){
  const d = await jsonp(`https://wsdot.wa.gov/Traffic/api/HighwayAlerts/HighwayAlertsREST.svc/GetAlertsAsJson?AccessCode=${WSDOT_KEY}`);
  return (d || []).filter(a => a.EventStatus !== "Closed" && !/rest area/i.test(a.EventCategory)).map(a => {
    const h = (a.HeadlineDescription || "").replace(/<[^>]+>/g, ""), cat = a.EventCategory || "", st = a.StartRoadwayLocation || {}, en = a.EndRoadwayLocation || {};
    const full = /closure/i.test(cat) || (/\b(is|are|remains?) closed\b|closed in both directions|road closed|full closure/i.test(h) && !/ramp|lane|shoulder|sidewalk|dump station|rest area|trail/i.test(h));
    const lane = /lane|shoulder|alternating|flagger|reduced to/i.test(h);
    const kind = full ? "Full" : /^(High|Highest)$/.test(a.Priority) ? "Alert" : lane ? "Lane" : null;
    if (!kind || !st.Latitude) return null;
    return {src:"WSDOT", kind, work:cat.toLowerCase(), text:shortText(h), flow:WS_DIR[st.Direction] || "", route:st.RoadName || "",
      a:[st.Latitude, st.Longitude], b:en.Latitude ? [en.Latitude, en.Longitude] : [st.Latitude, st.Longitude],
      place:st.Description || (st.MilePost ? `milepost ${st.MilePost}` : ""), start:wsDate(a.StartTime) || 0,
      end:wsDate(a.EndTime) || Infinity, id:"wa" + a.AlertID};
  }).filter(Boolean);
}
function dirOK(flow, head){
  const want = {North:0, East:90, South:180, West:270}[flow];
  if (want == null) return true;
  return Math.cos((head - want)*Math.PI/180) > -0.2;
}

/* Road reports in plain short form: no links, emails, phone numbers or project contacts; one sentence or two, about 110 characters. */
function shortText(t){
  t = String(t || "").replace(/https?:\/\/\S+|www\.\S+|\S+@\S+\.\S+/g, "").replace(/\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}/g, "")
    .replace(/\b(contact|call|for more info(rmation)?|visit)\b:?\s*$/i, "").replace(/\b(contact|call)\b:?\s*(?=[.;,]|$)/gi, "")
    .replace(/\s{2,}/g, " ").replace(/\s+([.,;])/g, "$1").replace(/[\s,;:]+$/, "").trim();
  return t.length > 110 ? t.slice(0, 107).replace(/\s\S*$/, "") + "…" : t;
}
/* Checkpoint names without feed clutter: "CA / NV Stateline- Gold Ranch (End of Control)" -> "CA / NV Stateline - Gold Ranch". */
const cleanPlace = p => String(p || "").replace(/^[A-Z]{2}\s*\/\s*[A-Z]{2}\s+State\s*line\s*-\s*/i, "").replace(/\s*\((end|start|beginning) of control\)/i, "").replace(/\s*-\s*/g, " - ").trim();
const safe = list => list.map(c => ({...c, text:noTags(c.text), place:cleanPlace(noTags(c.place)), route:noTags(c.route)}));
async function fetchAdvisories(route){
  // only California routes for now; districts the route could touch are all fetched (each feed is small)
  const inCA = route.P.some((p, i) => { if (i % 40) return false; const [la, lo] = p;
    if (la < 32.5 || la > 42 || lo > -114.1) return false;
    const nvEdge = la >= 39 ? -120 : -120 + (39 - la)*1.35;       // the California-Nevada line, roughly
    return lo < nvEdge; });
  const inWA = route.P.some((p, i) => !(i % 40) && p[0] > 45.6 && p[0] < 49.1 && p[1] > -124.9 && p[1] < -116.9);
  const inUT = route.P.some((p, i) => !(i % 40) && p[0] > 37 && p[0] < 42 && p[1] > -114.06 && p[1] < -109.04);
  const inOR = route.P.some((p, i) => !(i % 40) && p[0] > 41.99 && p[0] < 46.3 && p[1] > -124.6 && p[1] < -116.45);
  const failed = [];   // feeds that didn't load: shown to the driver, never treated as "nothing reported"
  const wa = Promise.all([inWA ? fetchWSDOT().catch(e => { console.warn("WSDOT", e); failed.push("Washington road alerts (WSDOT)"); return []; }) : [],
                          inOR ? fetchOregon().catch(e => { console.warn("Oregon", e); failed.push("Oregon road alerts (TripCheck)"); return []; }) : [],
                          inUT ? fetchUtah().catch(e => { console.warn("Utah", e); failed.push("Utah road alerts (UDOT)"); return []; }) : []]).then(a => a.flat());
  const others = [inWA && "WA", inOR && "OR", inUT && "UT"].filter(Boolean);
  if (!inCA) { const c = await wa; return {closures:safe(c), chains:[], fetchedAt:Date.now(), states:others, failed}; }
  const ds = Array.from({length:12}, (_, i) => i + 1), pad = n => String(n).padStart(2, "0");
  const get = async u => { try { const r = await fetch(u); if (r.ok) return (await r.json()).data || []; } catch (e) {} return null; };
  const NO_CC = [4, 5, 12];   // districts with no chain-control feed (their file always answers 500)
  const [lcsA, ccA] = await Promise.all([
    Promise.all(ds.map(d => get(`${CWWP}/d${d}/lcs/lcsStatusD${pad(d)}.json`))),
    Promise.all(ds.map(d => NO_CC.includes(d) ? [] : get(`${CWWP}/d${d}/cc/ccStatusD${pad(d)}.json`))),
  ]);
  const miss = a => ds.filter((d, i) => a[i] === null);
  const mc = [...new Set([...miss(ccA), ...miss(lcsA)])].sort((a, b) => a - b);
  if (mc.length) failed.push(`Caltrans closures and chain controls${mc.length >= 9 ? "" : ` (district ${mc.join(", ")})`}`);
  const lcs = lcsA.flat().filter(Boolean), cc = ccA.flat().filter(Boolean);
  const closures = lcs.map(x => x.lcs).filter(Boolean).filter(c => c.closure && /Mainline/i.test(c.closure.facility || "Mainline")).map(c => {
    const b = c.location.begin, e = c.location.end, t = c.closure.closureTimestamp;
    return {kind:c.closure.typeOfClosure, work:c.closure.typeOfWork, lanes:c.closure.lanesClosed, flow:c.location.travelFlowDirection,
      route:b.beginRoute, a:[+b.beginLatitude, +b.beginLongitude], b:[+e.endLatitude, +e.endLongitude], place:b.beginNearbyPlace || b.beginLocationName,
      start:+t.closureStartEpoch*1000, end:t.isClosureEndIndefinite === "true" ? Infinity : +t.closureEndEpoch*1000, id:c.index};
  }).filter(c => isFinite(c.a[0]) && c.start);
  const chains = cc.map(x => x.cc).filter(c => c && c.inService === "true" && CC_STATUS[c.statusData.status.replace(/-/, "")]).map(c => ({
    ...CC_STATUS[c.statusData.status.replace(/-/, "")], status:c.statusData.status, text:c.statusData.statusDescription,
    route:c.location.route, p:[+c.location.latitude, +c.location.longitude], place:c.location.locationName || c.location.nearbyPlace, flow:c.location.direction}));
  const wac = await wa;
  return {closures:safe([...closures, ...wac]), chains:safe(chains), fetchedAt:Date.now(), states:["CA", ...others], failed};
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
    // driving the checkpoint's direction, the control area runs on past it; the other way, mark the checkpoint only
    const ahead = c.flow && dirOK(c.flow, bins[i].head) ? CC_AREA_MI : 1;
    for (let k = Math.max(0, i-1); k <= Math.min(bins.length-1, i+ahead); k++) (bins[k].adv || (bins[k].adv = [])).push({type:"chains", ...c, fetchedAt:adv.fetchedAt});
  }
}

/* Levels from advisories on one bin at time t. */
function advisoryAt(veh, bin, t){
  let lv = 0; const why = [];
  for (const a of bin.adv || []) {
    if (a.type === "closure" && t >= a.start && t <= a.end) {
      const when = `${fmtT(a.start, false)}–${isFinite(a.end) ? fmtT(a.end, false) : "until further notice"}`;
      const src = a.src || "Caltrans", at = a.place ? ` near ${a.place}` : "";
      if (a.kind === "Full") { lv = 3; why.push(a.text ? `${src}: ${a.text}` : `${src}: road closed (${a.work || "closure"})${at}, ${when}`); }
      else if (a.kind === "Alert") { lv = Math.max(lv, 2); why.push(`${src}: ${a.text}`); }
      else { lv = Math.max(lv, 1); why.push(a.text ? `${src}: ${a.text}` : `${src}: ${a.kind.toLowerCase()} closure${at}, ${when}`); }
    }
    // chain notices from Oregon / Washington incident feeds: Dave's rule, any chain requirement with a trailer = Warning
    if (a.type === "closure" && a.kind !== "Full" && t >= a.start && t <= a.end && /chains?\b|traction tires|traction devices/i.test(a.text || "")) {
      const carry = /^carry chains|carry chains or traction/i.test(a.text), all = /all vehicles|chains required|vehicles towing/i.test(a.text);
      if (carry) lv = Math.max(lv, veh.trailer || veh.chains ? 2 : 1);   // ODOT "carry chains": not yet required
      else { lv = Math.max(lv, veh.trailer || (veh.chains && all) ? 3 : 2);
        if (veh.trailer) why.push(`${a.src || "Road report"}: chain requirement (trailer: don't go)`); }
    }
    if (a.type === "chains" && t <= a.fetchedAt + CC_HOURS*H3) {
      const strict = veh.trailer || veh.chains;
      if (a.kind === "closed") { lv = 3; why.push(`Road closed at ${a.place}`); }
      else if (a.kind === "held") { lv = 3;   // all traffic held = Warning for everyone (Dave, Dec 29)
        why.push(`All traffic held at ${a.place}`); }
      else if (a.kind === "trailers") { lv = Math.max(lv, veh.trailer ? 3 : 2); why.push(`Trailers turned around at ${a.place}`); }
      else if (a.kind === "doubles") { lv = Math.max(lv, veh.trailer ? 2 : 1); why.push(`Trucks with doubles turned around at ${a.place}`); }
      else if (a.kind) { lv = Math.max(lv, 2);   // truck-only chain rule = Caution for every vehicle (Dave, Dec 29)
        why.push(`Truck chain requirement ${a.status} at ${a.place}`); }
      else { const l = a.level >= 3 || strict ? 3 : 2;   // 4WD/AWD: R-1 and R-2 = Caution (Dave, Dec 29)
        lv = Math.max(lv, l); why.push(`Chain control ${a.status} at ${a.place}`); }
    }
  }
  return {lv, why:[...new Set(why)]};
}
