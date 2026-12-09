// Runs the §6F Text-Only vs Text + Vocal Sketch baseline comparison.
//
// Usage:
//   npm run eval:baseline -- --offline-presets   # Zero-key baseline on hand-authored presets
//   npm run eval:baseline                        # Live LLM baseline (requires .env.local key)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OfflineAudioContext } from "node-web-audio-api";
import { createServer } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
globalThis.OfflineAudioContext = OfflineAudioContext;

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  const text = readFileSync(filePath, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvFile(resolve(root, ".env.local"));
loadEnvFile(resolve(root, ".env"));

const args = process.argv.slice(2);
const offlinePresets = args.includes("--offline-presets");
const providerArg = args.find((a) => a.startsWith("--provider="));
const provider = providerArg ? providerArg.slice("--provider=".length).trim() : "auto";

const server = await createServer({
  root,
  resolve: { alias: { "@": resolve(root, "src") } },
  logLevel: "error",
  server: { middlewareMode: true },
});

try {
  const { runLiveVocalBaseline, runOfflinePresetBaseline } = await server.ssrLoadModule(
    "/src/lib/eval/baseline-runner.ts",
  );

  let result;
  if (offlinePresets) {
    console.log("Running §6F Text-Only vs. Vocal Sketch baseline (Zero-Key Preset Mode)…");
    result = await runOfflinePresetBaseline();
  } else {
    const { getProviderHealth } = await server.ssrLoadModule("/src/lib/llm/providers.ts");
    const { synthServerLimiter } = await server.ssrLoadModule("/src/lib/llm/rate-limit.ts");
    const { POST: generatePOST } = await server.ssrLoadModule("/src/app/api/generate/route.ts");
    const { POST: repairPOST } = await server.ssrLoadModule("/src/app/api/repair/route.ts");

    const health = getProviderHealth();
    if (!health.anyConfigured) {
      console.error(
        "ERROR: No LLM API key found in .env.local. Pass --offline-presets for zero-key preset baseline, or add GOOGLE_GENERATIVE_AI_API_KEY.",
      );
      process.exit(1);
    }

    const inProcessFetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const req = new Request(`http://localhost:3000${url}`, {
        method: init?.method ?? "POST",
        headers: init?.headers,
        body: init?.body,
      });
      if (url === "/api/generate") return generatePOST(req);
      if (url === "/api/repair") return repairPOST(req);
      return new Response(JSON.stringify({ error: `Unknown route ${url}` }), { status: 404 });
    };

    result = await runLiveVocalBaseline({
      provider,
      fetchFn: inProcessFetch,
      onStep: (msg) => {
        synthServerLimiter.reset();
        console.log(msg);
      },
    });
  }

  console.log("\n── §6F Baseline Results (Text-Only vs. Text + Vocal Sketch) ──");
  for (const p of result.pairs) {
    console.log(`\nPair: ${p.id} (sketch=${p.sketchId}, source=${p.sketchSource}) · "${p.prompt}"`);
    console.log(
      `  Text-Only:    Gate D=${p.textOnly.gateDPass ? "PASS" : "FAIL"} · env r=${p.textOnly.envelopeR ?? "—"} (${p.textOnly.envelopeLagMs ?? "—"}ms) · onsets=${p.textOnly.onsetsOut ?? "—"}/${p.textOnly.onsetsIn ?? "—"} (err ${p.textOnly.onsetMedianErrMs ?? "—"}ms) · pitch r=${p.textOnly.pitchSkipped ? "skipped" : (p.textOnly.pitchR ?? "—")}`,
    );
    console.log(
      `  Text + Vocal: Gate D=${p.withVocal.gateDPass ? "PASS" : "FAIL"} · env r=${p.withVocal.envelopeR ?? "—"} (${p.withVocal.envelopeLagMs ?? "—"}ms) · onsets=${p.withVocal.onsetsOut ?? "—"}/${p.withVocal.onsetsIn ?? "—"} (err ${p.withVocal.onsetMedianErrMs ?? "—"}ms) · pitch r=${p.withVocal.pitchSkipped ? "skipped" : (p.withVocal.pitchR ?? "—")}`,
    );
    console.log(
      `  Delta:        Δenv r=${p.deltas.envelopeR !== null ? (p.deltas.envelopeR >= 0 ? "+" : "") + p.deltas.envelopeR : "—"} · Δonset err=${p.deltas.onsetMedianErrMs !== null ? p.deltas.onsetMedianErrMs + "ms" : "—"}`,
    );
  }

  const latestPath = resolve(root, "src/lib/eval/latest-baseline.json");
  writeFileSync(latestPath, JSON.stringify(result, null, 2) + "\n");

  const resultsDir = resolve(root, "eval/results");
  mkdirSync(resultsDir, { recursive: true });
  const dateStr = new Date().toISOString().slice(0, 10);
  const tag = offlinePresets ? "baseline-presets" : "baseline-llm";
  const outPath = resolve(resultsDir, `${tag}-${dateStr}.json`);
  writeFileSync(outPath, JSON.stringify(result, null, 2) + "\n");

  console.log(`\nWritten:             ${outPath}`);
  console.log(`Synced UI dashboard: ${latestPath}`);
} finally {
  await server.close();
}
