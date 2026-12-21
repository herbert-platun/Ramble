// Slots: reine Logik des Automaten (Ergebnis rein, Ereignisse oder HTML raus). Kein DOM, keine Uhr.
import { badgeHtml, esc, fmt, ranked } from "../core.js";

export const COLS = 5, ROWS = 3;
const SPECIAL_FILL = ["W", "N", "x2"];

/** Ergebnis und Zeitplan des Servers (game/slots.py: timeline) als Liste von Ereignissen, nach Zeit sortiert. */
export function buildEvents(pick) {
  const ev = [];
  for (const round of pick.rounds) {
    if (!round.locked || !round.result) continue;
    const add = (at, type, data) => ev.push({ at: round.started_at + at, type, round, ...data });
    ev.push({ at: round.calls_at, type: "round", round });
    round.result.spins.forEach((spin, i) => {
      const t = spin.t, ctx = { spin, i };
      add(t.at, "spin", ctx);
      t.stops.forEach((at, c) => add(at, "stop", { ...ctx, c }));
      t.luck.forEach((at, k) => add(at, "morph", { ...ctx, k }));
      if (spin.bust) add(t.bust, "bust", ctx);
      t.pat.forEach((at, k) => add(at, "pattern", { ...ctx, k }));
      t.mult.forEach((at, k) => add(at, "mult", { ...ctx, k }));
      add(t.tally, "tally", ctx);
      if (t.lot) add(t.lot, "lot", ctx);
      if (t.again) add(t.again, "again", ctx);
    });
    add(round.result.summary_at, "summary", { final: round.n >= pick.layout.rounds });
  }
  return ev.sort((a, b) => a.at - b.at);
}

/** Bild vor der ersten Runde: die Namen im Topf, gut gemischt, damit jeder sein Symbol sieht. */
export function idleGrid(ids) {
  // Schrittweite teilerfremd zur Anzahl: jeder Name kommt vor, Nachbarn unterscheiden sich
  const n = ids.length, gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const step = [7, 5, 4, 3, 2, 1].find((k) => gcd(k, n) === 1);
  return Array.from({ length: COLS }, (_, c) => Array.from({ length: ROWS }, (_, r) => ids[(r * COLS + c) * step % n]));
}

/** Füllstreifen einer laufenden Walze: Namen im Topf und ab und zu eine Sonderzelle. */
export function reelFill(ids, c, spinNo, length) {
  return Array.from({ length }, (_, k) => {
    const x = (c * 31 + k * 17 + spinNo * 7) % 23;
    return x < 2 ? SPECIAL_FILL[x % 3] : ids[(c * 5 + k * 3 + spinNo) % ids.length];
  });
}

/** Punkte eines Musters auf seine n Felder verteilen, der Rest geht auf die letzten. */
export const spreadPoints = (v, n) => Array.from({ length: n }, (_, i) => Math.floor(v / n) + (i >= n - (v % n) ? 1 : 0));

const cardHtml = ({ cls = "", title, lead, rows }) => `<div class="round-card${cls}"><h3>${title}</h3>
      <p class="lead">${lead}</p>
      <ol>${rows.join("")}</ol></div>`;

const cardRow = ({ id, names, skins, cls, plus, pts }) => `<li${cls === undefined ? "" : ` class="${cls}"`}>${badgeHtml(skins[id] || ["chip", 5])}
        <span class="nm">${esc(names[id] ?? "?")}</span><span class="plus">${plus}</span><span class="pts">${fmt(pts)}</span></li>`;

/** Karte nach einer Runde: Rundensieger und die besten vier der Session. */
export function roundCardHtml({ round, roundPts, session, names, skins }) {
  const [first, second] = ranked(roundPts);
  const lead = first && (!second || second[1] < first[1]) ? names[first[0]] : null;
  const rows = Object.entries(session).sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([id, pts]) => cardRow({ id, names, skins, plus: roundPts[id] ? "+" + fmt(roundPts[id]) : "", pts }));
  return cardHtml({ title: `Runde ${round.n} vorbei`, lead: lead ? `${esc(lead)} holt die Runde` : "Kein Rundensieger", rows });
}

/** Karte am Ende der Session: Endstand über alle Runden. */
export function finalCardHtml({ rounds, session, names, skins }) {
  const rows = ranked(session).slice(0, 4)
    .map(([id, pts], i) => cardRow({ id, names, skins, cls: i ? "" : "top", plus: i ? "" : "★", pts }));
  return cardHtml({ cls: " final", title: `Endstand · ${rounds === 1 ? "ein Spin" : `alle ${rounds} Runden`}`, lead: "Meiste Punkte gewinnt", rows });
}

/** Einblendung quer über den Walzen. */
export const stampHtml = (title, sub, cls = "again-stamp") => `<div class="${cls}">${title}<small>${sub}</small></div>`;
