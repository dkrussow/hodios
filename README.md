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

## Reopen alarm (closed highway in a storm)
A GitHub job that watches one California highway and direction while it's closed and sounds an alarm on your phone
(the free **ntfy** app) once Caltrans shows it open again. It checks every minute for up to about 6 hours.

**How it decides:** it reads Caltrans' chain control feed (a station showing `RC` = closed to traffic) and the highway
conditions page at roads.dot.ca.gov ("Is closed ..." lines). The road counts as reopened only when both answered, neither
shows a closure in your direction, and that holds on two checks a minute apart. A failed or odd Caltrans answer never
counts as open; after 10 minutes without an answer you get a quiet "can't reach Caltrans" note. The alarm lists chain
controls, truck screening and trailer turn-arounds (TTA) still in force. Code: `tools/reopen_watch.py`,
`.github/workflows/reopen-alarm.yml`.

**One-time setup (Android):**
1. Install **ntfy** from Google Play, tap +, and subscribe to a topic name only you know (a long random name, since
   anyone who knows it can read and post to it).
2. In GitHub: repository Settings > Secrets and variables > Actions > New repository secret, name `NTFY_TOPIC`, value
   the same topic name.
3. Make it loud: in ntfy Settings leave **Keep alerting for highest priority** off (ring once; with it on, the alarm
   repeats until dismissed, and if the notification is hidden the only way out is Force stop). In the notification
   channel for **Max priority** allow sound, choose a loud sound, set it to Alert (not Silent or Minimize) and turn on
   **Override Do Not Disturb**. Keep the ring volume up. Android battery settings: set ntfy to Unrestricted. After any
   Force stop, open ntfy once or it won't receive the next alarm. Full steps: `alarm-help.html`.
4. Arm it once with **Just send a test alarm** ticked to hear it.

**From Hodios (easiest):** tick **Check if I-80 is open right now** at the top of the trip page. If Caltrans shows
I-80 closed, a pop-up offers **Alert me when the freeway is open** and lists alarms already running, with Stop. The
first time, it asks for a GitHub key (a fine-grained token limited to this repository's Actions), kept only in that
phone's browser. Family members only need ntfy: see `alarm-help.html` (Android and iPhone steps, silencing).

**Arming it from GitHub:** Actions tab > Reopen alarm > Run workflow (works in a phone browser). Pick the highway, your direction,
optionally places or counties to limit it to (e.g. `Placer, Nevada, Truckee`, so a closure elsewhere on the same highway
doesn't hold back the alarm), and Run. You get an "is watching" message right away. Arming the same highway and direction
again replaces the earlier watch; Cancel run stops it.

The alarm is a convenience, not a clearance: check QuickMap, 511 or 1-800-427-7623 and the posted signs before you go.
GitHub can start a job a few minutes late; once running it checks every 60 seconds.
