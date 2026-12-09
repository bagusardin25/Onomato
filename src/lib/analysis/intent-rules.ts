import type { AcousticTarget } from "@/lib/schema/patch";

/**
 * Deterministic keyword → acoustic target rules. These are independent of the LLM,
 * so Gate C is not the model grading its own homework. Order matters: the first
 * matching rule wins, so more specific rules come first.
 */
export interface IntentRule {
  id: string;
  pattern: RegExp;
  target: AcousticTarget;
}

export const INTENT_RULES: IntentRule[] = [
  { id: "pin_drop", pattern: /\bpin\s*drop|\bpin falling/i, target: { durationRangeSec: [0.05, 2.5], attackClass: "transient", spectralClass: "bright", characterClass: "percussive" } },
  { id: "footstep", pattern: /\bfootstep|\bfoot\s*step|\bstep(s|ping)?\s+on(to)?\b|\bwalking on/i, target: { durationRangeSec: [0.08, 0.9], attackClass: "transient", spectralClass: "broadband", characterClass: "percussive" } },
  { id: "explosion", pattern: /\bexplosion|\bexplode|\bblast\b|\bboom\b|\bdetonat/i, target: { durationRangeSec: [0.5, 5], attackClass: "transient", spectralClass: "broadband", characterClass: "noisy" } },
  { id: "laser", pattern: /\blaser|\bpew\b|\bblaster|\bzap\b|\bray gun/i, target: { durationRangeSec: [0.1, 2.5], attackClass: "transient", spectralClass: "bright", characterClass: "tonal" } },
  { id: "chime", pattern: /\bchime|\bbell\b|\bding\b|\bconfirm(ation)?\b|\bnotification|\bsuccess sound/i, target: { durationRangeSec: [0.25, 3.5], attackClass: "transient", spectralClass: "bright", characterClass: "tonal" } },
  { id: "rain", pattern: /\brain\b|\braindrop|\bdrizzle|\bdownpour/i, target: { durationRangeSec: [1, 6], attackClass: "medium", spectralClass: "broadband", characterClass: "noisy" } },
  { id: "wind", pattern: /\bwind\b|\bgust|\bbreeze|\bhowl/i, target: { durationRangeSec: [1, 6], attackClass: "swell", spectralClass: "broadband", characterClass: "noisy" } },
  { id: "thunder", pattern: /\bthunder|\brumble/i, target: { durationRangeSec: [1, 6], attackClass: "medium", spectralClass: "sub_dark", characterClass: "noisy" } },
  { id: "knock_wood", pattern: /\bwood(en)?\b.*\b(knock|tap|hit|piece|block|marble)|\bknock|\bchess/i, target: { durationRangeSec: [0.05, 1.5], attackClass: "transient", spectralClass: "mid", characterClass: "percussive" } },
  { id: "metal_hit", pattern: /\bmetal|\bpipe\b|\banvil|\bclang|\bgong|\bcoin/i, target: { durationRangeSec: [0.2, 5], attackClass: "transient", spectralClass: "bright", characterClass: "tonal" } },
  { id: "glass", pattern: /\bglass|\bclink|\bcrystal/i, target: { durationRangeSec: [0.1, 3], attackClass: "transient", spectralClass: "bright", characterClass: "tonal" } },
  { id: "door", pattern: /\bdoor\b|\bslam/i, target: { durationRangeSec: [0.2, 3], attackClass: "transient", spectralClass: "mid", characterClass: "hybrid" } },
  { id: "click_ui", pattern: /\bclick\b|\bbutton\b|\btap\b|\btoggle|\bswitch\b|\bui\b/i, target: { durationRangeSec: [0.02, 0.6], attackClass: "transient", spectralClass: "mid", characterClass: "percussive" } },
  { id: "whoosh", pattern: /\bwhoosh|\bswoosh|\bswish|\bpass(ing)? by/i, target: { durationRangeSec: [0.3, 3], attackClass: "swell", spectralClass: "broadband", characterClass: "noisy" } },
  { id: "engine", pattern: /\bengine|\bmotor|\bhum\b|\bdrone/i, target: { durationRangeSec: [1, 6], attackClass: "medium", spectralClass: "sub_dark", characterClass: "hybrid" } },
  { id: "water", pattern: /\bbubble|\bwater|\bsplash|\bdrip/i, target: { durationRangeSec: [0.1, 6], attackClass: "transient", spectralClass: "mid", characterClass: "hybrid" } },
  { id: "fire", pattern: /\bfire\b|\bcrackl|\bcampfire/i, target: { durationRangeSec: [1, 6], attackClass: "medium", spectralClass: "broadband", characterClass: "noisy" } },
  { id: "retro", pattern: /\b8-?bit|\bchiptune|\bretro game|\barcade/i, target: { durationRangeSec: [0.1, 3], attackClass: "transient", spectralClass: "mid", characterClass: "hybrid" } },
  { id: "alarm", pattern: /\balarm|\bsiren|\bbeep\b/i, target: { durationRangeSec: [0.3, 6], attackClass: "transient", spectralClass: "mid", characterClass: "tonal" } },
];

export interface IntentResult {
  target: AcousticTarget | null;
  ruleId: string | null;
  quiet: boolean;
  loop: boolean;
}

const QUIET = /\bwhisper|\btiny\b|\bfaint|\bquiet|\bsoft\b|\bdistant|\bpin\s*drop|\bbarely/i;
const LOOP = /\bloop|\bdrone|\bseamless|\bambien(ce|t)|\bconstant|\bcontinuous|\bhum\b/i;

export function inferIntent(prompt: string): IntentResult {
  const rule = INTENT_RULES.find((r) => r.pattern.test(prompt)) ?? null;
  return {
    target: rule ? rule.target : null,
    ruleId: rule ? rule.id : null,
    quiet: QUIET.test(prompt),
    loop: LOOP.test(prompt),
  };
}

export interface LimitResult {
  isLikelyLimit: boolean;
  kind: "speech" | "acoustic_instrument" | "semantic_crowd" | null;
  reason: string;
}

/** Prompts procedural DSP cannot honestly fulfil. Shown as a limitation banner. */
export function detectLimits(prompt: string): LimitResult {
  if (/\b(saying|says|speak|speaking|spoken|talk(ing)?|pronounc|sing(ing|s)?|lyrics|word(s)? ["'“])|\bvoice (clearly )?say/i.test(prompt)) {
    return { isLikelyLimit: true, kind: "speech", reason: "Intelligible speech or singing needs articulatory/phoneme models. Procedural Web Audio can only approximate vowel-like formants." };
  }
  if (/\b(conversations?|chatter|people talking|crowd talking|distinct voices)\b/i.test(prompt)) {
    return { isLikelyLimit: true, kind: "semantic_crowd", reason: "Distinct human conversations cannot be synthesized from noise and oscillators; only a generic murmur bed is possible." };
  }
  if (/\b(violin|viola|cello|stradivarius|orchestra|symphony|piano sonata|saxophone|trumpet solo|bach|mozart|beethoven)\b/i.test(prompt)) {
    return { isLikelyLimit: true, kind: "acoustic_instrument", reason: "Expressive acoustic instruments (bowing, breath, articulation) are far beyond simple oscillators and modal filters; results sound synthetic." };
  }
  return { isLikelyLimit: false, kind: null, reason: "" };
}
