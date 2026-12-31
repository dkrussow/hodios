/* I-80 check and reopen alarm.
   "Check if I-80 is open right now" reads Caltrans' chain control feed (CWWP2, district 3, CORS open): a checkpoint showing
   RC is closed to traffic. If any is, a pop-up offers "Alert me when the freeway is open", which starts the Reopen alarm
   GitHub job (.github/workflows/reopen-alarm.yml). That job also reads roads.dot.ca.gov, checks every minute and rings
   the phone through ntfy when Caltrans shows I-80 open again.
   Starting and stopping the job needs a GitHub key (fine-grained, Actions on this repository only) that is kept only in
   this browser's storage; the site and repository are public, so no key is in the code. A failed Caltrans fetch is
   reported as "couldn't check", never as open. */
"use strict";
(() => {
  const REPO = "dkrussow/hodios", WF = "reopen-alarm.yml", API = `https://api.github.com/repos/${REPO}/actions`;
  const CC = "https://cwwp2.dot.ca.gov/data/d3/cc/ccStatusD03.json";
  const KEY_URL = "https://github.com/settings/personal-access-tokens/new?" + new URLSearchParams({name:"Travel Buddha reopen alarm",
    description:"Lets the Travel Buddha page start and stop the I-80 reopen alarm. Kept only on my phone.", expires_in:"366", actions:"write"});
  const el = id => document.getElementById(id), chk = el("i80chk"), res = el("i80-res"), box = el("al"), msg = el("al-msg");
  if (!chk || !box) return;
  const getKey = () => store.get("ghkey", ""), setKey = k => store.set("ghkey", k);
  let last = null, lastCheck = null, poll = null;

  /* ---------- Caltrans check ---------- */
  async function checkI80(){
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 30000);
    try {
      const r = await fetch(CC + "?t=" + Date.now(), {signal:ctl.signal, cache:"no-store"});
      if (!r.ok) throw new Error("HTTP " + r.status);
      const all = ((await r.json()).data || []).map(x => x.cc).filter(Boolean);
      const i80 = all.filter(c => c.location && c.location.route === "I-80" && c.inService === "true");
      if (!i80.length) throw new Error("no I-80 checkpoints in the feed");
      const closed = {East:[], West:[]}, since = {};
      for (const c of i80) {
        if (c.statusData.status !== "RC") continue;
        const d = c.location.direction === "West" ? "West" : c.location.direction === "East" ? "East" : null;
        for (const k of d ? [d] : ["East", "West"]) if (!closed[k].includes(c.location.locationName)) closed[k].push(c.location.locationName);
        // Caltrans times are California local time: keep them as text, earliest first
        const ts = c.statusData.statusTimestamp || {}, t = `${ts.statusDate || ""} ${ts.statusTime || ""}`.trim();
        for (const k of d ? [d] : ["East", "West"]) if (t && (!since[k] || t < since[k])) since[k] = t;
      }
      // counties of every I-80 checkpoint: the alarm then ignores closures elsewhere on I-80 (the Bay Area, say)
      const counties = [...new Set(i80.map(c => ({WAS:"Washoe"})[c.location.county] || c.location.county).filter(n => n && n.length > 3))];
      const chains = [...new Set(i80.filter(c => /^R-[123]$/.test(c.statusData.status)).map(c => c.statusData.status))].sort();
      const trailers = i80.some(c => c.statusData.status === "TTA");
      return {ok:true, closed, since, counties, chains, trailers, at:Date.now()};
    } catch (e) { return {ok:false, err:e.name === "AbortError" ? "timed out" : e.message, at:Date.now()}; }
    finally { clearTimeout(to); }
  }
  const tm = t => new Date(t).toLocaleTimeString([], {hour:"numeric", minute:"2-digit"});
  const caTime = s => { const m = /(\d{4}-\d\d-\d\d) (\d\d):(\d\d)/.exec(s || ""); if (!m) return "";
    const h = +m[2], today = new Date().toLocaleDateString("en-CA", {timeZone:"America/Los_Angeles"});
    return `${h % 12 || 12}:${m[3]} ${h < 12 ? "AM" : "PM"}${m[1] === today ? "" : " on " + m[1].slice(5).replace("-", "/")} California time`; };
  const dirLine = (r, k) => `${k}bound closed at ${r.closed[k].join(", ")}${r.since[k] ? ` (since ${caTime(r.since[k])})` : ""}`;

  async function runCheck(){
    res.hidden = false; res.textContent = "Checking Caltrans…";
    const r = lastCheck = await checkI80();
    if (!chk.checked) { res.hidden = true; return; }
    if (!r.ok) {
      res.innerHTML = `<b class=closed>Couldn't check I-80</b>: Caltrans didn't answer (${esc(r.err)}). This doesn't mean it's open. <button type=button class=linkbtn id=i80-again>Try again</button> or see <a href="https://quickmap.dot.ca.gov/" target=_blank rel=noopener>QuickMap</a>. ${TOOLS}`;
      el("i80-again").onclick = runCheck; el("i80-tools").onclick = () => openPopup(null); showRunning(); return;
    }
    const shut = ["East", "West"].filter(k => r.closed[k].length);
    const extra = (r.chains.length ? ` Chain controls ${r.chains.join(", ")} in force.` : "") + (r.trailers ? " Trailers are being turned around." : "");
    if (!shut.length) {
      res.innerHTML = `<b class=open>I-80 is open</b> at every Caltrans chain-control checkpoint (as of ${tm(r.at)}).${esc(extra)} <button type=button class=linkbtn id=i80-again>Check again</button> ${TOOLS}`;
      el("i80-tools").onclick = () => openPopup(null);
    } else {
      res.innerHTML = `<b class=closed>I-80 is closed</b>: ${esc(shut.map(k => dirLine(r, k)).join("; "))}.${esc(extra)} <button type=button class=linkbtn id=i80-alert>Alert me when it opens</button> <a href="alarm-help.html">Phone setup</a> <button type=button class=linkbtn id=i80-again>Check again</button>`;
      el("i80-alert").onclick = () => openPopup(r);
      openPopup(r);
    }
    el("i80-again").onclick = runCheck;
    showRunning();
  }
  const TOOLS = `<button type=button class=linkbtn id=i80-tools>Test alarm or stop one</button>`;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;"}[c]));

  /* ---------- GitHub: start, list and stop the alarm job ---------- */
  async function gh(path, opt = {}){
    const key = getKey(), h = {Accept:"application/vnd.github+json", "X-GitHub-Api-Version":"2022-11-28"};
    if (key) h.Authorization = "Bearer " + key;
    if (opt.body) h["Content-Type"] = "application/json";
    const r = await fetch(API + path, {...opt, headers:h, cache:"no-store"});
    if (!r.ok) { let m = ""; try { m = (await r.json()).message || ""; } catch (_) {}
      const e = new Error(r.status === 401 ? "GitHub didn't accept the key (it may have expired)." :
        r.status === 403 || r.status === 404 ? "The key can't start the alarm. Make sure it's for the hodios repository with Actions set to Read and write." :
        `GitHub said ${r.status} ${m}`); e.status = r.status; throw e; }
    return r.status === 204 || r.status === 202 ? null : r.json();
  }
  const running = async () => ((await gh(`/workflows/${WF}/runs?per_page=15`)).workflow_runs || [])
    .filter(x => x.status === "queued" || x.status === "in_progress" || x.status === "waiting" || x.status === "pending");
  const label = t => (t || "").replace(/^Watch /, "").replace(/ near .*/, "").replace(/ \(test alarm\)/, " (test)")
    .replace(/ east$/, " eastbound").replace(/ west$/, " westbound").replace(/ both$/, " both directions");

  async function showRunning(){
    let runs = [];
    try { runs = await running(); } catch (_) { return; }
    el("al-runs").hidden = !runs.length;
    el("al-list").replaceChildren(...runs.map(x => {
      const li = document.createElement("li"), s = document.createElement("span"), b = document.createElement("button");
      s.textContent = `${label(x.display_title)}, started ${tm(Date.parse(x.run_started_at || x.created_at))}`;
      b.type = "button"; b.className = "btn ghost sm"; b.textContent = "Stop";
      b.onclick = async () => { if (!takePasted()) return; if (!getKey()) { needKey("Paste your GitHub key first, then tap Stop."); return; }
        b.disabled = true; try { await gh(`/runs/${x.id}/cancel`, {method:"POST"}); msg.textContent = "Stopped."; setTimeout(showRunning, 2500); }
        catch (e) { b.disabled = false; msg.textContent = e.message; } };
      li.append(s, b); return li; }));
    // the planning page line says when an alarm is already set
    const tag = el("i80-set"); if (tag) tag.remove();
    if (runs.length && !res.hidden) { const t = document.createElement("span"); t.id = "i80-set";
      t.textContent = ` Alarm set: ${runs.map(x => label(x.display_title)).join(", ")}.`; res.append(t); }
  }

  /* Save a key pasted in the box (any button can be the first one tapped). Returns false if what's there isn't a key. */
  function takePasted(){
    const pasted = el("al-key").value.trim(); if (!pasted) return true;
    if (!/^(github_pat_|ghp_)\w{20,}$/.test(pasted)) { needKey("That doesn't look like a GitHub key. It starts with github_pat_."); return false; }
    setKey(pasted); el("al-key").value = ""; return true;
  }

  function needKey(text){ el("al-setup").hidden = false; msg.textContent = text || ""; el("al-key").focus(); }

  function openPopup(r){
    last = document.activeElement;
    // r is null when opened for a test or to stop an alarm while I-80 isn't closed (or couldn't be checked)
    const shut = r && r.ok ? ["East", "West"].filter(k => r.closed[k].length) : [];
    el("al-title").textContent = !shut.length ? "Reopen alarm" : shut.length === 2 ? "I-80 is closed both ways" : `I-80 is closed ${shut[0].toLowerCase()}bound`;
    el("al-where").replaceChildren(...(shut.length ? shut.map(k => Object.assign(document.createElement("li"), {textContent:dirLine(r, k)})) :
      [Object.assign(document.createElement("li"), {textContent:"I-80 isn't closed right now, so there's nothing to watch. You can send a test alarm or stop a running one here."})]));
    box.querySelector(".al-dir").hidden = !shut.length; el("al-go").hidden = !shut.length;
    el("al-close").textContent = shut.length ? "Not now" : "Close";
    const want = shut.length === 2 ? "both" : shut.length ? shut[0].toLowerCase() : "both";
    for (const i of box.querySelectorAll("input[name=al-dir]")) i.checked = i.value === want;
    el("al-setup").hidden = !!getKey(); el("al-keylink").href = KEY_URL;
    el("al-go").disabled = false; msg.textContent = "";
    box.hidden = false; (shut.length ? el("al-go") : el("al-test")).focus();
    showRunning(); clearInterval(poll); poll = setInterval(showRunning, 15000);
  }
  function close(){ box.hidden = true; clearInterval(poll); if (last && last.focus) last.focus(); }

  el("al-form").addEventListener("submit", async e => {
    e.preventDefault();
    if (!takePasted()) return;
    if (!getKey()) { needKey("Paste your GitHub key to finish setup."); return; }
    const dir = (box.querySelector("input[name=al-dir]:checked") || {}).value || "both";
    const near = lastCheck && lastCheck.ok ? lastCheck.counties.join(", ") : "Placer, Nevada";
    el("al-go").disabled = true; msg.textContent = "Starting the alarm…";
    try {
      await gh(`/workflows/${WF}/dispatches`, {method:"POST", body:JSON.stringify({ref:"main",
        inputs:{route:"I-80", direction:dir, near, hours:"5.5", test_alarm:false}})});
      el("al-setup").hidden = true;
      msg.textContent = "Alarm set. Your phone will get a \"watching\" message in a minute or two, and an alarm when Caltrans shows I-80 open. It watches for 5½ hours.";
      setTimeout(showRunning, 4000);
    } catch (err) {
      el("al-go").disabled = false;
      if (err.status === 401 || err.status === 403 || err.status === 404) { setKey(""); needKey(err.message + " Make a new key and paste it here."); }
      else msg.textContent = "Couldn't start the alarm: " + err.message;
    }
  });
  el("al-test").onclick = async () => {
    if (!takePasted()) return;
    if (!getKey()) { needKey("Paste your GitHub key first, then tap Send a test alarm."); return; }
    msg.textContent = "Sending a test alarm…";
    try { await gh(`/workflows/${WF}/dispatches`, {method:"POST", body:JSON.stringify({ref:"main",
        inputs:{route:"I-80", direction:"both", near:"", hours:"0.1", test_alarm:true}})});
      el("al-setup").hidden = true;
      msg.textContent = "Test sent. Every phone subscribed in ntfy should ring within a minute or two."; }
    catch (err) {
      if (err.status === 401 || err.status === 403 || err.status === 404) { setKey(""); needKey(err.message + " Make a new key and paste it here."); }
      else msg.textContent = "Couldn't send the test: " + err.message; }
  };
  el("al-close").onclick = close;
  box.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
  box.addEventListener("click", e => { if (e.target === box) close(); });
  chk.addEventListener("change", () => { if (chk.checked) runCheck(); else { res.hidden = true; } });
})();
