// Puls der Knöpfe: --pulse und --swing im Takt der hörbaren Schläge
// Knöpfe atmen im Takt der Schläge, die gerade wirklich zu hören sind: ruhig in
// der Lobby, fester im Countdown, schnell beim Drehen, Lub-Dub beim Herzschlag.
// Zwei CSS-Variablen am Knopf: --pulse (0..1, springt beim Schlag hoch und
// klingt ab) und --swing (−1..1, pendelt von Schlag zu Schlag hin und her).
// Ohne hörbare Musik (Handy stumm, Musik aus) atmen sie ganz leicht im Lobby-Tempo.
import { sound } from "./audio.js";
import { reduced } from "./fx.js";

// Nur an die Knöpfe schreiben: eine Variable auf <html> ließe den Browser jedes Bild alle Stile neu rechnen
const PULSING = ':is(.btn, .tool, .modes button, .pchip, .tabs a, .snd, .seg button, .card[aria-checked="true"]):not([disabled])';
const IDLE = 60 / 112;   // Lobby-Tempo in Sekunden je Schlag

/** Puls und Pendel für den Zeitpunkt ms (Bildzeit): der gehörte Schlag, sonst leises Atmen. */
export function beatAt(ms, g = sound.groove()) {
  if (g) return g;
  const t = ms / 1000, n = Math.floor(t / IDLE), f = (t % IDLE) / IDLE;
  return { pulse: 0.3 * Math.exp(-f * 5), swing: (n % 2 ? 1 : -1) * Math.cos(Math.PI * f) };
}

/** Schreibt Puls und Pendel jedes Bild an die Knöpfe. Einmal je Seite aufrufen. */
let started = false;
export function startBeat() {
  if (reduced || started) return;
  started = true;
  let targets = [], found = -Infinity;
  const frame = (ms) => {
    requestAnimationFrame(frame);
    const g = beatAt(ms);
    const p = Math.round(g.pulse * 100) / 100, sw = Math.round(g.swing * 50) / 50;
    if (ms - found > 200) { found = ms; targets = document.querySelectorAll(PULSING); }
    for (const { style } of targets) {
      if (style.getPropertyValue("--pulse") !== String(p)) style.setProperty("--pulse", p);
      if (style.getPropertyValue("--swing") !== String(sw)) style.setProperty("--swing", sw);
    }
  };
  requestAnimationFrame(frame);
}
