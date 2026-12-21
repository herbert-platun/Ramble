// Funktionstest im echten Browser (Playwright): Lobby, Host-Bildschirm, mehrere Handys, alle drei Modi.
//   python3 -m auslosung --port 8770 --db /tmp/e2e.db &
//   BASE=http://127.0.0.1:8770 SHOTS=/tmp/shots node tests/e2e/flow.js
const { chromium, devices } = require("playwright");
const BASE = process.env.BASE || "http://127.0.0.1:8770";
const SHOTS = process.env.SHOTS || "";
const problems = [];
let failed = 0;

function check(name, ok, extra = "") {
  if (!ok) failed++;
  console.log(`${ok ? "✔" : "✘"} ${name}${extra ? "  " + extra : ""}`);
}
function watch(page, who) {
  page.on("pageerror", (e) => problems.push(`${who}: Skriptfehler ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") problems.push(`${who}: console.error ${m.text()}`); });
  page.on("response", (r) => {
    if (r.status() >= 500 || (r.status() === 404 && !r.url().includes("favicon"))) problems.push(`${who}: HTTP ${r.status()} ${r.url()}`);
  });
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

(async () => {
  const browser = await chromium.launch();
  const hostCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const host = await hostCtx.newPage();
  watch(host, "host");

  // --- Lobby und Tisch anlegen
  await host.goto(BASE);
  check("Lobby lädt", (await host.title()).includes("Auslosung"));
  await host.fill("#title", "E2E Kuchen");
  await host.click("#create .btn.red");
  await host.waitForURL(/\/host\/[A-Z0-9]{4}/);
  const code = host.url().match(/\/host\/([A-Z0-9]{4})/)[1];
  check("Tisch angelegt, Host-Bildschirm offen", !!code, code);
  await host.waitForSelector("#qr svg, #qr canvas, #qr img, #qr table, #qr *", { timeout: 5000 });
  check("QR-Code gerendert", (await host.locator("#qr *").count()) > 0);
  const joinUrl = (await host.locator("#joinUrl").innerText()).trim();
  check("Beitritts-Adresse zeigt Tischcode", joinUrl.includes(`/t/${code}`), joinUrl);
  await shot(host, "01-host-start");
  await host.click("#enterBtn");                 // „Münze einwerfen“: Start-Overlay des großen Bildschirms
  await host.waitForSelector("#power", { state: "hidden", timeout: 5000 });
  await shot(host, "01b-host-leer");

  // --- Handys beitreten
  const names = ["Anna", "Ben", "Chris"];
  const phones = [];
  for (const name of names) {
    const ctx = await browser.newContext({ ...devices["Pixel 7"] });
    const p = await ctx.newPage();
    watch(p, name);
    await p.goto(`${BASE}/t/${code}`);
    await p.fill("#name", name);
    await p.click("#joinForm button");
    await p.waitForSelector("#main:not([hidden])", { timeout: 8000 });
    phones.push({ name, ctx, page: p });
  }
  check("3 Handys beigetreten", phones.length === 3);
  await host.waitForFunction((n) => n.every((x) => document.body.innerText.includes(x)), names, { timeout: 8000 });
  check("Host sieht alle Namen live", true);
  // Knöpfe atmen im Takt (beat.js): --pulse und --swing stehen nach kurzer Zeit an den Knöpfen
  const pulsing = (page) => page.waitForFunction(() => [...document.querySelectorAll(".btn")].some((b) => b.style.getPropertyValue("--pulse") !== ""), null, { timeout: 4000 }).then(() => true, () => false);
  check("Puls der Knöpfe auf dem großen Bildschirm", await pulsing(host));
  check("Puls der Knöpfe auf dem Handy", await pulsing(phones[0].page));
  const chips = (await phones[0].page.locator("#chips").innerText()).replace(/\D/g, "");
  check("Startchips vorhanden", +chips === 1000, chips);
  await shot(phones[0].page, "02-handy-beigetreten");

  // doppelter Name wird abgelehnt
  const dup = await (await browser.newContext({ ...devices["Pixel 7"] })).newPage();
  await dup.goto(`${BASE}/t/${code}`);
  await dup.fill("#name", "anna");
  await dup.click("#joinForm button");
  await dup.waitForFunction(() => document.getElementById("joinError").textContent.length > 0, null, { timeout: 5000 });
  check("Doppelter Name abgelehnt", (await dup.locator("#joinError").innerText()).includes("schon"));

  // Reload: das Handy erkennt sich wieder
  await phones[0].page.reload();
  await phones[0].page.waitForSelector("#main:not([hidden])", { timeout: 8000 });
  check("Handy nach Reload noch angemeldet", (await phones[0].page.locator("#who").innerText()).includes("Anna"));

  // --- Hilfsfunktionen
  const finish = async (mode, timeout) => {
    await host.click("#drawBtn");
    await host.waitForSelector("#result:not([hidden])", { timeout });
    const winner = (await host.locator("#resultName").innerText()).trim();
    await shot(host, `result-${mode}`);
    return winner;
  };
  const closeResult = async () => {
    await host.click("#resultClose").catch(() => {});
    await host.waitForSelector("#result[hidden]", { state: "attached", timeout: 5000 }).catch(() => {});
  };

  // --- Glücksrad: alle tippen, ziehen
  await host.click('[data-mode="wheel"]');
  await host.click("#drawBtn");
  await host.waitForTimeout(800);
  for (const p of phones) await p.page.locator(".card:not([disabled])").first().click();
  await shot(phones[1].page, "03-handy-tipp");
  await host.waitForSelector("#result:not([hidden])", { timeout: 40000 });
  const wheelWinner = (await host.locator("#resultName").innerText()).trim();
  check("Glücksrad: Ergebnis erscheint", names.some((n) => wheelWinner.includes(n)), wheelWinner);
  await shot(host, "04-ergebnis-rad");
  await phones[0].page.waitForTimeout(1500);
  check("Handy zeigt dasselbe Ergebnis", (await phones[0].page.locator("body").innerText()).includes(wheelWinner));
  await closeResult();

  // --- Plinko
  await host.click('[data-mode="plinko"]');
  await host.waitForTimeout(300);
  const plinkoWinner = await finish("plinko", 45000);
  check("Plinko: Ergebnis erscheint", plinkoWinner.length > 0, plinkoWinner);
  check("Plinko: niemand zweimal gezogen (Topf-Logik)", plinkoWinner !== wheelWinner);
  await closeResult();

  // --- Topf wieder füllen (nur noch ein Name übrig), dann Slots: Wetten, mehrere Handys
  check("Ziehen gesperrt, wenn nur noch ein Name im Topf", await host.locator("#drawBtn").isDisabled());
  await host.click("#resetBtn");
  await host.waitForFunction(() => !document.getElementById("drawBtn").disabled, null, { timeout: 5000 });
  check("Topf zurückgesetzt, Ziehen wieder möglich", true);
  await host.click('[data-mode="slots"]');
  await host.waitForTimeout(300);
  await host.click('[data-rounds="1"]');
  await host.waitForTimeout(300);
  const slotsChipsBefore = [];
  for (const p of phones) slotsChipsBefore.push(+(await p.page.locator("#chips").innerText()).replace(/\D/g, ""));
  const slotsEntrants = await host.evaluate(async (c) => (await (await fetch(`/api/d/${c}/state`)).json()).entrants.length, code);
  await host.click("#drawBtn");
  await host.waitForTimeout(1200);
  for (const p of phones) {
    const cards = p.page.locator(".card:not([disabled])");
    if (await cards.count()) { await cards.first().click(); await p.page.waitForTimeout(150); }
  }
  await shot(phones[0].page, "05-handy-slots-wette");
  await host.waitForSelector("#result:not([hidden])", { timeout: 120000 });
  const slotsWinner = (await host.locator("#resultName").innerText()).trim();
  check("Slots: Ergebnis erscheint", slotsWinner.length > 0, `${slotsWinner} (${slotsEntrants} im Topf)`);
  await shot(host, "06-ergebnis-slots");
  await phones[0].page.waitForTimeout(1500);
  const after = [];
  for (const p of phones) after.push(+(await p.page.locator("#chips").innerText()).replace(/\D/g, ""));
  check("Slots: Chipstände ändern sich nach Wette", after.join() !== slotsChipsBefore.join(), `${slotsChipsBefore} → ${after}`);

  // --- Gruppe: Eingabetaste speichert, Abbrechen und Esc nicht
  await closeResult();
  const group = async (name, leave) => {
    await host.click("#groupBtn");
    await host.fill("#groupName", name);
    await leave();
    await host.waitForTimeout(500);
    return (await host.locator("#potGroup").textContent()).trim();
  };
  check("Gruppe: Eingabetaste speichert", await group("E2E Gruppe", () => host.press("#groupName", "Enter")) === "E2E Gruppe");
  check("Gruppe: Esc speichert nicht", await group("Falsch", () => host.press("#groupName", "Escape")) === "E2E Gruppe");
  check("Gruppe: Abbrechen speichert nicht", await group("Falsch", () => host.click("#groupCancel")) === "E2E Gruppe");

  // --- Speichern und Lobby-Liste
  await host.click("#saveBtn");
  await host.waitForTimeout(500);
  const lobby = await hostCtx.newPage();
  watch(lobby, "lobby");
  await lobby.goto(BASE);
  await lobby.waitForSelector("#recent:not([hidden])", { timeout: 5000 });
  check("Gespeicherter Tisch erscheint in der Lobby", (await lobby.locator("#recentList").innerText()).includes("E2E Kuchen"));

  check("Keine Skriptfehler / 5xx / Konsolenfehler", problems.length === 0, problems.slice(0, 5).join(" | "));

  // --- Fremder Zugriff (absichtliche 403/404 zählen nicht als Fehler): Host-Aktion ohne Schlüssel
  const denied = await host.evaluate(async (c) => (await fetch(`/api/d/${c}/reset`, { method: "POST", body: "{}" })).status, code);
  check("Host-Aktion ohne Schlüssel: 403", denied === 403, String(denied));
  const gone = await host.evaluate(async () => (await fetch("/host/ZZZZ")).status);
  check("Unbekannter Tisch: 404", gone === 404, String(gone));

  await browser.close();
  console.log(failed ? `\n${failed} Prüfung(en) fehlgeschlagen` : "\nAlles bestanden");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("Abbruch:", e); process.exit(2); });
