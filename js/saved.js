/* Hodios saved trips: keep up to 5 planned trips on this device (route, forecast, gas and help, cell coverage,
   closures) so a trip opens and driver mode works without signal, and a "What changed" check that compares a saved
   trip with today's forecast and closures and lists only the differences. Plain script, loaded after trip.js. */
"use strict";
const TRIP_MAX = 5;
const tripList = () => store.get("trips", []);
/* The route as stored: everything the page needs, without the pending-fetch promises. */
function packRoute(r){ const o = {}; for (const k in r) if (!/^(svcP|advP|covP|hazP)$/.test(k)) o[k] = r[k]; return o; }

async function saveTrip(){
  const {route, wx, sim} = S, o = S.opts[S.sel];
  const id = S.saved ? S.saved.id : "t" + Date.now().toString(36);
  const name = `${$("#from").value || route.from.name || "My location"} to ${$("#to").value || route.to.name}`;
  const sb = shortBriefing(S.m, sim);
  const rec = {id, name, savedAt:Date.now(), dep:sim.t0, arrive:sim.arrive, lv:sb.lv, label:o.label,
    form:{from:$("#from").value, to:$("#to").value, vias:$("#vias").value, vehicle:$("#vehicle").value, trailer:$("#trailer").checked, grades:$("#grades").checked, preset:$("#preset").value},
    route:packRoute(route), wx};
  await idb.put("trip:" + id, rec);
  const back = await idb.get("trip:" + id);
  if (!back) { status("Couldn't save on this device (private browsing or storage full?).", true); return; }
  let list = tripList().filter(t => t.id !== id);
  list.unshift({id, name, savedAt:rec.savedAt, dep:rec.dep, lv:rec.lv, veh:vehKey()});
  for (const t of list.slice(TRIP_MAX)) idb.put("trip:" + t.id, null);
  list = list.slice(0, TRIP_MAX); store.set("trips", list);
  S.saved = {id, rec}; renderSaved(); renderRecheck();
  status(`Saved on this device: ${name}. It opens without signal from the Saved trips list.`);
}

async function openTrip(id){
  const rec = await idb.get("trip:" + id);
  if (!rec) { status("That saved trip is gone from this device.", true); store.set("trips", tripList().filter(t => t.id !== id)); renderSaved(); return; }
  const f = rec.form;
  $("#from").value = f.from; $("#to").value = f.to; $("#vias").value = f.vias || "";
  $("#vehicle").value = f.vehicle; $("#trailer").checked = f.trailer; $("#grades").checked = f.grades; $("#preset").value = f.preset;
  syncVehUI(); saveVeh(); if (typeof renderFuelForm === "function") renderFuelForm();
  S.trip = null; renderDays();
  await passesReady;
  S.route = rec.route; S.wx = rec.wx; S.now = Date.now();
  S.opts = [{label:rec.label || "Saved", route:rec.route, wx:rec.wx, models:{}}]; S.sel = 0;
  S.saved = {id, rec}; S.fitted = false; S.view = null; S.detail = null; S.cursor = null; S.best = null;
  $("#changes").hidden = true;
  replan(rec.dep >= S.now ? Math.ceil(rec.dep/H3)*H3 : null);
  renderRecheck();
  status(`Saved trip: ${rec.name}. Forecast from ${fmtT(rec.wx.fetchedAt)}.` + (navigator.onLine === false ? " No signal now: showing the saved copy." : " Tap What changed? to compare with today's forecast."));
  $("#out").scrollIntoView({behavior:"smooth"});
}
function deleteTrip(id){ idb.put("trip:" + id, null); store.set("trips", tripList().filter(t => t.id !== id)); if (S.saved && S.saved.id === id) S.saved = null; renderSaved(); renderRecheck(); }

function renderSaved(){
  const list = tripList(), box = $("#saved");
  box.hidden = !list.length; if (!list.length) return;
  $("#saved-list").replaceChildren(...list.map(t => {
    const li = document.createElement("li"), lv = t.lv == null ? -1 : t.lv;
    li.innerHTML = `<span class="lv l${lv}"></span> <b></b> <span class="note"></span> <button type="button" class="btn ghost sm">Open</button> <button type="button" class="linkbtn">Delete</button>`;
    li.querySelector(".lv").textContent = lv < 0 ? "No data" : LEVEL[lv];
    li.querySelector("b").textContent = t.name;
    li.querySelector(".note").textContent = `leave ${fmtT(t.dep)} · saved ${fmtT(t.savedAt)}`;
    li.querySelector(".btn").onclick = () => openTrip(t.id);
    li.querySelector(".linkbtn").onclick = () => deleteTrip(t.id);
    return li; }));
}
function renderRecheck(){ $("#recheck").hidden = !S.saved; $("#savetrip").textContent = S.saved ? "Update saved trip" : "Save trip"; }

/* ---------- What changed: same route and departure, saved forecast against today's ---------- */
async function recheck(){
  if (!S.saved) return;
  const btn = $("#recheck"), rec = S.saved.rec, route = S.route, t0 = S.sim.t0;
  btn.disabled = true; btn.textContent = "Checking…";
  try {
    const oldM = buildModel({...route, adv:rec.route.adv, haz:rec.route.haz}, rec.wx, vehNow()), oldSim = simulate(oldM, t0);
    GRID_CACHE.clear && GRID_CACHE.clear();
    const wx = await fetchWeather(route, m => status(m));
    try { route.adv = await fetchAdvisories(route); } catch (e) {}
    try { if (typeof fetchHazards === "function") route.haz = await fetchHazards(route, wx); } catch (e) {}
    const newM = buildModel(route, wx, vehNow()), newSim = simulate(newM, t0);
    const items = diffPlans(oldM, oldSim, newM, newSim, rec.wx.fetchedAt);
    S.wx = wx; S.opts[S.sel].wx = wx; S.opts[S.sel].models = {}; S.now = Date.now();
    replan(S.cand.includes(t0) ? t0 : null);
    $("#changes-list").replaceChildren(...items.map(t => Object.assign(document.createElement("li"), {textContent:t})));
    $("#changes").hidden = false; $("#changes").scrollIntoView({behavior:"smooth", block:"nearest"});
    await saveTrip();
    status(`Checked against the forecast from ${fmtT(wx.fetchedAt)}. The saved copy now has the new forecast.`);
  } catch (e) { status("Couldn't check now (no signal?). The saved plan is still shown.", true); }
  finally { btn.disabled = false; btn.textContent = "What changed?"; }
}
/* Plain-language differences: overall verdict and arrival, then each stretch whose level moved by Caution or more. */
function diffPlans(oM, oS, nM, nS, oldAt){
  const name = lv => lv < 0 ? "beyond the forecast" : LEVEL[lv];
  const lvAt = (m, s, i) => s.bins[i].nodata ? -1 : Math.max(s.bins[i].cl, m.bins[i].gl);
  const out = [], ow = oS.nodata ? -1 : oS.worst, nw = nS.nodata ? -1 : nS.worst;
  out.push(ow === nw ? `Worst stretch is still ${name(nw)}.` : `Worst stretch is now ${name(nw)} (was ${name(ow)}).`);
  const dA = Math.round((nS.arrive - oS.arrive)/60e3);
  if (Math.abs(dA) >= 10) out.push(`Arrival ${dA > 0 ? "later" : "earlier"} by ${Math.abs(dA)} min: about ${fmtT(nS.arrive, false)}.`);
  let run = null; const runs = [];
  nM.bins.forEach((b, i) => {
    const o = lvAt(oM, oS, i), n = lvAt(nM, nS, i), big = o !== n && Math.max(o, n) >= 2;
    if (big && run && run.o === o && run.n === n) { run.to = b.to; run.why.push(...(nS.bins[i].why || [])); return; }
    run = big ? {o, n, from:b.from, to:b.to, place:b.wp.place, why:[...(nS.bins[i].why || [])]} : null; if (run) runs.push(run); });
  for (const r of runs.slice(0, 8)) {
    const why = tidy(r.why).map(w => w.replace(/^Support: /, "")).slice(0, 2).join(", ");
    out.push(`Miles ${r.from.toFixed(0)}–${r.to.toFixed(0)}${r.place ? " near " + r.place : ""}: now ${name(r.n)}, was ${name(r.o)}${r.n > r.o && why ? ` (${why})` : ""}.`);
  }
  if (runs.length > 8) out.push(`And ${runs.length - 8} more stretches; see the map.`);
  if (!runs.length) out.push(`No stretch changed by Caution or more since the forecast of ${fmtT(oldAt)}.`);
  return out;
}

(function wireSaved(){
  $("#savetrip").addEventListener("click", saveTrip);
  $("#recheck").addEventListener("click", recheck);
  $("#plan-form").addEventListener("submit", () => { S.saved = null; renderRecheck(); $("#changes").hidden = true; }, true);
  renderSaved(); renderRecheck();
})();
