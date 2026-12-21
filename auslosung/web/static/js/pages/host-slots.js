// Großer Bildschirm: was rund um den Automaten passiert (Licht, Wackeln, Hintergrund, Funken, laufende Auszahlung).
import { multUpTo } from "../core.js";
import { center, particles, shake } from "../fx.js";

/** Live-Auszahlung je Symbol im laufenden Spin: Einsätze × Punkte × Quote, dann × Faktor.
 *  `value` ist null oder { base: Map(name_id → Chips vor Faktor), x: Faktor, slam: Faktor hat gerade gezündet }. */
export class LivePay {
  value = null;

  /** Gibt zurück, ob die Tafel neu gezeichnet werden soll. */
  update(type, e, quote) {
    if (type === "spin" || (type === "again" && this.value)) this.value = { base: new Map(), x: 1, slam: false };
    if (!this.value || !["spin", "pattern", "mult", "again"].includes(type)) return false;
    const v = this.value;
    v.slam = false;
    if (type === "pattern" && !e.i) {      // Nachdreh-Spins zahlen nichts aus
      const id = e.p.id;
      const staked = Object.values(e.round.payouts || {}).reduce((s, x) => s + (x.stakes?.[String(id)] || 0), 0);
      if (staked) v.base.set(id, (v.base.get(id) || 0) + staked * e.p.v * quote);
    } else if (type === "mult" && v.base.size) {
      v.x = multUpTo(e.spin, e.k);
      v.slam = true;
    }
    return true;
  }
}

/** Wirkung je Ereignis des Automaten: { art: fn(ereignis) }. Gibt es keinen Eintrag, passiert nichts. */
export const slotEffects = ({ lights, bg, box }) => ({
  spin(e) { lights.spin(); bg.setEnergy(0.7); bg.setGold(0); if (e.spin.luck.length) bg.flash(0.4); },
  stop(e) { shake.add(0.06); lights.tick(); bg.setEnergy(Math.max(0.2, 0.7 - e.c * 0.1)); },
  morph() { bg.flash(0.25); lights.tick(); },
  pattern(e) {
    shake.add(Math.min(0.5, 0.08 + e.p.v * 0.03)); lights.tick(); bg.flash(Math.min(0.5, 0.1 + e.p.v * 0.03));
    const c = center(box);
    particles.burst(c.x, c.y, { n: 6 + e.p.v * 2, kind: "spark", speed: 7 + e.p.v * 0.5, up: 2 });
  },
  mult() { shake.add(0.35); bg.flash(0.6); lights.reveal(); },
  bust() { shake.add(0.8); bg.flash(0.2); lights.lock(); },
  tally(e) {
    const tier = e.spin.tier, jackpot = tier === 4;
    shake.add([0, 0.15, 0.35, 0.6, 1][tier]);
    if (tier >= 2) bg.setGold(tier / 4);
    if (tier < 3) return;
    const c = center(box);
    particles.burst(c.x, c.y, { n: jackpot ? 160 : 70, speed: 16, up: 8 });
    particles.burst(c.x, c.y, { n: jackpot ? 30 : 12, kind: "chip", speed: 12, up: 9 });
    if (jackpot) setTimeout(() => particles.rain(80), 250);
    lights.reveal();
  },
  again() { shake.add(0.3); lights.calls(); },
  summary() { bg.setGold(0.15); bg.setEnergy(0.2); lights.idle(); },
});
