// Seite: Großer Bildschirm. `qrcode` kommt als globales Skript aus vendor/qrcode.js.
import { STAGES } from "../stages/index.js";
import { sound } from "../audio.js";
import { startBeat } from "../beat.js";
import { slotSfx } from "../slot-sfx.js";
import { api, badgeHtml, chipRanking, esc, changed, live, setHtml, phaseKey, pickPhase, ranked, segment, serverNow, stagePhase, store,
  sum, syncClock, toast } from "../core.js";
import { Background, bump, center, countTo, fmt, letters, particles, pop, shake, sleep } from "../fx.js";
import { boardHtml, breakBetsHtml, breakHtml, callsHtml, emptyBoardText, groupBets, patternsHtml, resultFootHtml, resultSpecs, stampHtml,
  standingsHtml, statusHtml, statusText, tableSumText, tipBonusHtml } from "./host-view.js";
import { Lights } from "../lights.js";
import { buildSlots } from "../stages/stage.js";

// =============================================================================
// Seite: Großer Bildschirm
// =============================================================================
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
  let dismissed = +(store.get("dismissed:" + code) || 0);
  let revealing = false, lastSecond = null, prevBets = null, prevBetPhase = null, entered = false;
  let settledFor = null;   // Ziehung, deren Abrechnung schon gezeigt wurde
  let standVersion = -1;
  const shownChips = new Map();

  const lights = new Lights([...document.querySelectorAll(".bulbs")]);
  const bg = new Background($("bg"));
  particles.attach($("fx"));
  shake.attach($("app"));

  async function boot() {
    const s = await api(`/api/d/${code}/state`);
    syncClock(s.now);
    // Ergebnis, das schon lange her ist, nicht wieder aufziehen
    if (s.pick && serverNow() - s.pick.ends_at > 10 * 60_000) dismissed = s.pick.id;
    phase = stagePhase(s.pick);
    phaseId = phaseKey(s.pick);
    if (phase === "done" || !phase) settledFor = s.pick?.id ?? null;
    onState(s);
    live(`/api/d/${code}/events`, onState);
    setup();
    enterPhase(phase, true);
    requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------------------
  function onState(s) {
    const old = state;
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
    renderEntrants();
    renderControls();
    renderDrawn();
    updateStage();
    betFeed(old, s);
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
      view: { slots: buildSlots(pool.map((e) => e.id)), names: Object.fromEntries(pool.map((e) => [e.id, e.name])), skins: skinsNow(), pick: null },
    };
  }

  function updateStage() {
    const { mode, view } = currentView();
    if (mode !== stageMode) {
      stage?.destroy();
      const old = $("canvas"), canvas = old.cloneNode();
      old.replaceWith(canvas);
      stage = new STAGES[mode](canvas, mode);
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

  /** Effekte rund um den Automaten: Licht, Wackeln, Hintergrund, Funken. */
  // Live-Auszahlung je Symbol im laufenden Spin: Einsätze × Punkte × Quote, dann × Faktor
  let livePay = null;
  function payEvent(type, e) {
    if (type === "spin") livePay = { base: new Map(), x: 1, slam: false };
    if (!livePay) return;
    livePay.slam = false;
    if (type === "pattern" && !e.i) {      // Nachdreh-Spins zahlen nichts aus
      let st = 0;
      for (const x of Object.values(e.round?.payouts || {})) st += x.stakes?.[String(e.p.id)] || 0;
      if (st) livePay.base.set(e.p.id, (livePay.base.get(e.p.id) || 0) + st * e.p.v * (state.pick?.layout?.q || 1));
    } else if (type === "mult" && livePay.base.size) {
      livePay.x = Math.min(e.spin.x, e.spin.mult.slice(0, e.k + 1).reduce((m, [, , v]) => m * v, 1));
      livePay.slam = true;
    } else if (type === "again") livePay = { base: new Map(), x: 1, slam: false };
    renderBoard();
  }

  /** Wirkung je Ereignis des Automaten. Gibt es keinen Eintrag, passiert nichts. */
  const SLOT_FX = {
    spin: (e) => { lights.spin(); bg.setEnergy(0.7); bg.setGold(0); if (e.spin.luck.length) bg.flash(0.4); },
    stop: (e) => { shake.add(0.06); lights.tick(); bg.setEnergy(Math.max(0.2, 0.7 - e.c * 0.1)); },
    morph: () => { bg.flash(0.25); lights.tick(); },
    pattern: (e) => {
      shake.add(Math.min(0.5, 0.08 + e.p.v * 0.03)); lights.tick(); bg.flash(Math.min(0.5, 0.1 + e.p.v * 0.03));
      const c = center($("stageBox"));
      particles.burst(c.x, c.y, { n: 6 + e.p.v * 2, kind: "spark", speed: 7 + e.p.v * 0.5, up: 2 });
    },
    mult: () => { shake.add(0.35); bg.flash(0.6); lights.reveal(); },
    bust: () => { shake.add(0.8); bg.flash(0.2); lights.lock(); },
    tally: (e) => {
      const tier = e.spin.tier;
      shake.add([0, 0.15, 0.35, 0.6, 1][tier]);
      if (tier >= 2) bg.setGold(tier / 4);
      if (tier >= 3) {
        const c = center($("stageBox"));
        particles.burst(c.x, c.y, { n: tier === 4 ? 160 : 70, speed: 16, up: 8 });
        particles.burst(c.x, c.y, { n: tier === 4 ? 30 : 12, kind: "chip", speed: 12, up: 9 });
        if (tier === 4) setTimeout(() => particles.rain(80), 250);
        lights.reveal();
      }
      renderSide();
    },
    again: () => { shake.add(0.3); lights.calls(); },
    summary: () => { bg.setGold(0.15); bg.setEnergy(0.2); lights.idle(); renderSide(); },
  };

  function slotEvent(type, e) {
    if (["spin", "pattern", "mult", "again"].includes(type)) payEvent(type, e);
    SLOT_FX[type]?.(e);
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
    if (now === "done" && p.id !== dismissed && $("result").hidden && !revealing) showResult(p, false);
    if (stage?.version !== undefined && stage.version !== standVersion) renderSide();
    renderStatus();
  }

  function changePhase(now, id) {
    const from = phase;
    phase = now; phaseId = id;
    enterPhase(now, false, from);
    updateStage();
    renderControls(); renderEntrants(); renderDrawn(); renderBoard(); renderSide();
  }

  /** Ring und Sekundenzähler der Einsatzzeit. */
  function tickCountdown(seg) {
    $("phase").querySelector(".break-ring")?.style.setProperty("--p",
      Math.max(0, (seg.locks_at - serverNow()) / Math.max(1, seg.locks_at - seg.calls_at)).toFixed(3));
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
    hideResult();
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
    hideResult();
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
    if (ph === "done" && p.id !== dismissed) showResult(p, false);
    lights.idle(); bg.setEnergy(0); bg.setGold(0);
    if (entered) sound.lounge(true);
    sound.tensionStop();
  }

  // -- Pause zwischen den Slot-Runden ------------------------------------------------
  const secsLeft = (seg) => Math.ceil((seg.locks_at - serverNow()) / 1000);

  /** Live: wer in dieser Pause schon gesetzt hat. */
  function renderBreak() {
    const el = document.getElementById("breakBets");
    if (!el || !state) return;
    const html = breakBetsHtml(state.entrants);
    if (setHtml(el, html)) bump(el);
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
    const running = ph && ph !== "done";
    const pool = running ? p.layout.slots.length : inPot().length;
    const mode = running ? p.mode : state.draw.mode;
    const sub = statusText({ phase: ph, mode, pool, rounds: state.draw.rounds, tip: state.rules.tip });
    const html = statusHtml(mode, sub);
    setHtml($("status"), html);
    $("status").hidden = !$("result").hidden;
  }

  // ---------------------------------------------------------------------------
  // Ergebnis mit Abrechnung
  const entrant = (id) => state.entrants.find((e) => e.id === +id);
  const nameOf = (id) => entrant(id)?.name ?? state.pick?.layout.names[String(id)] ?? "?";
  const skinOf = (id) => state.pick?.layout.skins?.[String(id)] ?? entrant(id)?.skin;

  /** Zeilen fürs Ergebnis als DOM-Elemente: [{el, value, kind, col}] in Show-Reihenfolge. */
  const resultRows = (p) => resultSpecs(p, nameOf, skinOf).map(({ html, cls, ...rest }) => {
    const el = document.createElement("div");
    el.className = cls; el.innerHTML = html;
    return { el, ...rest };
  });
  const resultFoot = resultFootHtml;

  /** Ergebniszeile einsetzen, bei Slots in ihre Spalte. */
  function placeRow(box, r) {
    if (r.col == null) { box.append(r.el); return; }
    while (box.children.length <= r.col) box.append(Object.assign(document.createElement("div"), { className: "pay-col" }));
    box.children[r.col].append(r.el);
  }

  function showResult(p, animate) {
    stage?.clearOverlay?.();          // Endstand-Karte der Bühne liegt sonst unter dem Ergebnis
    $("result").hidden = false;
    const nm = $("resultName");
    nm.style.fontSize = `${Math.max(4, Math.min(9, 9 * 9 / Math.max(9, p.winner.length)))}rem`;
    if (animate) letters(nm, p.winner); else nm.textContent = p.winner;
    const box = $("payouts");
    box.innerHTML = "";
    $("resultFoot").innerHTML = "";
    if (animate) return;
    resultRows(p).forEach((r) => placeRow(box, r));
    $("resultFoot").innerHTML = resultFoot(p);
  }

  async function reveal(p) {
    revealing = true;
    settledFor = null;
    const soft = p.mode === "slots";
    if (soft) slotSfx.finale(); else sound.reveal();
    lights.reveal();
    shake.add(0.85);
    bg.flash(1); bg.setGold(1); bg.setEnergy(0.6);
    const c = center($("stageBox"));
    particles.burst(c.x, c.y, { n: 160, speed: 18, up: 8 });
    particles.burst(c.x, c.y, { n: 30, kind: "chip", speed: 14, up: 10 });
    setTimeout(() => particles.rain(90), 300);
    showResult(p, true);
    await sleep(1300);

    const box = $("payouts");
    let step = 0;
    for (const r of resultRows(p)) {
      if (p.id !== state.pick?.id) break;
      placeRow(box, r);
      if (r.kind === "win") {
        const win = r.el.querySelector(".win");
        await countTo(win, 0, r.value, 520, { format: (v) => "+" + fmt(v), onStep: (_, u) => { if (u > 0 && u < 1) { const k = Math.min(10, step + Math.floor(u * 4)); if (soft) slotSfx.tick(k); else sound.score(k); } } });
        bump(win); if (soft) slotSfx.win(r.value >= 500); else sound.kaching(r.value >= 500); shake.add(0.2);
        const at = center(win);
        particles.burst(at.x, at.y, { n: 18, kind: "spark", speed: 9, up: 3 });
        pop(`+${fmt(r.value)}`, at, { color: "var(--gold-hi)" });
        step += 2;
        await sleep(300);
      } else if (r.kind === "pts") {
        bump(r.el.querySelector(".pts")); if (soft) slotSfx.tick(step++); else sound.score(step++); await sleep(260);
      } else if (r.kind === "lost") {
        if (!soft) sound.press(-5); await sleep(240);
      } else await sleep(160);
    }
    $("resultFoot").innerHTML = resultFoot(p);
    revealing = false;
    settledFor = p.id;
    renderRanks(); renderBoard(); renderSide();
    await sleep(900);
    bg.setGold(0.25); bg.setEnergy(0);
    lights.idle();
    if (stagePhase(state.pick) === "done") sound.lounge(true);
  }

  function hideResult() { $("result").hidden = true; }

  function dismiss() {
    const p = state.pick;
    if (!p || pickPhase(p) === "running") return;
    dismissed = p.id; store.set("dismissed:" + code, p.id);
    hideResult(); lights.idle(); bg.setGold(0); updateStage(); renderBoard(); renderSide();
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
  const staked = (e) => sum(e.wagers);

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
    const live = slots && livePay && stagePhase(state.pick) === "spin" ? livePay : null;
    if (live?.base.size) rows.sort((a, b) => (live.base.get(b.on) || 0) - (live.base.get(a.on) || 0));  // Treffer nach oben
    const empty = emptyBoardText({ anyPhone: state.entrants.some((e) => e.phone), slots, start: state.rules.start });
    const html = boardHtml({ rows, slots, done: pickPhase(showingPick()) === "done", live, nameOf, skinOf, empty });
    setHtml($("board"), html, { keyed: true });
  }

  /** Neue oder geänderte Tipps und Einsätze: Ticker, Chipgeräusch, schwebende Zahl. */
  function betFeed(old, s) {
    const cur = new Map(s.entrants.filter((e) => e.phone).map((e) => [e.id, { on: e.on, w: e.wagers || {} }]));
    const ph = stagePhase(s.pick);
    const samePick = old && (old.pick?.id === s.pick?.id) && (old.pick?.locked === s.pick?.locked);
    if (prevBets && samePick && prevBetPhase === ph && (ph === null || ph === "done" || ph === "calls")) {
      for (const [id, now] of cur) {
        const before = prevBets.get(id);
        if (!before) continue;
        const who = s.entrants.find((e) => e.id === id)?.name ?? "?";
        let line;
        if (now.on !== before.on) {
          line = now.on ? `<b>${esc(who)}</b> tippt auf <b>${esc(nameOf(now.on))}</b>` : `<b>${esc(who)}</b> nimmt den Tipp zurück`;
          sound.chip(now.on ? 2 : 1, { pan: 0.6 });
          if (now.on) requestAnimationFrame(() => { const row = document.querySelector(`.board li[data-on="${now.on}"]`); if (row) bump(row); });
        }
        const keys = new Set([...Object.keys(now.w), ...Object.keys(before.w)]);
        const changed = [...keys].filter((k) => (now.w[k] || 0) !== (before.w[k] || 0));
        if (changed.length) {
          const total = sum(now.w);
          const names = Object.keys(now.w);
          line = !total ? `<b>${esc(who)}</b> nimmt die Einsätze zurück`
            : names.length === 1 ? `<b>${esc(who)}</b> setzt <span class="n">${fmt(total)}</span> auf <b>${esc(nameOf(names[0]))}</b>`
              : `<b>${esc(who)}</b> setzt <span class="n">${fmt(total)}</span> auf ${names.length} Symbole`;
          sound.chip(Math.min(5, 1 + Math.floor(total / 200)), { pan: 0.6 });
          requestAnimationFrame(() => {
            for (const k of changed) {
              const row = document.querySelector(`.board li[data-on="${k}"]`), d = (now.w[k] || 0) - (before.w[k] || 0);
              if (row) { bump(row); pop(d >= 0 ? `+${fmt(d)}` : `−${fmt(-d)}`, row, { size: "2rem", color: d >= 0 ? "var(--gold-hi)" : "var(--mute)" }); }
            }
          });
        }
        if (line) {
          $("feed").insertAdjacentHTML("afterbegin", `<li>${line}</li>`);
          while ($("feed").children.length > 3) $("feed").lastElementChild.remove();
        }
      }
    }
    prevBets = cur;
    prevBetPhase = ph;
  }

  function renderRanks() {
    const players = chipRanking(state.entrants);
    const list = $("ranks");
    if (!players.length) { list.innerHTML = `<li class="empty">Noch niemand mit Handy dabei.</li>`; shownChips.clear(); return; }
    const top = players.slice(0, 6);
    const sig = top.map((e) => `${e.id}:${e.name}`).join("|");
    if (changed(list, sig)) {
      list.innerHTML = top.map((e, i) => `<li data-id="${e.id}" class="${i < 3 ? `m${i + 1}` : ""}"><span class="r">${i + 1}</span>
        <span class="nm">${esc(e.name)}</span><span class="c">${fmt(shownChips.get(e.id) ?? e.total)}</span></li>`).join("");
    }
    for (const e of top) {
      const li = list.querySelector(`li[data-id="${e.id}"]`), el = li?.querySelector(".c");
      const was = shownChips.get(e.id);
      if (el && was !== undefined && was !== e.total) {
        li.classList.toggle("up", e.total > was);
        countTo(el, was, e.total, 900).then(() => setTimeout(() => li.classList.remove("up"), 1500));
        if (e.total > was) pop(`+${fmt(e.total - was)}`, li, { size: "1.6rem", color: "var(--green)" });
      } else if (el && was === undefined) el.textContent = fmt(e.total);
    }
    players.forEach((e) => shownChips.set(e.id, e.total));
  }

  // ---------------------------------------------------------------------------
  function renderEntrants() {
    const list = $("entrants");
    const running = pickPhase(state.pick) === "running";
    const slots = isSlots();
    // Während der Ziehung zählt der eingefrorene Topf, sonst verrät die Zahl, dass schon gezogen ist
    $("potCount").textContent = state.entrants.length ? (running ? state.pick.layout.slots.length : inPot().length) : "";
    if (!state.entrants.length) {
      const html = `<li class="empty">Noch niemand drin. Code scannen oder Namen unten eintragen.</li>`;
      setHtml(list, html);
      return;
    }
    const html = state.entrants.map((e) => {
      // Während der Ziehung bleibt der Gewinner unverraten
      const out = state.picked.includes(e.id) && !(running && e.id === state.pick.winner_id);
      return `<li class="${out ? "out" : ""}" data-id="${e.id}">${slots ? badgeHtml(e.skin) : ""}${e.phone ? `<i class="phone" title="mit Handy"></i>` : ""}<span class="nm">${esc(e.name)}</span>
        ${hostKey && !running ? `<button class="x" data-id="${e.id}" aria-label="${esc(e.name)} entfernen">×</button>` : ""}</li>`;
    }).join("");
    if (changed(list, html)) {
      const had = new Set([...list.querySelectorAll("li[data-id]")].map((li) => li.dataset.id));
      const phones = new Set([...list.querySelectorAll("li[data-id]:has(.phone)")].map((li) => li.dataset.id));
      list.innerHTML = html;
      // Nur neue Namen springen herein, und es klackt ein Chip. Wer per Handy seinen Platz übernimmt, blinkt kurz.
      list.querySelectorAll("li[data-id]").forEach((li) => {
        if (had.size && had.has(li.dataset.id)) {
          li.style.animation = "none";
          if (li.querySelector(".phone") && !phones.has(li.dataset.id)) { bump(li); sound.chip(3, { pan: -0.6 }); }
        } else if (had.size) { sound.chip(2, { pan: -0.6 }); }
      });
    }
  }

  function renderDrawn() {
    const running = pickPhase(state.pick) === "running";
    const ws = state.winners.filter((w) => !(running && w.id === state.pick.id));
    $("drawn").innerHTML = ws.length ? `Gezogen: ${ws.map((w) => `<b>${esc(w.winner)}</b>`).join(", ")}` : "";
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
    const qr = qrcode(0, "M"); qr.addData(url); qr.make();
    const n = qr.getModuleCount(), q = 1;
    let d = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + q} ${y + q}h1v1h-1z`;
    el.innerHTML = `<svg viewBox="0 0 ${n + 2 * q} ${n + 2 * q}" shape-rendering="crispEdges" role="img" aria-label="QR-Code: ${esc(url)}"><path d="${d}" fill="#120a19"/></svg>`;
  }

  // ---------------------------------------------------------------------------
  /** Auswahl sofort umschalten, nicht erst auf den Server warten. Lehnt er ab, zurück. */
  async function choose(button, action, body) {
    for (const b of button.parentElement.querySelectorAll("button")) b.setAttribute("aria-checked", b === button);
    if (!await host(action, body)) renderControls();
  }

  async function host(action, body = {}) {
    try { return await api(`/api/d/${code}/${action}`, { ...body, host_key: hostKey }); }
    catch (e) { toast(e.message); sound.press(-12); return null; }
  }

  function draw() {
    if (pickPhase(state.pick) === "running" || $("drawBtn").disabled) return;
    enter();
    dismiss();
    sound.press(-3); shake.add(0.2);
    host("pick");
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

  /** Zweimal klicken, damit es kein Versehen ist. */
  function armed(btn, label, ask) {
    if (btn.dataset.armed) { delete btn.dataset.armed; btn.textContent = label; return true; }
    btn.dataset.armed = "1"; btn.textContent = ask;
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = label; }, 3000);
    return false;
  }

  function setup() {
    $("power").onclick = enter;
    $("resultClose").onclick = () => { sound.press(); dismiss(); };
    $("soundBtn").onclick = () => {
      sound.unlock(); sound.setEnabled(!sound.enabled);
      $("soundBtn").setAttribute("aria-pressed", sound.enabled);
      store.set("sound", sound.enabled ? "1" : "0");
    };
    $("musicBtn").onclick = () => {
      sound.unlock(); sound.setMusic(!sound.musicOn);
      $("musicBtn").setAttribute("aria-pressed", sound.musicOn);
      store.set("music", sound.musicOn ? "1" : "0");
    };
    if (store.get("sound") === "0") { sound.setEnabled(false); $("soundBtn").setAttribute("aria-pressed", false); }
    if (store.get("music") === "0") { sound.setMusic(false); $("musicBtn").setAttribute("aria-pressed", false); }
    $("fsBtn").onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();

    // Jeder Knopf klingt und federt
    document.addEventListener("pointerover", (e) => {
      const b = e.target.closest(".btn:not([disabled]), .tool, .modes button:not([disabled]), .rounds button:not([disabled])");
      if (b && b !== document._hov) { document._hov = b; sound.hover(); }
      if (!b) document._hov = null;
    });
    document.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".tool, .modes button:not([disabled]), .rounds button:not([disabled]), .add .btn")) sound.press(2);
    });

    addEventListener("keydown", (e) => {
      if (e.target.closest("input, select, textarea, dialog")) return;
      if (!entered) { enter(); return; }
      if (e.key === " " || e.key === "Enter") { e.preventDefault(); if (hostKey) draw(); }
      else if (e.key === "Escape") dismiss();
      else if ("123".includes(e.key) && hostKey) $("modes").children[+e.key - 1]?.click();
      else if (e.key === "f" || e.key === "F") $("fsBtn").click();
      else if (e.key === "m" || e.key === "M") $("soundBtn").click();
      else if (e.key === "n" || e.key === "N") $("musicBtn").click();
    });
    if (!hostKey) { $("viewerNote").hidden = false; return; }

    $("controls").hidden = false;
    $("addForm").hidden = false;
    $("modes").onclick = (e) => {
      const b = e.target.closest("[data-mode]");
      if (b && !b.disabled && b.dataset.mode !== state.draw.mode) { dismiss(); choose(b, "mode", { mode: b.dataset.mode }); }
    };
    $("rounds").onclick = (e) => {
      const b = e.target.closest("[data-rounds]");
      if (b && !b.disabled && +b.dataset.rounds !== state.draw.rounds) choose(b, "rounds", { rounds: +b.dataset.rounds });
    };
    $("drawBtn").onclick = draw;
    $("resetBtn").onclick = () => { dismiss(); host("reset"); };
    $("bankBtn").onclick = () => {
      if (armed($("bankBtn"), "Bank zurücksetzen", `Sicher? Alle auf ${fmt(state.rules.start)}`)) host("bank");
    };
    $("saveBtn").onclick = async () => {
      const saved = !state.draw.saved;
      if (await host("save", { saved })) toast(saved ? "Gespeichert. Der Tisch steht jetzt auf der Startseite." : "Nicht mehr gespeichert. Der Tisch verfällt, wenn nichts mehr passiert.");
    };
    $("groupBtn").onclick = () => {
      $("groupName").value = state.draw.group?.name ?? state.draw.title.replace(/\?$/, "").slice(0, 40);
      $("groupDlg").showModal();
      $("groupName").select();
    };
    $("groupDlg").onclose = async () => {
      if ($("groupDlg").returnValue !== "ok") return;
      const r = await host("group", { name: $("groupName").value });
      if (r) { toast(`Gruppe „${r.name}“ mit ${r.members} Namen gespeichert`); sound.kaching(false); }
    };
    $("entrants").onclick = (e) => {
      const x = e.target.closest(".x");
      if (x) host("remove", { entrant_id: +x.dataset.id });
    };
    $("addForm").onsubmit = async (e) => {
      e.preventDefault();
      const name = $("addName").value.trim();
      if (!name) return;
      $("addName").value = "";          // gleich frei für den nächsten Namen
      if (!await host("add", { name }) && !$("addName").value) $("addName").value = name;
    };
  }

  boot().catch((e) => toast(e.message, 10000));
}
