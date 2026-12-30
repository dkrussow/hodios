/* Oasis family notes: ratings (overall, Lorelie's Loo Review, safety), tick boxes and text per Supercharger, kept in
   a Google Sheet through a small Apps Script web app (tools/oasis-notes.gs). Read on load, kept on the phone for
   offline use; notes written without signal wait in a queue and go out later. */
"use strict";
const NOTES_URL_DEF = "https://script.google.com/macros/s/AKfycby_dBWuUFklK6lZ3-ydrYRmC7z-GnwfXvehjre6Z0nMyeLn9gipxaHLU_R3sXc9UTsp/exec";   // the family sheet's web app address (anyone who reads this public file could read and add notes); also settable per phone
const NOTE_FLAGS = [["lit", "Well lit at night"], ["lounge", "Lounge or indoor restroom"], ["walk", "Nice place to walk"], ["late", "Food open late"],
  ["fenced", "Fenced or isolated lot"], ["broken", "Broken stalls"], ["busy", "Often busy"]];
const LOO_ICON = (() => {   // Lorelie's Loo Review: gold award rosette with the sparkle bowl (Dave's pick, option A)
  const spark = (x, y, k) => `<path transform="translate(${x},${y}) scale(${k})" d="M0-12C2-3 3-2 12 0 3 2 2 3 0 12-2 3-3 2-12 0-3-2-2-3 0-12z" fill="#e9c46a"/>`;
  const petals = Array.from({length:18}, (_, i) => { const t = i*Math.PI/9; return `<circle cx="${(60 + 32*Math.cos(t)).toFixed(1)}" cy="${(54 + 32*Math.sin(t)).toFixed(1)}" r="6.4" fill="#e9c46a"/>`; }).join("");
  return `<svg class="loo-ic" viewBox="0 0 120 130" aria-hidden="true"><path d="M46 78l-12 40 15-8 9 13 6-38z" fill="#ef6b5b"/><path d="M74 78l12 40-15-8-9 13-6-38z" fill="#c94f42"/>${petals}<circle cx="60" cy="54" r="32" fill="#e9c46a"/><circle cx="60" cy="54" r="25" fill="#1a211e"/>` +
    `<g transform="translate(60,50) scale(.85)"><path d="M-22 0h44c0 15-10 23-22 23S-22 15-22 0z" fill="#eef3f0"/><ellipse cx="0" cy="0" rx="22" ry="5.5" fill="#4fb39a"/><rect x="-8" y="21" width="16" height="9" rx="2" fill="#cfe0d8"/><rect x="5" y="-20" width="17" height="18" rx="3" fill="#cfe0d8"/></g>` +
    spark(88, 22, .6) + spark(30, 24, .5) + spark(96, 70, .45) + `</svg>`;
})();
const notesURL = () => store.get("oasisNotesUrl", NOTES_URL_DEF);

async function notesFetch(){
  const url = notesURL(); if (!url) return store.get("oasisNotes", []);
  try { const r = await fetch(url); if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json(); const rows = Array.isArray(j && j.rows) ? j.rows.filter(x => x && typeof x === "object") : null;
    if (!rows) throw new Error("bad reply");
    try { store.set("oasisNotes", rows); } catch (e) {}   // a very big sheet may not fit on the phone; still use it this time
    return rows; }
  catch (e) { const c = store.get("oasisNotes", []); return Array.isArray(c) ? c : []; }
}
/* Fold the notes (sheet + waiting queue) into each site: averages, flags seen, newest notes first. */
function notesApply(sites, rows){
  const q = store.get("oasisQueue", []), all = [...(Array.isArray(rows) ? rows : []), ...(Array.isArray(q) ? q : [])];
  const by = new Map(); for (const r of all) { if (!r || r.site == null) continue; const id = String(r.site); if (!by.has(id)) by.set(id, []); by.get(id).push(r); }
  const avg = (a, k) => { const v = a.map(r => +r[k]).filter(x => x >= 1 && x <= 5); return v.length ? v.reduce((x, y) => x + y, 0)/v.length : null; };
  for (const s of sites) { const a = by.get(String(s.id)); if (!a) { delete s.notes; continue; }
    a.sort((x, y) => new Date(y.when) - new Date(x.when));
    s.notes = a; s.rating = avg(a, "overall"); s.loo = avg(a, "loo"); s.safe = avg(a, "safety");
    s.flags = [...new Set(a.flatMap(r => String(r.flags || "").split(",").filter(Boolean)))]; }
  return sites;
}
/* Send waiting notes one at a time; a note leaves the queue only when the sheet said ok. One flush at a time. */
let flushing = null;
function notesFlush(){ return flushing ||= notesFlushNow().finally(() => flushing = null); }
async function notesFlushNow(){
  const url = notesURL(); if (!url || !navigator.onLine) return;
  let sent = 0;
  for (;;) {
    const q = store.get("oasisQueue", []); if (!q.length) break;
    const n = q[0];
    try { const r = await fetch(url, {method:"POST", headers:{"Content-Type":"text/plain;charset=utf-8"}, body:JSON.stringify(n)});
      const j = r.ok ? await r.json().catch(() => null) : null; if (!j || !j.ok) break; }
    catch (e) { break; }
    const cur = store.get("oasisQueue", []); store.set("oasisQueue", n.qid ? cur.filter(x => x.qid !== n.qid) : cur.slice(1)); sent++;
  }
  if (sent && OASIS.sites) notesApply(OASIS.sites, await notesFetch());
}
window.addEventListener("online", notesFlush);

/* Ratings line for a card: stars, Loo Review, safety, flags, latest note. */
function ratingHTML(site, full){
  site = siteNow(site);
  if (!site.notes) return `<div class="o-rate note">No family notes yet</div>`;
  const st = x => x == null ? "–" : x.toFixed(1);
  const f = (site.flags || []).map(k => (NOTE_FLAGS.find(x => x[0] === k) || [, k])[1]);
  const last = site.notes.find(n => n.text);
  return `<div class="o-rate"><span class="stars">★ ${st(site.rating)}</span><span class="loo">${LOO_ICON} ${st(site.loo)}</span><span>🛡 ${st(site.safe)}</span>${f.length ? `<span class="note">${f.slice(0, full ? 9 : 2).map(oesc).join(" · ")}</span>` : ""}</div>` +
    (last ? `<div class="note o-quote">"${oesc(String(last.text).slice(0, full ? 400 : 90))}" · ${oesc(last.who || "")}${last.when ? ", " + new Date(last.when).toLocaleDateString("en-US", {month:"short", year:"numeric"}) : ""}</div>` : "") +
    (full ? site.notes.slice(1).filter(n => n.text).slice(0, 8).map(n => `<div class="note o-quote">"${oesc(n.text)}" · ${oesc(n.who || "")}</div>`).join("") : "");
}

/* The note form, in the bottom sheet. */
function noteForm(site){
  const pick = (id, label) => `<fieldset class="o-stars" id="${id}"><legend>${label}</legend>${[1, 2, 3, 4, 5].map(v => `<label><input type="radio" name="${id}" value="${v}"><span>${v}</span></label>`).join("")}</fieldset>`;
  $id("o-sheet-in").innerHTML = `<div class="o-vtop"><b>Note: ${oesc(site.name)}</b><button class="btn ghost sm" type="button" id="o-sheet-close">✕ Close</button></div>
    <label class="o-big">Your name<input id="n-who" value="${oesc(store.get("oasisWho", ""))}" autocomplete="name"></label>
    ${pick("n-overall", "Overall")}${pick("n-loo", `${LOO_ICON} Lorelie's Loo Review`)}${pick("n-safety", "🛡 Safety and security")}
    <div class="o-flags">${NOTE_FLAGS.map(([k, t]) => `<label class="check"><input type="checkbox" value="${k}"> ${t}</label>`).join("")}</div>
    <label class="o-big">Notes<textarea id="n-text" rows="4" placeholder="What was it like? Food, walk, kids, anything to remember"></textarea></label>
    <button class="btn" type="button" id="n-save" style="width:100%">Save note</button><p class="note" id="n-msg"></p>`;
  $id("o-sheet").hidden = false; $id("o-sheet-close").addEventListener("click", () => $id("o-sheet").hidden = true);
  $id("n-save").addEventListener("click", async () => {
    const val = id => +(document.querySelector(`#${id} input:checked`) || {}).value || "";
    const btn = $id("n-save"); if (btn.disabled) return; btn.disabled = true;
    const n = {qid:Date.now().toString(36) + Math.random().toString(36).slice(2, 7), when:new Date().toISOString(), site:String(site.id), siteName:site.name, who:$id("n-who").value.trim(), overall:val("n-overall"), loo:val("n-loo"), safety:val("n-safety"),
      flags:[...document.querySelectorAll(".o-flags input:checked")].map(x => x.value).join(","), text:$id("n-text").value.trim()};
    if (!n.overall && !n.loo && !n.safety && !n.text && !n.flags) { $id("n-msg").textContent = "Add a rating, a tick or a few words first."; btn.disabled = false; return; }
    store.set("oasisWho", n.who); store.set("oasisQueue", [...store.get("oasisQueue", []), n]);
    notesApply(OASIS.sites, store.get("oasisNotes", []));
    $id("n-msg").textContent = notesURL() ? "Saved. Sending to the family sheet…" : "Saved on this phone. Add the family sheet address in the charging settings to share it.";
    await notesFlush();
    if (notesURL() && store.get("oasisQueue", []).some(x => x.qid === n.qid)) $id("n-msg").textContent = "Saved on this phone; it will go to the family sheet when there's signal."; setTimeout(() => { $id("o-sheet").hidden = true; if (OD.sel && !$id("o-view").hidden) odCard(OD.sel); }, 900);
  });
}
