// Handy: reine Darstellungslogik (Zustand rein, HTML raus), ohne DOM und Uhr, testbar mit node --test.
import { chipRanking, esc, fmt, ranked, signed, skinHtml } from "../core.js";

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
