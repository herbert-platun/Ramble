// Kleine Helfer für alle Klangmodule.

/** MIDI-Notennummer → Frequenz in Hz (A4 = 69 = 440 Hz). */
export const mtof = (m) => 440 * 2 ** ((m - 69) / 12);

/** Zufallszahl in [a, b). */
export const rnd = (a, b) => a + Math.random() * (b - a);

/** Reproduzierbarer Zufall: gleicher Startwert, gleiche Folge. Für Klänge, die einmal berechnet und gemerkt werden. */
export function seeded(seed) {
  let x = (seed * 7919) % 233280;
  return () => (x = (x * 9301 + 49297) % 233280) / 233280;
}
