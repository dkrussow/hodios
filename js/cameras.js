/* Hodios travel cameras along the route.
   California: Caltrans CWWP2 camera lists (no key, CORS open): a still that updates about every minute, and a live
   video stream for most cameras. Washington: WSDOT Highway Cameras (JSONP, same access code as the alerts).
   Oregon: TripCheck camera list, copied by the GitHub job to the oregon-data branch (TripCheck can't be read from
   a browser); Utah cameras the same way from UDOT. Only cameras within half a mile of the route are kept. */
"use strict";
const CAM_NEAR_MI = 0.5;
const CAM_STATES = {
  CA: p => p[0] > 32.5 && p[0] < 42 && p[1] < -114.1 && p[1] < (p[0] >= 39 ? -120 : -120 + (39 - p[0])*1.35),
  WA: p => p[0] > 45.6 && p[0] < 49.1 && p[1] > -124.9 && p[1] < -116.9,
  UT: p => p[0] > 37 && p[0] < 42 && p[1] > -114.06 && p[1] < -109.04,
  OR: p => p[0] > 41.99 && p[0] < 46.3 && p[1] > -124.6 && p[1] < -116.45,
};

async function camsCA(){
  const pad = n => String(n).padStart(2, "0");
  const lists = await Promise.all(Array.from({length:12}, (_, i) => i + 1).map(d =>
    fetch(`https://cwwp2.dot.ca.gov/data/d${d}/cctv/cctvStatusD${pad(d)}.json`).then(r => r.ok ? r.json() : {data:[]}).then(j => j.data || []).catch(() => [])));
  return lists.flat().map(x => x.cctv).filter(c => c && c.inService === "true").map(c => ({
    src:"Caltrans", name:c.location.locationName, lat:+c.location.latitude, lon:+c.location.longitude, route:c.location.route,
    img:c.imageData.static.currentImageURL, video:c.imageData.streamingVideoURL || "", place:c.location.nearbyPlace || ""}));
}
async function camsWA(){
  const d = await jsonp(`https://wsdot.wa.gov/Traffic/api/HighwayCameras/HighwayCamerasREST.svc/GetCamerasAsJson?AccessCode=${WSDOT_KEY}`);
  return (d || []).filter(c => c.IsActive && !/aviation/i.test(c.CameraOwner || "")).map(c => ({
    src:"WSDOT", name:c.Title, lat:c.DisplayLatitude || c.CameraLocation.Latitude, lon:c.DisplayLongitude || c.CameraLocation.Longitude,
    route:c.CameraLocation.RoadName || "", img:c.ImageURL, video:"", place:""}));
}
async function camsCopied(file, src){
  const r = await fetch(OREGON_URL.replace("oregon.json", file), {cache:"no-cache"});
  if (!r.ok) throw new Error(`${src} cameras ${r.status}`);
  return (await r.json()).cams.map(c => ({src, ...c, video:"", place:""}));
}
const camsOR = () => camsCopied("oregon-cams.json", "TripCheck"), camsUT = () => camsCopied("utah-cams.json", "UDOT");

/* Cameras near the route, each with its route mile. */
async function fetchCameras(route){
  const P = route.P, has = k => P.some((p, i) => !(i % 40) && CAM_STATES[k](p));
  const want = [has("CA") && camsCA(), has("WA") && camsWA(), has("OR") && camsOR(), has("UT") && camsUT()].filter(Boolean)
    .map(p => p.catch(e => { console.warn("cameras", e); return []; }));
  const all = (await Promise.all(want)).flat().filter(c => isFinite(c.lat) && isFinite(c.lon) && c.img);
  // nearest route sample: a coarse pass every ~0.5 mi, then refine
  const n = P.length, coarse = []; for (let i = 0; i < n; i += Math.max(1, Math.round(M_PER_MI/2/route.step))) coarse.push(i);
  const lo = Math.min(...coarse.map(i => P[i][1])) - .1, hi = Math.max(...coarse.map(i => P[i][1])) + .1;
  const la0 = Math.min(...coarse.map(i => P[i][0])) - .1, la1 = Math.max(...coarse.map(i => P[i][0])) + .1;
  const out = [], seen = new Set();
  for (const c of all) {
    if (c.lat < la0 || c.lat > la1 || c.lon < lo || c.lon > hi) continue;
    const p = [c.lat, c.lon]; let bi = 0, bd = 1e18;
    for (const i of coarse) { const d = hav(p, P[i]); if (d < bd) { bd = d; bi = i; } }
    if (bd > 3*M_PER_MI) continue;
    for (let i = Math.max(0, bi-30); i < Math.min(n, bi+30); i++) { const d = hav(p, P[i]); if (d < bd) { bd = d; bi = i; } }
    if (bd > CAM_NEAR_MI*M_PER_MI) continue;
    const key = c.img; if (seen.has(key)) continue; seen.add(key);
    out.push({...c, mile:route.d[bi]/M_PER_MI});
  }
  return out.sort((a, b) => a.mile - b.mile);
}

/* Popup body for one camera: the latest picture (cache-busted so it is current) and a live-video button. */
function camHTML(c, k){
  const bust = c.img + (c.img.includes("?") ? "&" : "?") + "t=" + Math.floor(Date.now()/60e3);
  return `<div class="cam-pop"><b>${esc(c.name)}</b><div class="note">${c.src} camera · mile ${c.mile.toFixed(0)}</div>` +
    `<img src="${esc(bust)}" alt="Latest picture from ${esc(c.name)}" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('p'),{className:'note',textContent:'This camera has no picture right now.'}))">` +
    (c.video ? `<button type="button" class="btn sm" data-cam="${k}">Play live video</button>` : "") + `</div>`;
}
const esc = s => String(s ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[ch]));

/* Live video in a small window. Safari plays the stream directly; other browsers load hls.js on first use. */
let HLS_P = null, camHls = null;
function loadHls(){
  return HLS_P || (HLS_P = new Promise((res, rej) => { const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/hls.js@1.5.20/dist/hls.min.js"; s.onload = () => res(window.Hls); s.onerror = () => { HLS_P = null; rej(new Error("video player didn't load")); };
    document.head.appendChild(s); }));
}
function camClose(){
  const box = document.getElementById("camv"); if (!box) return;
  if (camHls) { camHls.destroy(); camHls = null; }
  const v = box.querySelector("video"); v.pause(); v.removeAttribute("src"); v.load(); box.hidden = true;
}
async function camPlay(c){
  let box = document.getElementById("camv");
  if (!box) {
    box = document.createElement("div"); box.id = "camv"; box.className = "tour"; box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true");
    box.innerHTML = `<div class="tour-card cam-card"><div class="cam-head"><b id="camv-t"></b><button type="button" class="btn ghost sm" id="camv-x">Close</button></div>
      <video controls muted playsinline autoplay></video><p class="note" id="camv-m"></p></div>`;
    document.body.appendChild(box);
    box.querySelector("#camv-x").onclick = camClose;
    box.addEventListener("click", e => { if (e.target === box) camClose(); });
    box.addEventListener("keydown", e => { if (e.key === "Escape") camClose(); });
  }
  const v = box.querySelector("video"), msg = box.querySelector("#camv-m");
  box.querySelector("#camv-t").textContent = c.name; msg.textContent = "Connecting to the camera…"; box.hidden = false; box.querySelector("#camv-x").focus();
  v.poster = c.img;
  const fail = () => { msg.innerHTML = `Live video isn't available from this camera right now. The picture above is the latest still.`; };
  v.onplaying = () => { msg.textContent = `Live from Caltrans. Video can lag by a minute or so.`; };
  try {
    if (v.canPlayType("application/vnd.apple.mpegurl")) { v.src = c.video; v.onerror = fail; await v.play().catch(() => {}); return; }
    const Hls = await loadHls();
    if (!Hls.isSupported()) return fail();
    camHls = new Hls({maxBufferLength:10}); camHls.loadSource(c.video); camHls.attachMedia(v);
    camHls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) { camHls.destroy(); camHls = null; fail(); } });
    v.play().catch(() => {});
  } catch (e) { fail(); }
}
