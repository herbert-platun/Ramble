import assert from "node:assert/strict";
import { test } from "node:test";
import { bannerHtml, breakBannerHtml, cardsHtml, leadersHtml, paytableHtml, slipHtml, stepsHtml, verdictView, winbarHtml, winbarModel } from "../../auslosung/web/static/js/pages/play-view.js";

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

const names = { 1: "Ann", 2: "Bo" };
const slotsPick = { mode: "slots", layout: { rounds: 3, names }, rounds: [{ n: 1, locked: true, payouts: { 7: { stakes: { 1: 100 }, win: 250 } } }] };
const base = { ph: null, p: null, seg: null, left: 0, poolSize: 3, slots: false, meId: 7, myW: {}, myOn: null, paying: false, canRepeat: false, tip: 50 };

test("stepsHtml markiert erledigte und aktuelle Schritte", () => {
  assert.match(stepsHtml(1), /<li class="done">Setzen<\/li><li class="now">Walzen<\/li><li class="">Auszahlung<\/li>/);
});

test("bannerHtml je Phase", () => {
  assert.match(bannerHtml({ ...base, poolSize: 1 }), /mindestens zwei Namen/);
  assert.match(bannerHtml({ ...base }), /\+50<\/b> Chips/);
  assert.match(bannerHtml({ ...base, slots: true }), /Setz Chips auf/);
  assert.match(bannerHtml({ ...base, ph: "calls", p: { mode: "wheel" }, left: 4 }), /class="n">4</);
  const lock = bannerHtml({ ...base, ph: "lock", p: { mode: "wheel", tips: {}, layout: { names } }, myOn: 2 });
  assert.match(lock, /Keine Wetten mehr.*Tipp: Bo/s);
  assert.match(bannerHtml({ ...base, ph: "spin", p: { mode: "wheel", tips: {}, layout: { names } } }), /ohne Tipp/);
});

test("bannerHtml Slots: Pause mit Rückblick, Lauf mit Schritten", () => {
  const seg = { n: 2 };
  const calls = bannerHtml({ ...base, ph: "calls", p: slotsPick, seg, left: 9, myW: { 1: 100, 2: 50 }, slots: true });
  assert.match(calls, /Runde 2 von 3 · Einsätze offen/);
  assert.match(calls, /Runde 1: <b>\+250<\/b> Chips gewonnen/);
  assert.match(calls, /Gesetzt: <b>150<\/b> auf 2 Symbole/);
  assert.match(breakBannerHtml({ p: slotsPick, seg, left: 1, meId: 9, myW: {}, canRepeat: true }), /Runde 1 hast du ausgesetzt[\s\S]*Wie eben/);
  const run = bannerHtml({ ...base, ph: "spin", p: slotsPick, seg, myW: { 1: 100 }, paying: true, slots: true });
  assert.match(run, /100 auf Ann/);
  assert.match(run, /<li class="done">Setzen<\/li><li class="done">Walzen<\/li><li class="now">Auszahlung/);
  assert.match(bannerHtml({ ...base, ph: "lock", p: slotsPick, seg, slots: true }), /Du setzt diese Runde aus/);
});

const entr = (id, extra = {}) => ({ id, name: `E${id}`, backers: 0, backed: 0, skin: ["cherry", 2], ...extra });

test("cardsHtml Tipp", () => {
  const args = { list: [entr(1, { backers: 3 }), entr(2)], slots: false, open: true, myW: {}, myOn: 1, serverOn: 1, selId: null, meId: 2, meWagers: {} };
  const html = cardsHtml(args);
  assert.match(html, /data-key="t1"[^>]*aria-checked="true"/);
  assert.match(html, /2 andere Tipps/);
  assert.match(html, /E2 <small>\(du\)<\/small>/);
  assert.match(html, /width:100%/);
  assert.match(cardsHtml({ ...args, open: false }), /disabled/);
  assert.match(cardsHtml({ ...args, list: [] }), /Topf leer/);
});

test("cardsHtml Slots", () => {
  const html = cardsHtml({ list: [entr(1, { backed: 150 }), entr(2)], slots: true, open: true, myW: { 1: 100 }, myOn: null, serverOn: null, selId: 1, meId: 2, meWagers: { 1: 100 } });
  assert.match(html, /data-key="s1"[^>]*aria-checked="true"/);
  assert.match(html, /class="mine" >100</);
  assert.match(html, /andere 50/);
  assert.match(html, /noch frei/);
  assert.match(html, /#sym-cherry/);
});

test("slipHtml", () => {
  const a = { slots: false, open: true, total: 1000, myW: {}, myOn: null, lastSum: null, selId: null, nameOf: (id) => names[id], tip: 50, q: 1.5 };
  assert.match(slipHtml(a), /Kostet nichts/);
  assert.match(slipHtml({ ...a, open: false }), /gesperrt/);
  assert.match(slipHtml({ ...a, myOn: 2 }), /Dein Tipp: <b>Bo<\/b>.*\+50/s);
  const s = { ...a, slots: true };
  assert.match(slipHtml({ ...s, open: false }), /Einsätze sind gesperrt/);
  assert.match(slipHtml({ ...s, total: 0 }), /Keine Chips mehr/);
  assert.match(slipHtml({ ...s, lastSum: 200 }), /Wie eben · 200/);
  assert.match(slipHtml(s), /Symbol antippen, dann Chips drauf/);
  assert.match(slipHtml({ ...s, myW: { 1: 50 } }), /50 auf ein Symbol · Symbol antippen/);
  assert.match(slipHtml({ ...s, selId: 2 }), /<b>Bo<\/b> gewählt/);
  assert.match(slipHtml({ ...s, selId: 1 }), /<b>Ann<\/b> gewählt/);
  const full = slipHtml({ ...s, myW: { 1: 50, 2: 20 }, selId: 1 });
  assert.match(full, /gesamt 70/);
  assert.match(full, /bx q">Pkt.*bx m">1,5/s);
});
