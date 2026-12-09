// Checks which Gemini models in the app's chain can answer right now, before a long live run
// (eval:run, record:traces, listen:presets). Sends one tiny request per model (~5 tokens each).
// Free-tier daily quotas are per model and reset at midnight Pacific time.
//
// Usage:
//   npm run quota:check
//   npm run quota:check -- gemini-2.5-flash      # check specific models instead of the chain
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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

loadEnvFile(resolve(root, ".env.local"));
loadEnvFile(resolve(root, ".env"));

const key = process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim();
if (!key) {
  console.error("ERROR: no Gemini key (GOOGLE_GENERATIVE_AI_API_KEY or GEMINI_API_KEY) in .env.local or .env.");
  process.exit(1);
}

let models = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!models.length) {
  const server = await createServer({
    root,
    resolve: { alias: { "@": resolve(root, "src") } },
    logLevel: "error",
    server: { middlewareMode: true },
  });
  try {
    const { getGeminiModelChain } = await server.ssrLoadModule("/src/lib/llm/providers.ts");
    models = getGeminiModelChain();
  } finally {
    await server.close();
  }
}

let available = 0;
for (const model of models) {
  // The key goes in a header, never in the URL, and is scrubbed from anything printed.
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: "Reply with the single word: ok" }] }], generationConfig: { maxOutputTokens: 200 } }),
  });
  const text = (await res.text()).split(key).join("[redacted]");
  let verdict = res.ok ? "OK" : `HTTP ${res.status}`;
  try {
    const j = JSON.parse(text);
    if (j.error) {
      const limits = (j.error.details ?? [])
        .flatMap((d) => d.violations ?? [])
        .map((v) => `${String(v.quotaMetric ?? "").split("/").pop()} limit ${v.quotaValue}`);
      const kind = res.status === 429 ? "OUT OF QUOTA" : res.status === 503 ? "BUSY (try again)" : j.error.status;
      verdict = `${kind}: ${String(j.error.message).split(/[.\n]/)[0].slice(0, 110)}${limits.length ? ` (${limits.join("; ")})` : ""}`;
    }
  } catch {}
  if (res.ok) available++;
  console.log(`${model.padEnd(28)} ${verdict}`);
}
console.log(`\n${available}/${models.length} models answering. Daily free-tier quotas reset at midnight Pacific time (15:00 WIB).`);
process.exit(available ? 0 : 2);
