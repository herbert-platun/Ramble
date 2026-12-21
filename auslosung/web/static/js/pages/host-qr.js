// Großer Bildschirm: QR-Code. `qrcode` kommt als globales Skript aus vendor/qrcode.js.
import { esc } from "../core.js";

const QUIET = 1;      // Rand in Modulen

/** QR-Code als SVG mit einem einzigen Pfad. */
export function qrSvg(url) {
  const qr = qrcode(0, "M");
  qr.addData(url); qr.make();
  const n = qr.getModuleCount(), size = n + 2 * QUIET;
  let d = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + QUIET} ${y + QUIET}h1v1h-1z`;
  return `<svg viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR-Code: ${esc(url)}"><path d="${d}" fill="#120a19"/></svg>`;
}
