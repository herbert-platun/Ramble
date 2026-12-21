// DOM-Schnappschüsse: lädt Host- und Handy-Seite mit festen Spielzuständen, angehaltener Uhr und
// festem Zufall und schreibt das DOM zu mehreren Zeitpunkten in eine JSON-Datei. Vor und nach einem
// Umbau der Seiten laufen lassen und die Dateien vergleichen (diff).
//   python3 -m auslosung --port 8770 --db /tmp/snap.db &
//   BASE=http://127.0.0.1:8770 node tests/e2e/snapshot.js zustaende.json ausgabe.json
// zustaende.json: { "name": [öffentlicher Zustand, …], … } (Ausgabe von App.public)
const { chromium } = require("playwright");
const fs = require("fs");
const BASE = process.env.BASE || "http://127.0.0.1:8770";
const [, , statesFile, outFile] = process.argv;
const scenarios = JSON.parse(fs.readFileSync(statesFile, "utf8"));
const STEPS = (process.env.STEPS || "0,600,2500,6000").split(",").map(Number);   // Millisekunden nach dem Laden
const LIMIT = +(process.env.LIMIT || 60) * 1000;   // je Schnappschuss; lange STEPS brauchen mehr als Echtzeit

const SEED = `(() => { let a = 12345; Math.random = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; })();`;

function dom() {
  const body = document.body.cloneNode(true);
  body.querySelectorAll("canvas, script, .toast").forEach((n) => n.remove());
  return body.innerHTML.replace(/></g, ">\n<");
}

// Die Seiten gibt es nur für echte Tische: Gerüst einmal holen und für jeden Code ausliefern.
async function shells() {
  const made = await (await fetch(`${BASE}/api/draws`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Gerüst", mode: "wheel" }) })).json();
  const code = made.code || made.draw?.code;
  if (!code) throw new Error("Tisch konnte nicht angelegt werden: " + JSON.stringify(made));
  const get = async (p) => (await fetch(`${BASE}${p}/${code}`)).text();
  return { host: await get("/host"), play: await get("/t") };
}
let SHELLS;

async function snap(browser, kind, name, states, i) {
  const s = states[i], code = s.draw.code;
  const ctx = await browser.newContext({ viewport: { width: kind === "host" ? 1280 : 390, height: kind === "host" ? 720 : 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(SEED);
  await page.addInitScript(([c, k]) => {
    localStorage.setItem("host:" + c, "k"); localStorage.setItem("tok:" + c, "t"); localStorage.setItem("psound", "0");
    if (k === "host") sessionStorage.setItem("x", "1");
  }, [code, kind]);
  const full = { ...s, join_url: `http://x.test/t/${code}`, me: kind === "play" ? { ...s.entrants.find((e) => e.phone) || s.entrants[0] } : undefined };
  await page.clock.install({ time: s.now - 1000 });
  await page.clock.pauseAt(s.now);   // ab hier steht die Zeit still, bis runFor sie weiterstellt
  await page.route("**/api/d/*/state*", (r) => r.fulfill({ json: full }));
  // Nur die erste Verbindung liefert den Zustand: seine feste Serverzeit würde bei jedem Neuverbinden die Uhr zurückziehen
  let sent = false;
  await page.route("**/api/d/*/events*", (r) => {
    if (sent) return r.abort();
    sent = true;
    return r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: `data: ${JSON.stringify(full)}\n\n` });
  });
  await page.route("**/api/d/*/{tip,wager,join}", (r) => r.fulfill({ json: {} }));
  await page.route(`**/${kind === "host" ? "host" : "t"}/${code}`, (r) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: SHELLS[kind] }));
  await page.goto(`${BASE}/${kind === "host" ? "host" : "t"}/${code}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.title.includes("·"));
  await page.waitForTimeout(300);   // echte Zeit für Module, Fetch und Rendern
  const out = {};
  let at = 0;
  for (const t of STEPS) {
    await page.clock.runFor(t - at); at = t;
    await page.waitForTimeout(50);
    out[t] = await page.evaluate(dom);
  }
  out.errors = errors;
  await ctx.close();
  return out;
}

// Pro Schnappschuss ein frischer Browser: ein hängender Lauf blockiert so nicht den Rest (Zeitlimit, ein Wiederholversuch).
async function once(kind, name, states, i) {
  for (let attempt = 1; ; attempt++) {
    // Ohne WebGL: der Hintergrund wird sonst in Software gerechnet und bremst alles, im DOM steht er ohnehin nicht
    const browser = await chromium.launch({ args: ["--disable-3d-apis"] });
    let timer;
    try {
      return await Promise.race([
        snap(browser, kind, name, states, i),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("Zeitlimit")), LIMIT); }),
      ]);
    } catch (e) {
      if (attempt >= 2) throw new Error(`${name}#${i}/${kind}: ${e.message}`);
      console.log("Wiederholung", name, i, kind, e.message);
    } finally {
      clearTimeout(timer);
      await browser.close().catch(() => {});
    }
  }
}

(async () => {
  const result = {};
  SHELLS = await shells();
  const jobs = [];
  for (const [name, states] of Object.entries(scenarios)) {
    for (let i = 0; i < states.length; i++) for (const kind of ["host", "play"]) jobs.push({ key: `${name}#${i}/${kind}`, kind, name, states, i });
  }
  const workers = Math.max(1, +(process.env.WORKERS || 4));
  await Promise.all(Array.from({ length: workers }, async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      result[j.key] = await once(j.kind, j.name, j.states, j.i);
      console.log("ok", j.key);
    }
  }));
  const sorted = Object.fromEntries(Object.entries(result).sort(([a], [b]) => (a < b ? -1 : 1)));
  fs.writeFileSync(outFile, JSON.stringify(sorted, null, 1));
  const errs = Object.entries(sorted).filter(([, v]) => v.errors.length);
  console.log(`${Object.keys(sorted).length} Schnappschüsse, ${errs.length} mit Skriptfehlern`);
  for (const [k, v] of errs) console.log(" ", k, v.errors[0]);
})();
