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
