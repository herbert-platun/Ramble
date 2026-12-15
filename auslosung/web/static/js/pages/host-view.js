// Großer Bildschirm: reine Darstellungslogik (Zustand rein, Text oder HTML raus).
// Kein DOM, keine Uhr, kein Ton: lässt sich darum ohne Browser testen (tests/js).
import { MODE_NAMES, badgeHtml, esc, fmt, sum } from "../core.js";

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
