/* Hodios driver mode: "Next clean bathroom" button.
   Dave's order (Dec 29): clean chains first (Starbucks, In-N-Out and similar), then truck stops, rest areas and big
   stores (Walmart, Target, Safeway and similar), ideally within a quarter mile of the road. Places come from
   OpenStreetMap (Overpass) for the next LOO_AHEAD miles, fetched when driver mode opens and again near the end of
   that stretch. A place whose listed hours say it will be closed when you get there is left out. */
"use strict";
const LOO_AHEAD = 60, LOO_NEAR = .25, LOO_MAX_OFF = .5;
// tier 1 = clean pick, 2 = truck stop / rest area / big store, 3 = other fast food or a public restroom
const LOO_TIERS = [
  [1, /starbucks|in-n-out|in n out|chick-fil-a|panera|peet'?s|buc-ee'?s/i],
  [2, /love'?s|pilot|flying j|\bta\b|travelcenters|petro\b|maverik|walmart|\btarget\b|safeway|costco|fred meyer|raley'?s|winco|albertsons|smith'?s|fry'?s|vons|kroger|whole foods|sprouts|nob hill|bel air|save mart|home depot|lowe'?s|cabela'?s|bass pro/i],
  [3, /mcdonald|jack in the box|carl'?s jr|burger king|wendy'?s|denny'?s|ihop|taco bell|del taco|panda express|chipotle|habit|five guys|black bear|shari'?s|el pollo loco|arby'?s|subway|dutch bros/i],
];
const LOO_LABEL = {1:"Clean pick", 2:"Truck stop or store", 3:"Also nearby"};
const LOO_PENALTY = {1:0, 2:6, 3:12};   // a clean pick 6 miles farther still beats a truck stop

function looTier(t){
  const nm = [t.name, t.brand].filter(Boolean).join(" ").replace(/\u2019/g, "'");
  if (t.highway === "rest_area" || t.highway === "services") return 2;
  if (t.amenity === "toilets") return t.access === "private" || t.access === "no" ? 0 : 3;
  for (const [tier, rx] of LOO_TIERS) if (rx.test(nm)) return tier;
  if (t.shop === "supermarket" || t.shop === "department_store") return 2;
  return 0;
}
function looName(t){
  if (t.highway === "rest_area") return t.name || "Rest area";
  if (t.highway === "services") return t.name || "Service area";
  if (t.amenity === "toilets") return t.name || "Public restroom";
  return t.brand && !(t.name || "").toLowerCase().includes(t.brand.toLowerCase()) ? t.brand : (t.name || t.brand || "Restroom");
}

/* Simple OpenStreetMap opening_hours: "24/7", "Mo-Fr 05:00-21:00; Sa,Su 06:00-20:00", "05:00-22:00".
   Returns true (open), false (closed) or null (can't tell) for a time. */
const OH_DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
function openAt(oh, t){
  if (!oh) return null; oh = oh.trim(); if (/^24\/7$/.test(oh)) return true;
  const dt = new Date(t), day = dt.getDay(), min = dt.getHours()*60 + dt.getMinutes();
  const hm = s => { const [h, m] = s.split(":").map(Number); return h*60 + m; };
  let today = null, yday = null;   // ranges that apply today, and yesterday's ranges that run past midnight
  for (const rule of oh.split(";").map(s => s.trim()).filter(Boolean)) {
    const m = rule.match(/^((?:(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?,?)+)?\s*(off|closed|(?:\d{1,2}:\d\d-\d{1,2}:\d\d,?\s*)+)$/);
    if (!m) { if (/^PH\b/.test(rule)) continue; return null; }
    const days = new Set();
    if (!m[1]) OH_DAYS.forEach((_, i) => days.add(i));
    else for (const part of m[1].split(",").filter(Boolean)) {
      const [a, b] = part.split("-").map(x => OH_DAYS.indexOf(x));
      if (b == null || b < 0) days.add(a); else for (let i = a; ; i = (i+1) % 7) { days.add(i); if (i === b) break; }
    }
    const ranges = /off|closed/.test(m[2]) ? [] : m[2].split(",").map(s => s.trim()).filter(Boolean).map(r => r.split("-").map(hm));
    if (days.has(day)) today = ranges;
    if (days.has((day + 6) % 7)) yday = ranges;
  }
  if (today == null && yday == null) return null;
  if ((today || []).some(([a, b]) => b > a ? min >= a && min < b : min >= a)) return true;
  if ((yday || []).some(([a, b]) => b <= a && min < b)) return true;
  return false;
}

/* A rest area named for one direction ("I-80 Westbound") serves only that side of a divided highway. */
const LOO_DIR = {north:0, east:90, south:180, west:270};
function looRightWay(name, P, i){
  const m = /\b(north|east|south|west)\s*-?bound\b|\b([NESW])B\b/i.exec(name || ""); if (!m) return true;
  const want = m[1] ? LOO_DIR[m[1].toLowerCase()] : LOO_DIR[{N:"north", E:"east", S:"south", W:"west"}[m[2].toUpperCase()]];
  const a = P[Math.max(0, i-3)], b = P[Math.min(P.length-1, i+3)], r = Math.PI/180;
  const brg = (Math.atan2(Math.sin((b[1]-a[1])*r)*Math.cos(b[0]*r), Math.cos(a[0]*r)*Math.sin(b[0]*r) - Math.sin(a[0]*r)*Math.cos(b[0]*r)*Math.cos((b[1]-a[1])*r))/r + 360) % 360;
  return Math.abs(((brg - want + 540) % 360) - 180) < 100;
}

let looQ = null;
function ensureLoo(route, mile){
  const st = route.loo;
  if (looQ || (route.looFail && Date.now() - route.looFail < 5*60e3) || (st && mile >= st.from && mile + 15 <= st.to) || (st && st.to >= route.miles && mile >= st.from)) return;
  const from = Math.max(0, mile - 1), to = Math.min(route.miles, mile + LOO_AHEAD), d = route.d, P = route.P;
  let a = 0; while (a < d.length-1 && d[a]/M_PER_MI < from) a++;
  let b = a; while (b < d.length-1 && d[b]/M_PER_MI < to) b++;
  // small boxes about 10 miles of road long, padded by ~0.6 mi, so the query stays light for the free servers
  const per = Math.max(1, Math.round(10*M_PER_MI/route.step)), boxes = [];
  for (let i = a; i < b; i += per) {
    const seg = P.slice(i, Math.min(b, i + per) + 1), la = seg.map(p => p[0]), lo = seg.map(p => p[1]);
    boxes.push(`${(Math.min(...la)-.009).toFixed(4)},${(Math.min(...lo)-.012).toFixed(4)},${(Math.max(...la)+.009).toFixed(4)},${(Math.max(...lo)+.012).toFixed(4)}`);
  }
  const q = "[out:json][timeout:60];(" + boxes.map(bb =>
    `nwr["amenity"~"^(fast_food|restaurant|cafe|toilets|fuel)$"](${bb});nwr["shop"~"^(supermarket|department_store|wholesale|doityourself|hardware|outdoor)$"](${bb});nwr["highway"~"^(rest_area|services)$"](${bb});`).join("") + ");out center tags;";
  route.looErr = null;
  looQ = overpass(q).then(j => {
    const out = [], seen = new Set();
    for (const e of j.elements || []) {
      const t = e.tags || {}, lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon; if (lat == null) continue;
      const tier = looTier(t); if (!tier) continue;
      let bi = a, bd = 1e18; for (let i = a; i <= b; i++) { const dd = hav([lat, lon], P[i]); if (dd < bd) { bd = dd; bi = i; } }
      const off = bd/M_PER_MI; if (off > LOO_MAX_OFF) continue;
      if (!looRightWay(t.name, P, bi)) continue;   // the "Westbound" rest area is across the freeway when you head east
      const name = looName(t), key = name + "@" + Math.round(d[bi]/M_PER_MI*4); if (seen.has(key)) continue; seen.add(key);   // a shop mapped twice (node and building)
      out.push({tier, name, town:t["addr:city"] || "", lat, lon, mile:d[bi]/M_PER_MI, off, hours:t.opening_hours || "", rest:t.highway === "rest_area" || t.highway === "services", toilet:t.amenity === "toilets"});
    }
    // a restroom mapped inside a rest area is the same stop
    const rests = out.filter(p => p.rest), keep = out.filter(p => !(p.toilet && rests.some(r => hav([r.lat, r.lon], [p.lat, p.lon]) < .15*M_PER_MI)));
    keep.sort((x, y) => x.mile - y.mile); route.loo = {from, to, pois:keep, at:Date.now()}; looQ = null;
    if (!$("#driver").hidden) renderDriver();
  }).catch(e => { console.warn("bathrooms", e); route.looFail = Date.now(); route.looErr = "Couldn't look up bathrooms (no signal or the map server is busy). Tap to try again."; looQ = null;
    if (!$("#driver").hidden) renderDriver(); });
}

/* The best few bathrooms ahead: score = miles ahead + a penalty for a less clean kind or more than ¼ mi off the road.
   Uses the plan's arrival time at each place to leave out ones that will be closed. */
function pickLoos(route, m, live, mile, n = 3){
  if (!route.loo) return [];
  const timeAt = x => { const i = m.bins.findIndex(b => x < b.to); return live.bins[i < 0 ? live.bins.length-1 : i].t; };
  return route.loo.pois.filter(p => p.mile >= mile - .3)
    .map(p => { const eta = timeAt(p.mile), open = openAt(p.hours, eta);
      return {...p, eta, open, ahead:Math.max(0, p.mile - mile), score:Math.max(0, p.mile - mile) + LOO_PENALTY[p.tier] + (p.off > LOO_NEAR ? 4 : 0) + (open === null && !p.rest ? 1 : 0)}; })
    .filter(p => p.open !== false)
    .sort((x, y) => x.score - y.score).slice(0, n);
}

let looOpen = false;
function renderLoo(route, m, live, mile){
  const btn = $("#d-loo"), box = $("#d-loo-list"); if (!btn) return;
  ensureLoo(route, mile);
  box.hidden = !looOpen; btn.setAttribute("aria-expanded", String(looOpen));
  if (!looOpen) return;
  const picks = pickLoos(route, m, live, mile), rows = [];
  if (!route.loo) rows.push(looMsg(route.looErr || "Looking for bathrooms ahead…"));
  else if (!picks.length) rows.push(looMsg(`No bathroom found within ½ mi of the road in the next ${Math.round(route.loo.to - mile)} mi. Try the Rest stop line below.`));
  picks.forEach((p, i) => {
    const sub = [p.tier === 1 ? (i === 0 ? "Best pick · clean chain" : "Clean chain") : p.rest ? "Rest area" : LOO_LABEL[p.tier],
      p.off <= .1 ? "at the exit" : p.off <= .3 ? "¼ mi off" : "½ mi off",
      p.town, `~${fmtT(p.eta, false)}`, p.hours === "24/7" ? "open 24 h" : p.open === true ? "open then" : ""].filter(Boolean).join(" · ");
    const icon = p.tier === 1 ? "☕" : p.rest ? "🅿️" : p.tier === 2 ? "🛒" : "🚻";
    const row = stopLine(icon, `${p.name} · ${p.ahead < 1 ? "<1" : p.ahead.toFixed(0)} mi`, sub, p);
    row.classList.add("loo", "t" + p.tier); rows.push(row);
  });
  box.replaceChildren(...rows);
}
function looMsg(text){ const d = document.createElement("p"); d.className = "loo-msg"; d.textContent = text; return d; }

$("#d-loo")?.addEventListener("click", () => {
  const r = S.route;
  if (looOpen && r && r.looErr) { r.looErr = null; r.looFail = 0; }   // a tap after a failed lookup tries again
  else looOpen = !looOpen;
  if (r && r.looErr) { r.looErr = null; r.looFail = 0; }
  renderDriver();
  if (looOpen) $("#d-loo-list").scrollIntoView({block:"nearest", behavior:"smooth"});
});
