/* Feedback box: posts to the owner's Google Form, which emails the owner on each response.
   A page on another site can't read the form's answer (no-cors), so a sent request counts as sent. */
"use strict";
(() => {
  const FORM = "https://docs.google.com/forms/d/e/1FAIpQLSd2a6Mm1SPy83bvcoG7gkEJhgHYlxBdJ5DyKtNsVKHa3He-Iw/formResponse";
  const F_TEXT = "entry.1921978449", F_WHO = "entry.533772342";
  const el = id => document.getElementById(id), box = el("fb"), msg = el("fb-msg");
  if (!box) return;
  let last = null;
  const open = () => { last = document.activeElement; msg.textContent = ""; el("fb-send").disabled = false; box.hidden = false; el("fb-text").focus(); };
  const close = () => { box.hidden = true; if (last && last.focus) last.focus(); };
  el("fb-open").onclick = open; el("fb-cancel").onclick = close;
  box.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
  box.addEventListener("click", e => { if (e.target === box) close(); });
  el("fb-form").addEventListener("submit", async e => {
    e.preventDefault();
    const text = el("fb-text").value.trim(); if (!text) return;
    let ctx = `\n\n---\nPage: ${location.href.slice(0, 600)}\nScreen: ${innerWidth}x${innerHeight}\nBrowser: ${navigator.userAgent.slice(0, 200)}`;
    try { if (el("fb-trip").checked && typeof S !== "undefined" && S.route) ctx += `\nTrip: ${document.getElementById("from").value || "my location"} to ${document.getElementById("to").value}, ${S.m ? S.m.veh.label : ""}${S.sim ? ", leave " + new Date(S.sim.t0).toLocaleString() : ""}`; } catch (_) {}
    const body = new URLSearchParams({[F_TEXT]: text + ctx, [F_WHO]: el("fb-who").value.trim()});
    el("fb-send").disabled = true; msg.textContent = "Sending…";
    try {
      await fetch(FORM, {method:"POST", mode:"no-cors", body});
      msg.textContent = "Thanks, your feedback was sent."; el("fb-text").value = "";
      setTimeout(close, 1800);
    } catch (_) {
      el("fb-send").disabled = false;
      msg.innerHTML = `Couldn't send it. Check your connection, or use <a href="https://forms.gle/LVcrbMx4JWNR1jDb7" target="_blank" rel="noopener">the feedback form</a>.`;
    }
  });
})();
