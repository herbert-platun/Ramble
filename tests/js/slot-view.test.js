// Automat: reine Logik der Bühne (stages/slot-view.js)
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEvents, finalCardHtml, idleGrid, reelFill, roundCardHtml, spreadPoints } from "../../auslosung/web/static/js/stages/slot-view.js";

const names = { 1: "Anna", 2: "Ben <3" }, skins = { 1: ["cherry", 2], 2: ["lemon", 3] };

test("buildEvents: Ereignisse in Zeitreihenfolge, offene Runden fehlen", () => {
  const spin = { bust: false, t: { at: 0, stops: [10, 20], luck: [], pat: [30, 40], mult: [50], tally: 60, end: 70 } };
  const pick = { layout: { rounds: 2 }, rounds: [
    { n: 1, locked: 1, calls_at: 500, started_at: 1000, result: { spins: [spin], summary_at: 80 } },
    { n: 2, locked: 0, calls_at: 2000, started_at: 3000 },
  ] };
  const ev = buildEvents(pick);
  assert.deepEqual(ev.map((e) => [e.at, e.type]), [[500, "round"], [1000, "spin"], [1010, "stop"], [1020, "stop"],
    [1030, "pattern"], [1040, "pattern"], [1050, "mult"], [1060, "tally"], [1080, "summary"]]);
  assert.equal(ev.at(-1).final, false);
  assert.ok(ev.every((e) => e.round.n === 1));
});

test("idleGrid: 5 × 3 Zellen, jeder Name kommt vor", () => {
  for (const n of [2, 3, 7, 12, 15]) {
    const ids = Array.from({ length: n }, (_, i) => i + 1), grid = idleGrid(ids);
    assert.deepEqual(grid.map((c) => c.length), [3, 3, 3, 3, 3]);
    assert.equal(new Set(grid.flat()).size, n);
  }
});

test("reelFill: gewünschte Länge, nur Namen und Sonderzellen", () => {
  const fill = reelFill([4, 5], 1, 0, 9);
  assert.equal(fill.length, 9);
  assert.ok(fill.every((v) => [4, 5, "W", "N", "x2"].includes(v)));
});

test("spreadPoints: Summe bleibt, der Rest geht auf die letzten Felder", () => {
  assert.deepEqual(spreadPoints(8, 5), [1, 1, 2, 2, 2]);
  assert.deepEqual(spreadPoints(1, 3), [0, 0, 1]);
});

test("Karten: Rundensieger, Gleichstand, Endstand; Namen maskiert", () => {
  const round = { n: 2 }, session = { 1: 5, 2: 9 };
  assert.match(roundCardHtml({ round, roundPts: { 1: 1, 2: 4 }, session, names, skins }), /Runde 2 vorbei[\s\S]*Ben &lt;3 holt die Runde/);
  assert.match(roundCardHtml({ round, roundPts: { 1: 4, 2: 4 }, session, names, skins }), /Kein Rundensieger/);
  const final = finalCardHtml({ rounds: 3, session, names, skins });
  assert.match(final, /alle 3 Runden/);
  assert.ok(final.indexOf("Ben") < final.indexOf("Anna"));
});
