// Großer Bildschirm: Ergebnis einer Ziehung und die Abrechnung als Show.
import { sound } from "../audio.js";
import { fmt } from "../core.js";
import { bump, center, countTo, letters, particles, pop, shake, sleep } from "../fx.js";
import { slotSfx } from "../slot-sfx.js";
import { resultFootHtml, resultSpecs } from "./host-view.js";

// Slots klingen weich, Glücksrad und Plinko nach 8 Bit
const VOICES = {
  slots: { reveal: () => slotSfx.finale(), step: (k) => slotSfx.tick(k), win: (big) => slotSfx.win(big), lost: () => {} },
  other: { reveal: () => sound.reveal(), step: (k) => sound.score(k), win: (big) => sound.kaching(big), lost: () => sound.press(-5) },
};

/** Das Ergebnisfeld. $: Element nach ID, nameOf/skinOf lösen Namen-IDs auf. */
export function createResult($, { nameOf, skinOf }) {
  const box = $("result"), name = $("resultName"), payouts = $("payouts"), foot = $("resultFoot");

  /** Zeilen als DOM-Elemente in Show-Reihenfolge: [{el, value, kind, col}] */
  const rowsOf = (p) => resultSpecs(p, nameOf, skinOf).map(({ html, cls, ...rest }) =>
    ({ el: Object.assign(document.createElement("div"), { className: cls, innerHTML: html }), ...rest }));

  /** Zeile einsetzen, bei Slots in ihre Spalte. */
  function place({ el, col }) {
    if (col == null) { payouts.append(el); return; }
    while (payouts.children.length <= col) payouts.append(Object.assign(document.createElement("div"), { className: "pay-col" }));
    payouts.children[col].append(el);
  }

  /** Feld mit dem Namen öffnen, noch ohne Abrechnung. */
  function open(p) {
    box.hidden = false;
    name.style.fontSize = `${Math.max(4, Math.min(9, 9 * 9 / Math.max(9, p.winner.length)))}rem`;
    name.textContent = p.winner;
    payouts.innerHTML = "";
    foot.innerHTML = "";
  }

  /** Eine Zeile aufführen. step: wie weit die Tonleiter schon gestiegen ist. Gibt den neuen Schritt zurück. */
  async function perform({ el, value, kind }, step, voice) {
    if (kind === "win") {
      const win = el.querySelector(".win"), big = value >= 500;
      await countTo(win, 0, value, 520, { format: (v) => "+" + fmt(v),
        onStep: (_, u) => { if (u > 0 && u < 1) voice.step(Math.min(10, step + Math.floor(u * 4))); } });
      bump(win); voice.win(big); shake.add(0.2);
      const at = center(win);
      particles.burst(at.x, at.y, { n: 18, kind: "spark", speed: 9, up: 3 });
      pop(`+${fmt(value)}`, at, { color: "var(--gold-hi)" });
      await sleep(300);
      return step + 2;
    }
    if (kind === "pts") {
      bump(el.querySelector(".pts")); voice.step(step);
      await sleep(260);
      return step + 1;
    }
    if (kind === "lost") voice.lost();
    await sleep(kind === "lost" ? 240 : 160);
    return step;
  }

  return {
    get visible() { return !box.hidden; },
    hide() { box.hidden = true; },

    /** Fertiges Ergebnis ohne Show. */
    show(p) {
      open(p);
      rowsOf(p).forEach(place);
      foot.innerHTML = resultFootHtml(p);
    },

    /** Ergebnis aufführen: Name springt herein, dann Zeile für Zeile. isCurrent(): noch dieselbe Ziehung? */
    async play(p, isCurrent) {
      const voice = VOICES[p.mode] ?? VOICES.other;
      voice.reveal();
      open(p);
      letters(name, p.winner);
      await sleep(1300);
      let step = 0;
      for (const row of rowsOf(p)) {
        if (!isCurrent()) break;
        place(row);
        step = await perform(row, step, voice);
      }
      foot.innerHTML = resultFootHtml(p);
    },
  };
}
