// Welche Bühne zu welcher Ziehungsart gehört
import { WheelStage } from "./wheel.js";
import { PlinkoStage } from "./plinko.js";
import { SlotStage } from "./slots.js";

const STAGES = { wheel: WheelStage, plinko: PlinkoStage, slots: SlotStage };

/** Bühne aufbauen; eine vorhandene räumt ihren Platz. Jede bekommt eine frische Leinwand,
 *  damit kein Beobachter der alten daran hängen bleibt. */
export function mountStage(mode, previous, opts) {
  previous?.destroy();
  const old = document.getElementById("canvas"), canvas = old.cloneNode();
  old.replaceWith(canvas);
  return new STAGES[mode](canvas, mode, opts);
}
