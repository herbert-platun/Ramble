// Wetten im Browser: Versand vom Handy (play-sender.js), laufende Auszahlung auf dem großen Bildschirm (host-slots.js)
import assert from "node:assert/strict";
import { test } from "node:test";
import { Sender } from "../../auslosung/web/static/js/pages/play-sender.js";
import { betLine } from "../../auslosung/web/static/js/pages/host-view.js";

globalThis.matchMedia = () => ({ matches: false });          // fx.js fragt beim Laden nach reduzierter Bewegung
globalThis.requestAnimationFrame = () => 0;
const { LivePay } = await import("../../auslosung/web/static/js/pages/host-slots.js");
const settled = () => new Promise((r) => setTimeout(r, 0));

test("Sender: nur eine Anfrage unterwegs, Zwischenstände werden gebündelt", async () => {
  const open = [];
  const s = new Sender(() => new Promise((r) => open.push(r)), () => assert.fail("kein Fehler erwartet"));
  s.queue(); s.queue(); s.queue();
  assert.equal(open.length, 1);
  open[0](); await settled();
  assert.equal(open.length, 2);             // alles Weitere in einer zweiten Anfrage
  assert.ok(s.pending);
  open[1](); await settled();
  assert.equal(open.length, 2);
  assert.ok(!s.pending && !s.sending);
});

test("Sender: nach einem Fehler gilt wieder der Stand des Servers", async () => {
  const seen = [];
  const s = new Sender(async () => { throw new Error("nein"); }, (err, last) => { seen.push([err.message, last, s.pending]); });
  s.queue(); await settled();
  assert.deepEqual(seen, [["nein", true, false]]);
});

test("LivePay: Einsatz × Punkte × Quote, dann Faktor; Nachdrehen zahlt nichts", () => {
  const pay = new LivePay(), round = { payouts: { 7: { stakes: { 1: 100 } }, 8: { stakes: { 1: 50 } } } };
  assert.equal(pay.update("pattern", { p: { id: 1, v: 2 }, i: 0, round }, 1), false);       // noch kein Spin
  assert.ok(pay.update("spin", { round }, 0.5));
  pay.update("pattern", { p: { id: 1, v: 2 }, i: 0, round }, 0.5);
  pay.update("mult", { k: 1, spin: { x: 5, mult: [[0, 0, 2], [1, 0, 3]] } }, 0.5);
  assert.deepEqual([pay.value.base.get(1), pay.value.x, pay.value.slam], [150, 5, true]);    // 2 × 3, gedeckelt auf 5
  pay.update("again", {}, 0.5);
  pay.update("pattern", { p: { id: 1, v: 2 }, i: 1, round }, 0.5);
  assert.equal(pay.value.base.size, 0);
  assert.equal(pay.update("stop", {}, 1), false);
});

test("betLine: Tipps und Einsätze als Satz", () => {
  const nameOf = (id) => ({ 1: "Anna", 2: "Ben" })[id], line = (before, now, stakesChanged) => betLine({ who: "C&A", before, now, stakesChanged, nameOf });
  assert.equal(line({ on: null, w: {} }, { on: 1, w: {} }, false), "<b>C&amp;A</b> tippt auf <b>Anna</b>");
  assert.equal(line({ on: 1, w: {} }, { on: null, w: {} }, false), "<b>C&amp;A</b> nimmt den Tipp zurück");
  assert.equal(line({ w: {} }, { w: { 2: 50 } }, true), '<b>C&amp;A</b> setzt <span class="n">50</span> auf <b>Ben</b>');
  assert.match(line({ w: {} }, { w: { 1: 50, 2: 50 } }, true), /100<\/span> auf 2 Symbole/);
  assert.match(line({ w: { 1: 5 } }, { w: {} }, true), /nimmt die Einsätze zurück/);
  assert.equal(line({ on: 1, w: {} }, { on: 1, w: {} }, false), "");
});
