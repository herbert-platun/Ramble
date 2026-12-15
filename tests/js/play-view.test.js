import assert from "node:assert/strict";
import { test } from "node:test";
import { leadersHtml, paytableHtml, verdictView, winbarHtml, winbarModel } from "../../auslosung/web/static/js/pages/play-view.js";

const player = (id, chips) => ({ id, name: `P${id}`, phone: true, chips, wagers: {} });

test("leadersHtml: erst ab zwei Spielern, eigener Platz hinter einer Lücke", () => {
  assert.equal(leadersHtml([player(1, 10)], 1), null);
  const many = Array.from({ length: 8 }, (_, i) => player(i + 1, 1000 - i * 10));
  const html = leadersHtml(many, 8);
  assert.match(html, /class="gap"/);
  assert.match(html, /<small>\(du\)<\/small>/);
  assert.equal((html.match(/<li /g) || []).length, 7);
  assert.doesNotMatch(leadersHtml(many, 2), /class="gap"/);
});

test("paytableHtml rechnet 100 Chips mit der Quote", () => {
  const html = paytableHtml({ q: 1.5, rows: [["row3", "Dreier", 2, 3]] });
  assert.match(html, /<td>Dreier<\/td><td>2<\/td><td>300<\/td>/);
  assert.match(html, /Quote 1,5/);
});

test("winbar", () => {
  const m = winbarModel({ gain: 100, base: 50, x: 3, done: false });
  assert.equal(m.total, 250);
  assert.match(winbarHtml(m, { slam: true }), /class="x slam">×3/);
  assert.match(winbarHtml(m, { bump: true }), /val bump">\+250/);
  const d = winbarModel({ gain: 0, base: 0, x: 1, done: true });
  assert.match(winbarHtml(d), /Gewonnen/);
  assert.match(winbarHtml(d), />0<\/span>$/);
});

const slotPick = (net) => ({ mode: "slots", winner_id: 2, winner: "<b>", layout: { rounds: 1, names: { 1: "Ann", 2: "Bo" } },
  payouts: { net: { 1: net }, staked: { 1: 100 }, won: { 1: 100 + net }, totals: { 1: 3, 2: 5 } } });

test("verdictView Slots", () => {
  const v = verdictView(slotPick(40), 1);
  assert.equal(v.cls, " hit");
  assert.match(v.html, /Im Plus!/);
  assert.match(v.html, /\+40/);
  assert.match(v.html, /&lt;b&gt;/);
  assert.match(v.html, /Punkte über den Spin/);
  assert.equal(v.className, "verdict panel hit");
  assert.equal(verdictView(slotPick(-10), 1).cls, " miss");
  assert.match(verdictView(slotPick(-10), 1).html, /−10/);
  assert.equal(verdictView(slotPick(0), 2).className, "verdict panel me");
});

test("verdictView Tipp", () => {
  const p = { mode: "wheel", winner_id: 9, winner: "Zed", layout: { names: { 5: "Eve" } }, tips: { 1: 5 }, payouts: { hits: [], bonus: 50 } };
  assert.equal(verdictView(p, 1).cls, " miss");
  assert.match(verdictView(p, 1).html, /Dein Tipp war Eve/);
  p.payouts.hits = [1];
  assert.match(verdictView(p, 1).html, /Richtig getippt!.*\+50/s);
  assert.equal(verdictView(p, 3).cls, "");
});
