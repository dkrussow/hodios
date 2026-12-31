/* Share Hodios: sends the app itself (not a trip plan) to someone.
   Uses the phone's share sheet when there is one; otherwise copies the link and says so. */
"use strict";
(() => {
  const text = "Travel Buddha plans a road trip around mountain grades, weather, wind and charging stops. Try it:";
  document.querySelectorAll(".share-app").forEach(btn => {
    let msg = btn.nextElementSibling; if (!msg || !msg.classList.contains("share-app-msg")) msg = btn.previousElementSibling;
    let t = null;
    const say = s => { if (!msg) return; msg.textContent = s; clearTimeout(t); t = setTimeout(() => msg.textContent = "", 4000); };
    btn.addEventListener("click", async () => {
      const u = new URL("./", location.href).href;   // the app's home address, without index.html or any trip
      if (navigator.share) {
        try { await navigator.share({title: "Travel Buddha", text, url: u}); return; }
        catch (e) { if (e.name === "AbortError") return; }
      }
      try { await navigator.clipboard.writeText(u); say("Link copied"); }
      catch (_) { say(u); }
    });
  });
})();
