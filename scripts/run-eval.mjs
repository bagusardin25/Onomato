// Runs the frozen 30-prompt eval set (eval/prompts.json) headlessly against the real
// Next.js API route handlers (/api/generate, /api/repair, /api/critic) + OfflineAudioContext
// (node-web-audio-api) and writes reproducible results to eval/results/<date>.json
// plus src/lib/eval/latest-eval.json.
//
// Usage:
//   npm run eval:run
//   npm run eval:run -- --critic --provider=google --limit=10
//   npm run eval:run -- --dry-run
import { execSync } from "node:child_process";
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

function getGitSha() {
  try {
    return execSync("git rev-parse --short HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] })
      .toString("utf8")
      .trim();
  } catch {
    return "uncommitted";
  }
}

function parseArgs(argv) {
  const opts = { provider: "auto", critic: false, dryRun: false, limit: undefined, includePatches: false };
  for (const a of argv) {
    if (a.startsWith("--provider=")) opts.provider = a.slice("--provider=".length).trim();
    else if (a === "--critic") opts.critic = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--include-patches") opts.includePatches = true;
    else if (a.startsWith("--limit=")) opts.limit = Number(a.slice("--limit=".length));
  }
  return opts;
}

loadEnvFile(resolve(root, ".env.local"));
loadEnvFile(resolve(root, ".env"));

const opts = parseArgs(process.argv.slice(2));
const datasetPath = resolve(root, "eval/prompts.json");
const dataset = JSON.parse(readFileSync(datasetPath, "utf8"));

const server = await createServer({
  root,
  resolve: { alias: { "@": resolve(root, "src") } },
  logLevel: "error",
  server: { middlewareMode: true },
});

try {
  const { getProviderHealth } = await server.ssrLoadModule("/src/lib/llm/providers.ts");
  const { synthServerLimiter, criticServerLimiter } = await server.ssrLoadModule(
    "/src/lib/llm/rate-limit.ts",
  );
  const { POST: generatePOST } = await server.ssrLoadModule("/src/app/api/generate/route.ts");
  const { POST: repairPOST } = await server.ssrLoadModule("/src/app/api/repair/route.ts");
  const { POST: criticPOST } = await server.ssrLoadModule("/src/app/api/critic/route.ts");
  const { canonicalPromptsJson, runFrozenEval, sha256Hex } = await server.ssrLoadModule(
    "/src/lib/eval/eval-runner.ts",
  );
  const { inferIntent } = await server.ssrLoadModule("/src/lib/analysis/intent-rules.ts");

  const promptsSha256 = await sha256Hex(canonicalPromptsJson(dataset));
  const gitSha = getGitSha();
  const health = getProviderHealth();

  console.log(`Frozen eval dataset:  ${dataset.prompts.length} prompts (v${dataset.version})`);
  console.log(`promptsSha256:        ${promptsSha256}`);
  console.log(`gitSha:               ${gitSha}`);
  console.log(
    `Provider health:      google=${health.providers.google} openai=${health.providers.openai} deepseek=${health.providers.deepseek}`,
  );

  if (opts.dryRun) {
    let ruleMatched = 0;
    const catCounts = {};
    for (const p of dataset.prompts) {
      catCounts[p.category] = (catCounts[p.category] ?? 0) + 1;
      const intent = inferIntent(p.prompt);
      if (intent.ruleId) ruleMatched++;
      console.log(
        `  [${p.id}] (${p.category.padEnd(8)}) ${(intent.ruleId ?? "llm-target").padEnd(11)} "${p.prompt}"`,
      );
    }
    console.log(`\nCategories: ${JSON.stringify(catCounts)}`);
    console.log(`Rule-derived Gate C targets: ${ruleMatched}/${dataset.prompts.length}`);
    process.exit(0);
  }

  if (!health.anyConfigured) {
    console.error(
      "ERROR: No LLM API key found. Add GOOGLE_GENERATIVE_AI_API_KEY (or GEMINI_API_KEY) to .env.local first.",
    );
    process.exit(1);
  }

  if (gitSha === "uncommitted") {
    console.warn(
      "NOTE: eval/prompts.json is not yet committed to git. Remember PLAN §6D: commit eval/prompts.json before the official recorded eval run!",
    );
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
    if (url === "/api/critic") return criticPOST(req);
    return new Response(JSON.stringify({ error: `Unknown route ${url}` }), { status: 404 });
  };

  const result = await runFrozenEval({
    dataset,
    gitSha,
    provider: opts.provider,
    useCritic: opts.critic,
    includePatches: opts.includePatches,
    limit: opts.limit,
    fetchFn: inProcessFetch,
    onPromptStart: (entry, idx, total) => {
      synthServerLimiter.reset();
      criticServerLimiter.reset();
      process.stdout.write(`[${String(idx + 1).padStart(2, "0")}/${total}] ${entry.id} (${entry.category})… `);
    },
    onPromptDone: (outcome) => {
      if (!outcome.ok) {
        console.log(`ERROR (${outcome.error})`);
        return;
      }
      const criticStr =
        outcome.critic?.status === "ok"
          ? ` · critic ${outcome.critic.score}/10 (${outcome.critic.blindMatch ? "match" : "miss"})`
          : "";
      console.log(
        `${outcome.finalPass ? "PASS" : "FAIL"} (iter1=${outcome.iteration1Pass ? "PASS" : "FAIL"}, repairs=${outcome.repairCount}, ${(outcome.latencyMs / 1000).toFixed(1)}s${criticStr})`,
      );
    },
  });

  const dateStr = new Date().toISOString().slice(0, 10);
  const resultsDir = resolve(root, "eval/results");
  mkdirSync(resultsDir, { recursive: true });
  const outPath = resolve(resultsDir, `${dateStr}.json`);
  const latestPath = resolve(root, "src/lib/eval/latest-eval.json");

  writeFileSync(outPath, JSON.stringify(result, null, 2) + "\n");
  writeFileSync(latestPath, JSON.stringify(result, null, 2) + "\n");

  const s = result.summary;
  console.log("\n── Frozen 30-Prompt Eval Summary ──");
  console.log(`Model:                  ${result.modelId} (${result.provider})`);
  console.log(`Completed:              ${s.completed}/${s.total} (API errors: ${s.apiErrors})`);
  console.log(`Iteration-1 pass rate:  ${s.iteration1PassCount}/${s.total} (${s.iteration1PassRate}%)`);
  console.log(`Post-repair pass rate:  ${s.finalPassCount}/${s.total} (${s.finalPassRate}%)`);
  console.log(`Mean repair iters:      ${s.meanRepairIterations}`);
  console.log(`Mean latency:           ${(s.meanLatencyMs / 1000).toFixed(2)}s`);
  console.log(`Per-gate failures:      ${JSON.stringify(s.perGateFailCounts)}`);
  if (s.criticBlindMatchRate !== null) {
    console.log(
      `Critic blind match:     ${s.criticBlindMatchCount}/${s.criticEvaluatedCount} (${s.criticBlindMatchRate}%)`,
    );
  }
  console.log(`Written:                ${outPath}`);
  console.log(`Synced UI dashboard:    ${latestPath}`);
} finally {
  await server.close();
}
