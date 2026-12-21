// Großer Bildschirm: Knöpfe, Tasten und Eingaben. Wer den Host-Schlüssel nicht hat, bekommt nur Ton, Vollbild und Ansicht.
import { sound } from "../audio.js";
import { fmt, store, toast } from "../core.js";

const SOUNDING = ".tool, .modes button:not([disabled]), .rounds button:not([disabled])";

/** $: Element nach ID. table: { state(), hostKey, entered(), enter(), draw(), dismiss(), send(action, body), renderControls() } */
export function setupControls($, table) {
  setupTools($, table);
  setupSoundsOnButtons();
  setupKeys($, table);
  if (table.hostKey) setupHost($, table);
  else $("viewerNote").hidden = false;
}

function setupTools($, { enter, dismiss }) {
  $("power").onclick = enter;
  $("resultClose").onclick = () => { sound.press(); dismiss(); };
  toggle($("soundBtn"), "sound", () => sound.enabled, (on) => sound.setEnabled(on));
  toggle($("musicBtn"), "music", () => sound.musicOn, (on) => sound.setMusic(on));
  $("fsBtn").onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
}

/** Schalter für Ton oder Musik, dessen Stellung im Browser gemerkt wird. */
function toggle(btn, key, get, set) {
  const apply = (on) => { set(on); btn.setAttribute("aria-pressed", get()); };
  btn.onclick = () => {
    sound.unlock();
    apply(!get());
    store.set(key, get() ? "1" : "0");
  };
  if (store.get(key) === "0") apply(false);
}

/** Jeder Knopf klingt und federt. */
function setupSoundsOnButtons() {
  let hovered = null;
  document.addEventListener("pointerover", (e) => {
    const b = e.target.closest(`.btn:not([disabled]), ${SOUNDING}`);
    if (b && b !== hovered) sound.hover();
    hovered = b;
  });
  document.addEventListener("pointerdown", (e) => {
    if (e.target.closest(`${SOUNDING}, .add .btn`)) sound.press(2);
  });
}

function setupKeys($, { hostKey, entered, enter, draw, dismiss }) {
  const mode = (i) => () => { if (hostKey) $("modes").children[i]?.click(); };
  const start = (e) => { e.preventDefault(); if (hostKey) draw(); };
  const keys = {
    " ": start, enter: start, escape: dismiss, 1: mode(0), 2: mode(1), 3: mode(2),
    f: () => $("fsBtn").click(), m: () => $("soundBtn").click(), n: () => $("musicBtn").click(),
  };
  addEventListener("keydown", (e) => {
    if (e.target.closest("input, select, textarea, dialog")) return;
    if (!entered()) { enter(); return; }
    keys[e.key?.toLowerCase()]?.(e);
  });
}

function setupHost($, { state, draw, dismiss, send, renderControls }) {
  $("controls").hidden = false;
  $("addForm").hidden = false;

  /** Auswahl sofort umschalten, nicht erst auf den Server warten. Lehnt er ab, zurück. */
  async function choose(button, action, body) {
    for (const b of button.parentElement.querySelectorAll("button")) b.setAttribute("aria-checked", b === button);
    if (!await send(action, body)) renderControls();
  }

  $("modes").onclick = (e) => {
    const b = e.target.closest("[data-mode]");
    if (b && !b.disabled && b.dataset.mode !== state().draw.mode) { dismiss(); choose(b, "mode", { mode: b.dataset.mode }); }
  };
  $("rounds").onclick = (e) => {
    const b = e.target.closest("[data-rounds]");
    if (b && !b.disabled && +b.dataset.rounds !== state().draw.rounds) choose(b, "rounds", { rounds: +b.dataset.rounds });
  };
  $("drawBtn").onclick = draw;
  $("resetBtn").onclick = () => { dismiss(); send("reset"); };
  $("bankBtn").onclick = () => {
    if (armed($("bankBtn"), "Bank zurücksetzen", `Sicher? Alle auf ${fmt(state().rules.start)}`)) send("bank");
  };
  $("saveBtn").onclick = async () => {
    const saved = !state().draw.saved;
    if (await send("save", { saved })) toast(saved ? "Gespeichert. Der Tisch steht jetzt auf der Startseite." : "Nicht mehr gespeichert. Der Tisch verfällt, wenn nichts mehr passiert.");
  };
  setupGroupDialog($, state, send);
  $("entrants").onclick = (e) => {
    const x = e.target.closest(".x");
    if (x) send("remove", { entrant_id: +x.dataset.id });
  };
  $("addForm").onsubmit = async (e) => {
    e.preventDefault();
    const name = $("addName").value.trim();
    if (!name) return;
    $("addName").value = "";          // gleich frei für den nächsten Namen
    if (!await send("add", { name }) && !$("addName").value) $("addName").value = name;
  };
}

function setupGroupDialog($, state, send) {
  const dialog = $("groupDlg"), name = $("groupName");
  $("groupBtn").onclick = () => {
    const { group, title } = state().draw;
    name.value = group?.name ?? title.replace(/\?$/, "").slice(0, 40);
    dialog.returnValue = "";          // sonst gälte nach Esc noch das „ok“ vom letzten Mal
    dialog.showModal();
    name.select();
  };
  $("groupCancel").onclick = () => dialog.close();      // kein Submit-Knopf: die Eingabetaste soll speichern
  dialog.onclose = async () => {
    if (dialog.returnValue !== "ok") return;
    const r = await send("group", { name: name.value });
    if (r) { toast(`Gruppe „${r.name}“ mit ${r.members} Namen gespeichert`); sound.kaching(false); }
  };
}

/** Zweimal klicken, damit es kein Versehen ist. */
function armed(btn, label, ask) {
  if (btn.dataset.armed) { delete btn.dataset.armed; btn.textContent = label; return true; }
  btn.dataset.armed = "1"; btn.textContent = ask;
  setTimeout(() => { delete btn.dataset.armed; btn.textContent = label; }, 3000);
  return false;
}
