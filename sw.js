/* Hodios service worker: lets the page install as an app. Always tries the network first so updates show
   right away; falls back to the last copy of the page's own files when offline. Forecasts are never cached. */
const CACHE = "hodios-shell-v14";
self.addEventListener("install", e => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  // the page's own files, plus the map and elevation libraries from their CDNs, so saved trips open without signal
  const lib = /^https:\/\/(unpkg\.com\/leaflet@|cdn\.jsdelivr\.net\/npm\/geotiff@)/.test(e.request.url);
  if (e.request.method !== "GET" || (u.origin !== location.origin && !lib) || (u.pathname.includes("/data/") && !u.pathname.endsWith("/chargers.json"))) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then(k => k.put(e.request, c)); } return r; })
    // offline: a page opened with a different address (a shared plan link, ?fixture=…) still gets the app, so saved trips open
    .catch(async () => (await caches.match(e.request)) || (e.request.mode === "navigate" &&
      ((await caches.match(e.request, {ignoreSearch:true})) || (await caches.match(new URL("./", location).href)) || (await caches.match(new URL("index.html", location).href)))) || Response.error()));
});
