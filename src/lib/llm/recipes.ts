import { LAB_CASES, SFX_LIBRARY, type LabCase } from "@/lib/presets/catalog";

/**
 * Few-shot recipe retrieval for the Architect.
 *
 * Every hand-authored preset that passes the gates is a worked example of the patch format: real
 * layering, routing, parameter ranges and exact field names. For each request we hand the model the
 * 1–2 closest recipes (IDF-weighted word overlap with their tags, title and prompt) instead of a
 * fixed pair of examples. A recipe whose prompt is the request's own prompt is never returned, so a
 * Lab case or a repeated prompt cannot be answered by copying its stored solution.
 */

export interface Recipe {
  id: string;
  prompt: string;
  title: string;
  tags: string[];
  sketchId: LabCase["sketchId"];
  patch: LabCase["patch"];
}

export interface RecipeMatch {
  recipe: Recipe;
  score: number;
  matched: string[];
}

export const RECIPES: Recipe[] = [...SFX_LIBRARY, ...LAB_CASES]
  .filter((c) => c.origin === "hand-authored" && c.category !== "failure")
  .map((c) => ({ id: c.id, prompt: c.prompt, title: c.title, tags: c.tags ?? [], sketchId: c.sketchId, patch: c.patch }));

const STOP = new Set([
  "a", "an", "the", "of", "on", "in", "into", "onto", "with", "and", "or", "for", "to", "at", "by", "from",
  "its", "it", "is", "are", "be", "sound", "sounds", "like", "very", "some", "then", "just", "that", "this",
  "my", "your", "one", "two", "slightly", "too", "sfx", "effect", "noise",
  // Modifiers describe how, not what: matching on them pulls in unrelated recipes.
  "play", "playing", "distant", "deep", "soft", "heavy", "quick", "gentle", "steady", "bright", "warm",
  "dry", "wet", "subtle", "small", "tiny", "big", "large", "long", "short", "old", "new", "high", "low",
  "fast", "slow", "loud", "quiet", "sharp", "crisp", "faint", "continuous", "sudden", "suddenly", "twice",
  "full", "empty", "back", "down", "up", "across", "through", "behind", "before", "after", "just",
  "clearly", "late",
]);

function stem(w: string): string {
  let out = w;
  if (out.length > 4 && out.endsWith("ies")) out = `${out.slice(0, -3)}y`;
  else if (out.length >= 7 && out.endsWith("ing")) out = out.slice(0, -3);
  else if (out.length >= 6 && out.endsWith("ed")) out = out.slice(0, -2);
  else if (out.length > 3 && out.endsWith("s") && !out.endsWith("ss")) out = out.slice(0, -1);
  // "popping" → "popp" → "pop", "humming" → "hum", "stepping" → "step".
  const last = out[out.length - 1];
  if (out !== w && out.length >= 4 && last === out[out.length - 2] && "bdgklmnprt".includes(last)) out = out.slice(0, -1);
  return out;
}

export function tokenize(text: string): string[] {
  return [...new Set(
    text
      .toLowerCase()
      .replace(/8-bit/g, "8bit")
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2 && !STOP.has(w))
      .map(stem),
  )];
}

/** Same stem, or a close prefix ("bounc"/"bounce", "explo"/"explode"): both 4+ letters, at most 3 apart. */
const sameWord = (a: string, b: string) =>
  a === b ||
  (Math.min(a.length, b.length) >= 4 && Math.abs(a.length - b.length) <= 3 && (a.startsWith(b) || b.startsWith(a)));

interface Indexed {
  recipe: Recipe;
  tagWords: string[];
  textWords: string[];
}

const INDEX: Indexed[] = RECIPES.map((r) => ({
  recipe: r,
  tagWords: tokenize(r.tags.join(" ")),
  textWords: tokenize(r.title),
}));

/** Rarer words count more: "coin" picks one recipe, "game" or "retro" barely separates them. */
function idf(word: string): number {
  const df = INDEX.filter((x) => [...x.tagWords, ...x.textWords].some((w) => sameWord(w, word))).length;
  return df ? Math.log(1 + INDEX.length / df) : 0;
}

const normPrompt = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export interface SelectOptions {
  /** Max recipes to return. */
  k?: number;
  /** Whether the request carries a vocal sketch, and how voiced it is. */
  sketch?: { voicedRatio: number } | null;
}

export function selectRecipes(prompt: string, opts: SelectOptions = {}): RecipeMatch[] {
  const k = opts.k ?? 2;
  const own = normPrompt(prompt);
  const words = tokenize(prompt);
  const pool = INDEX.filter((x) => normPrompt(x.recipe.prompt) !== own);

  const scored: RecipeMatch[] = pool
    .map((x) => {
      let score = 0;
      const matched: string[] = [];
      for (const w of words) {
        const inTags = x.tagWords.some((t) => sameWord(t, w));
        const inText = !inTags && x.textWords.some((t) => sameWord(t, w));
        if (!inTags && !inText) continue;
        score += idf(w) * (inTags ? 2 : 1);
        matched.push(w);
      }
      return { recipe: x.recipe, score: Math.round(score * 100) / 100, matched };
    })
    .filter((m) => m.score >= 1)
    .sort((a, b) => b.score - a.score || a.recipe.id.localeCompare(b.recipe.id));

  const picked = scored.slice(0, k);
  // With a vocal sketch, one example must show contour bindings for that kind of voice.
  if (opts.sketch && !picked.some((m) => m.recipe.sketchId)) {
    const wantId = opts.sketch.voicedRatio >= 0.3 ? "vocal-pew" : "vocal-beatbox-rain";
    const vocal = pool.find((x) => x.recipe.id === wantId) ?? pool.find((x) => x.recipe.sketchId);
    if (vocal) {
      const entry = { recipe: vocal.recipe, score: 0, matched: ["vocal sketch"] };
      if (picked.length >= k) picked[k - 1] = entry;
      else picked.push(entry);
    }
  }
  return picked;
}

/** The recipes as they appear in the Architect's user message (bindings only when the request has a sketch). */
export function formatRecipes(matches: RecipeMatch[], hasSketch = false): string {
  if (!matches.length) return "";
  const blocks = matches.map((m, i) => {
    const { name, durationSec, nodes, connections, macros, bindings } = m.recipe.patch;
    const withBindings = hasSketch && bindings?.length ? { bindings } : {};
    const json = JSON.stringify({ name, durationSec, nodes, connections, macros, ...withBindings });
    const note = hasSketch && m.recipe.sketchId ? " (with a vocal sketch)" : "";
    return `Recipe ${i + 1}: "${m.recipe.prompt}"${note}\n${json}`;
  });
  return [
    "Reference recipes (hand-built patches that pass every gate, retrieved because they resemble this request).",
    "Reuse their layering, routing and parameter ranges where they fit, change whatever the prompt asks for, and copy field names exactly. Do not return a recipe unchanged unless it already is the requested sound.",
    ...blocks,
  ].join("\n\n");
}
