// Closed-set blind listening test for the hand-authored presets (Studio library + Lab cases).
//
// Each preset is rendered headlessly exactly as the Studio plays it, sent to Gemini as a 16 kHz
// mono WAV WITHOUT its prompt, and the model picks the 3 best-matching labels from a shuffled list
// (every preset's label plus common distractors). This is the standard closed-set identification
// design from sound-perception studies: it measures whether a sound is recognisable at all, with
// a known chance level, instead of asking a listener to guess a short sound from nothing.
// An automated listener is a proxy, not proof: the human /listen test is the deciding measure.
//
// Usage:
//   npm run listen:presets
//   npm run listen:presets -- --set=library --model=gemini-2.5-flash   # --set=all (default, adds 2 controls), library, lab, controls
//   npm run listen:presets -- --ids=sfx-coin,sfx-jump
//   npm run listen:presets -- --critic        # also run the product's two-stage blind critic
//   npm run listen:presets -- --dry-run       # list items and labels, no API calls
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OfflineAudioContext } from "node-web-audio-api";
import { createServer } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
globalThis.OfflineAudioContext = OfflineAudioContext;

/** Common sounds that are not presets, so a guess has to beat real alternatives. */
const DISTRACTORS = [
  "door slam",
  "dog bark",
  "car horn",
  "glass breaking",
  "keyboard typing",
  "water pouring",
  "power-up in a video game",
  "alarm siren",
  "phone ringing",
  "gunshot",
  "whoosh",
  "camera shutter",
  "drum hit",
  "bird chirp",
  "thunder",
  "applause",
];

/**
 * Controls: long, unmistakable sounds whose labels are already in the list. If the listener cannot
 * name these, its answers on the presets mean nothing.
 */
const CONTROLS = [
  {
    id: "control-siren",
    prompt: "Alarm siren",
    listenLabel: "alarm siren",
    patch: {
      durationSec: 3,
      nodes: [
        { id: "s", type: "oscillator", waveform: "sawtooth", freqStart: 650, freqEnd: 650, durationSec: 2.9, level: 0.3 },
        { id: "w", type: "lfo", rateHz: 0.7, depth: 1200, waveform: "triangle", targetNodeId: "s", targetParam: "detune" },
        { id: "lp", type: "biquad_filter", filterType: "lowpass", freqStart: 3000, freqEnd: 3000, q: 0.7 },
        { id: "e", type: "gain_envelope", attackSec: 0.05, holdSec: 2.7, decaySec: 0.05, sustainLevel: 0, releaseSec: 0.05, peakGain: 1 },
      ],
      connections: [{ from: "s", to: "lp" }, { from: "lp", to: "e" }, { from: "e", to: "master" }],
    },
  },
  {
    id: "control-phone",
    prompt: "Phone ringing",
    listenLabel: "phone ringing",
    patch: {
      durationSec: 2.3,
      nodes: [
        ...[0, 1.2].flatMap((t, k) => [440, 480].map((f) => ({ id: `r${k}_${f}`, type: "oscillator", waveform: "sine", freqStart: f, freqEnd: f, startSec: t, durationSec: 0.9, level: 0.25 }))),
        { id: "trem", type: "gain_envelope", attackSec: 0.005, holdSec: 2.2, decaySec: 0.02, sustainLevel: 0, releaseSec: 0.05, peakGain: 1 },
        { id: "am", type: "lfo", rateHz: 20, depth: 0.8, waveform: "square", targetNodeId: "trem", targetParam: "gain" },
      ],
      connections: [...[0, 1].flatMap((k) => [440, 480].map((f) => ({ from: `r${k}_${f}`, to: "trem" }))), { from: "trem", to: "master" }],
    },
  },
];

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  for (const rawLine of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!process.env[key]) process.env[key] = val;
  }
}

function parseArgs(argv) {
  const opts = { set: "all", ids: null, model: null, critic: false, dryRun: false, gapMs: 1500, repeat: 1 };
  for (const a of argv) {
    if (a.startsWith("--set=")) opts.set = a.slice(6);
    else if (a.startsWith("--ids=")) opts.ids = a.slice(6).split(",").map((s) => s.trim()).filter(Boolean);
    else if (a.startsWith("--model=")) opts.model = a.slice(8).trim();
    else if (a.startsWith("--gap-ms=")) opts.gapMs = Number(a.slice(9));
    else if (a.startsWith("--repeat=")) opts.repeat = Math.max(1, Math.min(3, Number(a.slice(9)) || 1));
    else if (a === "--critic") opts.critic = true;
    else if (a === "--dry-run") opts.dryRun = true;
  }
  return opts;
}

function gitSha() {
  try {
    const sha = execSync("git rev-parse --short HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    const dirty = execSync("git status --porcelain", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return dirty ? `${sha}+uncommitted` : sha;
  } catch {
    return "unknown";
  }
}

function seeded(seedText) {
  let h = 2166136261;
  for (const ch of seedText) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(list, seedText) {
  const rand = seeded(seedText);
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Play the stimulus N times with 0.7 s of silence between (as in a listening test where each sound is heard twice). */
function presentRepeated(channels, sr, times) {
  const gap = Math.round(0.7 * sr);
  return channels.map((ch) => {
    const out = new Float32Array(ch.length * times + gap * (times - 1));
    for (let k = 0; k < times; k++) out.set(ch, k * (ch.length + gap));
    return out;
  });
}

/** Gemini answers 503 "high demand" in bursts: wait and try again a couple of times. */
async function withBusyRetry(fn, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries - 1 || !/high demand|overloaded|503|unavailable/i.test(String(err?.message ?? err))) throw err;
      await new Promise((r) => setTimeout(r, 8000 * (i + 1)));
    }
  }
}

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : "–");

loadEnvFile(resolve(root, ".env.local"));
loadEnvFile(resolve(root, ".env"));
const opts = parseArgs(process.argv.slice(2));
if (opts.model) {
  process.env.GEMINI_MODEL = opts.model;
  process.env.GEMINI_FALLBACK_MODELS = "";
}

const server = await createServer({
  root,
  resolve: { alias: { "@": resolve(root, "src") } },
  logLevel: "error",
  server: { middlewareMode: true },
});

try {
  const { generateText, Output } = await import("ai");
  const { z } = await import("zod");
  const { LAB_CASES, SFX_LIBRARY, resolveCasePatch } = await server.ssrLoadModule("/src/lib/presets/catalog.ts");
  const { verifyPatch } = await server.ssrLoadModule("/src/lib/pipeline/verify.ts");
  const { encodeCriticWav, bytesToBase64 } = await server.ssrLoadModule("/src/lib/dsp/wav.ts");
  const { CRITIC_MAX_OUTPUT_TOKENS, getProviderHealth, resolveProviderCandidates, runWithFailover } =
    await server.ssrLoadModule("/src/lib/llm/providers.ts");
  const { criticServerLimiter } = await server.ssrLoadModule("/src/lib/llm/rate-limit.ts");
  const { POST: criticPOST } = await server.ssrLoadModule("/src/app/api/critic/route.ts");

  const pool = [
    ...(opts.set === "all" || opts.set === "controls" ? CONTROLS.map((c) => ({ c, set: "control" })) : []),
    ...(opts.set === "lab" || opts.set === "controls" ? [] : SFX_LIBRARY.map((c) => ({ c, set: "library" }))),
    ...(opts.set === "library" || opts.set === "controls" ? [] : LAB_CASES.filter((c) => c.category !== "failure").map((c) => ({ c, set: "lab" }))),
  ].filter(({ c }) => c.listenLabel && (!opts.ids || opts.ids.includes(c.id)));
  const allLabels = [...new Set([...SFX_LIBRARY, ...LAB_CASES].map((c) => c.listenLabel).filter(Boolean)), ...DISTRACTORS];

  console.log(`Items: ${pool.length} · labels: ${allLabels.length} (chance: top-1 ${pct(1, allLabels.length)}, top-3 ${pct(3, allLabels.length)})`);
  if (opts.dryRun) {
    for (const { c, set } of pool) console.log(`  [${set}] ${c.id.padEnd(20)} → "${c.listenLabel}"`);
    console.log(`Labels: ${allLabels.join(" | ")}`);
    process.exit(0);
  }
  const health = getProviderHealth();
  if (!health.providers.google) {
    console.error("ERROR: the listening test needs a Gemini key (audio input). Add GEMINI_API_KEY to .env.local.");
    process.exit(1);
  }
  const candidates = resolveProviderCandidates({ preference: "google", requireAudio: true });
  const AnswerSchema = z.object({
    heard: z.string().describe("One sentence: what the sound actually sounds like"),
    top3: z.array(z.string()).describe("The three best-matching labels from the list, best first, copied exactly"),
  });

  const rows = [];
  for (const { c, set } of pool) {
    const v = await verifyPatch(resolveCasePatch(c), { prompt: c.prompt, declaredTarget: c.declaredTarget ?? null });
    if (!v.channels) {
      rows.push({ id: c.id, set, label: c.listenLabel, error: "render failed" });
      continue;
    }
    const sr = v.report.features?.sampleRate ?? 44100;
    const wav = encodeCriticWav(opts.repeat > 1 ? presentRepeated(v.channels, sr, opts.repeat) : v.channels, sr);
    const labels = shuffled(allLabels, c.id);
    const row = { id: c.id, set, label: c.listenLabel, gatesPass: v.report.pass };
    try {
      const { value, modelId } = await withBusyRetry(() => runWithFailover(candidates, (candidate, { signal, maxRetries }) =>
        generateText({
          model: candidate.model,
          system:
            `You are a listener in a blind sound identification test. You hear one short sound effect${opts.repeat > 1 ? ` (played ${opts.repeat} times with a pause between)` : ""} and are not told what it is. ` +
            "First describe honestly what it sounds like in one sentence. Then choose the three labels from the list that best match it, best first, copying them exactly.",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: `Labels:\n${labels.map((l) => `- ${l}`).join("\n")}` },
                { type: "file", data: wav, mediaType: "audio/wav" },
              ],
            },
          ],
          output: Output.object({ schema: AnswerSchema }),
          maxOutputTokens: CRITIC_MAX_OUTPUT_TOKENS,
          maxRetries,
          abortSignal: signal,
        }).then((r) => r.output),
      ));
      const picks = (value.top3 ?? []).slice(0, 3);
      const rank = picks.findIndex((p) => norm(p) === norm(c.listenLabel));
      Object.assign(row, { modelId, heard: value.heard, picks, rank });
      console.log(
        `${rank === 0 ? "TOP1" : rank > 0 ? "TOP3" : "miss"}  [${set.padEnd(7)}] ${c.id.padEnd(19)} "${c.listenLabel}" → ${picks.map((p) => `"${p}"`).join(", ")}\n        heard: ${String(value.heard).slice(0, 140)}`,
      );
    } catch (err) {
      row.error = String(err?.message ?? err).slice(0, 200);
      console.log(`ERR   [${set.padEnd(7)}] ${c.id.padEnd(19)} ${row.error}`);
    }
    if (opts.critic) {
      criticServerLimiter.reset();
      const res = await criticPOST(
        new Request("http://localhost:3000/api/critic", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prompt: c.prompt, wavBase64: bytesToBase64(wav), provider: "google" }),
        }),
      );
      const data = await res.json();
      row.critic = data.status === "ok" ? { score: data.score, blindMatch: data.blindMatch, blind: data.blindSoundsLike } : { status: data.status ?? res.status };
      if (data.status === "ok") console.log(`        critic: ${data.score}/10 blindMatch=${data.blindMatch}`);
    }
    rows.push(row);
    if (opts.gapMs > 0) await new Promise((r) => setTimeout(r, opts.gapMs));
  }

  const summary = {};
  // "all" means all presets; controls are reported on their own.
  const inSet = (r, set) => (set === "all" ? r.set !== "control" : r.set === set);
  for (const set of ["control", "library", "lab", "all"]) {
    const scored = rows.filter((r) => inSet(r, set) && typeof r.rank === "number");
    if (!scored.length) continue;
    const critic = rows.filter((r) => inSet(r, set) && typeof r.critic?.score === "number");
    summary[set] = {
      n: scored.length,
      top1: scored.filter((r) => r.rank === 0).length,
      top3: scored.filter((r) => r.rank >= 0).length,
      ...(critic.length
        ? { criticMean: Math.round((critic.reduce((a, r) => a + r.critic.score, 0) / critic.length) * 10) / 10, blindMatch: critic.filter((r) => r.critic.blindMatch).length, criticN: critic.length }
        : {}),
    };
    const s = summary[set];
    console.log(`${set.padEnd(8)} top-1 ${s.top1}/${s.n} (${pct(s.top1, s.n)}) · top-3 ${s.top3}/${s.n} (${pct(s.top3, s.n)})${s.criticN ? ` · critic ${s.criticMean}/10, blind match ${s.blindMatch}/${s.criticN}` : ""}`);
  }
  console.log(`chance: top-1 ${pct(1, allLabels.length)}, top-3 ${pct(3, allLabels.length)} (${allLabels.length} labels)`);

  const models = [...new Set(rows.map((r) => r.modelId).filter(Boolean))];
  const outDir = resolve(root, "eval/results");
  mkdirSync(outDir, { recursive: true });
  const date = new Date().toISOString().slice(0, 10);
  // Partial runs (one set, or chosen ids) get their own file so they never overwrite a full run.
  const scope = opts.ids ? "-subset" : opts.set !== "all" ? `-${opts.set}` : "";
  const outPath = resolve(outDir, `listening-presets-${date}-${(models[0] ?? "none").replace(/[^a-z0-9.-]/gi, "_")}${scope}${opts.repeat > 1 ? `-x${opts.repeat}` : ""}.json`);
  writeFileSync(
    outPath,
    JSON.stringify({ kind: "closed-set-blind-identification", repeat: opts.repeat, date: new Date().toISOString(), gitSha: gitSha(), models, labels: allLabels, chance: { top1: 1 / allLabels.length, top3: 3 / allLabels.length }, summary, rows }, null, 2),
  );
  console.log(`Wrote ${outPath}`);
} finally {
  await server.close();
}
