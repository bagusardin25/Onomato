// Validates and merges anonymous JSON tallies copied from /listen into eval/listening-test.json.
//
// Usage:
//   npm run eval:listening -- tally1.json tally2.json tally3.json
//   npm run eval:listening -- --summary
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const targetPath = resolve(root, "eval/listening-test.json");
const args = process.argv.slice(2);
const summaryOnly = args.includes("--summary") || args.length === 0;
const inputPaths = args.filter((a) => !a.startsWith("--")).map((p) => resolve(process.cwd(), p));

const server = await createServer({
  root,
  resolve: { alias: { "@": resolve(root, "src") } },
  logLevel: "error",
  server: { middlewareMode: true },
});

try {
  const { aggregateListeningTallies, ParticipantTallySchema } = await server.ssrLoadModule(
    "/src/lib/eval/listening-tally.ts",
  );

  const existing = existsSync(targetPath) ? JSON.parse(readFileSync(targetPath, "utf8")) : { tallies: [] };
  const mergedMap = new Map();
  for (const t of existing.tallies ?? []) {
    mergedMap.set(t.participantId, ParticipantTallySchema.parse(t));
  }

  if (!summaryOnly) {
    for (const p of inputPaths) {
      const raw = JSON.parse(readFileSync(p, "utf8"));
      const items = Array.isArray(raw) ? raw : [raw];
      for (const item of items) {
        const parsed = ParticipantTallySchema.parse(item);
        mergedMap.set(parsed.participantId, parsed);
        console.log(
          `Merged tally [${parsed.participantId}]: Task 1 ${parsed.task1.correct}/${parsed.task1.total} (${Math.round(parsed.task1.accuracy * 100)}%)`,
        );
      }
    }
    const aggregated = aggregateListeningTallies(Array.from(mergedMap.values()));
    writeFileSync(targetPath, JSON.stringify(aggregated, null, 2) + "\n");
    console.log(`Updated ${targetPath}\n`);
  }

  const current = aggregateListeningTallies(Array.from(mergedMap.values()));
  console.log("── Blind Human Listening Test Summary (§6E) ──");
  console.log(`Status:         ${current.status}`);
  console.log(`Participants:   ${current.participantCount}`);
  if (current.participantCount > 0) {
    console.log(
      `Task 1 (4-way): ${current.task1.correct}/${current.task1.total} (${current.task1.accuracyPct}% vs 25% chance · binomial p = ${current.task1.binomialPValueVsChance})`,
    );
    for (const [id, r] of Object.entries(current.task2)) {
      console.log(
        `Task 2 [${id} ${r.caseId}]: yes=${r.yes}, partly=${r.partly}, no=${r.no} (${r.yesOrPartlyPct}% match)`,
      );
    }
  } else {
    console.log("No participant tallies merged yet. Share /listen and pass JSON files to merge.");
  }
} finally {
  await server.close();
}
