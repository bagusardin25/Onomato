// Imports real vocal imitation recordings (audio files OR browser-exported contour JSONs)
// into src/lib/presets/sketch-fixtures.json and runs Gate D calibration on Cases 7, 11, and 15.
//
// Usage:
//   npm run import:sketches -- --pew ./pew.wav --beatbox ./beatbox.wav --whisper ./whisper.wav
//   npm run import:sketches -- --pew ./onomato-sketch-pew.json
//   npm run import:sketches -- --calibrate-only
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OfflineAudioContext } from "node-web-audio-api";
import { createServer } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
globalThis.OfflineAudioContext = OfflineAudioContext;

const LABELS = {
  pew: "“pew… pew-pew” (recorded vocal imitation)",
  beatbox: "“boots-tk-boots-tk” (recorded vocal imitation)",
  whisper: "Whispered imitation in a noisy room (recorded)",
};

function parseArgs(argv) {
  const files = {};
  let calibrateOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--calibrate-only") {
      calibrateOnly = true;
    } else if (a === "--pew" || a === "--beatbox" || a === "--whisper") {
      const id = a.slice(2);
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) {
        throw new Error(`Missing file path after ${a}`);
      }
      files[id] = resolve(process.cwd(), val);
      i++;
    } else if (a.startsWith("--pew=") || a.startsWith("--beatbox=") || a.startsWith("--whisper=")) {
      const eq = a.indexOf("=");
      const id = a.slice(2, eq);
      files[id] = resolve(process.cwd(), a.slice(eq + 1));
    }
  }
  return { files, calibrateOnly };
}

async function loadSketchFromPath(filePath, contoursMod) {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".json") {
    const raw = JSON.parse(readFileSync(filePath, "utf8"));
    const sketch = contoursMod.VocalSketchSchema.parse(raw.sketch ?? raw);
    const runtimeSketch = raw.runtimeSketch ?? contoursMod.toRuntimeSketch(sketch);
    return { sketch, runtimeSketch };
  }

  // Decode real audio file (.wav, .mp3, .ogg, .flac, .m4a, .webm) via node-web-audio-api
  const buf = readFileSync(filePath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const decoded = await ctx.decodeAudioData(ab);
  const ch0 = decoded.getChannelData(0);
  const mono = new Float32Array(decoded.length);
  if (decoded.numberOfChannels > 1) {
    const ch1 = decoded.getChannelData(1);
    for (let i = 0; i < decoded.length; i++) mono[i] = (ch0[i] + ch1[i]) * 0.5;
  } else {
    mono.set(ch0);
  }

  const trimmed = contoursMod.trimSilence(mono, decoded.sampleRate);
  if (trimmed.length < Math.round(contoursMod.MIN_SKETCH_SEC * decoded.sampleRate)) {
    throw new Error(`Audio clip ${filePath} is too quiet or shorter than 50 ms after silence trimming.`);
  }
  const sketch = contoursMod.extractSketch(trimmed, decoded.sampleRate);
  const runtimeSketch = contoursMod.toRuntimeSketch(sketch);
  return { sketch, runtimeSketch };
}

const { files, calibrateOnly } = parseArgs(process.argv.slice(2));

if (!calibrateOnly && Object.keys(files).length === 0) {
  console.log(
    "Usage:\n" +
      "  npm run import:sketches -- --pew path/to/pew.wav --beatbox path/to/beatbox.wav --whisper path/to/whisper.wav\n" +
      "  npm run import:sketches -- --pew path/to/exported-contours.json\n" +
      "  npm run import:sketches -- --calibrate-only",
  );
  process.exit(0);
}

const server = await createServer({
  root,
  resolve: { alias: { "@": resolve(root, "src") } },
  logLevel: "error",
  server: { middlewareMode: true },
});

try {
  const contoursMod = await server.ssrLoadModule("/src/lib/vocal/contours.ts");
  const { verifyPatch } = await server.ssrLoadModule("/src/lib/pipeline/verify.ts");
  const { LAB_CASES } = await server.ssrLoadModule("/src/lib/presets/catalog.ts");

  const fixturesPath = resolve(root, "src/lib/presets/sketch-fixtures.json");
  const fixtures = JSON.parse(readFileSync(fixturesPath, "utf8"));

  if (!calibrateOnly) {
    for (const [id, filePath] of Object.entries(files)) {
      const { sketch, runtimeSketch } = await loadSketchFromPath(filePath, contoursMod);
      fixtures[id] = {
        id,
        label: LABELS[id] ?? id,
        source: "recorded",
        sketch,
        runtimeSketch,
      };
      console.log(
        `Imported [${id}] from ${filePath}: dur=${sketch.durationSec.toFixed(2)}s voiced=${Math.round(sketch.voicedRatio * 100)}% medF0=${sketch.medianPitchHz ?? "—"}Hz onsets=${sketch.onsetsSec.length} (${JSON.stringify(sketch.onsetsSec)})`,
      );
    }
    writeFileSync(fixturesPath, JSON.stringify(fixtures, null, 2) + "\n");
    console.log(`Updated ${fixturesPath}\n`);
  }

  // Gate D calibration table across cases 7, 11, and 15
  console.log("── Gate D Calibration Report (Cases 7, 11, 15) ──");
  const vocalCases = [
    { caseId: "vocal-pew", sketchId: "pew" },
    { caseId: "vocal-beatbox-rain", sketchId: "beatbox" },
    { caseId: "vocal-whisper", sketchId: "whisper" },
  ];

  for (const { caseId, sketchId } of vocalCases) {
    const c = LAB_CASES.find((x) => x.id === caseId);
    const fx = fixtures[sketchId];
    if (!c || !fx) continue;

    // Adapt patch duration if real recording is longer than default preset
    const rt = fx.runtimeSketch;
    const basePatch = { ...c.patch, sketch: rt };
    if (rt.durationSec > basePatch.durationSec - 0.15) {
      const targetDur = Math.min(6, Math.max(basePatch.durationSec, rt.durationSec + 0.35));
      basePatch.durationSec = targetDur;
      basePatch.nodes = basePatch.nodes.map((n) => {
        if (
          (n.type === "oscillator" || n.type === "fm_operator" || n.type === "noise") &&
          (n.durationSec ?? 0) < rt.durationSec
        ) {
          return { ...n, durationSec: Math.min(targetDur, rt.durationSec + 0.1) };
        }
        if (n.type === "gain_envelope" && (n.holdSec ?? 0) > 0.5 && (n.holdSec ?? 0) < rt.durationSec) {
          return { ...n, holdSec: Math.min(targetDur - 0.1, rt.durationSec) };
        }
        return n;
      });
    }

    const res = await verifyPatch(basePatch, {
      prompt: c.prompt,
      declaredTarget: c.declaredTarget ?? null,
    });
    const gateC = res.report.gates.find((g) => g.gate === "C");
    const gateD = res.report.gates.find((g) => g.gate === "D");

    console.log(
      `\nCase #${c.num} (${caseId}) · source=${fx.source} · dur=${fx.sketch.durationSec.toFixed(2)}s · voiced=${Math.round(fx.sketch.voicedRatio * 100)}%`,
    );
    console.log(
      `  Gate C: ${gateC?.pass ? "PASS" : "FAIL"} · Gate D: ${gateD?.pass ? "PASS" : "FAIL"}${gateD?.note ? " [dry/pre-FX]" : ""}`,
    );
    for (const ch of gateD?.checks ?? []) {
      console.log(`    ${ch.pass ? "[OK]  " : "[FAIL]"} ${ch.label.padEnd(32)} ${ch.measured}  (expected: ${ch.expected})`);
    }
  }
} finally {
  await server.close();
}
