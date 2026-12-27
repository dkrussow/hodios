/* Light / dark theme switch. The choice is kept on this device; dark is the default.
   The page head sets data-theme before anything draws, so there is no flash. */
"use strict";
(() => {
  const root = document.documentElement, btn = document.getElementById("theme-btn");
  const meta = document.querySelector('meta[name="theme-color"]');
  const show = () => {
    const dark = root.dataset.theme !== "light";
    btn.textContent = dark ? "Light" : "Dark";
    btn.setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
    if (meta) meta.content = dark ? "#0f1412" : "#f3f5f2";
  };
  if (!btn) return;
  btn.onclick = () => {
    root.dataset.theme = root.dataset.theme === "light" ? "dark" : "light";
    try { localStorage.setItem("hodios-theme", root.dataset.theme); } catch (e) {}
    show();
    // charts read the colors when they draw, so redraw them in the new colors
    try { if (typeof S !== "undefined" && S.sim && typeof renderAll === "function") renderAll(); } catch (e) {}
  };
  show();
})();
