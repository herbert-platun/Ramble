// Großer Bildschirm: Listen, die auf Änderungen reagieren (Ticker, Bestenliste, Topf).
// Jede merkt sich, was sie zuletzt gezeigt hat, und lässt nur Neues springen und klingen.
import { sound } from "../audio.js";
import { changed, chipRanking, fmt, setHtml, stagePhase, sum } from "../core.js";
import { bump, countTo, pop } from "../fx.js";
import { betLine, entrantsHtml, ranksHtml } from "./host-view.js";

const FEED_LINES = 3, RANKS = 6;
const boardRow = (id) => document.querySelector(`.board li[data-on="${id}"]`);

/** Ticker: neue oder geänderte Tipps und Einsätze mit Chipgeräusch und schwebender Zahl.
 *  Gibt update(zustand) zurück, für jeden neuen Zustand aufzurufen. */
export function createBetFeed(feed, nameOf) {
  let last = null;       // { pick, phase, bets }: womit der nächste Zustand verglichen wird

  /** Nur innerhalb derselben Phase vergleichen: beim Ziehen und Abrechnen ändern sich Einsätze ohne Zutun. */
  const comparable = (now) => last && last.pick === now.pick && last.phase === now.phase
    && !["lock", "spin"].includes(now.phase);

  function announce(who, before, now) {
    if (now.on !== before.on) {
      sound.chip(now.on ? 2 : 1, { pan: 0.6 });
      if (now.on) requestAnimationFrame(() => bump(boardRow(now.on)));
    }
    const moved = [...new Set([...Object.keys(now.w), ...Object.keys(before.w)])]
      .map((id) => [id, (now.w[id] || 0) - (before.w[id] || 0)]).filter(([, d]) => d);
    if (moved.length) {
      sound.chip(Math.min(5, 1 + Math.floor(sum(now.w) / 200)), { pan: 0.6 });
      requestAnimationFrame(() => moved.forEach(([id, d]) => {
        const row = boardRow(id);
        if (!row) return;
        bump(row);
        pop(d >= 0 ? `+${fmt(d)}` : `−${fmt(-d)}`, row, { size: "2rem", color: d >= 0 ? "var(--gold-hi)" : "var(--mute)" });
      }));
    }
    const line = betLine({ who, before, now, stakesChanged: moved.length > 0, nameOf });
    if (!line) return;
    feed.insertAdjacentHTML("afterbegin", `<li>${line}</li>`);
    while (feed.children.length > FEED_LINES) feed.lastElementChild.remove();
  }

  return (s) => {
    const now = {
      pick: `${s.pick?.id}:${s.pick?.locked}`, phase: stagePhase(s.pick),
      bets: new Map(s.entrants.filter((e) => e.phone).map((e) => [e.id, { name: e.name, on: e.on, w: e.wagers || {} }])),
    };
    if (comparable(now)) {
      for (const [id, bet] of now.bets) {
        const before = last.bets.get(id);
        if (before) announce(bet.name, before, bet);
      }
    }
    last = now;
  };
}

/** Bestenliste, in der sich Konten hochzählen. Gibt render(einträge) zurück. */
export function createRanks(list) {
  const shown = new Map();      // id → zuletzt gezeigter Stand

  return (entrants) => {
    const players = chipRanking(entrants), top = players.slice(0, RANKS);
    if (!players.length) shown.clear();
    // Neu aufbauen nur, wenn sich Plätze oder Namen ändern; Zahlen zählen im bestehenden Eintrag hoch
    if (changed(list, top.map((e) => `${e.id}:${e.name}`).join("|"))) list.innerHTML = ranksHtml(top, shown);
    for (const e of top) {
      const li = list.querySelector(`li[data-id="${e.id}"]`), el = li.querySelector(".c"), was = shown.get(e.id);
      if (was === undefined) el.textContent = fmt(e.total);
      else if (was !== e.total) {
        li.classList.toggle("up", e.total > was);
        countTo(el, was, e.total, 900).then(() => setTimeout(() => li.classList.remove("up"), 1500));
        if (e.total > was) pop(`+${fmt(e.total - was)}`, li, { size: "1.6rem", color: "var(--green)" });
      }
    }
    players.forEach((e) => shown.set(e.id, e.total));
  };
}

/** Namen im Topf. Nur neue springen herein, und es klackt ein Chip. Wer per Handy seinen Platz übernimmt, zuckt kurz. */
export function renderEntrantList(list, view) {
  const items = () => [...list.querySelectorAll("li[data-id]")];
  const before = new Map(items().map((li) => [li.dataset.id, !!li.querySelector(".phone")]));     // id → mit Handy?
  if (!setHtml(list, entrantsHtml(view)) || !before.size) return;
  for (const li of items()) {
    if (!before.has(li.dataset.id)) { sound.chip(2, { pan: -0.6 }); continue; }
    li.style.animation = "none";
    if (li.querySelector(".phone") && !before.get(li.dataset.id)) { bump(li); sound.chip(3, { pan: -0.6 }); }
  }
}
