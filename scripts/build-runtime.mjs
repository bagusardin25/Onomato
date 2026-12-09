// Strips types from src/lib/dsp/runtime.ts into public/onomato-runtime.mjs.
// The code exporter embeds that exact file, so exported snippets run the same DSP code the app verifies.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(resolve(root, "src/lib/dsp/runtime.ts"), "utf8");
const { outputText } = ts.transpileModule(src, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, removeComments: false },
});
const out = resolve(root, "public/onomato-runtime.mjs");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `// Generated from src/lib/dsp/runtime.ts by scripts/build-runtime.mjs. Do not edit.\n${outputText}`);
console.log(`onomato-runtime.mjs written (${outputText.length} bytes)`);
