// Seite: Großer Bildschirm. Hier laufen Zustand, Phasen und Bühne zusammen; die Teile stehen in host-*.js.
import { sound } from "../audio.js";
import { startBeat } from "../beat.js";
import { api, isFresh, isLive, live, phaseKey, pickPhase, ranked, secsLeft, segment, setHtml, stagePhase, store, sum, serverNow, syncClock,
  timeLeft, toast } from "../core.js";
import { Background, bump, center, particles, shake, sleep } from "../fx.js";
import { Lights } from "../lights.js";
import { slotSfx } from "../slot-sfx.js";
import { mountStage } from "../stages/index.js";
import { setupControls } from "./host-controls.js";
import { createBetFeed, createRanks, renderEntrantList } from "./host-lists.js";
import { qrSvg } from "./host-qr.js";
import { createResult } from "./host-result.js";
import { LivePay, slotEffects } from "./host-slots.js";
import { boardHtml, breakBetsHtml, breakHtml, callsHtml, drawnHtml, emptyBoardText, groupBets, patternsHtml, stampHtml, standingsHtml,
  statusHtml, statusText, tableSumText, tipBonusHtml } from "./host-view.js";

export function hostPage() {
  startBeat();
  const $ = (id) => document.getElementById(id);
  const code = location.pathname.split("/").pop().toUpperCase();

  if (location.hash.length > 1) {   // Host-Schlüssel kommt einmalig über das URL-Fragment
    store.set("host:" + code, decodeURIComponent(location.hash.slice(1)));
    history.replaceState(null, "", location.pathname);
  }
  const hostKey = store.get("host:" + code);

  let state, stage, stageMode, stageKey, phase = null, phaseId = null;
  let dismissed = +(store.get("dismissed:" + code) || 0);      // Ziehung, deren Ergebnis weggeklickt ist
  let settledFor = null;                                       // Ziehung, deren Abrechnung schon gezeigt wurde
  let revealing = false, entered = false, lastSecond = null, standVersion = -1;

  const entrant = (id) => state.entrants.find((e) => e.id === +id);
  const nameOf = (id) => entrant(id)?.name ?? state.pick?.layout.names[String(id)] ?? "?";
  const skinOf = (id) => state.pick?.layout.skins?.[String(id)] ?? entrant(id)?.skin;

  const lights = new Lights([...document.querySelectorAll(".bulbs")]);
  const bg = new Background($("bg"));
  particles.attach($("fx"));
  shake.attach($("app"));
  const result = createResult($, { nameOf, skinOf });
  const updateFeed = createBetFeed($("feed"), nameOf);
  const updateRanks = createRanks($("ranks"));
  const renderRanks = () => updateRanks(state.entrants);
  const livePay = new LivePay();
  const slotFx = slotEffects({ lights, bg, box: $("stageBox") });

  async function boot() {
    const s = await api(`/api/d/${code}/state`);
    syncClock(s.now);
    // Ergebnis, das schon lange her ist, nicht wieder aufziehen
    if (s.pick && !isFresh(s.pick)) dismissed = s.pick.id;
    phase = stagePhase(s.pick);
    phaseId = phaseKey(s.pick);
    if (phase === "done" || !phase) settledFor = s.pick?.id ?? null;
    onState(s);
    live(`/api/d/${code}/events`, onState);
    setupControls($, { state: () => state, hostKey, entered: () => entered, enter, draw, dismiss, send, renderControls });
    enterPhase(phase, true);
    requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------------------
  function onState(s) {
    state = s;
    $("title").textContent = s.draw.title;
    // Lange Fragen kleiner setzen statt kürzen
    $("title").style.fontSize = `${Math.max(2.6, Math.min(4, 4 * 36 / s.draw.title.length))}rem`;
    $("powerTitle").textContent = s.draw.title;
    $("powerCode").textContent = s.draw.code;
    $("code").textContent = s.draw.code;
    $("potGroup").textContent = s.draw.group?.name ?? "";
    document.title = `${s.draw.title} · Auslosung`;
    renderQr(s.join_url);
    renderPot();
    updateStage();
    updateFeed(s);
    renderBoard();
    renderSide();
    renderBreak();
    // Konten erst nach der Abrechnungs-Show auf den neuen Stand bringen
    const post = s.pick?.locked && s.now >= s.pick.ends_at;   // Server hat schon ausgezahlt
    if (!revealing && (!post || settledFor === s.pick.id)) renderRanks();
  }

  const isSlots = () => (showingPick()?.mode ?? state.draw.mode) === "slots";
  const inPot = () => state.entrants.filter((e) => !state.picked.includes(e.id));
  const skinsNow = () => Object.fromEntries(state.entrants.map((e) => [e.id, e.skin]));
  const showingPick = () => {
    const p = state.pick;
    return p && (pickPhase(p) === "running" || p.id !== dismissed) ? p : null;
  };

  /** Läuft eine Ziehung oder steht ihr Ergebnis noch? Dann deren Belegung zeigen. */
  function currentView() {
    const p = showingPick();
    if (p) {
      // Slots brauchen die Runden schon vor dem Ende der Session, die anderen erst nach dem Ziehen
      const visible = p.mode === "slots" || p.locked;
      return { mode: p.mode, view: { slots: p.layout.slots, names: p.layout.names, layout: p.layout,
        skins: p.layout.skins || skinsNow(), pick: visible ? p : null } };
    }
    const pool = inPot();
    return {
      mode: state.draw.mode,
      view: { slots: pool.map((e) => e.id), names: Object.fromEntries(pool.map((e) => [e.id, e.name])), skins: skinsNow(), pick: null },
    };
  }

  function updateStage() {
    const { mode, view } = currentView();
    if (mode !== stageMode) {
      stage = mountStage(mode, stage);
      stage.onTick = (s) => {
        lights.tick();
        if (stagePhase(state.pick) === "spin" && (stage.speed ?? 1) < 0.35) shake.add(0.035 * s);
      };
      stage.onSpeed = (v) => {
        lights.setSpeed(v);
        if (stagePhase(state.pick) === "spin") { bg.setEnergy(0.25 + 0.75 * v); sound.tension(1 - v); }
      };
      stage.onLand = () => { shake.add(0.3); bg.flash(0.3); };
      if (mode === "slots") stage.onEvent = slotEvent;
      stageMode = mode;
    }
    const p = view.pick;
    const key = JSON.stringify([view.slots, p?.id, p?.locked, p?.rounds?.map((r) => r.locked)]);
    if (key !== stageKey || !stage.view) { stage.show(view); stageKey = key; }
    else { stage.view.names = view.names; if (mode === "slots") stage.skins = view.skins; }
    $("stageBox").classList.toggle("result-low", mode === "plinko");
  }

  /** Ereignis des Automaten: laufende Auszahlung auf der Tafel, Licht und Funken, Punktestand. */
  function slotEvent(type, e) {
    if (livePay.update(type, e, state.pick?.layout?.q || 1)) renderBoard();
    slotFx[type]?.(e);
    if (type === "tally" || type === "summary") renderSide();
  }

  // ---------------------------------------------------------------------------
  // Phasen. Übergänge laufen über die Uhr, nicht über Nachrichten: so stimmen
  // Licht, Ton und Ergebnis auch nach einem Neuladen. Bei Slots je Runde.
  function loop() {
    requestAnimationFrame(loop);
    if (!state) return;
    const p = state.pick, now = stagePhase(p), id = phaseKey(p);
    if (id !== phaseId) changePhase(now, id);
    const seg = segment(p);
    if (now === "calls") tickCountdown(seg);
    if (now === "lock" && seg?.locked && serverNow() > seg.started_at - 450) stampOut();
    if (now === "done" && p.id !== dismissed && !result.visible && !revealing) showResult(p);
    if (stage?.version !== undefined && stage.version !== standVersion) renderSide();
    renderStatus();
  }

  function changePhase(now, id) {
    const from = phase;
    phase = now; phaseId = id;
    enterPhase(now, false, from);
    updateStage();
    renderPot(); renderBoard(); renderSide();
  }

  /** Ring und Sekundenzähler der Einsatzzeit. */
  function tickCountdown(seg) {
    $("phase").querySelector(".break-ring")?.style.setProperty("--p", timeLeft(seg).toFixed(3));
    const left = secsLeft(seg);
    if (left === lastSecond) return;
    lastSecond = left;
    const n = $("phase").querySelector(".calls-n");
    if (n) { n.textContent = left; bump(n); }
    shake.add(left <= 3 ? 0.2 : 0.08);
  }

  /** Was beim Betreten einer Phase passiert (Anzeige, Licht, Ton). e = { ph, p, seg, box, initial, from }.
   *  initial: Seite wurde mitten in dieser Phase geöffnet, also kein Knall und keine Show. */
  const ENTER = { calls: enterCalls, lock: enterLock, spin: enterSpin };

  function enterPhase(ph, initial, from) {
    const p = state.pick;
    (ENTER[ph] ?? enterIdle)({ ph, p, seg: segment(p), box: $("phase"), initial, from });
  }

  function enterCalls({ p, seg, box, initial }) {
    result.hide();
    lastSecond = null;
    if (p.mode === "slots") {
      stage?.clearOverlay?.(); stage?.renderMarquee?.();
      box.innerHTML = breakHtml(p, seg.n, secsLeft(seg));
      renderBreak();
      lights.calls();
      bg.setEnergy(0.3); bg.setGold(0);
      // Musik läuft weiter: Groove der Einsatzpause statt Countdown-Alarm
      if (sound.ctx) { slotSfx.betting(sound.at(seg.locks_at)); if (sound.scene?.name !== "lobby") sound.setScene(null); }
    } else {
      box.innerHTML = callsHtml(secsLeft(seg));
      lights.calls();
      bg.setEnergy(0.5); bg.setGold(0);
      if (!initial) { if (sound.ctx) sound.setScene("calls", { endAt: sound.at(seg.locks_at) }); shake.add(0.3); }
    }
  }

  function enterLock({ p, seg, box, initial }) {
    const slots = p.mode === "slots";
    result.hide();
    if (slots) { stage?.clearOverlay?.(); stage?.renderMarquee?.(); }
    box.innerHTML = stampHtml({ slots, round: seg?.n, rounds: p.layout.rounds });
    lights.lock();
    bg.setEnergy(0.2); bg.flash(0.7);
    if (slots && !initial && sound.ctx && sound.scene?.name === "lobby") slotSfx.betting();   // ohne Handys: Lobby gleitet direkt in die Slots-Musik
    sound.lounge(false);
    sound.tensionStop();
    if (initial) return;
    if (slots) slotSfx.lock(); else sound.slam();
    shake.add(0.35);
    particles.burst(innerWidth / 2, innerHeight / 2, { n: 24, kind: "spark", speed: 10, up: 0 });
  }

  function enterSpin({ p, box, initial }) {
    stampOut();
    lights.spin();
    sound.lounge(false);
    // Slots haben eigene Klänge pro Ereignis; die Spin-Musik liefe darüber
    if (sound.ctx && !sound.scene?.fading) sound.setScene(p.mode === "slots" ? null : "spin");
    if (initial) box.innerHTML = "";
  }

  /** "done" oder keine Ziehung: Ergebnis zeigen oder, bei frischem Ende, die Abrechnung aufführen. */
  function enterIdle({ ph, p, box, initial, from }) {
    const fresh = ph === "done" && !initial && from;
    box.innerHTML = "";
    sound.tensionStop();
    sound.rollStop();
    if (!(fresh && p?.mode === "slots")) slotSfx.end();
    if (fresh && p.id !== dismissed && settledFor !== p.id) { reveal(p); return; }
    if (p) settledFor = p.id;
    renderRanks();
    if (ph === "done" && p.id !== dismissed) showResult(p);
    lights.idle(); bg.setEnergy(0); bg.setGold(0);
    if (entered) sound.lounge(true);
    sound.tensionStop();
  }

  // -- Pause zwischen den Slot-Runden ------------------------------------------------
  /** Live: wer in dieser Pause schon gesetzt hat. */
  function renderBreak() {
    const el = $("breakBets");
    if (el && setHtml(el, breakBetsHtml(state.entrants))) bump(el);
  }

  function stampOut() {
    const st = $("phase").querySelector(".stamp");
    if (st && !st.classList.contains("out")) {
      st.classList.add("out");
      setTimeout(() => { if (stagePhase(state.pick) !== "lock") $("phase").innerHTML = ""; }, 520);
    }
  }

  function renderStatus() {
    const p = state.pick, ph = stagePhase(p);
    const running = isLive(ph);
    const pool = running ? p.layout.slots.length : inPot().length;
    const mode = running ? p.mode : state.draw.mode;
    const sub = statusText({ phase: ph, mode, pool, rounds: state.draw.rounds, tip: state.rules.tip });
    setHtml($("status"), statusHtml(mode, sub));
    $("status").hidden = result.visible;
  }

  // ---------------------------------------------------------------------------
  // Ergebnis mit Abrechnung
  function showResult(p) {
    stage?.clearOverlay?.();          // Endstand-Karte der Bühne liegt sonst unter dem Ergebnis
    result.show(p);
  }

  /** Frisches Ergebnis: Licht, Funken, Name, dann Zeile für Zeile die Abrechnung. */
  async function reveal(p) {
    revealing = true;
    settledFor = null;
    lights.reveal();
    shake.add(0.85);
    bg.flash(1); bg.setGold(1); bg.setEnergy(0.6);
    const c = center($("stageBox"));
    particles.burst(c.x, c.y, { n: 160, speed: 18, up: 8 });
    particles.burst(c.x, c.y, { n: 30, kind: "chip", speed: 14, up: 10 });
    setTimeout(() => particles.rain(90), 300);
    stage?.clearOverlay?.();
    await result.play(p, () => p.id === state.pick?.id);
    revealing = false;
    settledFor = p.id;
    renderRanks(); renderBoard(); renderSide();
    await sleep(900);
    bg.setGold(0.25); bg.setEnergy(0);
    lights.idle();
    if (stagePhase(state.pick) === "done") sound.lounge(true);
  }

  function dismiss() {
    const p = state.pick;
    if (!p || pickPhase(p) === "running") return;
    dismissed = p.id; store.set("dismissed:" + code, p.id);
    result.hide(); lights.idle(); bg.setGold(0); updateStage(); renderBoard(); renderSide();
  }

  // ---------------------------------------------------------------------------
  // Rechts oben: Tipp-Bonus oder Session-Stand
  function renderSide() {
    const el = $("side");
    const p = showingPick();
    const live = isSlots() && p?.mode === "slots" && stage?.standings;
    standVersion = stage?.version ?? -1;
    let html;
    if (!isSlots()) html = tipBonusHtml(state.rules.tip, state.entrants.filter((e) => e.on).length);
    else if (!live) html = patternsHtml(state.rules.pay);
    else html = standingsHtml({ round: segment(p)?.n, rounds: p.layout.rounds, standings: ranked(stage.standings()), nameOf, skinOf });
    setHtml(el, html);
  }

  // ---------------------------------------------------------------------------
  // Tisch, Ticker, Bank
  function currentBets() {
    const p = showingPick();
    if (p && p.mode !== "slots" && p.locked && pickPhase(p) === "done") {
      const hits = new Set(p.payouts?.hits || []);
      return Object.entries(p.tips || {}).map(([by, on]) => ({ by: +by, on, stake: 0, hit: hits.has(+by) }));
    }
    const out = [];
    for (const e of state.entrants) {
      if (e.on) out.push({ by: e.id, on: e.on, stake: 0 });
      for (const [on, st] of Object.entries(e.wagers || {})) out.push({ by: e.id, on: +on, stake: st });
    }
    return out;
  }

  function renderBoard() {
    const bets = currentBets();
    const slots = isSlots();
    const rows = groupBets(bets, nameOf);
    $("tableSum").textContent = tableSumText(slots, sum(rows.map((r) => r.total)), bets.length);
    const live = slots && stagePhase(state.pick) === "spin" ? livePay.value : null;
    if (live?.base.size) rows.sort((a, b) => (live.base.get(b.on) || 0) - (live.base.get(a.on) || 0));  // Treffer nach oben
    const empty = emptyBoardText({ anyPhone: state.entrants.some((e) => e.phone), slots, start: state.rules.start });
    const html = boardHtml({ rows, slots, done: pickPhase(showingPick()) === "done", live, nameOf, skinOf, empty });
    setHtml($("board"), html, { keyed: true });
  }

  // ---------------------------------------------------------------------------
  // Topf und Bedienung
  function renderPot() {
    renderEntrants();
    renderControls();
    renderDrawn();
  }

  function renderEntrants() {
    const { entrants, picked, pick } = state, running = pickPhase(pick) === "running";
    // Während der Ziehung zählt der eingefrorene Topf, sonst verrät die Zahl, dass schon gezogen ist
    $("potCount").textContent = entrants.length ? (running ? pick.layout.slots.length : inPot().length) : "";
    renderEntrantList($("entrants"), { entrants, picked, slots: isSlots(),
      hideId: running ? pick.winner_id : null, removable: hostKey && !running });
  }

  function renderDrawn() {
    const running = pickPhase(state.pick) === "running";
    const ws = state.winners.filter((w) => !(running && w.id === state.pick.id));
    $("drawn").innerHTML = drawnHtml(ws);
    $("resetBtn").hidden = !hostKey || !ws.length;
    $("bankBtn").hidden = !hostKey || !state.entrants.some((e) => e.phone);
    $("saveBtn").hidden = !hostKey;
    $("saveBtn").setAttribute("aria-pressed", state.draw.saved);
    $("saveBtn").textContent = state.draw.saved ? "Gespeichert" : "Tisch speichern";
    $("groupBtn").hidden = !hostKey || !state.entrants.length;
    $("groupBtn").textContent = state.draw.group ? "Gruppe aktualisieren" : "Als Gruppe speichern";
  }

  function renderControls() {
    if (!hostKey) return;
    const running = pickPhase(state.pick) === "running";
    for (const b of $("modes").children) {
      b.setAttribute("aria-checked", b.dataset.mode === state.draw.mode);
      b.disabled = running;
    }
    const slots = state.draw.mode === "slots";
    $("rounds").hidden = !slots;
    for (const b of $("rounds").querySelectorAll("button")) {
      b.setAttribute("aria-checked", +b.dataset.rounds === state.draw.rounds);
      b.disabled = running;
    }
    $("drawBtn").disabled = running || inPot().length < 2;
    $("drawBtn").textContent = running ? "Läuft" : slots ? "Drehen" : "Ziehen";
    $("resetBtn").disabled = running;
    $("bankBtn").disabled = running;
  }

  function renderQr(url) {
    const el = $("qr");
    if (el.dataset.url === url) return;
    el.dataset.url = url;
    $("joinUrl").textContent = url.replace(/^https?:\/\//, "");
    el.innerHTML = qrSvg(url);
  }

  // ---------------------------------------------------------------------------
  /** Aktion des Hosts an den Server schicken. Lehnt er ab: melden und null. */
  async function send(action, body = {}) {
    try { return await api(`/api/d/${code}/${action}`, { ...body, host_key: hostKey }); }
    catch (e) { toast(e.message); sound.press(-12); return null; }
  }

  function draw() {
    if (pickPhase(state.pick) === "running" || $("drawBtn").disabled) return;
    enter();
    dismiss();
    sound.press(-3); shake.add(0.2);
    send("pick");
  }

  function enter() {
    if (entered) return;
    entered = true;
    sound.unlock();
    sound.powerOn();
    setTimeout(() => { if (!pickPhase(state?.pick) || pickPhase(state.pick) === "done") sound.lounge(true); }, 1400);
    $("power").classList.add("off");
    $("app").classList.add("boot");
    setTimeout(() => $("app").classList.remove("boot"), 900);
    bg.flash(0.8);
  }

  boot().catch((e) => toast(e.message, 10000));
}
