// Handy: reine Darstellungslogik (Zustand rein, HTML raus), ohne DOM und Uhr, testbar mit node --test.
import { chipRanking, esc, fmt, ranked, signed, skinClass, skinHtml, sum } from "../core.js";

const dec = (n) => String(n).replace(".", ",");

/** Bestenliste: Top 5 nach Chips, dazu der eigene Platz, falls er weiter hinten liegt. */
export function leadersHtml(entrants, meId) {
  const players = chipRanking(entrants);
  if (players.length < 2) return null;
  const mine = players.findIndex((e) => e.id === meId);
  const rows = players.slice(0, 5).map((e, i) => [e, i]);
  if (mine >= 5) rows.push(null, [players[mine], mine]);
  return rows.map((x) => {
    if (!x) return `<li data-key="gap" class="gap" aria-hidden="true">…</li>`;
    const [e, i] = x, me = e.id === meId;
    return `<li data-key="${e.id}" class="${i < 3 ? `m${i + 1}` : ""}${me ? " me" : ""}"><span class="r">${i + 1}</span>`
      + `<span class="nm">${esc(e.name)}${me ? " <small>(du)</small>" : ""}</span><span class="c">${fmt(e.total)}</span></li>`;
  }).join("");
}

/** Gewinntabelle der Slots. pay: state.rules.pay. */
export function paytableHtml(pay) {
  const note = (sym, text, cls = "") => `<p class="pt-note${cls}">${sym ? skinHtml(sym, {}, {}) : ""}<span>${text}</span></p>`;
  return `<table><thead><tr><th>Muster</th><th>Punkte</th><th>100 Chips bringen</th></tr></thead><tbody>
      ${pay.rows.map(([, label, v, x]) => `<tr><td>${label}</td><td>${v}</td><td>${fmt(100 * x)}</td></tr>`).join("")}</tbody></table>
      ${note("W", "<b>Joker</b> zählt für jedes Symbol.")}
      ${note("x2", "<b>Faktor ×2, ×3, ×5</b> vervielfacht den ganzen Spin, wenn ein Muster fällt.")}
      ${note("N", "<b>Niete</b> blockiert. Drei Nieten im Bild: Pleite, der Spin zählt nicht.")}
      <p class="pt-note muted">Quote ${dec(pay.q)} gleicht die Zahl der Namen aus. Gezogen wird, wer am Ende die meisten Punkte hat.</p>`;
}

/** Gewinnleiste: bisher in dieser Runde (gain) + laufender Spin (base, vor Faktor) × Faktor x. */
export function winbarModel({ gain, base, x, done }) {
  const total = gain + Math.round(base * x);
  return { total, hit: total > 0, done, x, label: done ? "Gewonnen" : "Dein Gewinn", hint: done ? "kommt aufs Konto" : x > 1 ? "Faktor zählt für deine Treffer" : "Einsatz × Punkte × Quote" };
}

export function winbarHtml(m, { bump = false, slam = false } = {}) {
  return `<span class="lbl">${m.label}<small>${m.hint}</small></span>`
    + (m.x > 1 && !m.done ? `<span class="x${slam ? " slam" : ""}">×${m.x}</span>` : "")
    + `<span class="val${bump ? " bump" : ""}">${m.total ? `+${fmt(m.total)}` : "0"}</span>`;
}

/** Urteil nach der Ziehung. Ergebnis: { cls: "" | " hit" | " miss", html, className } */
export function verdictView(p, meId) {
  const isMe = p.winner_id === meId;
  let body = "", cls = "";
  if (p.mode === "slots") {
    const me = String(meId), net = p.payouts?.net?.[me];
    const pts = p.payouts?.totals?.[me] || 0;
    if (net !== undefined) {
      cls = net > 0 ? " hit" : " miss";
      // Bilanz der Session: was gesetzt wurde, was zurückkam, was bleibt
      const staked = p.payouts.staked?.[me], won = p.payouts.won?.[me];
      body = `<p class="head">${net > 0 ? "Im Plus!" : net < 0 ? "Diesmal nicht" : "Plus minus null"}</p>
          <p class="amt" id="vAmt">${signed(net, fmt)}</p><p class="sub">Chip-Bilanz dieser Session</p>`
        + (staked !== undefined ? `<p class="sub">Gesetzt ${fmt(staked)} · zurück ${fmt(won)}</p>` : "");
    }
    if (pts) body += `<p class="sub">Dein Symbol holte ${fmt(pts)} ${pts === 1 ? "Punkt" : "Punkte"}.</p>`;
    // Endstand: gezogen ist, wer über alle Runden die meisten Punkte hat
    const top = ranked(p.payouts?.totals).slice(0, 3);
    if (top.length) body += `<ol class="v-stand"><li class="h">Punkte über ${p.layout.rounds === 1 ? "den Spin" : `alle ${p.layout.rounds} Runden`}</li>`
      + top.map(([id, v]) => `<li class="${+id === p.winner_id ? "w" : ""}"><span>${esc(p.layout.names[id] ?? "?")}</span><b>${fmt(v)}</b></li>`).join("") + `</ol>`;
  } else {
    const on = p.tips?.[String(meId)];
    if (on) {
      const hit = (p.payouts?.hits || []).includes(meId);
      cls = hit ? " hit" : " miss";
      body = hit ? `<p class="head">Richtig getippt!</p><p class="amt" id="vAmt">+${fmt(p.payouts.bonus)}</p>`
        : `<p class="head">Daneben</p><p class="sub">Dein Tipp war ${esc(p.layout.names[String(on)] ?? "?")}.</p>`;
    }
  }
  return {
    cls,
    className: "verdict panel" + cls + (isMe ? " me" : ""),
    html: `<p class="k">${isMe ? "Dich hat’s erwischt" : "Gezogen"}</p><p class="nm">${esc(p.winner)}</p>${body}`,
  };
}

// -- Banner, Karten und Wettschein ---------------------------------------------------
const STEPS = ["Setzen", "Walzen", "Auszahlung"];
export const stepsHtml = (at) => `<ol class="brk-steps">${STEPS.map((x, i) => `<li class="${i < at ? "done" : i === at ? "now" : ""}">${x}</li>`).join("")}</ol>`;

const symbols = (n) => (n === 1 ? "ein Symbol" : `${n} Symbole`);

/** Eigene Einsätze als Satz: „300 auf Kirsche" oder „300 auf 3 Symbole"; nichts gesetzt: empty. */
function stakesText(w, p, empty) {
  const k = Object.keys(w).length;
  return k ? `${fmt(sum(w))} auf ${k === 1 ? esc(p.layout.names[Object.keys(w)[0]] ?? "?") : `${k} Symbole`}` : empty;
}

/** Slots, Einsätze offen: Runde, Zeit, was die letzte Runde dir gebracht hat, was jetzt zu tun ist.
 *  s: { p, seg, left, meId, myW, canRepeat } */
export function breakBannerHtml({ p, seg, left, meId, myW, canRepeat }) {
  const prev = p.rounds.find((r) => r.n === seg.n - 1 && r.locked);
  let last = "";
  if (prev) {
    const x = prev.payouts?.[String(meId)];
    if (!x) last = `<p class="brk-last">Runde ${prev.n} hast du ausgesetzt.</p>`;
    else {
      const staked = sum(x.stakes), net = x.win - staked;
      last = `<p class="brk-last ${net > 0 ? "up" : "down"}">Runde ${prev.n}: ${x.win
        ? `<b>+${fmt(x.win)}</b> Chips gewonnen${net < 0 ? ` (Einsatz ${fmt(staked)})` : ""}`
        : `kein Treffer, <b>−${fmt(staked)}</b>`}</p>`;
    }
  }
  const n = Object.keys(myW).length;
  const todo = n ? `<p class="brk-todo ok">Gesetzt: <b>${fmt(sum(myW))}</b> auf ${symbols(n)}. Du kannst noch ändern.</p>`
    : `<p class="brk-todo">Symbol antippen, dann Chips drauflegen${canRepeat ? " oder unten <b>Wie eben</b>" : ""}.</p>`;
  return `<div class="b brk"><div class="brk-top"><span class="kick">${p.layout.rounds > 1 ? `Runde ${seg.n} von ${p.layout.rounds}` : "Ein Spin"} · Einsätze offen</span><span class="n">${left}</span></div>
      <div class="brk-bar"><i></i></div>${last}${todo}${stepsHtml(0)}</div>`;
}

/** Streifen oben je nach Phase. s: { ph, p, seg, left, poolSize, slots, meId, myW, myOn, paying, canRepeat, tip } */
export function bannerHtml(s) {
  const { ph, p, seg, left, poolSize, slots, meId, myW, myOn, paying, canRepeat, tip } = s;
  if (ph === "calls" && p.mode === "slots") return breakBannerHtml({ p, seg, left, meId, myW, canRepeat });
  if (ph === "calls") return `<div class="b calls"><span class="big">Letzte<br>Tipps</span><span class="n">${left}</span></div>`;
  if ((ph === "lock" || ph === "spin") && p.mode === "slots") {
    const mine = stakesText(myW, p, "Du setzt diese Runde aus");
    return `<div class="b brk run"><div class="brk-top"><span class="kick">${p.layout.rounds > 1 ? `Runde ${seg?.n ?? 1} von ${p.layout.rounds}` : "Ein Spin"}</span><span class="mine">${mine}</span></div>${stepsHtml(paying ? 2 : 1)}</div>`;
  }
  if (ph === "lock" || ph === "spin") {
    const on = p.tips?.[String(meId)] ?? myOn;
    const mine = on ? `Tipp: ${esc(p.layout.names[String(on)] ?? "?")}` : "ohne Tipp";
    return `<div class="b lock"><span class="big">Keine Wetten mehr</span><span>${mine}</span></div>`;
  }
  if (poolSize < 2) return `<div class="b info">Sobald mindestens zwei Namen im Topf sind, geht es los.</div>`;
  if (slots) return `<div class="b info"><span>Setz Chips auf <b>Symbole</b>. Jedes Muster deines Symbols zahlt aus, Faktoren vervielfachen. Mehrere Symbole gleichzeitig gehen.</span></div>`;
  return `<div class="b info"><span>Tipp <b>kostenlos</b> auf einen Namen. Liegst du richtig, gibt es <b>+${fmt(tip)}</b> Chips.</span></div>`;
}

/** Karten der Namen (Tipp) oder Symbole (Slots).
 *  s: { list, slots, open, myW, myOn, serverOn (dein Tipp laut Server), selId, meId, meWagers } */
export function cardsHtml({ list, slots, open, myW, myOn, serverOn, selId, meId, meWagers }) {
  if (!list.length) return `<p class="note">Noch ist der Topf leer.</p>`;
  const max = Math.max(1, ...list.map((e) => (slots ? e.backed : e.backers) || 0));
  return list.map((e, i) => {
    const who = `${esc(e.name)}${e.id === meId ? ` <small>(du)</small>` : ""}`;
    if (slots) {
      const mine = myW[String(e.id)] || 0;
      const others = (e.backed || 0) - (meWagers?.[String(e.id)] || 0);
      return `<button class="card scard ${skinClass(e.skin)}" role="radio" data-key="s${e.id}" data-id="${e.id}" aria-checked="${e.id === selId}" ${open ? "" : "disabled"} style="--i:${i}">
          <span class="mine" ${mine ? "" : "hidden"}>${mine ? fmt(mine) : ""}</span>
          <svg class="sym"><use href="#sym-${e.skin?.[0] ?? "chip"}"/></svg>
          <span class="nm">${who}</span>
          <span class="crowd"><span>${others > 0 ? `andere ${fmt(others)}` : "noch frei"}</span></span>
          <span class="heat"><i style="width:${((e.backed || 0) / max) * 100}%"></i></span>
        </button>`;
    }
    const others = (e.backers || 0) - (e.id === serverOn ? 1 : 0);
    return `<button class="card" role="radio" data-key="t${e.id}" data-id="${e.id}" aria-checked="${e.id === myOn}" ${open ? "" : "disabled"} style="--i:${i}">
        <span class="mine" ${e.id === myOn ? "" : "hidden"}>Tipp</span>
        <span class="nm">${who}</span>
        <span class="crowd"><span>${others > 0 ? `${others} ${others === 1 ? "anderer Tipp" : "andere Tipps"}` : e.id === myOn ? "nur du" : "noch frei"}</span></span>
        <span class="heat"><i style="width:${((e.backers || 0) / max) * 100}%"></i></span>
      </button>`;
  }).join("");
}

/** Zeile im Wettschein. s: { slots, open, total, myW, myOn, lastSum (null: nicht wiederholbar), selId, nameOf, tip, q } */
export function slipHtml({ slots, open, total, myW, myOn, lastSum, selId, nameOf, tip, q }) {
  const n = Object.keys(myW).length;
  if (!slots) {
    if (!open) return `<span class="on">Tipps sind gesperrt</span>`;
    if (!myOn) return `<span class="on">Tipp einen Namen an. Kostet nichts.</span>`;
    return `<span class="on">Dein Tipp: <b>${esc((myOn && nameOf(myOn)) ?? "?")}</b></span><span class="calc"><span class="bx w">+${fmt(tip)}</span></span>`;
  }
  if (!open) return `<span class="on">${n ? `${fmt(sum(myW))} auf ${symbols(n)}` : "Einsätze sind gesperrt"}</span>`;
  if (!total) return `<span class="on">Keine Chips mehr. Neue gibt es, wenn der Host die Bank zurücksetzt.</span>`;
  if (!n && lastSum !== null) return `<span class="on">Symbol antippen oder</span><button class="again" data-repeat>Wie eben · ${fmt(lastSum)}</button>`;
  if (!selId) return `<span class="on">${n ? `${fmt(sum(myW))} auf ${symbols(n)} · ` : ""}Symbol antippen, dann Chips drauf</span>`;
  const st = myW[String(selId)] || 0, name = esc(nameOf(selId) ?? "?");
  if (!st) return `<span class="on"><b>${name}</b> gewählt · Chips antippen</span>`;
  return `<span class="on">auf <b>${name}</b>${n > 1 ? ` · gesamt ${fmt(sum(myW))}` : ""}</span>
          <span class="calc" title="Jedes Muster zahlt Einsatz × Punkte × Quote"><span class="bx s">${fmt(st)}</span><span class="op">×</span><span class="bx q">Pkt</span>${q ? `<span class="op">×</span><span class="bx m">${dec(q)}</span>` : ""}</span>`;
}
