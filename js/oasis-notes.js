/* Oasis family notes: ratings (overall, Lorelie's Loo Review, safety), tick boxes and text per Supercharger, kept in
   a Google Sheet through a small Apps Script web app (tools/oasis-notes.gs). Read on load, kept on the phone for
   offline use; notes written without signal wait in a queue and go out later. */
"use strict";
const NOTES_URL_DEF = "";   // the family sheet's web app address; also settable in Oasis range settings
const NOTE_FLAGS = [["lit", "Well lit at night"], ["lounge", "Lounge or indoor restroom"], ["walk", "Nice place to walk"], ["late", "Food open late"],
  ["fenced", "Fenced or isolated lot"], ["broken", "Broken stalls"], ["busy", "Often busy"]];
const LOO_ICON = `<svg class="loo-ic" viewBox="0 0 120 130" aria-hidden="true"><path d="M28 56h64c0 22-14 34-32 34S28 78 28 56z" fill="#eef3f0"/><ellipse cx="60" cy="56" rx="32" ry="8" fill="#4fb39a"/><rect x="48" y="88" width="24" height="16" rx="3" fill="#cfe0d8"/><rect x="66" y="26" width="26" height="28" rx="4" fill="#cfe0d8"/><path transform="translate(24,30)" d="M0-12C2-3 3-2 12 0 3 2 2 3 0 12-2 3-3 2-12 0-3-2-2-3 0-12z" fill="#e9c46a"/><path transform="translate(100,40) scale(.8)" d="M0-12C2-3 3-2 12 0 3 2 2 3 0 12-2 3-3 2-12 0-3-2-2-3 0-12z" fill="#e9c46a"/><path transform="translate(104,80) scale(.7)" d="M0-12C2-3 3-2 12 0 3 2 2 3 0 12-2 3-3 2-12 0-3-2-2-3 0-12z" fill="#e9c46a"/></svg>`;
const notesURL = () => store.get("oasisNotesUrl", NOTES_URL_DEF);

async function notesFetch(){
  const url = notesURL(); if (!url) return store.get("oasisNotes", []);
  try { const j = await (await fetch(url)).json(); store.set("oasisNotes", j.rows || []); return j.rows || []; }
  catch (e) { return store.get("oasisNotes", []); }
}
/* Fold the notes (sheet + waiting queue) into each site: averages, flags seen, newest notes first. */
function notesApply(sites, rows){
  const by = new Map(); for (const r of [...rows, ...store.get("oasisQueue", [])]) { if (!by.has(r.site)) by.set(r.site, []); by.get(r.site).push(r); }
  const avg = (a, k) => { const v = a.map(r => +r[k]).filter(x => x >= 1 && x <= 5); return v.length ? v.reduce((x, y) => x + y, 0)/v.length : null; };
  for (const s of sites) { const a = by.get(s.id); if (!a) { delete s.notes; continue; }
    a.sort((x, y) => new Date(y.when) - new Date(x.when));
    s.notes = a; s.rating = avg(a, "overall"); s.loo = avg(a, "loo"); s.safe = avg(a, "safety");
    s.flags = [...new Set(a.flatMap(r => String(r.flags || "").split(",").filter(Boolean)))]; }
  return sites;
}
async function notesFlush(){
  const url = notesURL(), q = store.get("oasisQueue", []); if (!url || !q.length || !navigator.onLine) return;
  const left = [];
  for (const n of q) { try { await fetch(url, {method:"POST", headers:{"Content-Type":"text/plain;charset=utf-8"}, body:JSON.stringify(n)}); } catch (e) { left.push(n); } }
  store.set("oasisQueue", left); if (left.length < q.length) { OASIS.sites && notesApply(OASIS.sites, await notesFetch()); }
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
    const n = {when:new Date().toISOString(), site:site.id, siteName:site.name, who:$id("n-who").value.trim(), overall:val("n-overall"), loo:val("n-loo"), safety:val("n-safety"),
      flags:[...document.querySelectorAll(".o-flags input:checked")].map(x => x.value).join(","), text:$id("n-text").value.trim()};
    if (!n.overall && !n.loo && !n.safety && !n.text && !n.flags) { $id("n-msg").textContent = "Add a rating, a tick or a few words first."; return; }
    store.set("oasisWho", n.who); store.set("oasisQueue", [...store.get("oasisQueue", []), n]);
    notesApply(OASIS.sites, store.get("oasisNotes", []));
    $id("n-msg").textContent = notesURL() ? "Saved. Sending to the family sheet…" : "Saved on this phone. Add the family sheet address in Oasis range settings to share it.";
    await notesFlush(); setTimeout(() => { $id("o-sheet").hidden = true; if (OD.sel && !$id("o-view").hidden) odCard(OD.sel); }, 900);
  });
}
