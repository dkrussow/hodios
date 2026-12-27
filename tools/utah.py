"""Slim UDOT Traffic events and cameras for js/advisories.js and js/cameras.js. Run by .github/workflows/oregon.yml.
UDOT allows ten calls a minute per key, so the page never calls it directly."""
import json, sys, time
ev, cams, out_ev, out_cams = sys.argv[1:5]
items = []
for e in json.load(open(ev)):
    if e.get("Latitude") is None: continue
    kind = "Full" if e.get("IsFullClosure") else "Alert" if e.get("Severity") in ("Major", "Moderate") else "Lane"
    lat2, lon2 = e.get("LatitudeSecondary"), e.get("LongitudeSecondary")
    items.append({"src": "UDOT", "kind": kind, "work": (e.get("EventSubType") or e.get("EventType") or "").lower(),
        "text": " ".join((e.get("Description") or "").split())[:150], "flow": {"NB": "North", "SB": "South", "EB": "East", "WB": "West"}.get(e.get("DirectionOfTravel"), ""),
        "route": e.get("RoadwayName", ""), "a": [e["Latitude"], e["Longitude"]], "b": [lat2 or e["Latitude"], lon2 or e["Longitude"]],
        "place": e.get("Location", ""), "start": (e.get("StartDate") or 0) * 1000, "end": e["PlannedEndDate"] * 1000 if e.get("PlannedEndDate") else None,
        "id": "ut" + str(e.get("ID"))})
json.dump({"fetchedAt": int(time.time() * 1000), "closures": items}, open(out_ev, "w"), separators=(",", ":"))
try:
    cl = [{"name": c.get("Location") or c.get("Roadway"), "lat": c["Latitude"], "lon": c["Longitude"], "route": c.get("Roadway", ""), "img": v["Url"]}
          for c in json.load(open(cams)) if c.get("Latitude") for v in (c.get("Views") or [])[:1] if v.get("Status") == "Enabled"]
    json.dump({"cams": cl}, open(out_cams, "w"), separators=(",", ":"))
except (OSError, ValueError): cl = []
print(len(items), "Utah events,", len(cl), "cameras")
