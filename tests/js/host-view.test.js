import assert from "node:assert/strict";
import { test } from "node:test";
import { boardHtml, breakBetsHtml, emptyBoardText, groupBets, patternsHtml, standingsHtml, statusHtml, statusText, tableSumText, tipBonusHtml }
  from "../../auslosung/web/static/js/pages/host-view.js";

test("statusText folgt der Phase, sonst dem Topf", () => {
  const base = { mode: "wheel", pool: 5, rounds: 1, tip: 50 };
  assert.equal(statusText({ ...base, phase: "calls" }), "Letzte Tipps …");
  assert.equal(statusText({ ...base, phase: "calls", mode: "slots" }), "Einsätze für diese Runde …");
  assert.equal(statusText({ ...base, phase: "lock" }), "Keine Wetten mehr");
  assert.equal(statusText({ ...base, phase: "spin", mode: "plinko" }), "Es wird gezogen …");
  assert.equal(statusText({ ...base, phase: null, pool: 0 }), "Der Topf ist noch leer");
  assert.equal(statusText({ ...base, phase: null, pool: 1 }), "Noch ein Name fehlt");
  assert.equal(statusText({ ...base, phase: "done" }), "5 Namen im Topf · richtiger Tipp +50");
  assert.equal(statusText({ ...base, phase: null, mode: "slots", rounds: 3 }), "5 Namen · 3 Runden");
  assert.equal(statusText({ ...base, phase: null, mode: "slots" }), "5 Namen · ein Spin");
});

test("statusHtml zeigt die Art nur außerhalb von Slots", () => {
  assert.match(statusHtml("wheel", "x"), /Glücksrad/);
  assert.doesNotMatch(statusHtml("slots", "x"), /class="tag"/);
});

test("breakBetsHtml", () => {
  assert.equal(breakBetsHtml([]), "Noch keine Einsätze");
  assert.equal(breakBetsHtml([{ phone: true, wagers: {} }]), "Noch keine Einsätze · 1 Handy dabei");
  assert.equal(breakBetsHtml([{ phone: true, wagers: { 1: 100 } }, { phone: true, wagers: {} }]),
    "<b>1</b> von 2 gesetzt · <b>100</b> Chips im Spiel");
});

test("Kästen rechts oben", () => {
  assert.match(tipBonusHtml(50, 0), /Kostet nichts/);
  assert.match(tipBonusHtml(50, 1), /1 Tipp abgegeben/);
  assert.match(patternsHtml({ rows: [["row3", "Dreier", 2, 1]] }), /<dt>Dreier<\/dt><dd>2<\/dd>/);
  const h = standingsHtml({ round: 2, rounds: 3, standings: [["1", 9]], nameOf: () => "<Ann>", skinOf: () => ["cherry", 2] });
  assert.match(h, /Runde 2 von 3/);
  assert.match(h, /&lt;Ann&gt;/);
  assert.match(standingsHtml({ rounds: 1, standings: [], nameOf: String, skinOf: () => null }), /Noch keine Punkte/);
});

test("groupBets fasst zusammen und sortiert", () => {
  const rows = groupBets([
    { by: 1, on: 7, stake: 10 }, { by: 2, on: 8, stake: 50 }, { by: 3, on: 7, stake: 10, hit: true },
  ], (id) => `n${id}`);
  assert.deepEqual(rows.map((r) => [r.on, r.total, r.n, r.hit]), [[8, 50, 1, false], [7, 20, 2, true]]);
  assert.deepEqual(rows[1].who, ["n1", "n3"]);
});

test("Tafelzeile und leere Tafel", () => {
  assert.equal(tableSumText(true, 0, 3), "");
  assert.equal(tableSumText(true, 1500, 3), "1.500");
  assert.equal(tableSumText(false, 0, 1), "1 Tipp");
  assert.equal(tableSumText(false, 0, 0), "");
  assert.match(emptyBoardText({ anyPhone: false, slots: false, start: 1000 }), /1\.000 Chips/);
  assert.match(emptyBoardText({ anyPhone: true, slots: true, start: 1 }), /Einsätze/);
  assert.match(emptyBoardText({ anyPhone: true, slots: false, start: 1 }), /Tipps/);
});

test("boardHtml", () => {
  const rows = groupBets([{ by: 1, on: 7, stake: 100 }, { by: 2, on: 8, stake: 50 }], (id) => `n${id}`);
  const args = { rows, slots: true, done: false, live: null, nameOf: (id) => `Name${id}`, skinOf: () => ["cherry", 2], empty: "leer" };
  const html = boardHtml(args);
  assert.match(html, /data-key="7"/);
  assert.match(html, /width:100%/);
  assert.match(html, /Favorit/);
  assert.match(html, /1 Einsatz ·/);
  const live = { base: new Map([[8, 10]]), x: 2, slam: true };
  assert.match(boardHtml({ ...args, live }), /×2<\/i>\+20/);
  assert.equal(boardHtml({ ...args, rows: [] }), `<li data-key="empty" class="empty">leer</li>`);
});

import { breakHtml, callsHtml, resultFootHtml, resultSpecs, roundsDone, stampHtml } from "../../auslosung/web/static/js/pages/host-view.js";

test("callsHtml und stampHtml", () => {
  assert.match(callsHtml(7), /calls-n big ink">7</);
  assert.match(stampHtml({ slots: false, round: undefined, rounds: undefined }), /class="stamp big">Keine<br>Wetten mehr<\/div>/);
  const mid = stampHtml({ slots: true, round: 1, rounds: 3 });
  assert.match(mid, /stamp big soft/);
  assert.match(mid, /Runde 1 von 3/);
  assert.match(mid, /Nach dieser Runde wieder offen/);
  assert.doesNotMatch(stampHtml({ slots: true, round: 3, rounds: 3 }), /wieder offen/);
  assert.doesNotMatch(stampHtml({ slots: true, round: 1, rounds: 1 }), /kick/);
});

const done = (n, pts) => ({ n, locked: true, result: { pts } });

test("breakHtml: erste Runde ohne Stand, danach Rückblick und Zwischenstand", () => {
  const p = { layout: { rounds: 3, names: { 1: "Ann", 2: "Bo" }, skins: {} }, rounds: [done(1, { 1: 4, 2: 2 }), { n: 2, locked: false }] };
  const first = breakHtml({ ...p, rounds: [{ n: 1 }] }, 1, 12);
  assert.match(first, /So gewinnt man/);
  assert.match(first, /Alle starten bei 0 Punkten/);
  assert.match(first, /Runde 1 von 3/);
  assert.match(first, /calls-n big ink">12</);
  const second = breakHtml(p, 2, -3);
  assert.match(second, /<h3>Runde 1<\/h3>/);
  assert.match(second, /Zwischenstand/);
  assert.match(second, /--w:1\.000/);
  assert.match(second, /calls-n big ink">0</);
  assert.deepEqual(roundsDone(p, 2).map((r) => r.n), [1]);
  assert.match(breakHtml({ ...p, layout: { ...p.layout, rounds: 1 } }, 1, 5), /Ein Spin/);
});

test("resultSpecs Tipp", () => {
  const nameOf = (id) => `N${id}`;
  const base = { mode: "wheel", layout: {} };
  assert.deepEqual(resultSpecs({ ...base, tips: {} }, nameOf, () => null), []);
  const miss = resultSpecs({ ...base, tips: { 1: 2 }, payouts: { hits: [] } }, nameOf, () => null);
  assert.equal(miss[0].kind, "lost");
  assert.match(miss[0].html, /Der Tipp lag daneben/);
  const hit = resultSpecs({ ...base, tips: { 1: 2 }, payouts: { hits: [1, 3], bonus: 50 } }, nameOf, () => null);
  assert.deepEqual([hit[0].kind, hit[0].value, hit[0].col], ["win", 50, null]);
  assert.match(hit[0].html, /Richtig getippt: N1, N3/);
});

test("resultSpecs Slots: Punktespalte und Bilanzspalte", () => {
  const p = { mode: "slots", layout: { rounds: 1 }, payouts: { totals: { 1: 9, 2: 3 }, net: { 1: 40, 2: -40, 3: 0, 4: 5, 5: -7 } } };
  const rows = resultSpecs(p, (id) => `N${id}`, () => ["cherry", 2]);
  assert.deepEqual(rows.map((r) => r.col), [0, 0, 0, 1, 1, 1, 1, 1]);
  assert.equal(rows[0].cls, "pay-head");
  assert.deepEqual(rows.slice(1, 3).map((r) => r.kind), ["pts", "pts"]);
  const bil = rows.slice(4);
  assert.deepEqual(bil.map((r) => r.value), [40, 5, 0, -40]);   // drei Beste und der Letzte
  assert.deepEqual(bil.map((r) => r.kind), ["win", "win", "lost", "lost"]);
});

test("resultFootHtml", () => {
  assert.equal(resultFootHtml({ mode: "wheel", tips: {} }), "");
  assert.equal(resultFootHtml({ mode: "wheel", tips: { 1: 1, 2: 1 } }), "2 Tipps abgegeben");
  assert.equal(resultFootHtml({ mode: "slots", winner_id: 4, payouts: { totals: { 4: 1200 } } }), "Meiste Punkte: <b>1.200</b>");
});
