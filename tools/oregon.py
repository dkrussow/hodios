"""Slim ODOT TripCheck incidents into the closure shape js/advisories.js uses. Run by .github/workflows/oregon.yml."""
import json, sys, datetime
src, out = sys.argv[1], sys.argv[2]
d = json.load(open(src))
def ms(s):
    if not s: return None
    try:
        t = datetime.datetime.fromisoformat(s)
        if t.tzinfo is None: t = t.replace(tzinfo=datetime.timezone(datetime.timedelta(hours=-8)))   # schedule times are Pacific
        return int(t.timestamp() * 1000)
    except ValueError: return None
KIND = {"Closure": "Full", "Seasonal Closure": "Full", "Estimated delay of 20 minutes - 2 hours": "Alert",
        "Estimated delay over 2 hours": "Full", "Estimated delay under 20 minutes": "Lane"}
DIR = {"NB": "North", "SB": "South", "EB": "East", "WB": "West"}
items = []
for i in d.get("incidents", []):
    if i.get("is-active") == "false": continue
    kind = KIND.get(i.get("impact-desc", ""))
    if not kind: continue
    loc = i.get("location", {}); s = loc.get("start-location", {}); e = loc.get("end-location", {}) or {}
    if s.get("start-lat") is None: continue
    sch = (i.get("schedule") or {}).get("project-schedule") or {}
    h = " ".join((i.get("headline") or "").split())
    items.append({"src": "ODOT", "kind": kind, "work": i.get("impact-desc", "").lower(), "text": h[:150],
        "flow": DIR.get(loc.get("direction", ""), ""), "route": loc.get("route-id", ""),
        "a": [s["start-lat"], s["start-long"]], "b": [e.get("end-lat", s["start-lat"]), e.get("end-long", s["start-long"])],
        "place": s.get("location-desc", "") or loc.get("location-name", ""),
        "start": ms(sch.get("start-date-time")) or ms(i.get("create-time")) or 0, "end": ms(sch.get("end-date-time")),
        "id": "or" + str(i.get("incident-id"))})
json.dump({"fetchedAt": int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000), "closures": items}, open(out, "w"), separators=(",", ":"))
print(len(items), "Oregon items")
