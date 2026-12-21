// Zeichnet auf, was fx.js an Canvas, WebGL und Elemente schickt: feste Uhr, fester Zufall, Bild für Bild.
import { pathToFileURL } from "node:url";
import path from "node:path";

const JS = path.resolve(import.meta.dirname, "../../auslosung/web/static/js");
const num = (v) => (Number.isInteger(v) ? String(v) : Number(v.toPrecision(6)).toString());
const show = (v) => (typeof v === "number" ? num(v) : typeof v === "string" ? JSON.stringify(v) : ArrayBuffer.isView(v) ? `${v.constructor.name}[${Array.from(v).map(num)}]` : v?.__name ?? String(v));

export async function trace() {
  const out = [];
  let now = 0, seed = 99;
  const log = (s) => out.push(`${num(now)} ${s}`);
  Math.random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  const frames = [], timers = [];
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
  globalThis.setTimeout = (fn, ms = 0) => { timers.push({ fn, at: now + ms }); return timers.length; };
  globalThis.performance = { now: () => now };
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.innerWidth = 800; globalThis.innerHeight = 600; globalThis.devicePixelRatio = 1.5;
  globalThis.addEventListener = (name) => log(`listen ${name}`);

  /** Aufzeichnender Stellvertreter: Aufrufe und Zuweisungen landen im Protokoll. */
  const rec = (name, extra = {}) => new Proxy({ __name: name, ...extra }, {
    get(t, p) {
      if (p in t) return t[p];
      if (typeof p === "symbol") return undefined;
      return (...a) => { log(`${name}.${p}(${a.map(show).join(",")})`); return p.startsWith("create") || p.startsWith("get") ? rec(`${name}:${p}`) : undefined; };
    },
    set(t, p, v) { t[p] = v; log(`${name}.${p}=${show(v)}`); return true; },
  });
  const el = (name) => { const e = rec(name, { style: rec(`${name}.style`), classList: rec(`${name}.cl`), offsetWidth: 1 }); return e; };

  const gl = rec("gl", { VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3, ARRAY_BUFFER: 4, STATIC_DRAW: 5, FLOAT: 6, TRIANGLES: 7, getProgramParameter: () => true });
  const canvas2d = (name, ctx) => rec(name, { getContext: () => ctx, width: 0, height: 0 });
  globalThis.document = { createElement: (t) => el(`el:${t}`), body: { append: (e) => log(`body.append(${e.__name})`) } };
  globalThis.Element = class {};

  const fx = await import(pathToFileURL(path.join(JS, "fx.js")));
  const { fmt } = await import(pathToFileURL(path.join(JS, "core.js")));
  const step = (ms) => {
    now += ms;
    const run = frames.splice(0);
    run.forEach((f) => f(now));
    for (const t of timers.filter((x) => x.at <= now)) { timers.splice(timers.indexOf(t), 1); t.fn(); }
  };

  // Hintergrund (WebGL)
  log("== Background");
  const bg = new fx.Background(canvas2d("bgcanvas", null).__name ? { getContext: () => gl, remove: () => log("canvas.remove"), width: 0, height: 0 } : null, { scale: 4 });
  bg.setEnergy(0.8); bg.setGold(0.5); bg.flash(0.7);
  for (let i = 0; i < 20; i++) step(16);
  bg.setPalette(["#000000", "#ffffff", "#ff0000", "#00ff00"]);
  step(16);

  // Partikel (Canvas 2D)
  log("== Particles");
  fx.particles.attach(canvas2d("pcanvas", rec("ctx2d", { fillStyle: "", strokeStyle: "" })));
  fx.particles.burst(100, 200, { n: 6 });
  fx.particles.burst(300, 100, { n: 4, kind: "chip", speed: 12, up: 9 });
  fx.particles.burst(400, 300, { n: 4, kind: "spark", speed: 7, up: 2 });
  fx.particles.rain(5);
  for (let i = 0; i < 60; i++) step(16);
  for (let i = 0; i < 120; i++) step(16);   // alles verglüht, Leinwand wird geleert

  // Wackeln
  log("== Shake");
  const app = el("app");
  fx.shake.attach(app);
  fx.shake.add(0.8);
  for (let i = 0; i < 40; i++) step(16);

  // Zähler, Buchstaben, schwebende Zahl
  log("== countTo/letters/pop/bump");
  const num1 = { set textContent(v) { log(`text=${v}`); }, get textContent() { return ""; } };
  const done = [];
  fx.countTo(num1, 0, 1234, 300, { onStep: (v, u) => done.push(`${num(v)}@${num(u)}`) }).then(() => log("countTo done"));
  for (let i = 0; i < 25; i++) step(16);
  await Promise.resolve();
  log(`steps ${done.join(" ")}`);
  const lt = el("letters"); lt.textContent = "x";
  fx.letters(lt, "Anna");
  fx.pop("+50", { x: 10, y: 20 }, { color: "red", size: "2rem" });
  step(1400);
  fx.bump(el("bumped"));
  log(`center ${JSON.stringify(fx.center({ getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 50 }) }))}`);
  log(`fmt ${fmt(1234567.6)} ${fmt(0.4)}`);
  return out.join("\n") + "\n";
}
