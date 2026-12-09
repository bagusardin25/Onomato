import {
  LAB_CASES,
  resolveCasePatch,
  resolveRecordedLlmPatch,
  type SketchId,
} from "@/lib/presets/catalog";
import type { Patch } from "@/lib/dsp/runtime";
import type { PatchInput } from "@/lib/schema/patch";

export interface BlindIdItem {
  id: string;
  caseId: string;
  correctPrompt: string;
  distractors: [string, string, string];
  category: "foley" | "ui" | "scifi" | "ambient" | "abstract";
}

export interface RhythmPairItem {
  id: string;
  caseId: string;
  sketchId: SketchId;
  prompt: string;
  imitationLabel: string;
}

export const LISTENING_PROTOCOL_VERSION = "1.0-pilot-presets";

/**
 * 10 forced-choice blind identification items (1 true prompt + 3 plausible distractors = 25% chance).
 * Ships with bundled verified presets for Stage 1c QA; Stage 4 swaps in 10 LLM-generated patches.
 */
export const BLIND_ID_ITEMS: BlindIdItem[] = [
  {
    id: "q1",
    caseId: "laser-cave",
    correctPrompt: "Laser ricochet in a wet cave",
    distractors: [
      "Glass bottle shattering on tile",
      "Police siren fading in the distance",
      "Electric arc welding sparks",
    ],
    category: "scifi",
  },
  {
    id: "q2",
    caseId: "snow-footstep",
    correctPrompt: "Footstep on fresh snow",
    distractors: [
      "Paper bag being crumpled quickly",
      "Heavy wooden door slamming shut",
      "Campfire crackling softly",
    ],
    category: "foley",
  },
  {
    id: "q3",
    caseId: "wood-chess",
    correctPrompt: "Wooden chess piece placed on a marble board",
    distractors: [
      "Metal coin spinning on concrete",
      "Basketball bouncing in a gym",
      "Water droplet falling into a sink",
    ],
    category: "foley",
  },
  {
    id: "q4",
    caseId: "ui-chime",
    correctPrompt: "Sci-fi UI confirmation chime",
    distractors: [
      "Subway brake screech at a station",
      "Mechanical keyboard typing burst",
      "Low warning foghorn blast",
    ],
    category: "ui",
  },
  {
    id: "q5",
    caseId: "rain-tin",
    correctPrompt: "Rain on a tin roof",
    distractors: [
      "Diesel truck engine idling",
      "Wind howling through a canyon",
      "Bacon sizzling in a cast-iron pan",
    ],
    category: "ambient",
  },
  {
    id: "q6",
    caseId: "retro-explosion",
    correctPrompt: "Retro 8-bit explosion",
    distractors: [
      "Acoustic snare drum rimshot",
      "Champagne cork popping",
      "Spaceship warp hum",
    ],
    category: "scifi",
  },
  {
    id: "q7",
    caseId: "vocal-pew",
    correctPrompt: "Laser ricochet (following a 3-beat vocal imitation)",
    distractors: [
      "Three knocks on a hollow door",
      "Car horn honking twice in traffic",
      "Bird chirping in a forest",
    ],
    category: "scifi",
  },
  {
    id: "q8",
    caseId: "color-purple",
    correctPrompt: "The sound of the color purple",
    distractors: [
      "Sharp broken glass crunching underfoot",
      "Fast typewriter carriage return",
      "Metallic hammer hitting an anvil",
    ],
    category: "abstract",
  },
  {
    id: "q9",
    caseId: "anxious-elevator",
    correctPrompt: "Anxious elevator arriving slightly too late",
    distractors: [
      "Ocean waves crashing on a beach",
      "Clock ticking steadily in a quiet room",
      "Bicycle bell ringing on a street",
    ],
    category: "abstract",
  },
  {
    id: "q10",
    caseId: "pin-drop",
    correctPrompt: "Complete silence, then a tiny pin drop",
    distractors: [
      "Thunderclap shaking a window",
      "Soda can opening with a fizz",
      "Heavy iron gate creaking open",
    ],
    category: "foley",
  },
];

export const RHYTHM_PAIR_ITEMS: RhythmPairItem[] = [
  {
    id: "r1",
    caseId: "vocal-pew",
    sketchId: "pew",
    prompt: "Laser ricochet",
    imitationLabel: "“pew… pew-pew” (3 vocal chirps)",
  },
  {
    id: "r2",
    caseId: "vocal-beatbox-rain",
    sketchId: "beatbox",
    prompt: "Rain on a tin roof",
    imitationLabel: "“boots-tk-boots-tk” (4 rhythmic hits)",
  },
  {
    id: "r3",
    caseId: "vocal-whisper",
    sketchId: "whisper",
    prompt: "Laser ricochet (noisy/whispered control)",
    imitationLabel: "Whispered imitation in a noisy room",
  },
];

/** Deterministic seeded Fisher-Yates shuffle for fair randomized 4-choice options. */
export function shuffledOptions(item: BlindIdItem, seed: number): string[] {
  const arr = [item.correctPrompt, ...item.distractors];
  let s = seed >>> 0;
  for (let i = arr.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function getListeningCase(caseId: string) {
  return LAB_CASES.find((c) => c.id === caseId);
}

/**
 * Resolve the audio patch for a listening test item:
 * automatically uses the real recorded LLM-generated patch when available in
 * src/lib/presets/recorded-traces.json, falling back to the verified pilot preset.
 */
export function resolveListeningPatch(caseId: string): {
  patch: Patch | PatchInput;
  origin: "llm-generated" | "hand-authored";
} | null {
  const c = getListeningCase(caseId);
  if (!c) return null;
  const llm = resolveRecordedLlmPatch(c);
  if (llm) return { patch: llm, origin: "llm-generated" };
  return { patch: resolveCasePatch(c), origin: "hand-authored" };
}

export function getListeningProtocolMeta() {
  const llmCount = BLIND_ID_ITEMS.filter((item) => {
    const c = getListeningCase(item.caseId);
    return Boolean(c?.trace?.patch);
  }).length;
  const version =
    llmCount === BLIND_ID_ITEMS.length
      ? "1.0-llm-generated"
      : llmCount > 0
        ? "1.0-mixed-llm-presets"
        : LISTENING_PROTOCOL_VERSION;
  return {
    version,
    llmCount,
    total: BLIND_ID_ITEMS.length,
  };
}
