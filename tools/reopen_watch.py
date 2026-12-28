#!/usr/bin/env python3
"""Hodios reopen alarm: watch one California highway and direction while it is closed for a storm, and sound an
alarm on the phone (through ntfy) once Caltrans shows it open again.

Two Caltrans sources are read every minute:
  - the chain control feed (CWWP2), where a station showing "RC" means closed to traffic at that point;
  - the highway conditions page (roads.dot.ca.gov), whose "Is closed ..." lines are the official closure text.
The road counts as reopened only when BOTH sources answered, NEITHER shows a closure in the watched direction, and that
holds for two polls in a row. A failed, empty or odd-looking answer counts as "unknown", never as open.

The alarm says which chain controls, truck screening and trailer restrictions still apply, because "open" can still
mean chains, or trucks and trailers turned around.

Usage: reopen_watch.py ROUTE DIRECTION [--near PLACES] [--hours H] [--every S] [--once]
  ROUTE      I-80, US-50, SR-88, ...
  DIRECTION  east, west, north, south or both
  NTFY_TOPIC (environment) the ntfy topic the phone subscribes to; NTFY_SERVER defaults to https://ntfy.sh
"""
import argparse, html, json, os, re, sys, time, urllib.request

CC_DISTRICTS = [1, 2, 3, 6, 7, 8, 9, 10]          # districts with a chain control feed (4, 5, 11, 12 have none)
CC_URL = "https://cwwp2.dot.ca.gov/data/d{d}/cc/ccStatusD{d:02d}.json"
ROADS_URL = "https://roads.dot.ca.gov/roadscell.php?roadnumber={n}"
UA = {"User-Agent": "hodios-reopen-alarm (github.com/dkrussow/hodios)"}


def fetch(url, timeout=40):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def route_number(route):
    """'I-80' -> '80'; 'US-395' -> '395'."""
    m = re.search(r"(\d+)", route)
    if not m:
        sys.exit(f"Can't read a highway number from {route!r}")
    return m.group(1)


def norm_route(route):
    """Accept i80, I 80, Interstate 80, us50, hwy 88 ... and return the feed's spelling: I-80, US-50, SR-88."""
    r = route.strip().upper().replace("INTERSTATE", "I").replace("HWY", "SR").replace("CA", "SR")
    m = re.match(r"^(I|US|SR)?[\s-]*(\d+)$", r)
    if not m:
        sys.exit(f"Can't read the route {route!r}: use something like I-80, US-50 or SR-88")
    return f"{m.group(1) or 'SR'}-{m.group(2)}"


def dir_match(feed_dir, want):
    """want is None for both directions. Entries with a blank or '*' direction apply to both."""
    return want is None or feed_dir in ("", "*", want)


# ---------- chain control feed ----------

def read_cc(districts):
    """Return (entries for every district asked, or None if any district failed)."""
    out = []
    for d in districts:
        try:
            data = json.loads(fetch(CC_URL.format(d=d)))["data"]
            if not data:
                return None
            out += [x["cc"] for x in data if "cc" in x]
        except Exception as e:
            print(f"  chain feed D{d} failed: {e}", flush=True)
            return None
    return out


def near_match(near, text):
    return any(w.lower() in text.lower() for w in near)


def cc_state(entries, route, want, near=()):
    """Closed stations and other restrictions on the route in the watched direction."""
    closed, other = [], []
    for c in entries:
        loc, st = c.get("location", {}), c.get("statusData", {})
        if loc.get("route") != route or c.get("inService") != "true" or not dir_match(loc.get("direction", ""), want):
            continue
        if near and not near_match(near, " ".join(str(loc.get(k, "")) for k in ("locationName", "nearbyPlace", "county"))):
            continue
        code = st.get("status", "")
        name = f"{loc.get('locationName', '?')} ({loc.get('direction') or 'both'})"
        if code == "RC":
            closed.append(name)
        elif code and code != "R-0":
            other.append((code, name, (st.get("statusDescription") or "").strip()))
    return closed, other


# ---------- highway conditions page ----------

CLOSED = re.compile(r"^\s*(is|are)\s+closed\b", re.I)
# "Is closed to westbound tractor-semitrailers towing double trailers ..." closes the road to some vehicles only: that is a
# restriction to list in the alarm, not a closure that holds it back. Only "closed to (direction) traffic", "to all
# traffic" or a closure with no "to ..." (closed from X to Y, closed at X) counts as the road being closed.
SOME_VEHICLES = re.compile(r"^\s*(is|are)\s+closed\s+to\s+(?!(all\s+)?((east|west|north|south)bound\s+)?traffic\b)", re.I)
NOT_ROAD = re.compile(r"\b(ramp|rest area|vista point|lane|shoulder|sidewalk|bike path|connector|chain installation area)s?\b", re.I)
SKIP_REGION = re.compile(r"BUSINESS|CAPITAL CITY FREEWAY", re.I)
RESTRICT = re.compile(r"chains? (are )?required|traction|screened|trailer|towing|trucks?\b|permit loads|1-way|one-way|escort", re.I)


def read_roads(num):
    """Return a list of (region, direction or None, paragraph text) for the route, or None if the page looks wrong."""
    try:
        page = fetch(ROADS_URL.format(n=num))
    except Exception as e:
        print(f"  highway conditions page failed: {e}", flush=True)
        return None
    if "This highway information is the latest reported" not in page:
        print("  highway conditions page had no report", flush=True)
        return None
    m = re.search(r"<h3>\s*[A-Z]+\s+" + num + r"\s*</h3>(.*?)(<h3>|<hr\s*/>)", page, re.S)
    if not m:
        print(f"  highway conditions page had no section for {num}", flush=True)
        return None
    paras, region, direction = [], "", None
    for p in re.findall(r"<p>(.*?)</p>", m.group(1), re.S):
        h = re.search(r"<strong>\s*(\[.*?\])\s*</strong>", p)
        if h:
            region, direction = html.unescape(h.group(1)), None
        text = html.unescape(re.sub(r"<[^>]+>", " ", p.replace(h.group(0), "") if h else p))
        text = " ".join(text.split())
        d = re.match(r"\*\*For (East|West|North|South)bound Traffic:\s*", text, re.I)
        if d:
            direction, text = d.group(1).title(), text[d.end():]
        if text:
            paras.append((region, direction, text))
    return paras


def text_dir(direction, text):
    """Direction a paragraph applies to: the heading it sits under, else words like 'to eastbound traffic'."""
    if direction:
        return direction
    m = re.search(r"\b(east|west|north|south)bound\b", text, re.I)
    return m.group(1).title() if m else ""


def roads_state(paras, want, near=()):
    closed, other = [], []
    for region, direction, text in paras:
        if SKIP_REGION.search(region) or (near and not near_match(near, region + " " + text)):
            continue
        if not dir_match(text_dir(direction, text), want):
            continue
        if CLOSED.search(text) and not NOT_ROAD.search(text.split(" - ")[0]) and not SOME_VEHICLES.search(text):
            closed.append(text)
        elif RESTRICT.search(text):
            other.append(text)
    return closed, other


# ---------- alerts ----------

def notify(title, message, priority=3, tags=""):
    topic = os.environ.get("NTFY_TOPIC", "").strip()
    print(f"\n>>> [{priority}] {title}\n{message}\n", flush=True)
    if not topic:
        print("  (NTFY_TOPIC not set, nothing sent)", flush=True)
        return
    body = {"topic": topic, "title": title, "message": message[:3800], "priority": priority,
            "tags": [t for t in tags.split(",") if t]}  # no click URL: tapping opens the message in ntfy
    server = os.environ.get("NTFY_SERVER", "https://ntfy.sh").rstrip("/")
    for attempt in range(4):
        try:
            req = urllib.request.Request(server, data=json.dumps(body).encode(), headers={**UA, "Content-Type": "application/json"})
            urllib.request.urlopen(req, timeout=30).read()
            return
        except Exception as e:
            print(f"  ntfy send failed ({e}), retrying", flush=True)
            time.sleep(5 * (attempt + 1))


SHORT = {"R-1": "chains required (snow tires OK)", "R-2": "chains required except 4WD/AWD with snow tires",
         "R-3": "chains on ALL vehicles", "MAX": "maximum chains for trucks",
         "TTA": "truck-trailer combinations being TURNED AROUND"}


def restrictions(cc_other, rd_other):
    """Chain control stations grouped by code (one line each), then the highway conditions lines."""
    groups = {}
    for code, name, desc in cc_other:
        g = groups.setdefault(code, {"desc": SHORT.get(code) or desc[:90], "at": []})
        place = name.rsplit(" (", 1)[0]
        if place not in g["at"]:
            g["at"].append(place)
    lines = [f"{code}, {g['desc']}: {', '.join(g['at'])}" for code, g in groups.items()]
    return lines + rd_other[:6]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("route")
    ap.add_argument("direction")
    ap.add_argument("--near", default="", help="comma-separated places or counties; only closures that mention one count, "
                    "e.g. 'Placer, Nevada, Truckee, Sierra'. Leave empty to count every closure on the route")
    ap.add_argument("--hours", type=float, default=5.5)
    ap.add_argument("--every", type=int, default=60, help="seconds between checks")
    ap.add_argument("--once", action="store_true", help="check once, print, and exit (for testing)")
    ap.add_argument("--test-alarm", action="store_true", help="send a sample alarm at full volume and exit")
    a = ap.parse_args()
    if a.test_alarm:
        notify("🚨 TEST: Hodios reopen alarm", "This is what a reopened road sounds like. If it was quiet, see the setup steps "
               "for ntfy's priority settings and Do Not Disturb.", 5, "rotating_light,car")
        return

    route, num = norm_route(a.route), route_number(a.route)
    near = [w.strip() for w in a.near.split(",") if w.strip()]
    d = a.direction.strip().lower()
    want = None if d.startswith("b") else {"e": "East", "w": "West", "n": "North", "s": "South"}.get(d[:1])
    if want is None and not d.startswith("b"):
        sys.exit(f"Direction {a.direction!r} should be east, west, north, south or both")
    label = f"{route} {want.lower() + 'bound' if want else 'both directions'}" + (f" near {', '.join(near)}" if near else "")

    # Find which districts carry chain controls for this route, so later checks read only those feeds.
    entries = None
    for attempt in range(5):
        entries = read_cc(CC_DISTRICTS)
        if entries is not None:
            break
        time.sleep(20)
    if entries is None:
        notify(f"Hodios: can't start watching {label}", "Caltrans' chain control feed isn't answering. Try arming it again in a few minutes.", 3, "warning")
        sys.exit(1)
    districts = sorted({int(c["location"]["district"]) for c in entries if c.get("location", {}).get("route") == route})
    print(f"Watching {label}; chain control districts: {districts or 'none (highway conditions text only)'}", flush=True)

    deadline = time.time() + a.hours * 3600
    seen_closed, clear_runs, fail_since, fail_told, first = False, 0, None, False, True
    last_closed = []

    while True:
        cc = read_cc(districts) if districts else []
        rd = read_roads(num)
        now = time.strftime("%H:%M:%S")
        if cc is None or rd is None:
            fail_since = fail_since or time.time()
            clear_runs = 0
            print(f"{now} unknown (a Caltrans source failed)", flush=True)
            if not fail_told and time.time() - fail_since > 600:
                notify(f"Hodios: can't reach Caltrans for {label}",
                       "For 10 minutes one of Caltrans' sources hasn't answered. I'm still watching and won't call the road open until both answer.", 3, "warning")
                fail_told = True
        else:
            if fail_told:
                notify(f"Hodios: Caltrans is answering again", f"Back to watching {label}.", 2, "")
            fail_since, fail_told = None, False
            cc_closed, cc_other = cc_state(cc, route, want, near)
            rd_closed, rd_other = roads_state(rd, want, near)
            closed = [f"Chain control station closed: {s}" for s in cc_closed] + rd_closed
            print(f"{now} {'CLOSED' if closed else 'clear'}: {len(cc_closed)} station(s), {len(rd_closed)} closure line(s)", flush=True)
            for c in closed:
                print("    " + c, flush=True)

            if first:
                first = False
                if closed:
                    notify(f"Hodios is watching {label}",
                           "It's closed now. I'll sound the alarm when Caltrans shows it open.\n\n" + "\n".join(closed[:6]), 3, "eyes")
                else:
                    notify(f"Hodios is watching {label}",
                           "It isn't closed right now. If it closes, I'll sound the alarm once it reopens.", 3, "eyes")

            if closed:
                seen_closed, clear_runs, last_closed = True, 0, closed
            elif seen_closed:
                clear_runs += 1
                if clear_runs >= 2:
                    still = restrictions(cc_other, rd_other)
                    tow = [s for s in still if re.search(r"trailer|truck|screen|permit|R-3", s, re.I)]
                    msg = (f"Caltrans no longer shows {label} closed (confirmed on two checks a minute apart).\n\n" +
                           ("Still in force:\n- " + "\n- ".join(still) if still else "No chain controls or truck restrictions listed.") +
                           ("\n\nTOWING: check these truck/trailer limits before you go." if tow else "") +
                           "\n\nWas closed:\n- " + "\n- ".join(last_closed[:4]))
                    notify(f"🚨 {label} has REOPENED", msg, 5, "rotating_light,car")
                    return

        if a.once:
            return
        if time.time() > deadline:
            notify(f"Hodios stopped watching {label}",
                   f"{a.hours:g} hours are up and it {'is still closed' if seen_closed else 'never closed'}. Arm it again to keep watching.", 3, "stop_sign")
            return
        time.sleep(a.every)


if __name__ == "__main__":
    main()
