"""Slim ODOT TripCheck incidents into the closure shape js/advisories.js uses. Run by .github/workflows/oregon.yml."""
import json, sys, datetime
src, out = sys.argv[1], sys.argv[2]
rw_src = sys.argv[3] if len(sys.argv) > 3 else None   # TripCheck road-weather reports (chain requirements at passes)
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
# Road-weather stations: ODOT driving restriction codes. A / 0 none; B carry chains or traction tires;
# C chains required (traction tires allowed under 10,000 GVW and not towing); later letters are stricter.
RW = {"B": ("Lane", "Carry chains or traction tires"), "C": ("Alert", "Chains required; traction tires allowed only under 10,000 lb and not towing")}
if rw_src:
    try:
        for r in json.load(open(rw_src)).get("road-weather-reports", []):
            code = str((r.get("driving-restriction") or {}).get("restriction-id", "")).strip().upper()
            if code in ("", "A", "0"): continue
            kind, txt = RW.get(code, ("Alert", "Chains required on all vehicles"))
            loc = r.get("location", {}); s = loc.get("start-location", {}); e = loc.get("end-location", {}) or {}
            if s.get("start-lat") is None: continue
            c = " ".join((r.get("comments") or "").split())
            items.append({"src": "ODOT", "kind": kind, "work": "chain requirement", "text": f"{txt} at {loc.get('location-name', '').title()}" + (f". {c[:100]}" if c else ""),
                "flow": "", "route": loc.get("route-id", ""), "a": [s["start-lat"], s["start-long"]], "b": [e.get("end-lat", s["start-lat"]), e.get("end-long", s["start-long"])],
                "place": loc.get("location-name", "").title(), "start": ms(r.get("entry-time")) or 0, "end": ms(r.get("expiry-time")), "id": f"orrw{r.get('station-id')}"})
    except Exception as ex:
        print("road-weather reports skipped:", ex)
json.dump({"fetchedAt": int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000), "closures": items}, open(out, "w"), separators=(",", ":"))
print(len(items), "Oregon items")
