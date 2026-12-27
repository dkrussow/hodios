/* Hodios intro walkthrough: shown once after the disclaimer, and again from "How it works". */
"use strict";
(function(){
  const C = "#c9a24e", W = "#eef4f1", G = "#2e7d32", Y = "#c9a227", O = "#e07b1a", R = "#c0392b";
  const svg = body => `<svg viewBox="0 0 320 150" xmlns="http://www.w3.org/2000/svg" fill="none" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const STEPS = [
    {t:"Welcome to Hodios", x:"Hodios helps you decide when to leave and which way to go. It checks the weather at the hour you reach each mile, steep grades, and how far apart gas, chargers and help are.",
     a:svg(`<path d="M40 130 C90 120 110 60 160 70 S240 40 280 20" stroke="${W}" stroke-width="10"/><path d="M40 130 C90 120 110 60 160 70 S240 40 280 20" stroke="${C}" stroke-width="2" stroke-dasharray="8 8"/><circle cx="40" cy="130" r="8" fill="${C}"/><circle cx="280" cy="20" r="8" fill="${W}"/>`)},
    {t:"Tell it what you drive", x:"Pick 4WD, 2WD or electric, and tick Towing a trailer if you are. Grades only count when towing, or when you tick Check grades. What matters this trip sets how strict to be: Cautious suits new drivers and bad weather.",
     a:svg(`<rect x="40" y="66" width="60" height="40" rx="5" stroke="${W}" stroke-width="4"/><circle cx="70" cy="112" r="9" stroke="${C}" stroke-width="4"/><path d="M100 100h16" stroke="${W}" stroke-width="3"/><rect x="116" y="70" width="80" height="36" rx="6" stroke="${W}" stroke-width="4"/><path d="M196 82h24l14 14v10h-38z" stroke="${W}" stroke-width="4"/><circle cx="141" cy="112" r="10" stroke="${C}" stroke-width="4"/><circle cx="216" cy="112" r="10" stroke="${C}" stroke-width="4"/>`)},
    {t:"Plan a trip", x:"Type where you start and where you're going; places fill in as you type. Add stops under Go through. Trips over about 900 miles are split into day sections that link end to start.",
     a:svg(`<rect x="60" y="30" width="200" height="28" rx="6" stroke="${W}" stroke-width="3"/><rect x="60" y="70" width="200" height="28" rx="6" stroke="${W}" stroke-width="3"/><path d="M72 44h90M72 84h120" stroke="${C}" stroke-width="3"/><rect x="60" y="110" width="70" height="26" rx="6" fill="${C}"/>`)},
    {t:"Read the route colors", x:"Green is clear, yellow minor, orange caution, red warning. Up to three routes are shown; each card says why it is yellow or red. Tap any stretch on the map to see the reasons there.",
     a:svg(`<path d="M30 110 C80 110 90 50 140 55" stroke="${G}" stroke-width="9"/><path d="M140 55 C170 58 180 90 205 90" stroke="${O}" stroke-width="9"/><path d="M205 90 C230 90 240 40 270 35" stroke="${R}" stroke-width="9"/><rect x="190" y="104" width="110" height="34" rx="6" fill="${W}"/><path d="M200 116h70M200 126h50" stroke="#5d6a62" stroke-width="3"/>`)},
    {t:"The profile below the map", x:"The elevation profile is colored by Grade, Weather, Wind, Support (gas, chargers, help) or All risks. Numbered marks open the details for a stretch. The clock under it shows when you reach each point.",
     a:svg(`<path d="M20 130 L70 100 L110 110 L160 50 L200 80 L250 60 L300 120 L300 135 L20 135Z" fill="rgba(238,244,241,.18)" stroke="${W}" stroke-width="3"/><path d="M140 70 L160 50 L180 66" stroke="${O}" stroke-width="6"/><circle cx="160" cy="24" r="11" fill="${O}"/><text x="160" y="29" text-anchor="middle" font-size="13" font-weight="700" fill="#fff" stroke="none">1</text>`)},
    {t:"Pick when to leave", x:"Slide the departure time across the next 7 days, or press Best time. The bars show driving time or risk score for every departure hour; the risk score is split into time, grade, weather and support.",
     a:svg(`${[30,42,26,18,22,48,60,52,30,20,16,24,40,55,35,22].map((h, i) => `<rect x="${30 + i*17}" y="${120 - h*1.5}" width="12" height="${h*1.5}" fill="${h > 45 ? R : h > 28 ? O : G}"/>`).join("")}<path d="M30 132h270" stroke="${W}" stroke-width="3"/><circle cx="185" cy="132" r="8" fill="${C}"/>`)},
    {t:"On the road", x:"Driver mode shows big, simple text: what is ahead in the next two hours and where the next gas is. Press Refresh about every hour; forecasts change. Share plan sends the trip by text, WhatsApp or email.",
     a:svg(`<rect x="120" y="14" width="80" height="124" rx="12" stroke="${W}" stroke-width="4"/><path d="M134 40h52M134 56h40" stroke="${C}" stroke-width="4"/><rect x="134" y="72" width="52" height="12" rx="3" fill="${G}"/><rect x="134" y="90" width="52" height="12" rx="3" fill="${O}"/><rect x="134" y="110" width="52" height="16" rx="4" fill="${C}"/>`)},
  ];
  const el = id => document.getElementById(id);
  let k = 0;
  function show(i){
    k = Math.max(0, Math.min(STEPS.length - 1, i)); const s = STEPS[k];
    el("tour-art").innerHTML = s.a; el("tour-title").textContent = s.t; el("tour-text").textContent = s.x;
    el("tour-step").textContent = `${k + 1} of ${STEPS.length}`;
    el("tour-dots").innerHTML = STEPS.map((_, j) => `<i class="${j === k ? "on" : ""}"></i>`).join("");
    el("tour-back").hidden = k === 0; el("tour-next").textContent = k === STEPS.length - 1 ? "Start planning" : "Next";
  }
  function open(){ el("tour").hidden = false; show(0); el("tour-next").focus(); }
  function close(){ el("tour").hidden = true; store.set("tour", 1); const f = el("from"); if (f) f.focus(); }
  el("tour-next").onclick = () => k === STEPS.length - 1 ? close() : show(k + 1);
  el("tour-back").onclick = () => show(k - 1);
  el("tour-skip").onclick = close;
  el("tour-open").onclick = open;
  el("tour").addEventListener("keydown", e => { if (e.key === "Escape") close(); if (e.key === "ArrowRight") el("tour-next").click(); if (e.key === "ArrowLeft") show(k - 1); });
  // first visit: after the disclaimer is accepted (or right away if it already was); test links with ack=1 skip it unless tour=1
  const q = new URLSearchParams(location.search), want = q.get("tour") === "1" || (!store.get("tour", null) && !q.get("ack") && !q.get("fixture") && !q.get("to"));
  if (!want) return;
  const gate = el("gate");
  if (gate && !gate.hidden) el("gate-go").addEventListener("click", () => setTimeout(open, 50)); else open();
})();
