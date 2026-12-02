#!/usr/bin/env node
/**
 * Generates the built-in creative asset pack: procedurally synthesized WAV
 * files (mono 44.1kHz PCM16) + a manifest consumed by packages/assets.
 * Everything here is synthesized in-repo — the pack is safe to redistribute.
 *
 *   node packages/assets/scripts/gen-pack.mjs
 *
 * Outputs:
 *   apps/web/public/pack/*.wav          (served at /pack/<file>)
 *   packages/assets/src/pack.manifest.json
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const OUT_AUDIO = join(ROOT, "apps/web/public/pack");
const OUT_MANIFEST = join(ROOT, "packages/assets/src/pack.manifest.json");
const SR = 44100;
const TIMESCALE = 90000;

// ---------------------------------------------------------------- wav writer
function wavPCM16(samples) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22); buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  return buf;
}

// ---------------------------------------------------------------- synthesis
const TAU = Math.PI * 2;
const noise = () => Math.random() * 2 - 1;
const n = (sec) => Math.round(sec * SR);
/** one-pole lowpass, returns filtered copy. */
function lp(x, fc) {
  const a = 1 - Math.exp((-TAU * fc) / SR);
  const y = new Float64Array(x.length);
  let s = 0;
  for (let i = 0; i < x.length; i++) { s += a * (x[i] - s); y[i] = s; }
  return y;
}
/** one-pole highpass = x - lp(x). */
function hp(x, fc) { const l = lp(x, fc); return x.map((v, i) => v - l[i]); }
function gain(x, g) { return x.map((v) => v * g); }
function env(x, fn) { return x.map((v, i) => v * fn(i / x.length)); }
function mix(...xs) {
  const y = new Float64Array(Math.max(...xs.map((x) => x.length)));
  for (const x of xs) for (let i = 0; i < x.length; i++) y[i] += x[i];
  return y;
}
function sineSweep(sec, f0, f1, { log = true } = {}) {
  const x = new Float64Array(n(sec));
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const p = i / x.length;
    const f = log ? f0 * Math.pow(f1 / f0, p) : f0 + (f1 - f0) * p;
    ph += (TAU * f) / SR;
    x[i] = Math.sin(ph);
  }
  return x;
}
function sineNote(sec, f, phase = 0) {
  const x = new Float64Array(n(sec));
  for (let i = 0; i < x.length; i++) x[i] = Math.sin(phase + (TAU * f * i) / SR);
  return x;
}
/** fade edges so looped pads don't click. */
function loopEase(x, edgeSec = 0.4) {
  const e = Math.min(n(edgeSec), Math.floor(x.length / 2));
  for (let i = 0; i < e; i++) {
    const w = 0.5 - 0.5 * Math.cos((Math.PI * i) / e);
    x[i] *= w;
    x[x.length - 1 - i] *= w;
  }
  return x;
}
function normalize(x, peak = 0.9) {
  let m = 0;
  for (const v of x) m = Math.max(m, Math.abs(v));
  return m > 0 ? gain(x, peak / m) : x;
}
function peaksOf(x, buckets = 48) {
  const out = [];
  const step = x.length / buckets;
  for (let b = 0; b < buckets; b++) {
    let m = 0;
    for (let i = Math.floor(b * step); i < Math.floor((b + 1) * step); i++) m = Math.max(m, Math.abs(x[i] ?? 0));
    out.push(+m.toFixed(3));
  }
  return out;
}

// ---------------------------------------------------------------- sounds
function whoosh() {
  const d = 0.7, x = new Float64Array(n(d));
  let s = 0;
  for (let i = 0; i < x.length; i++) {
    const p = i / x.length;
    const fc = p < 0.4 ? 300 + 5000 * (p / 0.4) : 5300 - 4600 * ((p - 0.4) / 0.6);
    const a = 1 - Math.exp((-TAU * fc) / SR);
    s += a * (noise() - s);
    x[i] = s * Math.sin(Math.PI * p) ** 1.6;
  }
  return normalize(x);
}
function impact() {
  const body = env(sineSweep(0.9, 90, 38, { log: false }), (p) => Math.exp(-5 * p));
  const crack = env(new Float64Array(n(0.9)).map(() => noise()), (p) => (p < 0.02 ? 1 : Math.exp(-60 * p)));
  return normalize(mix(body, gain(hp(crack, 1200), 0.6)));
}
function riser() {
  const tone = env(sineSweep(1.6, 160, 1400), (p) => p ** 1.5);
  const air = env(hp(new Float64Array(n(1.6)).map(() => noise()), 2500), (p) => p ** 2);
  const tail = normalize(mix(gain(tone, 0.8), gain(air, 0.35)));
  return env(tail, (p) => (p > 0.96 ? (1 - p) / 0.04 : 1)); // hard-stop release
}
function click() {
  const x = new Float64Array(n(0.12));
  for (let i = 0; i < x.length; i++) {
    const t = i / SR;
    x[i] = (i < n(0.002) ? 0.9 : Math.sin(TAU * 2200 * t) * Math.exp(-t * 140)) * (t > 0.1 ? 0 : 1);
  }
  return normalize(x, 0.8);
}
function pop() {
  const d = 0.18, x = new Float64Array(n(d));
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / SR, p = i / x.length;
    ph += (TAU * (480 - 260 * p)) / SR;
    x[i] = Math.sin(ph) * Math.exp(-22 * t);
  }
  return normalize(x, 0.8);
}
function boom() {
  const sub = env(sineSweep(2.0, 55, 32, { log: false }), (p) => Math.exp(-2.6 * p));
  const rumble = env(lp(new Float64Array(n(2.0)).map(() => noise()), 90), (p) => Math.exp(-3.5 * p));
  const attack = env(new Float64Array(n(0.05)).map(() => noise()), () => 1);
  return normalize(mix(sub, gain(rumble, 0.5), gain(attack, 0.4)));
}
function glitch() {
  const d = 0.5, x = new Float64Array(n(d));
  const freqs = [880, 1175, 660, 1568, 440];
  let pos = 0, k = 0;
  while (pos < x.length) {
    const len = n(0.02 + Math.random() * 0.05);
    const f = freqs[k++ % freqs.length];
    for (let i = 0; i < len && pos + i < x.length; i++) {
      x[pos + i] = Math.sign(Math.sin((TAU * f * i) / SR)) * 0.5 * (1 - i / len);
    }
    pos += len + (Math.random() < 0.4 ? n(0.012) : 0);
  }
  return normalize(x, 0.7);
}
function wind() {
  const d = 6, x = new Float64Array(n(d));
  let s = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / SR;
    const fc = 500 + 350 * Math.sin(TAU * 0.23 * t) + 150 * Math.sin(TAU * 0.071 * t);
    const a = 1 - Math.exp((-TAU * fc) / SR);
    s += a * (noise() - s);
    x[i] = s * (0.55 + 0.45 * Math.sin(TAU * 0.13 * t + 1));
  }
  return normalize(loopEase(x, 0.8), 0.75);
}
function shimmer() {
  const parts = [2093, 2637, 3136, 4186].map((f, k) =>
    env(sineNote(1.2, f * (1 + (k % 2 ? 0.002 : -0.002))), (p) => Math.exp(-(2.2 + k * 0.9) * p) * (k === 0 ? 0.7 : 0.4)));
  return normalize(mix(...parts), 0.7);
}
function padAmbient() {
  const d = 10;
  const chord = [110, 220, 261.63, 329.63, 493.88]; // Am(add9)
  const parts = chord.flatMap((f) => [
    env(sineNote(d, f * 1.0016), (p) => 0.5 + 0.5 * Math.sin(Math.PI * p) ** 0.5),
    env(sineNote(d, f * 0.9984), (p) => 0.5 + 0.5 * Math.sin(Math.PI * p + 0.7) ** 0.5),
  ]);
  return normalize(loopEase(mix(...parts), 1.0), 0.6);
}
function corporate() {
  const d = 8, bpm = 112, beat = 60 / bpm, x = new Float64Array(n(d));
  const scale = [523.25, 587.33, 659.25, 783.99, 880, 1046.5];
  const pattern = [0, 2, 4, 5, 4, 2, 3, 5];
  let k = 0;
  for (let t = 0; t < d - beat / 2; t += beat / 2, k++) {
    const f = scale[pattern[k % pattern.length]] * (k % 8 >= 4 ? 0.5 : 1);
    const start = Math.round(t * SR), len = n(0.32);
    for (let i = 0; i < len && start + i < x.length; i++) {
      const tt = i / SR;
      x[start + i] += (Math.sin(TAU * f * tt) + 0.25 * Math.sin(TAU * 2 * f * tt)) * Math.exp(-9 * tt) * 0.4;
    }
    if (k % 2 === 0) { // soft bass on beats
      const bf = scale[0] / 4, bl = n(0.5);
      for (let i = 0; i < bl && start + i < x.length; i++) x[start + i] += Math.sin((TAU * bf * i) / SR) * Math.exp(-6 * (i / SR)) * 0.35;
    }
  }
  return normalize(loopEase(x, 0.3), 0.65);
}
function drone() {
  const d = 10;
  const parts = [55, 82.41, 110].map((f, k) =>
    env(sineNote(d, f), (p) => 0.6 + 0.4 * Math.sin(TAU * 0.1 * p * d / d + k * 2)));
  const texture = gain(lp(new Float64Array(n(d)).map(() => noise()), 220), 0.25);
  return normalize(loopEase(mix(...parts.map((p) => gain(p, 0.5)), texture), 1.0), 0.65);
}

// ---------------------------------------------------------------- manifest
const LICENSE = {
  name: "AIEdit Generated Pack",
  attributionRequired: false,
  commercialUseAllowed: true,
  redistributionAllowed: true,
  sourceUrl: "packages/assets/scripts/gen-pack.mjs",
};

const ENTRIES = [
  { id: "pk_whoosh", name: "Whoosh 01", category: "sfx", type: "whoosh", fn: whoosh,
    tags: ["whoosh", "swoosh", "transition", "movement", "fast"], description: "Filtered noise sweep for cuts and reveals." },
  { id: "pk_impact", name: "Impact Hit 01", category: "sfx", type: "impact",
    fn: impact, tags: ["impact", "hit", "punch", "slam", "reveal"], description: "Low thump with a noise transient — lands titles and reveals." },
  { id: "pk_riser", name: "Riser 01", category: "sfx", type: "riser",
    fn: riser, tags: ["riser", "build", "tension", "sweep", "up"], description: "Rising tone + air into a hard stop." },
  { id: "pk_click", name: "UI Click 01", category: "sfx", type: "click",
    fn: click, tags: ["click", "ui", "tap", "tick"], description: "Short UI tick for pops and typewriter beats." },
  { id: "pk_pop", name: "Pop 01", category: "sfx", type: "pop",
    fn: pop, tags: ["pop", "ui", "bubble", "appear"], description: "Rounded pop for element entrances." },
  { id: "pk_boom", name: "Cinematic Boom 01", category: "sfx", type: "boom",
    fn: boom, tags: ["boom", "cinematic", "trailer", "impact", "sub", "powerful"], description: "Sub-heavy trailer boom." },
  { id: "pk_glitch", name: "Digital Glitch 01", category: "sfx", type: "glitch",
    fn: glitch, tags: ["glitch", "digital", "futuristic", "stutter", "tech"], description: "Square-burst glitch for tech edits." },
  { id: "pk_wind", name: "Wind Ambience 01", category: "sfx", type: "ambience",
    fn: wind, tags: ["ambience", "wind", "nature", "atmosphere", "environmental"], description: "Slow filtered-noise wind bed." },
  { id: "pk_shimmer", name: "Shimmer 01", category: "sfx", type: "shimmer",
    fn: shimmer, tags: ["shimmer", "sparkle", "magic", "reveal", "bright"], description: "High-cluster sparkle for reveals." },
  { id: "pk_pad_ambient", name: "Ambient Pad Loop", category: "music", type: "pad",
    fn: padAmbient, tags: ["ambient", "pad", "calm", "background", "bed", "loop"], description: "Detuned Am(add9) pad, loops clean.",
    metadata: { mood: "calm", genre: "ambient", tempo: 0 } },
  { id: "pk_corporate", name: "Corporate Pluck Loop", category: "music", type: "loop",
    fn: corporate, tags: ["corporate", "upbeat", "commercial", "bed", "loop", "light"], description: "112bpm pluck pattern over soft bass, loops clean.",
    metadata: { mood: "upbeat", genre: "corporate", tempo: 112 } },
  { id: "pk_drone", name: "Cinematic Drone", category: "music", type: "drone",
    fn: drone, tags: ["cinematic", "drone", "tension", "dramatic", "dark", "loop"], description: "Low drone with slow swell — tension bed.",
    metadata: { mood: "dramatic", genre: "cinematic", tempo: 0 } },
];

mkdirSync(OUT_AUDIO, { recursive: true });
mkdirSync(dirname(OUT_MANIFEST), { recursive: true });

const assets = [];
for (const e of ENTRIES) {
  const samples = e.fn();
  const file = `${e.id}.wav`;
  writeFileSync(join(OUT_AUDIO, file), wavPCM16(samples));
  assets.push({
    id: e.id, name: e.name, category: e.category, type: e.type,
    tags: e.tags, description: e.description, file,
    durationTicks: Math.round((samples.length / SR) * TIMESCALE),
    peaks: peaksOf(samples),
    ...(e.metadata ? { metadata: e.metadata } : {}),
  });
  console.log(`${file}  ${(samples.length / SR).toFixed(2)}s`);
}

writeFileSync(OUT_MANIFEST, JSON.stringify({ version: 1, license: LICENSE, assets }, null, 2) + "\n");
console.log(`manifest → ${OUT_MANIFEST} (${assets.length} assets)`);
