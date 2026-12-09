// Generates synthetic stand-in vocal sketches (pew, beatbox, whisper) through
// the real extractSketch() + toRuntimeSketch() pipeline into src/lib/presets/sketch-fixtures.json.
// Real vocal recordings replace these in Stage 3.
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SR = 44100;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Harmonic voiced chirp syllable mimicking vocal "pew". */
function addVoicedChirp(buf, startSec, durSec, f0Start, f0End, amp) {
  const s0 = Math.floor(startSec * SR);
  const len = Math.floor(durSec * SR);
  let phase = 0;
  for (let i = 0; i < len && s0 + i < buf.length; i++) {
    const u = i / len;
    const f = f0Start * Math.pow(f0End / f0Start, u);
    phase += (2 * Math.PI * f) / SR;
    const atk = Math.min(1, i / (0.012 * SR));
    const rel = u > 0.72 ? Math.max(0, 1 - (u - 0.72) / 0.28) : 1;
    const decay = Math.pow(1 - u * 0.65, 1.1);
    const env = atk * rel * decay * amp;
    // Vocal-like harmonic spectrum (fundamental + harmonics)
    const sample =
      Math.sin(phase) * 0.62 +
      Math.sin(2 * phase) * 0.24 +
      Math.sin(3 * phase) * 0.1 +
      Math.sin(4 * phase) * 0.04;
    buf[s0 + i] += sample * env;
  }
}

/** Short percussive "boots" thump. */
function addVocalKick(buf, startSec, fStart, fEnd, amp, rand) {
  const s0 = Math.floor(startSec * SR);
  const len = Math.floor(0.075 * SR);
  let phase = 0;
  for (let i = 0; i < len && s0 + i < buf.length; i++) {
    const u = i / len;
    const f = fStart * Math.pow(fEnd / fStart, Math.min(1, u * 1.4));
    phase += (2 * Math.PI * f) / SR;
    const atk = Math.min(1, i / (0.003 * SR));
    const env = atk * Math.exp(-u * 5.2) * amp;
    const puff = i < 0.014 * SR ? (rand() * 2 - 1) * 0.25 * (1 - i / (0.014 * SR)) : 0;
    buf[s0 + i] += Math.sin(phase) * env + puff * amp;
  }
}

/** Sharp unvoiced "tk" burst (high-passed noise). */
function addVocalHat(buf, startSec, durSec, amp, rand) {
  const s0 = Math.floor(startSec * SR);
  const len = Math.floor(durSec * SR);
  let prev = 0;
  for (let i = 0; i < len && s0 + i < buf.length; i++) {
    const u = i / len;
    const n = rand() * 2 - 1;
    const hp = n - 0.85 * prev;
    prev = n;
    const atk = Math.min(1, i / (0.002 * SR));
    const env = atk * Math.exp(-u * 6.5) * amp;
    buf[s0 + i] += hp * env;
  }
}

function makePewSignal() {
  const buf = new Float32Array(Math.round(1.5 * SR));
  addVoicedChirp(buf, 0.06, 0.32, 480, 210, 0.85);
  addVoicedChirp(buf, 0.68, 0.26, 540, 240, 0.8);
  addVoicedChirp(buf, 1.06, 0.32, 500, 190, 0.85);
  return buf;
}

function makeBeatboxSignal() {
  const buf = new Float32Array(Math.round(1.36 * SR));
  const rand = mulberry32(404);
  addVocalKick(buf, 0.05, 130, 52, 0.85, rand);
  addVocalHat(buf, 0.37, 0.055, 0.72, rand);
  addVocalKick(buf, 0.69, 135, 54, 0.85, rand);
  addVocalHat(buf, 1.01, 0.055, 0.72, rand);
  return buf;
}

function makeWhisperSignal() {
  const buf = new Float32Array(Math.round(1.5 * SR));
  const rand = mulberry32(909);
  // Continuous noisy room bed (pink-ish + broadband hiss)
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const w = rand() * 2 - 1;
    b0 = 0.997 * b0 + w * 0.029;
    b1 = 0.985 * b1 + w * 0.032;
    b2 = 0.95 * b2 + w * 0.048;
    buf[i] = (b0 + b1 + b2 + w * 0.14) * 0.32;
  }
  // Faint unvoiced whispered "psh... psh-psh" swells barely above the room floor
  const swells = [
    [0.08, 0.3],
    [0.68, 0.26],
    [1.06, 0.3],
  ];
  let prev = 0;
  for (const [start, dur] of swells) {
    const s0 = Math.floor(start * SR);
    const len = Math.floor(dur * SR);
    for (let i = 0; i < len && s0 + i < buf.length; i++) {
      const u = i / len;
      const w = rand() * 2 - 1;
      const hp = w - 0.7 * prev;
      prev = w;
      const env = Math.sin(Math.PI * u) * 0.14;
      buf[s0 + i] += hp * env;
    }
  }
  // Background room bumps/taps that trigger spurious onset detections
  for (const t of [0.24, 0.56, 0.88, 1.24]) {
    addVocalHat(buf, t, 0.025, 0.42, rand);
  }
  return buf;
}

const server = await createServer({
  root,
  resolve: { alias: { "@": resolve(root, "src") } },
  logLevel: "error",
  server: { middlewareMode: true },
});

try {
  const { extractSketch, toRuntimeSketch } = await server.ssrLoadModule("/src/lib/vocal/contours.ts");
  const defs = [
    {
      id: "pew",
      label: "“pew… pew-pew” (3 falling vocal syllables)",
      source: "synthetic-stand-in",
      pcm: makePewSignal(),
    },
    {
      id: "beatbox",
      label: "“boots-tk-boots-tk” (4 rhythmic hits)",
      source: "synthetic-stand-in",
      pcm: makeBeatboxSignal(),
    },
    {
      id: "whisper",
      label: "Whispered imitation in a noisy room",
      source: "synthetic-stand-in",
      pcm: makeWhisperSignal(),
    },
  ];

  const fixtures = {};
  for (const d of defs) {
    const sketch = extractSketch(d.pcm, SR);
    const runtimeSketch = toRuntimeSketch(sketch);
    fixtures[d.id] = {
      id: d.id,
      label: d.label,
      source: d.source,
      sketch,
      runtimeSketch,
    };
    console.log(
      `[${d.id}] dur=${sketch.durationSec.toFixed(2)}s voiced=${sketch.voicedRatio} medF0=${sketch.medianPitchHz}Hz onsets=${JSON.stringify(sketch.onsetsSec)}`,
    );
  }

  const outPath = resolve(root, "src/lib/presets/sketch-fixtures.json");
  writeFileSync(outPath, JSON.stringify(fixtures, null, 2) + "\n");
  console.log(`Wrote ${outPath}`);
} finally {
  await server.close();
}
