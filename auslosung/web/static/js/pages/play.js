// Seite: Handy (eintragen, tippen oder setzen, Ziehung live verfolgen)
//
// Glücksrad und Plinko: ein kostenloser Tipp, richtig getippt gibt Chips.
// Slots: Chips auf beliebig viele Symbole, je Runde neu. Jedes Muster eines
// Symbols zahlt Einsatz × Musterpunkte × Faktor × Quote.
import { sound } from "../audio.js";
import { startBeat } from "../beat.js";
import { api, chipRanking, fmt, isFresh, isLive, live, multUpTo, phaseKey, secsLeft, segment, setHtml, stagePhase, store, sum, syncClock,
  timeLeft, toast } from "../core.js";
import { Background, bump, center, countTo, particles, pop, shake, sleep } from "../fx.js";
import { slotSfx } from "../slot-sfx.js";
import { mountStage } from "../stages/index.js";
import { GainBar } from "./play-gain.js";
import { Sender } from "./play-sender.js";
import { bannerHtml, cardsHtml, leadersHtml, paytableHtml, slipHtml, verdictView } from "./play-view.js";

const CHIP_STEP = 50;      // so viel legt ein Antippen eines Symbols drauf

export function playPage() {
  startBeat();
  const $ = (id) => document.getElementById(id);
  const code = location.pathname.split("/").pop().toUpperCase();
  const KEY = "tok:" + code;
  let token = store.get(KEY), state, stage, stageMode, stageKey, phase = null, phaseId = null;
  let myOn = null, myW = {};                      // eigener Tipp, eigene Einsätze {name_id: chips}
  let lastW = null, sel = null;                   // Einsätze der letzten Runde, gewähltes Symbol
  let shownTotal = null, counting = false, verdictFor = null, lastSecond = null;
  let gainRound = null, paying = false;           // Slots: Runde der Gewinnleiste, läuft gerade die Auszahlung?
  let soundOn = store.get("psound") === "1";

  new Background($("bg"), { scale: 6 });
  particles.attach($("fx"));
  shake.attach($("app"));

  const buzz = (p) => { try { navigator.vibrate?.(p); } catch {} };
  const stateUrl = (path) => `/api/d/${code}/${path}${token ? `?token=${encodeURIComponent(token)}` : ""}`;
  const gainBar = new GainBar($("gain"));
  const sender = new Sender(
    () => slots() ? api(`/api/d/${code}/wager`, { token, wagers: myW }) : api(`/api/d/${code}/tip`, { token, entrant_id: myOn }),
    async (err, last) => {
      toast(err.message); buzz([40, 40, 40]); shake.add(0.25);
      if (last) try { render(await api(stateUrl("state"))); } catch {}
    });

  async function boot() {
    const s = await api(stateUrl("state"));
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
        start(await api(stateUrl("state")));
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
    live(stateUrl("events"), render);
    setupInput();
    requestAnimationFrame(loop);
  }

  function render(s) {
    if (!s.me) { store.del(KEY); location.reload(); return; }
    state = s;
    if (!sender.pending) { myOn = s.me.on; myW = { ...s.me.wagers }; }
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
  const slots = () => (isLive(stagePhase(state.pick)) ? state.pick.mode : state.draw.mode) === "slots";
  const total = () => state.me.chips + sum(state.me.wagers);
  const free = () => total() - sum(myW);
  const bettingOpen = () => !["lock", "spin"].includes(stagePhase(state.pick));

  /** Wer steht gerade im Topf? Während einer Ziehung der eingefrorene Topf. */
  function pool() {
    const p = state.pick;
    if (isLive(stagePhase(p))) return p.layout.slots.map((id) => state.entrants.find((e) => e.id === id) || { id, name: p.layout.names[String(id)], backers: 0, backed: 0 });
    return state.entrants.filter((e) => !state.picked.includes(e.id));
  }

  // ---------------------------------------------------------------------------
  function loop() {
    requestAnimationFrame(loop);
    if (!state) return;
    const p = state.pick, now = stagePhase(p), id = phaseKey(p);
    if (id !== phaseId) changePhase(p, now, id);
    if (now === "calls") tickCountdown(segment(p));
  }

  function changePhase(p, now, id) {
    const wasLive = isLive(phase);
    phase = now; phaseId = id;
    if (now === "calls") { buzz([60, 40, 60]); lastSecond = null; paying = false; stage?.clearOverlay?.(); stage?.renderMarquee?.(); }
    if (now === "lock") {
      buzz(p.mode === "slots" ? 60 : 120); shake.add(p.mode === "slots" ? 0.2 : 0.5);
      if (soundOn) sound.slam();
      if (sum(myW)) lastW = { ...myW };
    }
    if (now === "done" && wasLive) celebrate(p);
    renderCards(); renderSlip(); renderLive(); renderBanner();
  }

  /** Letzte Einsätze: Zeitbalken in jedem Bild, Zahl und Ton je Sekunde. */
  function tickCountdown(seg) {
    drainBar();
    const left = secsLeft(seg);
    if (left === lastSecond) return;
    lastSecond = left;
    renderBanner();
    bump($("banner").querySelector(".n"));
    if (left <= 3) buzz(25);
    if (soundOn) sound.clock(left);
  }

  const nameOf = (id) => state.entrants.find((e) => e.id === id)?.name ?? state.pick?.layout.names[String(id)];

  function renderBanner() {
    const p = state.pick, ph = stagePhase(p), seg = segment(p);
    if (ph === "calls" && p.mode === "slots" && !$("gain").hidden) gainBar.clear();   // Pause: das Ergebnis steht im Banner
    const html = bannerHtml({
      ph, p, seg, left: ph === "calls" ? Math.max(0, secsLeft(seg)) : 0, poolSize: pool().length, slots: slots(),
      meId: state.me.id, myW, myOn, paying, canRepeat: !!lastW && repeatable(), tip: state.rules.tip,
    });
    if (setHtml($("banner"), html)) drainBar();
  }

  /** Zeitbalken der Einsatzpause, jedes Bild nachgeführt. */
  function drainBar() {
    const bar = $("banner").querySelector(".brk-bar i"), seg = segment(state.pick);
    if (!bar || !seg) return;
    bar.style.transform = `scaleX(${timeLeft(seg).toFixed(4)})`;
  }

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
      if (up) gainBar.clear();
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
    const recent = ph === "done" && isFresh(p);
    // Glücksrad und Plinko brauchen die Bühne erst nach den letzten Tipps, Slots schon in der Einsatzpause
    const show = recent || ph === "lock" || ph === "spin" || (ph === "calls" && p.mode === "slots");
    $("live").hidden = !show;
    $("live").classList.toggle("wide", p?.mode === "slots");
    if (show) updateStage(p);
    const v = $("verdict");
    if (!recent || !p.locked) v.hidden = true;
    else if (v.dataset.pick !== String(p.id) || v.hidden) {
      v.dataset.pick = p.id;
      showVerdict(p);
    }
  }

  function updateStage(p) {
    if (stageMode !== p.mode) {
      stage = mountStage(p.mode, stage, { sound: false, compact: true });
      stage.onLand = () => buzz(30);
      if (p.mode === "slots") stage.onEvent = slotEvent;
      stageMode = p.mode; stageKey = null;
    }
    const key = JSON.stringify([p.id, p.locked, p.rounds?.map((r) => r.locked)]);
    if (key === stageKey) return;
    stageKey = key;
    const visible = p.mode === "slots" || p.locked;
    stage.show({ slots: p.layout.slots, names: p.layout.names, layout: p.layout, skins: p.layout.skins, pick: visible ? p : null });
  }

  // -- Slots: eigene Treffer live mitfühlen -------------------------------------------
  function slotEvent(type, e) {
    const mine = e.round?.payouts?.[String(state.me.id)];         // { stakes, wins } dieser Runde, falls gesetzt
    if (type === "spin") startSpin(e, mine);
    if (type === "spin" || type === "tally") showPaying(type === "tally");
    if (mine) SLOT_HITS[type]?.(e, mine);
  }

  function startSpin(e, mine) {
    if (gainRound !== e.round.n) { gainRound = e.round.n; gainBar.clear(); }
    gainBar.resetSpin();
    if (mine && Object.keys(mine.stakes).length) gainBar.show();
  }

  function showPaying(now) {
    if (paying === now) return;
    paying = now;
    renderBanner();
  }

  /** Was ein Ereignis des Automaten für die eigenen Einsätze bedeutet. */
  const SLOT_HITS = {
    pattern(e, mine) {
      const stake = mine.stakes[String(e.p.id)];
      if (e.i || !stake) return;                                   // Nachdreh-Spins zahlen nichts aus
      // Jedes Muster deines Symbols: Einsatz × Punkte × Quote, der Faktor kommt danach obendrauf
      gainBar.addPattern(stake * e.p.v * (state.pick?.layout?.q || 1));
      buzz(18);
      if (soundOn) slotSfx.tick(Math.min(10, (e.k ?? 0) + 2));
      bump(document.querySelector(`.card[data-id="${e.p.id}"]`));
    },
    mult(e) {
      if (!gainBar.base) return;
      gainBar.setMult(multUpTo(e.spin, e.k));                      // dein Gewinn vervielfacht sich sichtbar
      buzz([30, 30, 60]);
    },
    tally(e, mine) {
      const win = mine.wins[e.i] || 0, { tier } = e.spin;
      if (!win) return;
      gainBar.settle(win);
      buzz(tier >= 3 ? [60, 40, 60, 40, 160] : [40, 30, 80]);
      shake.add(Math.min(0.6, 0.15 + tier * 0.12));
      const c = center($("live"));
      particles.burst(c.x, c.y, { n: 14 + tier * 10, kind: "chip", speed: 10, up: 8 });
      pop(`+${fmt(win)}`, $("live"), { color: "var(--gold-hi)", size: "2.6rem" });
      if (soundOn) slotSfx.win(tier >= 3);
    },
  };

  // -- Urteil nach der Ziehung --------------------------------------------------------
  function showVerdict(p) {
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
    const cls = showVerdict(p);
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
  // Tippen und Setzen: sofort zeigen und sofort senden.
  function showBets() {
    renderCards(); renderSlip();
    $("chips").textContent = fmt(free());
  }

  function tip(on) {
    if (!bettingOpen()) return;
    myOn = on === myOn ? null : on;
    buzz(myOn ? 12 : 6);
    if (soundOn) sound.chip(myOn ? 2 : 1);
    renderCards(); renderSlip();
    sender.queue();
  }

  /** Einsatz auf einen Namen setzen (0: zurücknehmen), höchstens so viel, wie noch frei ist. */
  function wager(on, stake, from) {
    if (!bettingOpen()) return;
    const k = String(on), before = myW[k] || 0;
    stake = Math.max(0, Math.min(before + free(), Math.round(stake)));
    const delta = stake - before;
    if (stake) myW[k] = stake; else delete myW[k];
    showBets();
    if (delta > 0) {
      buzz(10);
      if (soundOn) sound.chip(Math.min(5, 1 + Math.floor(delta / 100)));
      const card = document.querySelector(`.card[data-id="${on}"]`);
      pop(`+${fmt(delta)}`, from, { size: "2.2rem" });
      bump(card?.querySelector(".mine"));
    } else if (delta < 0) {
      buzz(6);
      if (soundOn) sound.chip(1);
    }
    sender.queue();
  }

  /** Alle Einsätze auf einmal ersetzen. */
  function replaceWagers(stakes) {
    myW = { ...stakes };
    showBets();
    sender.queue();
  }

  function setupInput() {
    $("cards").onclick = (e) => {
      const b = e.target.closest(".card");
      if (b && !b.disabled) tapCard(b, +b.dataset.id);
    };
    $("slipLine").onclick = (e) => {
      if (!e.target.closest("[data-repeat]") || !repeatable() || !bettingOpen()) return;
      sel = +Object.keys(lastW)[0];
      replaceWagers(lastW);
      buzz([20, 30, 20]); if (soundOn) sound.chip(4);
      pop(`${fmt(sum(myW))}`, $("slip"), { size: "2.2rem" });
    };
    $("slipChips").onclick = (e) => {
      const b = e.target.closest("button");
      if (b && !b.disabled) tapChip(b);
    };
    setupSoundButton();
  }

  function tapCard(card, id) {
    bump(card);
    if (!slots()) { tip(id); return; }
    const stake = myW[String(id)] || 0, fresh = sel !== id;
    sel = id;
    // Schon gesetztes Symbol erst nur wählen; sonst legt jedes Antippen Chips drauf
    if (fresh && (stake || free() <= 0)) { renderCards(); renderSlip(); buzz(8); }
    else wager(id, stake + Math.min(CHIP_STEP, free()), card);
  }

  function tapChip(b) {
    if (b.dataset.clear !== undefined) {
      if (!slots()) { tip(null); return; }
      replaceWagers({});
      buzz(6); if (soundOn) sound.chip(1);
      return;
    }
    if (!sel) {
      toast("Erst ein Symbol antippen");
      $("cards").querySelectorAll(".card").forEach(bump);
      buzz(30);
      return;
    }
    const all = b.dataset.all !== undefined;
    wager(sel, (myW[String(sel)] || 0) + (all ? free() : +b.dataset.add), b);
    if (all) { shake.add(0.3); buzz([30, 30, 60]); }
  }

  function setupSoundButton() {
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
