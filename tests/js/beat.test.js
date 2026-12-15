import assert from "node:assert/strict";
import { test } from "node:test";

globalThis.matchMedia = () => ({ matches: false });
const { beatAt } = await import("../../auslosung/web/static/js/beat.js");

test("beatAt nimmt den gehörten Schlag, sonst atmet es im Lobby-Tempo", () => {
  assert.deepEqual(beatAt(0, { pulse: 0.5, swing: -1 }), { pulse: 0.5, swing: -1 });
  const idle = beatAt(0, null);
  assert.equal(idle.pulse, 0.3);          // Schlag: höchster Wert
  assert.equal(idle.swing, -1);
  const later = beatAt(60 / 112 * 1000 * 1.5, null);
  assert.ok(later.pulse < 0.05);
  assert.equal(later.swing > -1 && later.swing < 1, true);
  assert.equal(Math.sign(beatAt(60 / 112 * 1000 * 1.01, null).swing), 1);   // zweiter Schlag pendelt zur anderen Seite
});
