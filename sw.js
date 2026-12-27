/* Hodios service worker: lets the page install as an app. Always tries the network first so updates show
   right away; falls back to the last copy of the page's own files when offline. Forecasts are never cached. */
const CACHE = "hodios-shell-v3";
self.addEventListener("install", e => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  // the page's own files, plus the map and elevation libraries from their CDNs, so saved trips open without signal
  const lib = /^https:\/\/(unpkg\.com\/leaflet@|cdn\.jsdelivr\.net\/npm\/geotiff@)/.test(e.request.url);
  if (e.request.method !== "GET" || (u.origin !== location.origin && !lib) || u.pathname.includes("/data/")) return;
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(k => k.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request)));
});
