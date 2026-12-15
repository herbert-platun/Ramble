// Reine Logik der Frontend-Grundlagen, ohne Browser: node --test tests/js
import assert from "node:assert/strict";
import { test } from "node:test";
import { changed, chipRanking, colorFor, esc, fmt, ranked, signed, skinClass, sum } from "../../auslosung/web/static/js/core.js";

test("esc maskiert HTML", () => {
  assert.equal(esc(`<a href="x">&'`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
});

test("fmt und signed", () => {
  assert.equal(fmt(1234.4), "1.234");
  assert.equal(signed(5, fmt), "+5");
  assert.equal(signed(-1500, fmt), "−1.500");
  assert.equal(signed(0, fmt), "±0");
});

test("sum und ranked", () => {
  assert.equal(sum({ a: 2, b: 3 }), 5);
  assert.equal(sum(null), 0);
  assert.deepEqual(ranked({ a: 1, b: 5, c: 0 }), [["b", 5], ["a", 1]]);
});

test("chipRanking zählt Einsätze mit und ignoriert Namen ohne Handy", () => {
  const r = chipRanking([
    { id: 1, phone: true, chips: 100, wagers: { 2: 50 } },
    { id: 2, phone: true, chips: 200, wagers: {} },
    { id: 3, phone: false, chips: 999, wagers: {} },
  ]);
  assert.deepEqual(r.map((e) => [e.id, e.total]), [[2, 200], [1, 150]]);
});

test("colorFor vergibt stabile Farben, der letzte Name sticht nicht den ersten", () => {
  const f = colorFor([5, 6, 7, 8, 9, 10, 11]);
  assert.notEqual(f(5).fill, f(11).fill);
  assert.equal(f(5), colorFor([5, 6, 7, 8, 9, 10, 11])(5));
});

test("skinClass färbt um, wenn der Akzent nicht der eigene ist", () => {
  assert.equal(skinClass(["cherry", 2]), "acc-2");
  assert.match(skinClass(["cherry", 4]), /^acc-4 tint tint-4$/);
  assert.equal(skinClass(null), "acc-5 tint tint-5");
});

test("changed merkt sich den Schlüssel je Element", () => {
  const el = {};
  assert.equal(changed(el, "a"), true);
  assert.equal(changed(el, "a"), false);
  assert.equal(changed(el, "b"), true);
  assert.equal(changed({}, "b"), true);
});
