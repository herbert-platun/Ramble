// Zeichnet auf, was audio.js, slot-sfx.js und slot-real.js an die Web-Audio-API schicken.
// Attrappe statt Browser: feste Uhr, fester Zufall, jeder Knoten, jeder Parameter, jeder Aufruf mit Audiozeit.
// So fällt jede Änderung am Klang auf, auch wenn nichts im DOM steht.
import { pathToFileURL } from "node:url";
import path from "node:path";

const JS = path.resolve(import.meta.dirname, "../../auslosung/web/static/js");

const PARAMS = new Set(["gain", "frequency", "Q", "detune", "pan", "playbackRate", "threshold", "knee", "ratio", "attack", "release"]);
const num = (v) => (Number.isInteger(v) ? String(v) : Number(v.toPrecision(6)).toString());

export async function trace() {
  const out = [];
  let clock = 0;                                     // Millisekunden
  let ids = 0;
  const timers = new Map();
  let tid = 0;

  // -- feste Welt ---------------------------------------------------------------
  let seed = 20240607;
  Math.random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  globalThis.performance = { now: () => 1000 + clock };
  const realNow = Date.now; Date.now = () => 1_700_000_000_000 + clock;
  const timer = (repeat) => (fn, ms = 0) => { const id = ++tid; timers.set(id, { fn, at: clock + Math.max(0, ms), every: repeat ? Math.max(1, ms) : 0 }); return id; };
  globalThis.setTimeout = timer(false); globalThis.setInterval = timer(true);
  globalThis.clearTimeout = globalThis.clearInterval = (id) => { timers.delete(id); };
  globalThis.requestAnimationFrame = () => 0;
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.document = { querySelectorAll: () => [] };

  const fmt = (v) => {
    if (typeof v === "number") return num(v);
    if (typeof v === "string") return JSON.stringify(v);
    if (v === null || v === undefined || typeof v === "boolean") return String(v);
    if (v.__id) return v.__id;
    if (ArrayBuffer.isView(v)) return `${v.constructor.name}[${v.length}]#${hash(v)}`;
    if (typeof v === "function") return "fn";
    return JSON.stringify(v);
  };
  const hash = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * ((i % 7) + 1); return num(s); };
  const log = (line) => out.push(`${num(clock / 1000)} ${line}`);

  function param(owner, name, init = 0) {
    let value = init;
    return new Proxy({}, {
      get(_, p) {
        if (p === "value") return value;
        return (...args) => { log(`${owner}.${name}.${String(p)}(${args.map(fmt).join(",")})`); return undefined; };
      },
      set(_, p, v) { if (p === "value") { value = v; log(`${owner}.${name}.value=${fmt(v)}`); } return true; },
    });
  }

  function node(kind, extra = {}) {
    const id = `${kind}#${++ids}`;
    const store = { __id: id }, params = {}, chans = {};
    log(`new ${id}`);
    const self = new Proxy(store, {
      get(t, p) {
        if (p in t) return t[p];
        if (typeof p === "symbol") return undefined;
        if (PARAMS.has(p)) return (params[p] ??= param(id, p, p === "playbackRate" ? 1 : p === "frequency" ? 350 : 0));
        if (p === "getChannelData") return (c) => (chans[c] ??= new Float32Array(extra.length ?? 0));
        if (p === "connect") return (to) => { log(`${id}.connect(${fmt(to)})`); return to; };
        return (...args) => { log(`${id}.${p}(${args.map(fmt).join(",")})`); };
      },
      set(t, p, v) { t[p] = v; log(`${id}.${p}=${p === "buffer" && v?.getChannelData ? `${v.__id}:${hash(v.getChannelData(0))}:${v.numberOfChannels > 1 ? hash(v.getChannelData(1)) : ""}` : fmt(v)}`); return true; },
    });
    return self;
  }

  class FakeContext {
    constructor() { this.state = "running"; this.sampleRate = 44100; this.destination = node("destination"); this.baseLatency = 0.01; this.outputLatency = 0; }
    get currentTime() { return clock / 1000; }
    resume() { log("ctx.resume"); }
    createGain() { return node("gain"); }
    createOscillator() { return node("osc"); }
    createBiquadFilter() { return node("biquad"); }
    createBufferSource() { return node("src"); }
    createDynamicsCompressor() { return node("comp"); }
    createConvolver() { return node("conv"); }
    createStereoPanner() { return node("pan"); }
    createPeriodicWave(re, im) { const w = node("wave"); log(`  wave ${hash(re)} ${hash(im)}`); return w; }
    createBuffer(ch, len, rate) { const b = node("buf", { length: len }); b.numberOfChannels = ch; b.length = len; b.sampleRate = rate; log(`  buffer ${ch}x${len}@${rate}`); return b; }
  }
  globalThis.window = { AudioContext: FakeContext };

  // -- Treiber ------------------------------------------------------------------
  /** Zeit um ms vorrücken und dabei alle fälligen Zeitgeber der Reihe nach auslösen. */
  const advance = (ms) => {
    const end = clock + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at || (t.at === next.t.at && id < next.id))) next = { id, t };
      if (!next) break;
      clock = Math.max(clock, next.t.at);
      if (next.t.every) next.t.at = clock + next.t.every; else timers.delete(next.id);
      next.t.fn();
    }
    clock = end;
  };
  const step = (name, fn, ms = 300) => { log(`== ${name}`); fn(); advance(ms); };

  const core = await import(pathToFileURL(path.join(JS, "core.js")));
  core.syncClock(Date.now());
  const { sound: S } = await import(pathToFileURL(path.join(JS, "audio.js")));
  const { slotSfx } = await import(pathToFileURL(path.join(JS, "slot-sfx.js")));

  step("unlock", () => S.unlock(), 500);

  // Jede öffentliche Methode von Chip mit typischen Argumenten
  const CALLS = {
    setEnabled: [[true]], setMusic: [[true]], hover: [[], []], press: [[0], [-5]], chip: [[1], [3, { pan: -0.6 }]],
    tick: [[1], [0.5]], clack: [[1]], roll: [[0.2], [0.9]], rollStop: [[]], ping: [[0], [7]], land: [[]],
    clock: [[5], [3], [2], [1], [0]], tension: [[0.5], [1]], tensionStop: [[]], slam: [[], [60, false]], reveal: [[]],
    coins: [[], [4, 0.2, 0.5]], score: [[0], [3], [20]], kaching: [[false], [true, 0.1]], lose: [[]], powerOn: [[]],
  };
  const SKIP = new Set(["constructor", "unlock", "at", "gain", "pulse", "tri4", "lfsr", "room", "note", "noise", "kick", "snare", "tone", "bell",
    "keys", "pad", "hiss", "thump", "hat", "setScene", "pump", "applyGains", "fadeScene", "lounge", "_connect", "_volume", "_hit", "groove"]);
  const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(S)).filter((m) => !SKIP.has(m) && typeof S[m] === "function");
  const missing = methods.filter((m) => !(m in CALLS));
  if (missing.length) throw new Error("Nicht abgedeckt: " + missing.join(", "));
  for (const [m, list] of Object.entries(CALLS)) for (const args of list) step(`sound.${m}(${args.map(fmt).join(",")})`, () => { S[m](...args); advance(60); }, 120);

  // Bausteine direkt
  step("note", () => {
    S.note(S.now, { m: 72, wave: "12", vol: 0.05, frames: 4, arp: [0, 4, 7], sweep: 2, vib: 0.3 });
    S.noise(S.now, { short: true, rates: [1, 2, 3], frames: 3 });
    S.kick(S.now, 0.4, S.sfx); S.snare(S.now, 0.15, S.sfx);
    S.tone(S.now, { f: 220, type: "triangle", lp: 900, glide: 2, detune: 5, pan: 0.3 });
    S.bell(S.now, 76, { bright: 0.5 }); S.keys(S.now, [60, 64, 67]); S.pad(S.now, [48, 55, 60]);
    S.hiss(S.now, { sweepTo: 400 }); S.thump(S.now); S.hat(S.now, 0.05, S.sfx);
  }, 800);
  step("groove", () => { log(`groove ${JSON.stringify(S.groove())}`); }, 0);

  // Musik: jede Szene mehrere Takte, dazwischen Wechsel und Ausblenden
  for (const name of ["lobby", "calls", "spin"]) {
    step(`scene ${name}`, () => { S.setScene(name); S.lounge(name === "lobby"); }, 4500);
    log(`groove ${JSON.stringify(S.groove())}`);
  }
  step("scene calls endAt", () => S.setScene("calls", { endAt: S.now + 3 }), 3600);
  step("lounge on/fade", () => { S.setScene(null); S.lounge(true); }, 1000);
  step("fadeScene", () => S.fadeScene(1), 1500);
  step("disable", () => { S.setEnabled(false); S.roll(0.5); S.hover(); }, 200);
  step("enable", () => S.setEnabled(true), 200);

  // Slots
  const SLOT = {
    betting: [[], [S.now + 5]], lock: [[]], lever: [[], [300]], spinStart: [[], [300]], reelStop: [[0], [2], [4]], tease: [[]], spinEnd: [[]],
    warn: [[]], luckSurge: [[]], morph: [[0], [2]], pattern: [[0, 1], [3, 4]], multiplier: [[0, 2], [1, 5]], blank: [[]], bust: [[]],
    payoff: [[900, 1], [1200, 2], [1500, 3], [2000, 4]], fanfare: [[1], [4]], again: [[]], lot: [[]], roundEnd: [[]], finale: [[]],
    cellTick: [[0, 0], [3, 2]], tick: [[0], [5], [20]], win: [[false], [true]], end: [[], [1]], stopAll: [[]],
  };
  const slotMethods = Object.keys(slotSfx).filter((m) => typeof slotSfx[m] === "function");
  const slotMissing = slotMethods.filter((m) => !(m in SLOT));
  if (slotMissing.length) throw new Error("Slots nicht abgedeckt: " + slotMissing.join(", "));
  for (const [m, list] of Object.entries(SLOT)) {
    if (typeof slotSfx[m] !== "function") throw new Error("Unbekannt: " + m);
    for (const args of list) step(`slotSfx.${m}(${args.map(fmt).join(",")})`, () => slotSfx[m](...args), 700);
  }
  step("slotSfx.spin whir", () => { slotSfx.lever(); slotSfx.spinStart(); }, 3000);
  step("slotSfx.end", () => slotSfx.end(0.5), 3000);
  Date.now = realNow;
  return out.join("\n") + "\n";
}
