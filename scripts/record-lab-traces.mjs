// Headless Stage 3 trace recorder: runs all 15 Lab prompts through the real
// Next.js API route handlers (/api/generate, /api/repair, /api/critic) and
// OfflineAudioContext + Gates A-D (via node-web-audio-api), saving results to
// src/lib/presets/recorded-traces.json.
//
// Usage:
//   npm run record:traces
//   npm run record:traces -- --only=laser-cave,vocal-pew --critic --provider=google
//   npm run record:traces -- --dry-run
//   npm run record:traces -- --missing        # only cases without a completed trace (resume)
//
// A case whose repair loop was cut short by an API error (quota, busy) never replaces a completed
// trace, and the run stops after --max-errors API errors in a row (default 3).
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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

function parseArgs(argv) {
  const opts = { only: null, provider: "auto", critic: false, dryRun: false, missing: false, maxErrors: 3 };
  for (const arg of argv) {
    if (arg === "--missing") opts.missing = true;
    else if (arg.startsWith("--max-errors=")) opts.maxErrors = Number(arg.slice("--max-errors=".length));
    if (arg.startsWith("--only=")) {
      opts.only = arg
        .slice("--only=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith("--provider=")) {
      opts.provider = arg.slice("--provider=".length).trim();
    } else if (arg === "--critic") {
      opts.critic = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    }
  }
  return opts;
}

loadEnvFile(resolve(root, ".env.local"));
loadEnvFile(resolve(root, ".env"));

const opts = parseArgs(process.argv.slice(2));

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
  const { runSynthesisLoop } = await server.ssrLoadModule("/src/lib/pipeline/loop.ts");
  const { LAB_CASES, getSketchFixture } = await server.ssrLoadModule(
    "/src/lib/presets/catalog.ts",
  );

  const health = getProviderHealth();
  const outPath = resolve(root, "src/lib/presets/recorded-traces.json");
  const existing = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : {};
  const cases = (opts.only ? LAB_CASES.filter((c) => opts.only.includes(c.id)) : LAB_CASES).filter(
    (c) => !opts.missing || !existing[c.id] || existing[c.id].interrupted,
  );
  let gitSha = "unknown";
  try {
    gitSha = execSync("git rev-parse --short HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {}

  console.log(
    `Provider health: google=${health.providers.google} openai=${health.providers.openai} deepseek=${health.providers.deepseek} (default=${health.defaultModel})`,
  );
  console.log(
    `Target cases: ${cases.length}/${LAB_CASES.length} · provider=${opts.provider} · critic=${opts.critic}`,
  );

  if (opts.dryRun) {
    for (const c of cases) {
      console.log(`  #${String(c.num).padStart(2, "0")} ${c.id.padEnd(20)} [${c.category}] "${c.prompt}"`);
    }
    process.exit(0);
  }

  if (!health.anyConfigured) {
    console.error(
      "ERROR: No LLM API key found. Add GOOGLE_GENERATIVE_AI_API_KEY (or GEMINI_API_KEY) to .env.local and re-run.",
    );
    process.exit(1);
  }

  // In-process fetch adapter routed directly to the real Next.js App Router POST handlers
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

  let iter1PassCount = 0;
  let finalPassCount = 0;
  let multiIterRepairs = 0;
  let totalMs = 0;
  let completed = 0;
  let consecutiveErrors = 0;
  let interruptedCount = 0;

  for (const c of cases) {
    if (opts.maxErrors > 0 && consecutiveErrors >= opts.maxErrors) {
      console.log(`Stopping: ${consecutiveErrors} API errors in a row (quota or busy). Resume later with --missing.`);
      break;
    }
    // Reset local CLI-run rate limiter between cases so batch recording isn't throttled by per-IP burst limits
    synthServerLimiter.reset();
    criticServerLimiter.reset();

    const fx = c.sketchId ? getSketchFixture(c.sketchId) : null;
    process.stdout.write(`Running #${String(c.num).padStart(2, "0")} ${c.id}… `);

    const res = await runSynthesisLoop({
      prompt: c.prompt,
      sketch: fx?.sketch ?? null,
      runtimeSketch: fx?.runtimeSketch ?? null,
      provider: opts.provider,
      useCritic: opts.critic,
      maxRepairs: 3,
      fetchFn: inProcessFetch,
    });

    if (!res.ok) {
      console.log(`API ERROR (${res.code}: ${res.error})`);
      consecutiveErrors++;
      continue;
    }

    const repairCount = res.trace.filter((s) => s.kind === "repair").length;
    const iter1Pass = Boolean(res.trace[0]?.pass);
    const finalPass = res.verifyResult.report.pass;
    const interrupted =
      !finalPass && /Auto-repair \d+\/\d+ (stopped|network error)/.test(res.warning ?? "") ? res.warning : undefined;
    if (interrupted) {
      interruptedCount++;
      consecutiveErrors++;
      console.log(`INTERRUPTED after ${repairCount} repair(s): ${interrupted}`);
      if (!existing[c.id] || existing[c.id].interrupted) {
        existing[c.id] = { recordedAt: new Date().toISOString(), gitSha, interrupted, finalPass: false, iterations: res.trace };
        writeFileSync(outPath, JSON.stringify(existing, null, 2) + "\n");
      }
      continue;
    }
    consecutiveErrors = 0;
    if (iter1Pass) iter1PassCount++;
    if (finalPass) finalPassCount++;
    if (repairCount > 0) multiIterRepairs++;
    totalMs += res.totalLatencyMs;
    completed++;

    existing[c.id] = {
      provider: res.provider,
      model: res.modelId,
      recordedAt: new Date().toISOString(),
      gitSha,
      totalLatencyMs: res.totalLatencyMs,
      finalPass,
      iteration1Pass: iter1Pass,
      repairCount,
      designNotes: res.designNotes,
      isFundamentalLimit: res.isFundamentalLimit,
      limitReason: res.limitReason,
      patch: { ...res.patch, sketch: null },
      declaredTarget: res.acousticTarget,
      iterations: res.trace,
      critic: res.critic,
    };

    const criticTag =
      res.critic?.status === "ok"
        ? ` · critic ${res.critic.score}/10 (${res.critic.blindMatch ? "match" : "mismatch"})`
        : "";
    console.log(
      `${finalPass ? "PASS" : "FAIL"} (${res.trace.length} iter${res.trace.length === 1 ? "" : "s"}, ${repairCount} repair, ${(res.totalLatencyMs / 1000).toFixed(1)}s${criticTag})`,
    );

    // Save incrementally after each case so partial progress is never lost
    writeFileSync(outPath, JSON.stringify(existing, null, 2) + "\n");
  }

  console.log("\n── Summary ──");
  console.log(`Recorded:               ${completed}/${cases.length}${interruptedCount ? ` (${interruptedCount} interrupted by API errors; re-run with --missing)` : ""}`);
  if (completed > 0) {
    console.log(
      `Iteration-1 pass rate:  ${iter1PassCount}/${completed} (${Math.round((iter1PassCount / completed) * 100)}%)`,
    );
    console.log(
      `Post-repair pass rate:  ${finalPassCount}/${completed} (${Math.round((finalPassCount / completed) * 100)}%)`,
    );
    console.log(`Multi-iter repairs:     ${multiIterRepairs}`);
    console.log(`Mean latency:           ${(totalMs / completed / 1000).toFixed(2)}s`);
  }
  console.log(`Output written to:      ${outPath}`);
} finally {
  await server.close();
}
