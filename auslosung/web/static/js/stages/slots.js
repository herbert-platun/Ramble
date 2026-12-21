// Bühne: Slots. 5 × 3 Walzen aus DOM-Elementen über der Leinwand.
//
// Der Server dreht jede Runde bei „Keine Wetten mehr“ und schickt das Ergebnis mit
// einem Zeitplan (game/slots.py: timeline). Hier wird daraus eine Liste von
// Ereignissen mit festen Zeitpunkten: Walze stoppt, Glück kopiert eine Zelle,
// Muster zählt, Faktor zündet, Abrechnung. Jedes Bild ist eine Funktion der
// Serverzeit; Effekte und Töne gibt es nur für Ereignisse, die gerade jetzt
// passieren. Wer neu lädt, steigt im richtigen Zustand ein, ohne Feuerwerk.
import { changed, esc, fmt, multUpTo, serverNow, skinHtml, sum } from "../core.js";
import { countTo, fadeOut, reduced, restart } from "../fx.js";
import { slotSfx } from "../slot-sfx.js";
import { COLS, ROWS, buildEvents, finalCardHtml, idleGrid, reelFill, roundCardHtml, spreadPoints, stampHtml } from "./slot-view.js";
import { Stage } from "./stage.js";

const LEVER = 450;                 // Ersatz, falls der Zeitplan keinen Wert mitbringt (game/slots.py)
const LIVE = 700;                  // so lange nach seinem Zeitpunkt gilt ein Ereignis als „jetzt“
const TIER_WORDS = ["", "Treffer", "Super", "Mega", "Jackpot"];
const REEL_FILL = 9;               // Zellen im Füllstreifen einer laufenden Walze
const REEL_SPEED = 0.028, REEL_SPEED_TEASE = 0.011;      // Zellen je Millisekunde

// Ereignis → Methode der Bühne
const HANDLERS = { round: "onRound", spin: "onSpin", stop: "onStop", morph: "onMorph", bust: "onBust", pattern: "onPattern",
  mult: "onMult", tally: "onTally", lot: "onLot", again: "onAgain", summary: "onSummary" };

export class SlotStage extends Stage {
  constructor(canvas, mode, opts = {}) {
    super(canvas, mode, opts);
    this.onEvent = () => {};          // (art, daten) für Bildschirm und Handy
    this.compact = !!opts.compact;    // Handy: ohne Zwischenstand-Karte
    this.root = document.createElement("div");
    this.root.className = "slots-stage";
    this.root.innerHTML = `
      <div class="marquee" aria-live="polite"><span class="txt"></span><span class="dots"></span></div>
      <div class="machine">
        <div class="slot">${Array.from({ length: COLS }, () => `<div class="reel"><div class="reel-strip"></div></div>`).join("")}</div>
        <svg class="slot-lines" aria-hidden="true"></svg>
        <div class="slot-pops" aria-hidden="true"></div>
        <div class="slot-over"></div>
      </div>
      <div class="slot-hud">
        <span class="sbox chips"><small>Punkte</small><b>0</b></span><span class="sop">×</span>
        <span class="sbox mult"><small>Faktor</small><b>1</b></span><span class="sop">=</span>
        <span class="counter zero">0</span>
      </div>`;
    canvas.after(this.root);
    this.reels = [...this.root.querySelectorAll(".reel")];
    this.strips = this.reels.map((r) => r.querySelector(".reel-strip"));
    this.lines = this.root.querySelector(".slot-lines");
    this.pops = this.root.querySelector(".slot-pops");
    this.over = this.root.querySelector(".slot-over");
    this.counter = this.root.querySelector(".counter");
    this.hud = this.root.querySelector(".slot-hud");
    this.chipsBox = this.root.querySelector(".sbox.chips");
    this.multBox = this.root.querySelector(".sbox.mult");
    this.marquee = this.root.querySelector(".marquee");
    this.events = [];
    this.done = 0;
    this.eventsKey = null;
    this.grid = null;
    this.session = {};
    this.version = 0;
  }

  destroy() {
    super.destroy();
    slotSfx.stopAll();
    this.root.remove();
  }

  layout() {
    // Breite des Automaten ≈ 5,9 Zellen, Höhe mit Laufschrift und Zähler ≈ 5,3 Zellen
    const cell = Math.max(28, Math.min(this.w * 0.94 / 5.9, this.h * 0.95 / 5.3, 170));
    this.cell = cell;
    this.root.style.setProperty("--slot-cell", `${cell}px`);
    if (this.grid && !this.spin) this.paintGrid(this.grid);
  }

  show(view) {
    const prevSlots = this.view?.slots.join(",");
    this.view = view;
    this.skins = view.skins || {};
    const pick = view.pick?.mode === "slots" ? view.pick : null;
    const key = pick ? `${pick.id}:${pick.rounds.filter((r) => r.locked).length}` : null;
    if (key !== this.eventsKey) {
      const samePick = pick && this.pickId === pick.id;
      this.pickId = pick?.id ?? null;
      this.eventsKey = key;
      this.events = pick ? buildEvents(pick) : [];
      if (!samePick) this.reset();
      // Alles wird von vorn nachgespielt: Punkte neu zählen, sonst zählen frühere Runden mehrfach
      this.session = {};
      this.roundPts = {};
      // Bis jetzt Vergangenes still nachholen, ab dem letzten Bild live weiter
      const until = samePick ? this.lastFrame || 0 : Infinity;
      this.done = 0;
      this.replay(Math.min(until, this.now()), false);
    }
    if (!pick && prevSlots !== view.slots.join(",")) this.showIdleGrid();
    this.renderMarquee();
  }

  now() { return this.lastFrame || serverNow(); }

  reset() {
    slotSfx.stopAll();
    this.spin = null;
    this.session = {};
    this.roundPts = {};
    this.round = null;
    this.version++;
    this.clearMarks();
    this.over.innerHTML = "";
    this.setCounter(0);
    this.showIdleGrid();
  }

  /** Vor der ersten Runde: ein Bild aus den Namen im Topf. */
  showIdleGrid() {
    const ids = this.view?.slots || [];
    if (ids.length) { this.paintGrid(idleGrid(ids)); return; }
    this.grid = null;
    this.strips.forEach((s) => { s.innerHTML = ""; });
  }

  cellHtml(v, extra = "") { return skinHtml(v, this.skins, this.view?.names || {}, extra); }

  paintGrid(g) {
    this.grid = g.map((col) => [...col]);
    g.forEach((col, c) => this.paintReel(c, col));
  }

  paintReel(c, col, cls = "") {
    const reel = this.reels[c], strip = this.strips[c];
    strip.innerHTML = col.map((v, r) => this.cellHtml(v, `r${r}`)).join("");
    strip.style.transform = "";
    reel.classList.remove("spinning", "tease");
    if (cls) restart(reel, cls);
  }

  cellEl(c, r) { return this.strips[c].children[r]; }

  // ---------------------------------------------------------------------------
  replay(until, live) {
    while (this.done < this.events.length && this.events[this.done].at <= until) {
      const e = this.events[this.done++];
      this.apply(e, live && until - e.at < LIVE);
    }
  }

  frame(now) {
    this.ctx.clearRect(0, 0, this.w, this.h);
    const from = this.lastFrame;
    this.lastFrame = now;
    if (from !== undefined) this.replay(now, true);
    this.animateReels(now);
  }

  animateReels(now) {
    const s = this.spin;
    if (!s) return;
    const loop = this.cell * 1.08 * REEL_FILL;
    const dt = Math.min(100, now - (s.last ?? now));
    s.last = now;
    for (let c = 0; c < COLS; c++) {
      if (s.stopped[c]) continue;
      const run = now - s.start - s.lever;
      // Beinahe-Muster: die letzte Walze läuft langsamer, man sieht die Namen vorbeiziehen
      const slow = s.tease && c === COLS - 1 && s.stopped[COLS - 2];
      if (run >= 0) s.pos[c] += dt * this.cell * (slow ? REEL_SPEED_TEASE : REEL_SPEED);
      // Ausholen: kurz nach oben, dann Vollgas
      const y = run < 0 ? -this.cell * 0.12 * Math.sin((1 + run / s.lever) * Math.PI) : s.pos[c] % loop;
      this.strips[c].style.transform = `translateY(${-loop + y}px)`;
    }
  }

  /** Ein Ereignis anwenden. live: es passiert gerade jetzt, sonst wird nur der Zustand nachgeholt. */
  apply(e, live) {
    this[HANDLERS[e.type]](e, { live, fx: live && !reduced, sfx: live && this.useSound });
  }

  /** Bildschirm oder Handy Bescheid geben, aber nur, wenn es gerade jetzt passiert. */
  emit(type, e, live) { if (live) this.onEvent(type, e); }

  onRound(e) {
    this.round = e.round;
    this.roundPts = {};
    this.renderMarquee();
    const card = this.over.firstElementChild;      // Rundenkarte weg, die Pause übernimmt
    if (card) fadeOut(card);
  }

  onSpin(e, { live, sfx }) {
    this.round = e.round;
    this.clearMarks();
    this.over.innerHTML = "";
    const lucky = e.spin.luck.length > 0;
    this.renderMarquee(lucky ? "Glücks-Spin!" : null, lucky ? "luck" : "");
    if (!this.grid) this.showIdleGrid();
    const lever = e.spin.t.lever ?? LEVER;
    this.spin = { start: e.at, lever, stopped: Array(COLS).fill(false), tease: e.spin.tease,
      pos: Array(COLS).fill(Math.max(0, serverNow() - e.at - lever) * this.cell * REEL_SPEED) };
    this.reels.forEach((reel, c) => {
      const fill = reelFill(this.view.slots, c, e.i, REEL_FILL);
      // Die letzten Zeilen sind das bisherige Bild: so rollt es nahtlos los
      const strip = [...fill, ...(this.grid?.[c] || fill.slice(0, ROWS))];
      this.strips[c].innerHTML = strip.map((v) => this.cellHtml(v)).join("");
      reel.classList.remove("stop", "tease");
      reel.classList.add("spinning");
    });
    if (sfx) {
      slotSfx.lever(lever);
      slotSfx.spinStart(lever);
      if (lucky) setTimeout(() => slotSfx.luckSurge(), lever + 150);
    }
    this.emit("spin", e, live);
  }

  onStop(e, { live, fx, sfx }) {
    const last = e.c === COLS - 1, col = e.spin.grid[e.c];
    this.grid[e.c] = [...col];
    if (this.spin) this.spin.stopped[e.c] = true;
    this.paintReel(e.c, col, fx ? "stop" : "");
    if (sfx) slotSfx.reelStop(e.c);
    else if (this.useSound && last) slotSfx.stopAll();
    this.emit("stop", e, live);
    if (e.spin.tease && e.c === COLS - 2 && this.spin) {
      this.reels[COLS - 1].classList.add("tease");
      if (sfx) slotSfx.tease();
    }
    if (!last) return;
    if (this.useSound) slotSfx.spinEnd();
    this.spin = null;
    if (!e.spin.bust && this.grid.flat().filter((v) => v === "N").length === 2) {
      this.renderMarquee("Zwei Nieten!", "warn");
      if (sfx) slotSfx.warn();
    }
  }

  onMorph(e, { live, sfx }) {
    const [c, r, id] = e.spin.luck[e.k];
    this.grid[c][r] = id;
    const el = this.cellEl(c, r);
    if (el) el.outerHTML = this.cellHtml(id, `r${r} morph`);
    if (sfx) slotSfx.morph(e.k);
    this.emit("morph", e, live);
  }

  onBust(e, { live, fx, sfx }) {
    this.forCells((v, el) => el.classList.toggle(v === "N" ? "shake" : "dim", fx || v !== "N"));
    this.overlay(stampHtml("Pleite", "Drei Nieten, dieser Spin zählt nicht", "bust-stamp"));
    this.renderMarquee("Pleite", "warn");
    if (sfx) slotSfx.bust();
    this.emit("bust", e, live);
  }

  onMult(e, { live, fx, sfx }) {
    const [c, r, x] = e.spin.mult[e.k];
    const el = this.cellEl(c, r);
    if (el) restart(el, "fire", "dim");
    this.setBox(this.multBox, `×${multUpTo(e.spin, e.k)}`, fx && "slam");
    if (sfx) slotSfx.multiplier(e.k, x);
    this.emit("mult", { ...e, x }, live);
  }

  onLot(e, { live, sfx }) {
    this.overlay(stampHtml("Los entscheidet", `${esc(this.name(e.spin.lot.id))} bekommt den Punkt`));
    if (sfx) slotSfx.lot();
    this.emit("lot", e, live);
  }

  onAgain(e, { live, sfx }) {
    const why = e.spin.again === "tie" ? "Gleichstand an der Spitze" : "Noch niemand vorn";
    this.overlay(stampHtml("Nochmal!", `${why} · zählt nur für die Punkte`));
    if (sfx) slotSfx.again();
    this.emit("again", e, live);
  }

  onSummary(e, { live, fx, sfx }) {
    const { names } = this.view, { session, skins } = this;
    if (e.final) {
      // Endstand über alle Runden, bevor der Name kommt. Gezogen wird, wer insgesamt vorn liegt,
      // nicht wer den letzten Spin gewinnt.
      if (fx) this.overlay(finalCardHtml({ rounds: this.view.pick?.layout.rounds || 1, session, names, skins }));
      else this.clearOverlay();
    } else {
      // Nur live: beim Nachspielen (neue Runde, Neuladen) läge die Karte sonst unter Pause und Stempel
      if (!this.compact && fx) this.overlay(roundCardHtml({ round: e.round, roundPts: this.roundPts, session, names, skins }));
      if (sfx) slotSfx.roundEnd();
    }
    this.emit("summary", e, live);
  }

  /**
   * Ein Muster zählt wie eine Hand in Balatro: Feld für Feld ruckt, tickt eine
   * Stufe höher und schiebt seine Punkte in den Punkte-Kasten. Danach die Linie
   * mit dem Namen und ein Akkord, der das Muster abschließt.
   */
  onPattern(e, { live, fx, sfx }) {
    const p = e.spin.pat[e.k], n = p.cells.length;
    const acc = this.skins[String(p.id)]?.[1] ?? 1;
    if (e.k === 0) this.forCells((v, el) => el.classList.add("dim"));
    const centers = this.centers(p.cells);
    this.drawLine(centers, acc, fx);
    let shown = this.spinBase || 0;
    this.spinBase = shown + p.v;
    const parts = spreadPoints(p.v, n);
    const countCell = (i) => {
      const el = this.cellEl(...p.cells[i]);
      if (el) { el.classList.remove("dim", "hit"); if (fx) void el.offsetWidth; el.classList.add("hit"); }
      shown += parts[i];
      this.setBox(this.chipsBox, fmt(shown), fx && "jolt");
      if (fx && parts[i]) this.cellPop(centers[i], `+${parts[i]}`);
      if (sfx) slotSfx.cellTick(i, e.k);
    };
    const finish = () => {
      // Name des Musters im Punkte-Kasten statt einer zweiten Einblendung über den Feldern
      const label = this.chipsBox.querySelector("small");
      label.textContent = this.view.names[String(p.id)] ?? "Punkte";
      label.className = `acc-${acc}`;
      this.setBox(this.chipsBox, fmt(this.spinBase), fx && "slam");
      if (sfx) slotSfx.pattern(e.k, p.v);
      this.emit("pattern", { ...e, p }, live);
    };
    const gap = fx ? Math.min(110, 560 / n) : 0;
    p.cells.forEach((_, i) => this.later(i * gap, () => countCell(i), !gap));
    this.later(n * gap + 40, finish, !gap);
  }

  /** Nach ms ausführen (atOnce: sofort), aber nur, wenn dann noch dieselbe Ziehung zu sehen ist. */
  later(ms, fn, atOnce) {
    if (atOnce) { fn(); return; }
    const pid = this.pickId;
    setTimeout(() => { if (this.pickId === pid) fn(); }, ms);
  }

  /** Linie durch die Felder eines Musters; frühere treten zurück. */
  drawLine(centers, acc, fx) {
    this.lines.querySelectorAll(".pattern-line").forEach((l) => l.classList.add("old"));
    const points = centers.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    const line = (under) => `<polyline class="pattern-line${under}${fx ? "" : " old"}" pathLength="1" points="${points}"/>`;
    this.lines.insertAdjacentHTML("beforeend", `<g class="acc-${acc}">${line(" under")}${line("")}</g>`);
  }

  /** Kleiner Punkte-Chip über einem Feld. */
  cellPop([x, y], text) {
    const el = document.createElement("div");
    el.className = "cell-pop";
    el.style.left = `${x}px`; el.style.top = `${y - this.cell * 0.32}px`;
    el.textContent = text;
    this.pops.append(el);
    setTimeout(() => el.remove(), 700);
  }

  onTally(e, { live, fx, sfx }) {
    const s = e.spin;
    for (const [id, v] of Object.entries(s.pts)) this.addPoints(id, v);
    if (s.lot) this.addPoints(s.lot.id, 1);
    this.version++;
    if (!s.pat.length) {
      if (!s.bust) this.overlay(`<div class="again-stamp" style="color:var(--mute)">Kein Muster</div>`);
      this.setBox(this.chipsBox, "0"); this.setBox(this.multBox, "1");
      if (sfx && !s.bust) slotSfx.blank();
      this.setCounter(0);
      this.emit("tally", e, live);
      return;
    }
    // Punkte × Faktor verschmelzen zum Ergebnis, das hochzählt
    const roll = fx ? (s.t.roll || 900) : 0, total = sum(s.pts);
    this.resetLabel();
    this.setBox(this.chipsBox, fmt(this.spinBase || 0));
    this.setBox(this.multBox, String(s.x || 1));
    if (fx) restart(this.hud, "fuse");
    this.hud.classList.toggle("hot", s.tier >= 3);
    if (fx) countTo(this.counter, 0, total, roll);
    else this.setCounter(total);
    this.counter.dataset.tier = s.tier;
    this.counter.classList.remove("zero");
    if (sfx) slotSfx.payoff(roll, s.tier);
    // Erst hochzählen, dann Banner und Feier: so fällt der Höhepunkt auf den Glockenschlag
    this.later(roll, () => {
      if (this.events[this.done - 1]?.at > e.at + roll + 400) return;      // längst weiter
      this.overlay(`<div class="tier-banner t${s.tier}">${TIER_WORDS[s.tier]}</div>`);
      // Banner nach dem Höhepunkt wieder weg, damit nichts unter dem nächsten Bild liegt
      const banner = this.over.lastElementChild;
      setTimeout(() => { if (banner.isConnected) fadeOut(banner); }, 1700 + s.tier * 350);
      this.emit("tally", e, live);
    }, !roll);
  }

  addPoints(id, v) {
    this.session[id] = (this.session[id] || 0) + v;
    this.roundPts[id] = (this.roundPts[id] || 0) + v;
  }

  // ---------------------------------------------------------------------------
  standings() { return this.session; }

  renderMarquee(text, cls = "") {
    const p = this.view?.pick?.mode === "slots" ? this.view.pick : null;
    const n = p?.layout.rounds || 0, cur = this.round?.n || (p ? 1 : 0);
    const def = p ? (n > 1 ? `Runde ${cur} / ${n}` : "Ein Spin") : `Slots · ${this.view?.slots.length || 0} Namen`;
    const txt = text || def;
    if (!changed(this.marquee, txt + cls + cur)) return;
    this.marquee.className = `marquee ${cls}`;
    this.marquee.querySelector(".txt").textContent = txt;
    this.marquee.querySelector(".dots").innerHTML = n > 1
      ? Array.from({ length: n }, (_, i) => `<i class="dot${i < cur ? " on" : ""}"></i>`).join("") : "";
  }

  clearOverlay() { [...this.over.children].forEach(fadeOut); }

  overlay(html) {
    const old = this.over.firstElementChild;
    if (old) fadeOut(old);
    this.over.insertAdjacentHTML("beforeend", html);
  }

  clearMarks() {
    this.lines.innerHTML = "";
    this.pops.innerHTML = "";
    this.spinBase = 0;
    this.hud.classList.remove("fuse", "hot");
    this.setBox(this.chipsBox, "0"); this.setBox(this.multBox, "1");
    this.resetLabel();
    this.setCounter(0);
    delete this.counter.dataset.tier;
    this.root.querySelectorAll(".skin.hit, .skin.dim, .skin.fire, .skin.shake").forEach((el) => el.classList.remove("hit", "dim", "fire", "shake"));
  }

  resetLabel() { const l = this.chipsBox.querySelector("small"); l.textContent = "Punkte"; l.className = ""; }

  /** Punkte- oder Faktor-Kasten setzen, auf Wunsch mit Ruck ("jolt") oder Schlag ("slam"). */
  setBox(box, text, hit) {
    box.querySelector("b").textContent = text;
    if (hit) restart(box, hit, "jolt", "slam");
  }

  setCounter(v) {
    this.counter.textContent = fmt(v);
    this.counter.classList.toggle("zero", !v);
  }

  forCells(fn) {
    if (!this.grid) return;
    for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) {
      const el = this.cellEl(c, r);
      if (el) fn(this.grid[c][r], el, c, r);
    }
  }

  /** Mittelpunkte der Zellen im Koordinatensystem von .machine */
  centers(cells) {
    const box = this.root.querySelector(".machine").getBoundingClientRect();
    const sx = box.width / (this.root.querySelector(".machine").offsetWidth || box.width);
    this.lines.setAttribute("viewBox", `0 0 ${box.width / sx} ${box.height / sx}`);
    return cells.map(([c, r]) => {
      const el = this.cellEl(c, r);
      if (!el) return [0, 0];
      const b = el.getBoundingClientRect();
      return [(b.left + b.width / 2 - box.left) / sx, (b.top + b.height / 2 - box.top) / sx];
    });
  }
}
