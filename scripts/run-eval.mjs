// Runs the frozen 30-prompt eval set (eval/prompts.json) headlessly against the real
// Next.js API route handlers (/api/generate, /api/repair, /api/critic) + OfflineAudioContext
// (node-web-audio-api) and writes reproducible results to eval/results/<date>.json
// plus src/lib/eval/latest-eval.json.
//
// Usage:
//   npm run eval:run
//   npm run eval:run -- --critic --provider=google --limit=10
//   npm run eval:run -- --dry-run
//   npm run eval:run -- --critic --resume     # continue the latest partial run (same code + prompts)
//
// Progress is saved after every prompt. A prompt lost to an API error (quota, busy, network),
// including a repair loop cut short by one, is reported as an API error, not as a failure, and is
// re-run by --resume. The run stops after --max-errors API errors in a row (default 3), so an
// exhausted quota does not burn through the remaining prompts.
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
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

/** Uncommitted changes outside generated result files: a run on them is not reproducible from its SHA. */
function getDirtyFiles() {
  try {
    return execSync("git status --porcelain", { cwd: root, stdio: ["ignore", "pipe", "ignore"] })
      .toString("utf8")
      .split(/\r?\n/)
      .map((l) => l.slice(3).trim())
      .filter((f) => f && !f.startsWith("eval/results/") && !f.startsWith("src/lib/eval/latest-") && !f.startsWith(".claude/"));
  } catch {
    return [];
  }
}

function parseArgs(argv) {
  const opts = { provider: "auto", critic: false, dryRun: false, limit: undefined, includePatches: false, resume: null, maxErrors: 3 };
  for (const a of argv) {
    if (a === "--resume") opts.resume = "latest";
    else if (a.startsWith("--resume=")) opts.resume = a.slice("--resume=".length).trim();
    else if (a.startsWith("--max-errors=")) opts.maxErrors = Number(a.slice("--max-errors=".length));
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
  const { canonicalPromptsJson, computeEvalSummary, runFrozenEval, sha256Hex } = await server.ssrLoadModule(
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

  const dirty = getDirtyFiles();
  if (gitSha === "uncommitted" || dirty.length) {
    console.warn(
      `WARNING: ${dirty.length} uncommitted file(s) (e.g. ${dirty.slice(0, 3).join(", ")}). Commit before the official run so the result's gitSha reproduces it.`,
    );
  }

  const resultsDir = resolve(root, "eval/results");
  mkdirSync(resultsDir, { recursive: true });
  const runTag = opts.critic ? "eval-critic" : "eval";
  let prior = [];
  let outPath;
  if (opts.resume) {
    const candidates = readdirSync(resultsDir)
      .filter((f) => f.startsWith(`${runTag}-`) && f.endsWith(".json"))
      .sort();
    const pick = opts.resume === "latest" ? candidates[candidates.length - 1] : basename(opts.resume);
    if (!pick || !existsSync(resolve(resultsDir, pick))) {
      console.error(`ERROR: nothing to resume (looked for eval/results/${runTag}-*.json).`);
      process.exit(1);
    }
    outPath = resolve(resultsDir, pick);
    const before = JSON.parse(readFileSync(outPath, "utf8"));
    if (before.promptsSha256 !== promptsSha256) {
      console.error(`ERROR: ${pick} was run on a different prompts.json (${before.promptsSha256.slice(0, 8)}…); start a new run.`);
      process.exit(1);
    }
    if (before.gitSha !== gitSha) {
      console.error(`ERROR: ${pick} was run at ${before.gitSha}, the code is now at ${gitSha}; mixing them is not one run. Start a new run.`);
      process.exit(1);
    }
    prior = before.outcomes ?? [];
    const kept = prior.filter((o) => o.ok && !o.interrupted).length;
    console.log(`Resuming ${pick}: ${kept} completed prompt(s) kept, ${dataset.prompts.length - kept} to run.`);
  } else {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    outPath = resolve(resultsDir, `${runTag}-${stamp}.json`);
  }
  const latestPath = resolve(root, "src/lib/eval/latest-eval.json");
  const runMeta = { gitDirtyFiles: dirty.length, maxRepairs: 3, recipes: true, critic: opts.critic, resumed: Boolean(opts.resume) };
  const save = (outcomes, status = "partial") => {
    const snapshot = {
      schemaVersion: "1.0",
      status,
      gitSha,
      promptsVersion: dataset.version,
      promptsSha256,
      modelId: outcomes.find((o) => o.modelId)?.modelId ?? "unknown",
      provider: opts.provider,
      useCritic: opts.critic,
      timestampIso: new Date().toISOString(),
      run: runMeta,
      summary: computeEvalSummary(outcomes),
      outcomes,
    };
    writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + "\n");
  };
  const progress = [];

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
    prior,
    maxConsecutiveErrors: opts.maxErrors > 0 ? opts.maxErrors : undefined,
    onPromptStart: (entry, idx, total) => {
      synthServerLimiter.reset();
      criticServerLimiter.reset();
      process.stdout.write(`[${String(idx + 1).padStart(2, "0")}/${total}] ${entry.id} (${entry.category})… `);
    },
    onPromptDone: (outcome) => {
      // Checkpoint: completed prompts from the earlier run plus everything finished in this one.
      progress.push(outcome);
      const done = new Map([...prior.filter((o) => o.ok && !o.interrupted), ...progress].map((o) => [o.id, o]));
      save(dataset.prompts.map((p) => done.get(p.id)).filter(Boolean));
      if (!outcome.ok) {
        console.log(`API ERROR (${outcome.error})`);
        return;
      }
      if (outcome.interrupted) {
        console.log(`INTERRUPTED after ${outcome.repairCount} repair(s): ${outcome.interrupted}`);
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

  const final = { ...result, run: runMeta };
  writeFileSync(outPath, JSON.stringify(final, null, 2) + "\n");
  if (result.status === "completed") writeFileSync(latestPath, JSON.stringify(final, null, 2) + "\n");

  const s = result.summary;
  console.log("\n── Frozen 30-Prompt Eval Summary ──");
  console.log(`Status:                 ${result.status}${result.status === "partial" ? " (finish with --resume once quota is back)" : ""}`);
  console.log(`Models used (calls):    ${JSON.stringify(s.modelsUsed)}`);
  console.log(`Completed:              ${s.completed}/${opts.limit && opts.limit > 0 ? Math.min(opts.limit, dataset.prompts.length) : dataset.prompts.length} (API errors: ${s.apiErrors}, of which interrupted repairs: ${s.interrupted})`);
  console.log(`Iteration-1 pass rate:  ${s.iteration1PassCount}/${s.completed} (${s.iteration1PassRate}%)`);
  console.log(`Post-repair pass rate:  ${s.finalPassCount}/${s.completed} (${s.finalPassRate}%)`);
  console.log(`Mean repair iters:      ${s.meanRepairIterations}`);
  console.log(`Mean latency:           ${(s.meanLatencyMs / 1000).toFixed(2)}s`);
  console.log(`Per-gate failures:      ${JSON.stringify(s.perGateFailCounts)}`);
  if (s.criticBlindMatchRate !== null) {
    console.log(
      `Critic blind match:     ${s.criticBlindMatchCount}/${s.criticEvaluatedCount} (${s.criticBlindMatchRate}%)`,
    );
  }
  console.log(`Written:                ${outPath}`);
  console.log(result.status === "completed" ? `Synced UI dashboard:    ${latestPath}` : "UI dashboard not updated (partial run).");
} finally {
  await server.close();
}
