// Großer Bildschirm: reine Darstellungslogik (Zustand rein, Text oder HTML raus).
// Kein DOM, keine Uhr, kein Ton: lässt sich darum ohne Browser testen (tests/js).
import { MODE_NAMES, badgeHtml, esc, fmt, ranked, sessionPoints, signed, sum } from "../core.js";

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Untertitel der Statuszeile. phase: Ergebnis von stagePhase(); mode/pool beziehen sich auf die laufende oder die nächste Ziehung. */
export function statusText({ phase, mode, pool, rounds, tip }) {
  if (phase === "calls") return mode === "slots" ? "Einsätze für diese Runde …" : "Letzte Tipps …";
  if (phase === "lock") return "Keine Wetten mehr";
  if (phase === "spin") return mode === "slots" ? "Die Walzen laufen …" : "Es wird gezogen …";
  if (pool < 2) return pool ? "Noch ein Name fehlt" : "Der Topf ist noch leer";
  if (mode === "slots") return `${pool} Namen · ${rounds === 1 ? "ein Spin" : `${rounds} Runden`}`;
  return `${pool} Namen im Topf · richtiger Tipp +${tip}`;
}

export function statusHtml(mode, sub) {
  // Bei Slots steht die Art schon auf der Laufschrift des Automaten
  return `${mode === "slots" ? "" : `<span class="tag">${MODE_NAMES[mode]}</span>`}<span class="sub">${sub}</span>`;
}

/** Pause zwischen Runden: wer hat schon gesetzt? */
export function breakBetsHtml(entrants) {
  const who = entrants.filter((e) => Object.keys(e.wagers || {}).length);
  const phones = entrants.filter((e) => e.phone).length;
  if (!who.length) return `Noch keine Einsätze${phones ? ` · ${plural(phones, "Handy", "Handys")} dabei` : ""}`;
  const chips = who.reduce((s, e) => s + sum(e.wagers), 0);
  return `<b>${who.length}</b> von ${phones} gesetzt · <b>${fmt(chips)}</b> Chips im Spiel`;
}

/** Kasten rechts oben bei Glücksrad und Plinko. */
export function tipBonusHtml(tip, tips) {
  return `<p class="label">Tipp-Bonus</p><p class="jp big">+${fmt(tip)}</p>
        <p class="jp-note">${tips ? `${plural(tips, "Tipp", "Tipps")} abgegeben` : "Wer auf dem Handy richtig tippt, bekommt Chips. Kostet nichts."}</p>`;
}

const PATTERN_ROWS = [["row3", "Dreier"], ["col", "Säule · Schräge"], ["row4", "Vierer"], ["vee", "Tal · Gipfel"], ["row5", "Fünfer"], ["ring", "Auge"], ["full", "Volles Haus"]];

/** Kasten rechts oben bei Slots vor dem Spin: Punkte je Muster. */
export function patternsHtml(pay) {
  const points = Object.fromEntries((pay?.rows || []).map(([k, , pts]) => [k, pts]));
  return `<p class="label">Muster</p>
          <dl class="paytable">${PATTERN_ROWS.map(([k, label]) => `<dt>${label}</dt><dd>${points[k] ?? ""}</dd>`).join("")}</dl>
          <p class="specials"><span>${badgeHtml(["star", 1])}Joker</span><span>${badgeHtml(["mult", 4])}Faktor</span><span>${badgeHtml(["snakeeyes", 0])}3× Pleite</span></p>`;
}

/** Kasten rechts oben bei Slots während der Session: Punktestand, `standings` = [[id, punkte], …] absteigend. */
export function standingsHtml({ round, rounds, standings, nameOf, skinOf }) {
  const head = rounds > 1 ? `Runde ${round ?? 1} von ${rounds}` : "Ein Spin";
  const list = standings.length
    ? `<ol class="standings">${standings.slice(0, 5).map(([id, v]) => `<li data-id="${id}">${badgeHtml(skinOf(id))}<span class="nm">${esc(nameOf(id))}</span><span class="pts">${fmt(v)}</span></li>`).join("")}</ol>`
    : `<p class="jp-note" style="margin-top:.6rem">Noch keine Punkte. Wer zuerst ein Muster trifft, führt.</p>`;
  return `<p class="label">${head}</p>
          ${list}`;
}

/** Tipps und Einsätze nach Ziel zusammenfassen: [{on, total, n, who, hit}], größte zuerst. */
export function groupBets(bets, nameOf) {
  const by = new Map();
  for (const b of bets) {
    const t = by.get(b.on) || { on: b.on, total: 0, n: 0, who: [], hit: false };
    t.total += b.stake; t.n++; t.who.push(nameOf(b.by)); t.hit ||= !!b.hit;
    by.set(b.on, t);
  }
  return [...by.values()].sort((a, b) => b.total - a.total || b.n - a.n);
}

/** Zeile über der Tafel: Chips im Spiel (Slots) oder Zahl der Tipps. */
export function tableSumText(slots, chips, betCount) {
  if (slots) return chips ? fmt(chips) : "";
  return betCount ? plural(betCount, "Tipp", "Tipps") : "";
}

/** Text der leeren Tafel. */
export function emptyBoardText({ anyPhone, slots, start }) {
  if (!anyPhone) return `Wer mit dem Handy mitmacht, bekommt ${fmt(start)} Chips.`;
  return slots ? "Noch keine Einsätze. Auf dem Handy Chips auf Symbole setzen." : "Noch keine Tipps. Wer kommt dran?";
}

/** Tafel der beliebtesten Ziele. live: laufende Auszahlung {base: Map, x, slam} oder null. */
export function boardHtml({ rows, slots, done, live, nameOf, skinOf, empty }) {
  if (!rows.length) return `<li data-key="empty" class="empty">${empty}</li>`;
  const max = (slots ? rows[0].total : rows[0].n) || 1;
  return rows.slice(0, 7).map((r, i) => {
    const pay = live?.base.get(r.on);
    const amt = pay
      ? `<span class="amt pay">${live.x > 1 ? `<i class="x${live.slam ? " slam" : ""}">×${live.x}</i>` : ""}+${fmt(Math.round(pay * live.x))}</span>`
      : `<span class="amt">${slots ? fmt(r.total) : r.n}</span>`;
    const fav = i === 0 && rows.length > 1 && !live?.base.size ? `<span class="fav">Favorit · </span>` : "";
    const stakes = slots ? `${plural(r.n, "Einsatz", "Einsätze")} · ` : "";
    return `<li data-key="${r.on}" data-on="${r.on}" class="${(done && r.hit) || pay ? "win" : ""}">
        <span class="bar" style="width:${((slots ? r.total : r.n) / max) * 100}%"></span>
        <span class="nm">${slots ? badgeHtml(skinOf(r.on)) : ""}${esc(nameOf(r.on))}</span>${amt}
        <span class="meta">${fav}${stakes}${esc(r.who.slice(0, 3).join(", "))}${r.who.length > 3 ? " …" : ""}</span></li>`;
  }).join("");
}

// -- Einblendungen je Phase ----------------------------------------------------------
/** Glücksrad und Plinko: letzte Einsätze mit Sekundenzähler. */
export function callsHtml(secs) {
  return `<div class="calls"><p class="calls-title big ink">Letzte Einsätze</p>
          <p class="calls-n big ink">${secs}</p>
          <p class="calls-sub">Jetzt noch auf dem Handy tippen</p></div>`;
}

/** Stempel „Keine Wetten mehr". Bei Slots mit mehreren Runden: klar machen, dass danach wieder gewettet wird. */
export function stampHtml({ slots, round, rounds }) {
  const n = round ?? 1, more = slots && rounds > 1 && n < rounds;
  const kick = slots && rounds > 1 ? `<span class="kick">Runde ${n} von ${rounds}</span>` : "";
  return `<div class="stamp big${slots ? " soft" : ""}">${kick}Keine<br>Wetten mehr${more ? `<span class="next">Nach dieser Runde wieder offen</span>` : ""}</div>`;
}

/** Bereits gedrehte Runden vor Runde n. */
export const roundsDone = (p, n) => p.rounds.filter((r) => r.n < n && r.locked && r.result);

/** Pause zwischen den Slot-Runden. Klar in drei Spalten: was war, wie es steht, was jetzt zu tun ist.
 *  Dazu ein Ring, der die Einsatzzeit abläuft (secs: Sekunden bis zur Sperre), und live, wer schon gesetzt hat. */
export function breakHtml(p, n, secs) {
  const of = p.layout.rounds, names = p.layout.names, skins = p.layout.skins || {};
  const prev = roundsDone(p, n), last = prev[prev.length - 1];
  const badge = (id) => badgeHtml(skins[id] || ["chip", 5]);
  const stand = ranked(sessionPoints(prev)).slice(0, 5);
  const max = stand[0]?.[1] || 1;
  let recap;
  if (last) {
    const pts = ranked(last.result.pts).slice(0, 3);
    recap = `<h3>Runde ${last.n}</h3>${pts.length
      ? `<ol>${pts.map(([id, v]) => `<li>${badge(id)}<span class="nm">${esc(names[id] ?? "?")}</span><span class="plus">+${fmt(v)}</span></li>`).join("")}</ol>`
      : `<p class="none">Kein Muster gefallen</p>`}`;
  } else {
    recap = `<h3>So gewinnt man</h3><p class="none">Jedes Muster deines Symbols zahlt Chips aus.<br>Faktoren vervielfachen den Spin.</p>`;
  }
  const standing = stand.length
    ? `<ol class="bars">${stand.map(([id, v]) => `<li style="--w:${(v / max).toFixed(3)}">${badge(id)}<span class="nm">${esc(names[id] ?? "?")}</span><span class="pts">${fmt(v)}</span></li>`).join("")}</ol>`
    : `<p class="none">Alle starten bei 0 Punkten.<br>Wer nach ${of === 1 ? "dem Spin" : `${of} Runden`} vorne liegt, wird gezogen.</p>`;
  const steps = Array.from({ length: of }, (_, i) => `<i class="${i + 1 < n ? "done" : i + 1 === n ? "now" : ""}"></i>`).join("");
  return `<div class="break">
      <header><p class="kick">${of > 1 ? `Runde ${n} von ${of}` : "Ein Spin"}</p><h2 class="big ink">Einsätze offen</h2><div class="steps">${of > 1 ? steps : ""}</div></header>
      <div class="break-ring" style="--p:1"><b class="calls-n big ink">${Math.max(0, secs)}</b><small>Sekunden</small></div>
      <div class="break-cols">
        <section class="recap">${recap}</section>
        <section class="stand"><h3>${prev.length ? "Zwischenstand" : "Punkte"}</h3>${standing}</section>
        <section class="how"><h3>Am Handy</h3>
          <ol class="howto"><li><span><b>Symbol</b> antippen</span></li><li><span><b>Chips</b> drauflegen</span></li><li><span>Bis zum Ring-Ende ändern</span></li></ol>
          <p class="bets" id="breakBets"></p></section>
      </div></div>`;
}

// -- Ergebnis mit Abrechnung ---------------------------------------------------------
const nameList = (names, max = 6) => names.slice(0, max).map(esc).join(", ") + (names.length > max ? ` und ${names.length - max} weitere` : "");

/** Zeilen fürs Ergebnis in Show-Reihenfolge: [{html, cls, value, kind, col}].
 *  col: Spalte (Slots: Punkte | Bilanz), sonst null. nameOf/skinOf lösen Namen-IDs auf. */
export function resultSpecs(p, nameOf, skinOf) {
  const rows = [];
  let col = null;
  const add = (html, cls, value = 0, kind = "") => rows.push({ html, cls, value, kind, col });
  if (p.mode === "slots") {
    col = 0;
    const totals = ranked(p.payouts?.totals);
    add(`Punkte über ${p.layout.rounds === 1 ? "den Spin" : `${p.layout.rounds} Runden`}`, "pay-head");
    totals.slice(0, 3).forEach(([id, v]) => add(`${badgeHtml(skinOf(id))}<span class="who">${esc(nameOf(id))}</span><span class="box pts">${fmt(v)}</span>`, "pay line", v, "pts"));
    // Bilanz je Spieler: gewonnen − gesetzt über alle Runden. Beste und schlechteste zeigen, nicht nur Gewinner.
    const net = Object.entries(p.payouts?.net || {}).sort((a, b) => b[1] - a[1]);
    if (net.length) {
      col = 1;
      add("Chip-Bilanz der Session", "pay-head");
      const shown = net.length > 4 ? [...net.slice(0, 3), net[net.length - 1]] : net;
      shown.forEach(([id, v]) => add(`<span></span><span class="who">${esc(nameOf(id))}</span><span class="box ${v > 0 ? "win" : "lost"}">${signed(v, fmt)}</span>`,
        "pay line", v, v > 0 ? "win" : "lost"));
    }
    return rows;
  }
  const tips = Object.entries(p.tips || {});
  const hits = (p.payouts?.hits || []).map(nameOf);
  if (hits.length) add(`<span class="who">Richtig getippt: ${nameList(hits)}</span><span class="box win">+${fmt(p.payouts.bonus)}</span>`, "pay miss", p.payouts.bonus, "win");
  else if (tips.length) add(`<span class="who">${tips.length === 1 ? "Der Tipp lag" : `Alle ${tips.length} Tipps lagen`} daneben</span><span></span>`, "pay miss", 0, "lost");
  return rows;
}

export function resultFootHtml(p) {
  if (p.mode === "slots") {
    const t = p.payouts?.totals?.[String(p.winner_id)] ?? 0;
    return `Meiste Punkte: <b>${fmt(t)}</b>`;
  }
  const n = Object.keys(p.tips || {}).length;
  return n ? plural(n, "Tipp", "Tipps") + " abgegeben" : "";
}

// -- Listen ----------------------------------------------------------------------------
const bold = (name) => `<b>${esc(name)}</b>`;

/** Ticker: was `who` gerade geändert hat. before/now: { on, w } (Tipp und Einsätze); "" wenn nichts zu melden ist. */
export function betLine({ who, before, now, stakesChanged, nameOf }) {
  if (stakesChanged) {
    const ids = Object.keys(now.w);
    if (!sum(now.w)) return `${bold(who)} nimmt die Einsätze zurück`;
    return `${bold(who)} setzt <span class="n">${fmt(sum(now.w))}</span> auf ${ids.length === 1 ? bold(nameOf(ids[0])) : `${ids.length} Symbole`}`;
  }
  if (now.on === before.on) return "";
  return now.on ? `${bold(who)} tippt auf ${bold(nameOf(now.on))}` : `${bold(who)} nimmt den Tipp zurück`;
}

/** Bestenliste. shown: zuletzt gezeigte Stände, von dort wird hochgezählt. */
export function ranksHtml(top, shown) {
  if (!top.length) return `<li class="empty">Noch niemand mit Handy dabei.</li>`;
  return top.map((e, i) => `<li data-id="${e.id}" class="${i < 3 ? `m${i + 1}` : ""}"><span class="r">${i + 1}</span>
        <span class="nm">${esc(e.name)}</span><span class="c">${fmt(shown.get(e.id) ?? e.total)}</span></li>`).join("");
}

/** Namen am Tisch. picked: gezogene IDs; hideId: dieser Gewinner bleibt noch unverraten; removable: mit Knopf zum Entfernen. */
export function entrantsHtml({ entrants, picked, hideId, slots, removable }) {
  if (!entrants.length) return `<li class="empty">Noch niemand drin. Code scannen oder Namen unten eintragen.</li>`;
  return entrants.map((e) => {
    const out = picked.includes(e.id) && e.id !== hideId;
    return `<li class="${out ? "out" : ""}" data-id="${e.id}">${slots ? badgeHtml(e.skin) : ""}${e.phone ? `<i class="phone" title="mit Handy"></i>` : ""}<span class="nm">${esc(e.name)}</span>
        ${removable ? `<button class="x" data-id="${e.id}" aria-label="${esc(e.name)} entfernen">×</button>` : ""}</li>`;
  }).join("");
}

export const drawnHtml = (winners) => (winners.length ? `Gezogen: ${winners.map((w) => bold(w.winner)).join(", ")}` : "");
