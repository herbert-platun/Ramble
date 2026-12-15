// Seite: Handy (eintragen, tippen oder setzen, Ziehung live verfolgen)
//
// Glücksrad und Plinko: ein kostenloser Tipp, richtig getippt gibt Chips.
// Slots: Chips auf beliebig viele Symbole, je Runde neu. Jedes Muster eines
// Symbols zahlt Einsatz × Musterpunkte × Faktor × Quote.
import { STAGES } from "../stages/index.js";
import { bannerHtml, cardsHtml, leadersHtml, paytableHtml, slipHtml, verdictView, winbarHtml, winbarModel } from "./play-view.js";
import { sound } from "../audio.js";
import { startBeat } from "../beat.js";
import { slotSfx } from "../slot-sfx.js";
import { api, chipRanking, live, setHtml, phaseKey, segment, serverNow, stagePhase, store, sum,
  syncClock, toast } from "../core.js";
import { Background, bump, center, countTo, fmt, particles, pop, shake, sleep } from "../fx.js";

// =============================================================================
// Seite: Handy
// =============================================================================
export function playPage() {
  startBeat();
  const $ = (id) => document.getElementById(id);
  const code = location.pathname.split("/").pop().toUpperCase();
  const KEY = "tok:" + code;
  let token = store.get(KEY), state, stage, stageMode, stageKey, phase = null, phaseId = null;
  let myOn = null, myW = {}, lastW = null, sel = null, pending = false, dirty = false, sending = false;
  let shownTotal = null, verdictFor = null, lastSecond = null;
  let gain = 0, gainRound = null, paying = false;           // Slots: in dieser Runde schon gesehene Gewinne
  let spinBase = 0, spinX = 1;                              // laufender Spin: Gewinn vor Faktor, Faktor
  let soundOn = store.get("psound") === "1";

  new Background($("bg"), { scale: 6 });
  particles.attach($("fx"));
  shake.attach($("app"));

  const buzz = (p) => { try { navigator.vibrate?.(p); } catch {} };
  const fresh = (p) => p && serverNow() - p.ends_at < 10 * 60_000;

  async function boot() {
    const s = await api(`/api/d/${code}/state${token ? "?token=" + encodeURIComponent(token) : ""}`);
    syncClock(s.now);
    $("drawTitle").textContent = s.draw.title;
    $("startChips").textContent = fmt(s.rules.start);
    document.title = `${s.draw.title} · Auslosung`;
    if (token && !s.me) { store.del(KEY); token = null; }
    token ? start(s) : showJoin();
  }

  function showJoin() {
    $("join").hidden = false;
    $("name").value = store.get("lastName") || "";
    $("joinForm").onsubmit = async (e) => {
      e.preventDefault();
      const name = $("name").value.trim();
      try {
        const r = await api(`/api/d/${code}/join`, { name });
        token = r.token;
        store.set(KEY, token); store.set("lastName", name);
        $("join").hidden = true;
        buzz([20, 40, 20]);
        if (r.claimed) toast("Willkommen zurück, dein Platz war schon reserviert");
        const c = center($("joinForm"));
        particles.burst(c.x, c.y, { n: 40, kind: "chip", speed: 12, up: 9 });
        start(await api(`/api/d/${code}/state?token=${encodeURIComponent(token)}`));
      } catch (err) { $("joinError").textContent = err.message; shake.add(0.3); buzz(80); }
    };
  }

  function start(s) {
    $("main").hidden = false;
    $("hud").hidden = false;
    $("slip").hidden = false;
    phase = stagePhase(s.pick);
    phaseId = phaseKey(s.pick);
    if (phase === "done") verdictFor = s.pick.id;     // altes Ergebnis nicht neu feiern
    render(s);
    live(`/api/d/${code}/events?token=${encodeURIComponent(token)}`, render);
    setupInput();
    requestAnimationFrame(loop);
  }

  function render(s) {
    if (!s.me) { store.del(KEY); location.reload(); return; }
    state = s;
    if (!pending) { myOn = s.me.on; myW = { ...s.me.wagers }; }
    $("who").textContent = s.me.name;
    $("drawTitle").textContent = s.draw.title;
    renderHud();
    renderCards();
    renderSlip();
    renderLive();
    renderBanner();
    renderPaytable();
    renderLeaders();
  }

  /** Gesetzt wird nach der laufenden Ziehung, sonst nach der Art, die der Tisch gerade eingestellt hat. */
  const slots = () => {
    const p = state.pick, ph = stagePhase(p);
    return (ph && ph !== "done" ? p.mode : state.draw.mode) === "slots";
  };
  const total = () => state.me.chips + sum(state.me.wagers);
  const free = () => total() - sum(myW);
  const bettingOpen = () => { const ph = stagePhase(state.pick); return !ph || ph === "done" || ph === "calls"; };
  const skinOf = (id) => state.pick?.layout.skins?.[String(id)] ?? state.entrants.find((e) => e.id === id)?.skin;

  /** Wer steht gerade im Topf? Während einer Ziehung der eingefrorene Topf. */
  function pool() {
    const p = state.pick, ph = stagePhase(p);
    if (ph && ph !== "done") return p.layout.slots.map((id) => state.entrants.find((e) => e.id === id) || { id, name: p.layout.names[String(id)], backers: 0, backed: 0 });
    return state.entrants.filter((e) => !state.picked.includes(e.id));
  }

  // ---------------------------------------------------------------------------
  function loop() {
    requestAnimationFrame(loop);
    if (!state) return;
    const p = state.pick, now = stagePhase(p), id = phaseKey(p);
    if (id !== phaseId) {
      const from = phase;
      phase = now; phaseId = id;
      if (now === "calls") { buzz([60, 40, 60]); lastSecond = null; paying = false; stage?.clearOverlay?.(); stage?.renderMarquee?.(); }
      if (now === "lock") {
        buzz(p.mode === "slots" ? 60 : 120); shake.add(p.mode === "slots" ? 0.2 : 0.5);
        if (soundOn) { sound.slam(); }
        if (sum(myW)) lastW = { ...myW };
      }
      if (now === "done" && from && from !== "done") celebrate(p);
      renderCards(); renderSlip(); renderLive(); renderBanner();
    }
    if (now === "calls") {
      drainBar();
      const left = Math.ceil((segment(p).locks_at - serverNow()) / 1000);
      if (left !== lastSecond) {
        lastSecond = left;
        renderBanner();
        bump($("banner").querySelector(".n"));
        if (left <= 3) buzz(25);
        if (soundOn) sound.clock(left);
      }
    }
  }

  const secsLeft = (seg) => Math.max(0, Math.ceil((seg.locks_at - serverNow()) / 1000));
  const nameOf = (id) => state.entrants.find((e) => e.id === id)?.name ?? state.pick?.layout.names[String(id)];

  function renderBanner() {
    const p = state.pick, ph = stagePhase(p), seg = segment(p);
    if (ph === "calls" && p.mode === "slots" && !$("gain").hidden) clearGain();   // Pause: das Ergebnis steht im Banner
    const html = bannerHtml({
      ph, p, seg, left: ph === "calls" ? secsLeft(seg) : 0, poolSize: pool().length, slots: slots(),
      meId: state.me.id, myW, myOn, paying, canRepeat: !!lastW && repeatable(), tip: state.rules.tip,
    });
    if (setHtml($("banner"), html)) drainBar();
  }

  /** Zeitbalken der Einsatzpause, jedes Bild nachgeführt. */
  function drainBar() {
    const bar = $("banner").querySelector(".brk-bar i"), seg = segment(state.pick);
    if (!bar || !seg) return;
    const frac = Math.max(0, Math.min(1, (seg.locks_at - serverNow()) / Math.max(1, seg.locks_at - seg.calls_at)));
    bar.style.transform = `scaleX(${frac.toFixed(4)})`;
  }

  let counting = false;
  function renderHud() {
    const t = total(), el = $("chips");
    if (shownTotal !== null && t !== shownTotal) {
      // Konto hat sich von außen geändert (Gewinn, Bank zurückgesetzt): hochzählen
      counting = true;
      const up = t > shownTotal;
      countTo(el, Math.max(0, shownTotal - sum(myW)), free(), 900,
        { onStep: (_, u) => { if (soundOn && u > 0 && u < 1 && up) sound.score(Math.floor(u * 6)); } })
        .then(() => { counting = false; el.textContent = fmt(free()); });
      bump(el);
      if (up) clearGain();
    } else if (!counting) el.textContent = fmt(free());
    shownTotal = t;
    const players = chipRanking(state.entrants);
    const rank = players.findIndex((e) => e.id === state.me.id) + 1;
    $("rank").textContent = players.length > 1 ? `Platz ${rank} von ${players.length}` : "Allein am Tisch";
  }

  function renderCards() {
    const open = bettingOpen(), sl = slots(), c = $("cards");
    c.classList.toggle("symcards", sl);
    c.setAttribute("aria-label", sl ? "Auf welche Symbole setzt du?" : "Auf wen tippst du?");
    setHtml(c, cardsHtml({ list: pool(), slots: sl, open, myW, myOn, serverOn: state.me.on, selId: sel, meId: state.me.id, meWagers: state.me.wagers }), { keyed: true });
    c.classList.toggle("locked", !open);
  }

  function renderSlip() {
    const open = bettingOpen();
    const slip = $("slip"), sl = slots();
    slip.classList.toggle("locked", !open);
    slip.classList.toggle("tip", !sl);
    const f = free();
    slip.querySelectorAll("[data-add]").forEach((b) => { b.disabled = !open || f < 1; });
    slip.querySelector("[data-all]").disabled = !open || f < 1;
    slip.querySelector("[data-clear]").disabled = !open || !(sl ? sum(myW) : myOn);
    setHtml($("slipLine"), slipHtml({
      slots: sl, open, total: total(), myW, myOn, lastSum: lastW && repeatable() ? sum(lastW) : null, selId: sel,
      nameOf, tip: state.rules.tip, q: state.rules.pay?.q,
    }));
    if (sl && stagePhase(state.pick) === "calls") renderBanner();
  }

  /** Einsätze der letzten Runde lassen sich mit einem Tipp wiederholen, solange Chips und Namen passen. */
  function repeatable() {
    if (!lastW || sum(lastW) > free()) return false;
    const ids = new Set(pool().map((e) => String(e.id)));
    return Object.keys(lastW).every((k) => ids.has(k));
  }

  /** Bestenliste: wer am Tisch die meisten Chips hat (Einsätze zählen mit). Top 5, dazu der eigene Platz. */
  function renderLeaders() {
    const html = leadersHtml(state.entrants, state.me.id);
    const box = $("leaders");
    box.hidden = html === null;
    if (html !== null) setHtml($("leadersList"), html, { keyed: true });
  }

  function renderPaytable() {
    const pay = state.rules.pay, box = $("paytable");
    box.hidden = !slots() || !pay;
    if (box.hidden) return;
    setHtml($("paytableBody"), paytableHtml(pay));
  }

  function renderLive() {
    const p = state.pick, ph = stagePhase(p);
    const show = p && (p.mode === "slots" ? (ph !== "done" || fresh(p)) : (ph === "lock" || ph === "spin" || (ph === "done" && fresh(p))));
    $("live").hidden = !show;
    $("live").classList.toggle("wide", p?.mode === "slots");
    if (show) {
      if (stageMode !== p.mode) {
        stage?.destroy();
        const old = $("canvas"), c = old.cloneNode(); old.replaceWith(c);
        stage = new STAGES[p.mode](c, p.mode, { sound: false, compact: true });
        stage.onLand = () => buzz(30);
        if (p.mode === "slots") stage.onEvent = slotEvent;
        stageMode = p.mode; stageKey = null;
      }
      const visible = p.mode === "slots" || p.locked;
      const key = JSON.stringify([p.id, p.locked, p.rounds?.map((r) => r.locked)]);
      if (key !== stageKey) {
        stageKey = key;
        stage.show({ slots: p.layout.slots, names: p.layout.names, layout: p.layout, skins: p.layout.skins, pick: visible ? p : null });
      }
    }
    const v = $("verdict");
    if (ph === "done" && fresh(p) && p.locked) {
      if (v.dataset.pick !== String(p.id) || v.hidden) {
        v.dataset.pick = p.id;
        verdict(p);
      }
    } else v.hidden = true;
  }

  // -- Slots: eigene Treffer live mitfühlen -------------------------------------------
  function myStakes(round) {
    const x = round?.payouts?.[String(state.me.id)];
    return x ? { stakes: x.stakes, wins: x.wins } : null;
  }

  function slotEvent(type, e) {
    const mine = myStakes(e.round);
    if (type === "spin" && gainRound !== `${e.round.n}`) { gainRound = `${e.round.n}`; clearGain(); }
    if (type === "spin") { spinBase = 0; spinX = 1; if (mine && Object.keys(mine.stakes).length) winbar(false); }
    if ((type === "spin" && paying) || (type === "tally" && !paying)) { paying = type === "tally"; renderBanner(); }
    if (!mine) return;
    if (type === "pattern" && !e.i && mine.stakes[String(e.p.id)]) {   // Nachdreh-Spins zahlen nichts aus
      // Jedes Muster deines Symbols: Einsatz × Punkte × Quote, der Faktor kommt danach obendrauf
      spinBase += mine.stakes[String(e.p.id)] * e.p.v * (state.pick?.layout?.q || 1);
      winbar(true);
      buzz(18);
      if (soundOn) slotSfx.tick(Math.min(10, (e.k ?? 0) + 2));
      bump(document.querySelector(`.card[data-id="${e.p.id}"]`));
    } else if (type === "mult" && spinBase > 0) {
      // Faktor fällt: dein Gewinn vervielfacht sich sichtbar
      spinX = e.spin.mult.slice(0, e.k + 1).reduce((m, [, , v]) => m * v, 1);
      spinX = Math.min(spinX, e.spin.x);
      winbar(true, true);
      buzz([30, 30, 60]);
    } else if (type === "tally") {
      const w = mine.wins[e.i] || 0;
      if (!w) return;
      gain += w; spinBase = 0; spinX = 1;
      winbar(true, false, true);
      buzz(e.spin.tier >= 3 ? [60, 40, 60, 40, 160] : [40, 30, 80]);
      shake.add(Math.min(0.6, 0.15 + e.spin.tier * 0.12));
      const c = center($("live"));
      particles.burst(c.x, c.y, { n: 14 + e.spin.tier * 10, kind: "chip", speed: 10, up: 8 });
      pop(`+${fmt(w)}`, $("live"), { color: "var(--gold-hi)", size: "2.6rem" });
      if (soundOn) slotSfx.win(e.spin.tier >= 3);
    }
  }

  /** Gewinnleiste: bisher in dieser Runde + laufender Spin (vor Faktor) × Faktor. */
  function winbar(bump, slam = false, done = false) {
    const el = $("gain"), m = winbarModel({ gain, base: spinBase, x: spinX, done });
    el.hidden = false;
    el.classList.toggle("hit", m.hit);
    el.classList.toggle("done", done);
    el.innerHTML = winbarHtml(m, { bump, slam });
  }
  function clearGain() { gain = 0; spinBase = 0; spinX = 1; $("gain").hidden = true; }

  function verdict(p) {
    const v = $("verdict"), view = verdictView(p, state.me.id);
    v.className = view.className;
    v.innerHTML = view.html;
    v.hidden = false;
    return view.cls;
  }

  async function celebrate(p) {
    if (verdictFor === p.id) return;
    verdictFor = p.id;
    await sleep(60);
    const cls = verdict(p);
    const isMe = p.winner_id === state.me.id;
    const c = center($("verdict"));
    if (cls === " hit") {
      buzz([60, 50, 60, 50, 220]);
      shake.add(0.6);
      particles.burst(c.x, c.y, { n: 120, speed: 14, up: 8 });
      particles.burst(c.x, c.y, { n: 30, kind: "chip", speed: 12, up: 10 });
      if (soundOn) sound.kaching(true);
      const el = $("vAmt");
      if (el) {
        const to = parseInt(el.textContent.replace(/\D/g, ""), 10) || 0;
        await countTo(el, 0, to, 1100, { format: (x) => "+" + fmt(x), onStep: (_, u) => { if (soundOn && u > 0 && u < 1) sound.score(Math.floor(u * 8)); } });
        bump(el);
      }
    } else if (cls === " miss") {
      buzz(200);
      shake.add(0.35);
      if (soundOn) sound.lose();
    } else {
      buzz(isMe ? [80, 60, 80] : 40);
      particles.burst(c.x, c.y, { n: 40, speed: 10 });
    }
    if (isMe) { shake.add(0.5); particles.rain(60); }
  }

  // ---------------------------------------------------------------------------
  // Tippen und Setzen: sofort zeigen und sofort senden. Immer nur eine Anfrage unterwegs;
  // was währenddessen dazukommt, geht gebündelt mit der nächsten raus.
  function queue() {
    pending = dirty = true;
    if (!sending) send();
  }

  function tip(on) {
    if (!bettingOpen()) return;
    myOn = on === myOn ? null : on;
    buzz(myOn ? 12 : 6);
    if (soundOn) sound.chip(myOn ? 2 : 1);
    renderCards(); renderSlip();
    queue();
  }

  function wager(on, stake, { from } = {}) {
    if (!bettingOpen()) return;
    const k = String(on), before = myW[k] || 0;
    stake = Math.max(0, Math.min(before + free(), Math.round(stake)));
    const delta = stake - before;
    if (stake) myW[k] = stake; else delete myW[k];
    renderCards(); renderSlip();
    $("chips").textContent = fmt(free());
    if (delta > 0) {
      buzz(10);
      if (soundOn) sound.chip(Math.min(5, 1 + Math.floor(delta / 100)));
      const card = document.querySelector(`.card[data-id="${on}"]`);
      pop(`+${fmt(delta)}`, from || card || $("slip"), { size: "2.2rem" });
      bump(card?.querySelector(".mine"));
    } else if (delta < 0) {
      buzz(6);
      if (soundOn) sound.chip(1);
    }
    queue();
  }

  async function send() {
    sending = true;
    while (dirty) {
      dirty = false;
      try {
        if (slots()) await api(`/api/d/${code}/wager`, { token, wagers: myW });
        else await api(`/api/d/${code}/tip`, { token, entrant_id: myOn });
      } catch (err) {
        toast(err.message); buzz([40, 40, 40]); shake.add(0.25);
        if (dirty) continue;
        pending = false;
        try { render(await api(`/api/d/${code}/state?token=${encodeURIComponent(token)}`)); } catch {}
      }
    }
    sending = pending = false;
  }

  function setupInput() {
    $("cards").onclick = (e) => {
      const b = e.target.closest(".card");
      if (!b || b.disabled) return;
      const id = +b.dataset.id;
      bump(b);
      if (!slots()) { tip(id); return; }
      if (sel !== id) {            // erst wählen; beim ersten Mal gleich 50 drauf
        sel = id;
        if (!myW[String(id)] && free() > 0) wager(id, Math.min(50, free()), { from: b });
        else { renderCards(); renderSlip(); buzz(8); }
        return;
      }
      wager(id, (myW[String(id)] || 0) + Math.min(50, free()), { from: b });
    };
    $("slipLine").onclick = (e) => {
      if (!e.target.closest("[data-repeat]") || !repeatable() || !bettingOpen()) return;
      myW = { ...lastW };
      sel = +Object.keys(myW)[0];
      renderCards(); renderSlip(); $("chips").textContent = fmt(free());
      buzz([20, 30, 20]); if (soundOn) sound.chip(4);
      pop(`${fmt(sum(myW))}`, $("slip"), { size: "2.2rem" });
      queue();
    };
    $("slipChips").onclick = (e) => {
      const b = e.target.closest("button");
      if (!b || b.disabled) return;
      if (b.dataset.clear !== undefined) {
        if (!slots()) { tip(null); return; }
        myW = {}; renderCards(); renderSlip(); $("chips").textContent = fmt(free());
        buzz(6); if (soundOn) sound.chip(1); queue(); return;
      }
      if (!sel) {
        toast("Erst ein Symbol antippen");
        $("cards").querySelectorAll(".card").forEach((c) => bump(c));
        buzz(30);
        return;
      }
      const now = myW[String(sel)] || 0;
      if (b.dataset.all !== undefined) { wager(sel, now + free(), { from: b }); shake.add(0.3); buzz([30, 30, 60]); return; }
      wager(sel, now + +b.dataset.add, { from: b });
    };
    const sb = $("sndBtn");
    sb.setAttribute("aria-pressed", soundOn);
    if (soundOn) sound.unlock();
    sb.onclick = () => {
      soundOn = !soundOn;
      store.set("psound", soundOn ? "1" : "0");
      sb.setAttribute("aria-pressed", soundOn);
      if (soundOn) { sound.unlock(); sound.setEnabled(true); sound.chip(2); }
    };
    // iOS & Co. lassen Ton erst nach einer Berührung zu
    document.addEventListener("pointerdown", () => { if (soundOn) sound.unlock(); }, { once: true });
  }

  boot().catch((e) => toast(e.message, 10000));
}
