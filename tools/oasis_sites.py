"""Build data/chargers.json for Oasis: open Tesla Superchargers in the western states (supercharge.info)
with Dave's places within about half a mile (OpenStreetMap via Overpass).
Run: python3 tools/oasis_sites.py  (needs network; takes ~10 min)."""
import json, math, os, re, sys, time, urllib.request, urllib.parse

STATES = {"CA", "OR", "WA", "NV", "ID", "UT", "AZ"}
OVERPASS = ["https://overpass.private.coffee/api/interpreter", "https://overpass-api.de/api/interpreter",
            "https://overpass.kumi.systems/api/interpreter"]
R = 805  # m, half a mile straight line
UA = {"User-Agent": "Hodios-Oasis/1.0 (private family trip planner)"}

# Dave's list. Each rule: (category, label regex on name/brand, or a tag test)
FOOD = [
  ("Taco Bell", r"taco bell"), ("Del Taco", r"del taco"), ("In-N-Out", r"in-n-out|in n out"), ("A&W", r"\ba\s*(&|and)\s*w\b"),
  ("Panda Express", r"panda express"), ("Panera", r"panera"), ("Noodles & Company", r"noodles\s*(&|and)\s*co(mpany)?\b"),
  ("Round Table", r"round table"), ("Chipotle", r"chipotle"), ("Qdoba", r"qdoba"), ("El Pollo Loco", r"el pollo loco"),
  ("The Habit", r"habit burger|\bthe habit\b"), ("Burger King", r"burger king"), ("Carl's Jr.", r"carl'?s jr"),
  ("Red Robin", r"red robin"), ("Five Guys", r"five guys"), ("Shake Shack", r"shake shack"),
  ("MOD Pizza", r"mod pizza"), ("Blaze Pizza", r"blaze pizza"), ("Starbucks", r"starbucks"),
]
SHOPS = [("Walmart", r"walmart"), ("Target", r"\btarget\b"), ("Costco", r"costco")]

def get(url, data=None, tries=4):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=UA)
            with urllib.request.urlopen(req, timeout=180) as r: return json.load(r)
        except Exception as e:
            print("  retry", i, url[:40], e, file=sys.stderr); time.sleep(10 * (i + 1))
    raise RuntimeError("failed " + url)

def dist_m(a, b, c, d):
    p = math.pi / 180; x = (d - b) * p * math.cos((a + c) / 2 * p); y = (c - a) * p
    return 6371000 * math.hypot(x, y)

def classify(t):
    """Return (kind, label) for a place Dave wants, else None."""
    nm = " ".join(t.get(k, "") for k in ("name", "brand")).lower().replace("\u2019", "'")   # not operator: a Starbucks run by Target is a Starbucks
    a, sh, cu = t.get("amenity", ""), t.get("shop", ""), t.get("cuisine", "").lower()
    for lab, rx in SHOPS:
        if re.search(rx, nm) and (sh or a): return ("store", lab)
    if a in ("fast_food", "restaurant", "cafe"):
        for lab, rx in FOOD:
            if re.search(rx, nm): return ("coffee" if lab == "Starbucks" else "food", lab)
        if re.search(r"taco|burrito|taqueria|rubio|baja fresh|chevys", nm) or re.search(r"\bmexican|burrito|taco", cu):
            return ("food", t.get("name") or "Taco shop", "t")
        if t.get("diet:vegetarian") in ("yes", "only") or t.get("diet:vegan") in ("yes", "only") \
           or re.search(r"vegetarian|vegan|indian|mediterranean|falafel", cu):
            return ("food", t.get("name") or "Vegetarian-friendly", "v")
        if a == "cafe" and re.search(r"peet'?s", nm): return ("coffee", "Peet's Coffee")
        return None
    if a == "toilets":
        acc = t.get("access", "")
        if acc in ("private", "no"): return None
        return ("restroom", t.get("name") or ("Restroom (customers)" if acc == "customers" else "Public restroom"))
    if a == "fuel" and re.search(r"love'?s|pilot|flying j|\bta\b|travelcenters|petro|maverik|buc-ee", nm):
        return ("restroom", (t.get("name") or t.get("brand")) + " (travel center restrooms)")
    if sh in ("mall",) or t.get("tourism") == "outlet": return ("store", t.get("name") or "Shopping center")
    if sh in ("supermarket",): return ("store", t.get("name") or "Grocery store")
    if t.get("tourism") in ("hotel", "motel"): return ("hotel", t.get("name") or "Hotel")
    if t.get("leisure") == "park" and t.get("name"): return ("park", t["name"])
    if t.get("highway") == "rest_area": return ("restroom", t.get("name") or "Rest area")
    return None

NAMES = "taco|burrito|taqueria|panda express|in-n-out|a&w|panera|noodles|round table|chipotle|qdoba|pollo loco|habit|burger king|carl's jr|red robin|five guys|shake shack|mod pizza|blaze pizza|starbucks|peet"

def batch_places(batch):
    """Places near up to 15 sites, by small boxes around each site (fast on public Overpass servers)."""
    body = ""
    for s in batch:
        b = f"({s['lat']-.008},{s['lon']-.01},{s['lat']+.008},{s['lon']+.01})"
        body += (f'nwr{b}[amenity~"^(fast_food|restaurant|cafe|toilets)$"];nwr{b}[shop~"^(supermarket|department_store|mall|general|wholesale)$"];'
                 f'nwr{b}[tourism~"^(hotel|motel)$"];nwr{b}[leisure=park][name];nwr{b}[highway=rest_area];nwr{b}[amenity=fuel];')
    q = "[out:json][timeout:120];(" + body + ");out center tags;"
    for rnd in range(12):   # public servers say "too busy" often; wait and go round again
        for url in OVERPASS:
            try: return get(url, urllib.parse.urlencode({"data": q}).encode(), tries=1)["elements"]
            except Exception: time.sleep(5)
        time.sleep(30)
    raise RuntimeError("all Overpass servers failed")

def main():
    raw = get("https://supercharge.info/service/supercharge/allSites")
    sites = []
    for s in raw:
        a = s.get("address", {})
        if a.get("country") != "USA" or a.get("state") not in STATES: continue
        if not (30 < s["gps"]["latitude"] < 50 and -125 < s["gps"]["longitude"] < -102): continue   # never another country's "WA"
        if s.get("status") not in ("OPEN", "EXPANDING", "CLOSED_TEMP"): continue
        sites.append({"id": s["locationId"], "name": s["name"], "city": a.get("city"), "st": a.get("state"),
                      "addr": a.get("street"), "lat": s["gps"]["latitude"], "lon": s["gps"]["longitude"],
                      "stalls": s.get("stallCount"), "kw": s.get("powerKilowatt"), "host": s.get("facilityName"),
                      "hours": s.get("hours") or s.get("facilityHours"), "status": s["status"], "elev": s.get("elevationMeters"),
                      "places": []})
    print(len(sites), "sites", file=sys.stderr)
    sites.sort(key=lambda s: (round(s["lat"], 0), s["lon"]))
    B = 15
    for i in range(0, len(sites), B):
        ss = sites[i:i + B]
        ck = f"/tmp/oasis_cache/{i // B}.json"
        try: els = json.load(open(ck))
        except Exception:
            els = batch_places(ss); os.makedirs("/tmp/oasis_cache", exist_ok=True); json.dump(els, open(ck, "w")); print(f"batch {i // B + 1}/{math.ceil(len(sites) / B)}: {len(els)} places", file=sys.stderr)
        for e in els:
            t = e.get("tags", {}); c = classify(t)
            if not c: continue
            la = e.get("lat") or e.get("center", {}).get("lat"); lo = e.get("lon") or e.get("center", {}).get("lon")
            if la is None: continue
            for s in ss:
                if abs(s["lat"] - la) > .01 or abs(s["lon"] - lo) > .013: continue
                m = dist_m(s["lat"], s["lon"], la, lo)
                if m <= R:
                    pl = {"k": c[0], "n": c[1], "mi": round(m / 1609.34, 2)}
                    if len(c) > 2: pl["f"] = c[2]   # t = taco/Mexican, v = vegetarian-friendly
                    s["places"].append(pl)
        for s in ss:   # one entry per name and kind, nearest first
            seen, keep = set(), []
            for p in sorted(s["places"], key=lambda p: p["mi"]):
                key = (p["k"], p["n"].lower())
                if key in seen: continue
                seen.add(key); keep.append(p)
            s["places"] = keep
        time.sleep(1)
    out = {"built": time.strftime("%Y-%m-%d"), "source": "supercharge.info; places © OpenStreetMap contributors",
           "sites": sites}
    if len(sites) < 900 or sum(1 for s in sites if s["places"]) < len(sites) * .7:
        raise SystemExit(f"sanity check failed: {len(sites)} sites, {sum(1 for s in sites if s['places'])} with places; not writing")
    json.dump(out, open(sys.argv[1] if len(sys.argv) > 1 else "data/chargers.json", "w"), separators=(",", ":"))

if __name__ == "__main__": main()
