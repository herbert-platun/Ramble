// Handy, Slots: Gewinnleiste der laufenden Runde. Zählt mit, während die eigenen Muster fallen.
import { winbarHtml, winbarModel } from "./play-view.js";

export class GainBar {
  constructor(el) {
    this.el = el;
    this.clear();
  }

  /** Alles auf null und ausblenden. */
  clear() {
    this.gain = 0;             // in dieser Runde schon ausgezahlt
    this.resetSpin();
    this.el.hidden = true;
  }

  resetSpin() {
    this.base = 0;             // laufender Spin: Gewinn vor Faktor
    this.x = 1;                // laufender Spin: Faktor
  }

  /** Ein eigenes Muster ist gefallen. */
  addPattern(chips) { this.base += chips; this.show({ bump: true }); }

  /** Der Faktor des Spins ist gestiegen. */
  setMult(x) { this.x = x; this.show({ bump: true, slam: true }); }

  /** Der Spin ist abgerechnet: `chips` kommen aufs Konto. */
  settle(chips) { this.gain += chips; this.resetSpin(); this.show({ bump: true, done: true }); }

  show({ bump = false, slam = false, done = false } = {}) {
    const m = winbarModel({ gain: this.gain, base: this.base, x: this.x, done });
    this.el.hidden = false;
    this.el.classList.toggle("hit", m.hit);
    this.el.classList.toggle("done", done);
    this.el.innerHTML = winbarHtml(m, { bump, slam });
  }
}
