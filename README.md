# Hodios

Hodios helps a driver choose **when to leave and which way to go**, with a focus on weather, mountain grades and towing.

- Elevation profile of the route, colored by **grade**, **weather**, **wind** or **all risks**
- Clock ruler showing when you reach each point, and a **departure slider** (now to 7 days out)
- **Best time** search, a departure window chart, and a written briefing by 2-hour block
- Share a plan by text, WhatsApp or email; **driver mode** for a glanceable view
- Vehicle profiles: Tacoma 4WD with trailer toggle, Tesla Model 3

**Route options:** the fastest route, a distinct alternate, and, when both have red at your departure, a search through western gateway towns for a route with no red.

**Speed:** elevation for major western highways is stored in `data/elev/` (built with `tools/build-pack.html` and `tools/make-index.js`). Other roads are read from USGS and kept on your device.

Open `index.html` from any web server (GitHub Pages works). `proof.html` compares design options.
Add `?fixture=colfax-slc-2026-12-26` to replay the saved forecast from Dec 26, 2026.

**Data:** National Weather Service (api.weather.gov) forecasts and warnings, USGS 3DEP elevation,
routing and map © OpenStreetMap contributors via Valhalla. Pass notes are trucker notes checked against USGS.

**Disclaimer:** Hodios estimates conditions from public data. It does not decide whether a road is safe.
The driver is responsible for every driving decision, posted signs, chain controls and closures.
Do not operate Hodios while driving.

## Exploring a trip (v2.1)
- Hover or tap the elevation profile: a bubble shows the half-mile grade, temperature, snow, wind direction and gusts, NWS alerts and the level at that mile, and an orange marker moves on the map. Hovering the route on the map moves the marker on the profile.
- Numbered marks sit over each Caution or Warning stretch, with matching numbered pins on the map. Tap one for a detail box: steepest half and quarter mile, climb and descent, weather while you're there, mile-by-mile table, and links to NWS, Windy and a terrain map.
- Zoom: drag across the profile, use Zoom + / Zoom −, or "Zoom to this stretch". Zoomed in on Grade, colors follow each half-mile grade.
- Departure window bars: height = driving hours with no stops, color = worst stretch.
- Installs as an app (manifest + icon in icons/).
