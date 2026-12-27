"""Slim the ODOT TripCheck camera list for js/cameras.js. Run by .github/workflows/oregon.yml."""
import json, sys
d = json.load(open(sys.argv[1]))
cams = [{"name": c.get("cctv-other") or c.get("device-name"), "lat": c["latitude"], "lon": c["longitude"], "route": c.get("route-id", ""),
         "img": (c.get("cctv-url") or "").replace("http://", "https://")}
        for c in d.get("CCTVInventoryRequest", []) if c.get("latitude") and c.get("cctv-url")]
json.dump({"cams": cams}, open(sys.argv[2], "w"), separators=(",", ":"))
print(len(cams), "Oregon cameras")
