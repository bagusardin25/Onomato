# Onomato — Build, Calibration & Verification Log

> Engineering log for AI OpenBuild 2026 (Dec 9–11, 2026). Every number below is directly measured from code runs (`vitest`, `import:sketches -- --calibrate-only`, `eval:baseline`, and live browser QA). Nothing is fabricated or rounded up.

---

## 1. Architecture & Key Engineering Decisions

### Client-Orchestrated Closed-Loop Verification (`src/lib/pipeline/loop.ts`)
- **Why verification runs in the browser (`OfflineAudioContext`) while synthesis runs in serverless routes:**
  - Keeps each `/api/generate` and `/api/repair` call a single structured LLM request (bounded by `maxDuration = 60`, initially `AbortSignal.timeout(35_000)` and later updated to a `52_000 ms` failover budget with `30_000 ms` per-attempt timeout in `src/lib/llm/providers.ts`).
  - Guarantees **ground-truth parity**: the PCM buffer measured by Gates B–D is the exact render the user hears and exports.
  - **Privacy by design:** raw microphone audio never leaves the browser. Only the compact numeric `SketchSummary` (`<= 64` downsampled points) is sent to `/api/generate` and `/api/repair`, and `patch.sketch` is stripped before every `/api/repair` call.
- **Macro-Default Parity Fix (caught during Stage 3 integration):**
  - Both `StudioWorkspace.tsx` and the standalone exported ES module (`codegen.ts`) apply `applyMacros(patch)` with default macro positions before rendering.
  - `loop.ts` applies `applyMacros(patch)` *before* running `verifyPatch`, preventing any LLM patch whose default macro `value` accidentally zeroes or clips a parameter from passing gates and breaking on playback.
- **Unfixable Low-SNR Input Guard (Case 15):**
  - When Gate D flags `sketch_snr` (`< 14 dB` envelope dynamic range, e.g., a whispered imitation in a noisy room) and Gates A & B pass, `loop.ts` stops auto-repair early instead of burning 3 LLM repair calls trying to match unreliable room noise.
- **Candidate Preservation & Critic Refinement A/B:**
  - Across repair iterations, `loop.ts` scores every candidate (`pass > buffer > passing gates > passing checks`) and preserves the best renderable candidate if a subsequent repair or Critic refinement regresses deterministic gates.
  - When the optional **2-Stage Blind Audio Critic** scores `< 7` and `!isFundamentalLimit`, `loop.ts` runs 1 targeted refinement pass, re-verifies against Gates A–D, and retains a `beforeRefinement` audio buffer snapshot so users can A/B compare **Before vs. After** directly inside `VerificationPanel`.

---

## 2. Gate D Threshold Calibration Log

### Starting Thresholds (`src/lib/analysis/gates.ts`)
| Check | Starting Threshold | Rationale |
|---|---|---|
| **Dry / Pre-FX Evaluation** | Automatic dry pass (`reverb.wetMix = 0`, `delay.wetMix = 0`) whenever spatial FX are present | Prevents acoustically desired cave tails and slapback echoes from injecting late energy or false secondary onsets into Gate D while Gates B & C still verify the full wet render. |
| **Imitation Clarity (`sketch_snr`)** | Envelope 95th–10th percentile dynamic range `>= 14 dB` | Separates intentional vocal imitations from noisy-room/whispered inputs where onset picking and YIN pitch tracking collapse. |
| **Envelope Match (`envelope`)** | Lag-aligned Pearson `r >= 0.75` within `±50 ms` (`±5` 10 ms frames) | Absorbs minor microphone breath lead-in or synth attack offsets (`-10 ms` to `+20 ms`) without falsely penalizing tight rhythm matches. |
| **Rhythm Match (`rhythm`)** | Onset count within `±1` AND median onset timing error `<= 30 ms` | Tight enough to reject static 1-hit patches on multi-syllable imitations while allowing 1 subtle consonant/breath onset difference. |
| **Pitch Shape (`pitch`)** | Relative-cents Pearson `r >= 0.70` over `>= 8` overlapping voiced frames (only when input `voicedRatio >= 0.3` and a `pitch` binding exists) | Compares *shape* (cents relative to median F0), not absolute register, so a 150 Hz voice cleanly drives a 2.6 kHz laser. Fails explicitly if `< 8` output frames are pitch-trackable (prevents gaming by masking pitch with noise). |

### Baseline Measurements (Synthetic Stand-In Imitations, Dec 9, 2026)
Measured via `npm run import:sketches -- --calibrate-only` (44.1 kHz stereo offline renders through `node-web-audio-api`):

| Case | Sketch Source | Duration / Voiced | Gate D Pass Mode | SNR (dB) | Envelope `r` (lag) | Onsets (out vs in · median err) | Pitch Shape | Gate C / Gate D |
|---|---|---|---|---|---|---|---|---|
| **#7 `vocal-pew`** | `synthetic-stand-in` | 1.50 s · 58% | `dry/pre-FX` | **59.2 dB** (OK) | **r = 0.98** (`-10 ms`) | **3 vs 3 · 0 ms** (OK) | **r = 0.90** over 50 frames (OK) | PASS / **PASS** |
| **#11 `vocal-beatbox-rain`** | `synthetic-stand-in` | 1.36 s · 0% | `dry/pre-FX` | **49.9 dB** (OK) | **r = 0.89** (`-10 ms`) | **4 vs 4 · 0 ms** (OK) | Skipped (0% voiced) | FAIL (`attack` conflict) / **PASS** |
| **#15 `vocal-whisper`** | `synthetic-stand-in` | 1.50 s · 0% | `dry/pre-FX` | **7.2 dB** (FAIL) | r = 0.93 (`0 ms`) | **11 vs 1 · 0 ms** (FAIL) | Skipped (0% voiced) | FAIL / **FAIL** |

### Real Vocal Imitation Calibration (Pending User Recordings)
- Status: **Awaiting 3 recorded clips** (`pew`, `beatbox`, `whisper`). Run `npm run import:sketches -- --pew <file> --beatbox <file> --whisper <file>` once recorded. *(See Section 9 for the latest re-verified synthetic stand-in numbers after Sections 6–7 updates.)*

---

## 3. Evaluation Evidence

### Frozen 30-Prompt Eval Set (`eval/prompts.json`)
- **Dataset:** 30 held-out prompts (6 foley, 6 UI, 6 sci-fi, 6 ambient, 6 abstract), zero verbatim overlap with the 15 Lab presets.
- **Canonical SHA-256 (`promptsSha256`):** `8bb4baf6b2f407f92e89eb5a098fd98e5df33d1401ed9c62c46253c5783756c8`
- **Deterministic Gate C rule coverage:** 22/30 rule-derived targets (`targetSource: "rule"`), 8/30 abstract/open-ended targets (`targetSource: "llm"`).
- **Status:** Committed prior to live runs. A partial live `--critic` run (`13/30` prompts completed before free-tier quota/busy errors) is committed in `eval/results/eval-critic-2026-12-09-14-35.json` (see Section 9); the remaining 17 prompts can be resumed with `npm run eval:run -- --critic --resume`.

### Baseline: Text-Only vs. Text + Vocal Sketch
Measured via `npm run eval:baseline -- --offline-presets` (`eval/results/baseline-presets-2026-12-09.json`):

| Pair | Prompt | Condition | Gate D | Envelope `r` (lag) | Onsets (out/in · med err) | Pitch `r` | Vocal Sketch Gain (`Δ`) |
|---|---|---|---|---|---|---|---|
| **`pew-laser`** | Laser ricochet in a wet cave | Text-Only (`laser-cave`) | **FAIL** | `r = 0.05` (`-50 ms`) | `1/3` (`320 ms`) | skipped | — |
| **`pew-laser`** | Laser ricochet in a wet cave | Text + Vocal (`vocal-pew`) | **PASS** | **`r = 0.98`** (`-10 ms`) | **`3/3` (`0 ms`)** | **`r = 0.95`** (53 frames) | **`Δenv +0.93` · `Δerr -320 ms`** |
| **`beatbox-rain`** | Rain on a tin roof | Text-Only (`rain-tin`) | **FAIL** | `r = 0.12` (`+50 ms`) | `0/4` (`—`) | skipped | — |
| **`beatbox-rain`** | Rain on a tin roof | Text + Vocal (`vocal-beatbox-rain`) | **PASS** | **`r = 0.89`** (`-10 ms`) | **`4/4` (`0 ms`)** | skipped (0% voiced) | **`Δenv +0.77` · `4/4` onsets** |

*(Live LLM baseline via `npm run eval:baseline` runs alongside the 15 Lab traces once `.env.local` Gemini key is added.)*

### Blind Human Listening Test (`/listen` & `eval/listening-test.json`)
- Self-contained browser-rendered protocol verified end to end (`10` 4-choice blind ID items vs. 25% chance + `3` vocal sketch rhythm pairs + 1-click JSON tally export).
- Automatically switches from `1.0-pilot-presets` to `1.0-llm-generated` as soon as `recorded-traces.json` contains real LLM patches.
- Tally aggregator (`npm run eval:listening`) computes exact upper-tail binomial p-values vs. 25% random chance.
- Status: Live at `https://onomato-five.vercel.app/listen`; awaiting responses from 3–5 non-team listeners (`participantCount: 0`).

---

## 4. Measured Export Footprint & Performance (Browser QA, Dec 9, 2026)

- **Standalone JS Export (`Vocal Sketch Laser`, readable unminified default):**
  - Total: **34.0 KB** (`Patch JSON: 3.6 KB` + `Embedded verified runtime: 29.0 KB` + `Wrapper: 1.4 KB`)
  - Compact toggle strips comments & whitespace on demand.
- **Compacted Share URL (`#patch=...`, with quantized vocal sketch):** **2,364 chars** (`<= 4,000` soft cap OK).

---

## 5. Automated Tests, Browser QA & Bugs Caught in Stage 4

### Automated Verification (`npm test`, `typecheck`, `lint`, `build`)
- **Vitest (`npm test`):** **11 test files, 65/65 tests passing** (~2.0s total):
  - `intent-rules.test.ts` (4), `features.test.ts` (6), `gates.test.ts` (4), `vocal.test.ts` (6), `wav-codegen.test.ts` (4), `presets.test.ts` (3), `render-presets.test.ts` (15), `listening-config.test.ts` (3), `api-routes.test.ts` (6), `loop.test.ts` (9), `eval-suite.test.ts` (5).
- **TypeScript (`npm run typecheck`):** 0 errors.
- **ESLint (`npm run lint`):** 0 warnings, 0 errors.
- **Next.js Production Build (`npm run build`):** 9/9 static routes + 4 dynamic API routes compiled cleanly.

### Live Browser & Accessibility QA (Production Server, Desktop `1280×800` + Mobile `375×812`)
- **Console errors:** `0` across `/`, `/lab`, `/listen`.
- **Uncaught page errors:** `0` across `/`, `/lab`, `/listen`.
- **Studio (`/`):** Initial load renders & verifies `Vocal Sketch Laser` (`VERIFIED · PASS`, Gate D `dry/pre-FX`); ARIA rotary knobs (`5 × [role="slider"]`) respond to Arrow & PageUp/Down keys; DSP Signal Graph toggles cleanly between SVG Flow and accessible `<ol>` Text List; Zero-Key Generate surfaces `[FALLBACK]` cleanly without losing the loaded synth; Export Modal (`[role="dialog"]`) displays exact byte & URL breakdowns and closes on `Escape`; mobile `375×812` has `0px` horizontal overflow.
- **Lab (`/lab`):** `Verify All 15 Live in Browser` completes `15/15` (`PASS 10 · LIMIT 3 · GATE FAIL 2`); LLM Traces panel & all 3 Stage 4 evaluation evidence cards render accurately.
- **Listening Test (`/listen`):** Full 10 + 3 blind flow completes cleanly and produces valid anonymous JSON tally matching `ParticipantTallySchema`.

### Bugs Caught & Fixed During Stage 4
1. **Intent rule precedence bug (`src/lib/analysis/intent-rules.ts`):** `\bblast` in `explosion` matched `"blaster"` before the `laser` rule (`\bblaster`), and `\bstep(s)? on` missed `"stepping onto"`. Fixed with `\bblast\b` and `\bstep(s|ping)?\s+on(to)?\b` + unit regression test.
2. **Tally schema mismatch (`src/lib/eval/listening-tally.ts` vs `ListeningTestView.tsx`):** Aligned `ParticipantTallySchema` fields (`protocolVersion`, `completedAt`, `task1.answers`, `task2.answers`) 1:1 with `/listen`'s exported JSON so `npm run eval:listening` validates browser tallies verbatim.
3. **MediaRecorder cleanup & AudioContext resume (`src/lib/vocal/capture.ts`):** Guarded `new MediaRecorder(...)` so unsupported browsers release mic tracks cleanly without leaking the mic indicator, and explicitly resumed the metering `AudioContext` for Firefox/Safari.
4. **Sticky Keyboard Shortcuts popover (`src/components/StudioWorkspace.tsx`):** Browser QA caught that pressing `?` while scrolled down rendered the shortcuts dialog offscreen above the viewport (`y: -565px`). Fixed by anchoring it `sticky top-[60px] z-20` directly under the sticky header.
5. **Accessibility polish:** Added skip-to-content links on `/`, `/lab`, `/listen`; focus-on-open & focus-restore-on-close in `ExportModal.tsx`; `role="img"` on visualizer `<canvas>`.

---

## 6. First Live LLM Runs: Bugs Found & Fixed (Dec 9, 2026, evening)

The first runs with a real Gemini key (instead of the mocked model used by the unit tests) showed that **every live generation failed before the model answered**. Three stacked bugs, each hidden by the one before it:

| # | Symptom (live) | Cause | Fix |
|---|---|---|---|
| 1 | `schema at properties.acousticTarget.properties.durationRangeSec.items must be a boolean or an object` | `z.tuple()` emits array-form `items`, which Gemini's structured output rejects | LLM-facing `durationRangeSec` is a plain array; `toAcousticTarget()` sorts and clamps it into the `[min, max]` tuple afterwards |
| 2 | `The specified schema produces a constraint that has too many states for serving` | Size and range limits (`maxItems`, `maxLength`, `minimum`…) on a node schema with ~60 optional fields exceed Gemini's constrained-decoding budget | LLM-facing schema carries no limits; `finalizeLlmPatchResponse()`, `normalizePatch()` and Gate A enforce them after generation |
| 3 | `No object generated: could not parse the response` (`finishReason: length`) | Gemini counts thinking tokens against `maxOutputTokens`: 1,553 reasoning + 1,232 text tokens hit the 2,800 cap mid-JSON | `PATCH_MAX_OUTPUT_TOKENS = 12000`, `CRITIC_MAX_OUTPUT_TOKENS = 4000`; prompts now ask for only the fields each node type uses |

Regression guard: `tests/llm-schema.test.ts` converts the LLM schema to JSON Schema and fails on any tuple or size/range keyword.

### Model measurements (Architect prompt, "Laser ricochet in a wet cave", free-tier key)

| Model | Result |
|---|---|
| `gemini-3.5-flash` (old default) | timed out at 90 s twice; later `429` — the free tier allows **20 requests/day** for this model |
| `gemini-3.8-flash` | timed out at 90 s |
| `gemini-flash-latest` | `503 high demand` after 3 retries |
| `gemini-2.5-flash` | OK in 4.1 s (6 nodes) |
| `gemini-3.5-flash-lite` | OK in 7.5 s (5 nodes) |

Six-case single-model loop comparison (before the voice-follow pass below): `gemini-3.5-flash-lite` passed 3 of the 4 loops that completed, `gemini-2.5-flash` 1 of 4; the rest hit `503 high demand`. **New default chain:** `gemini-3.5-flash-lite → gemini-2.5-flash → gemini-3.1-flash-lite → gemini-flash-lite-latest`, tried within one 52 s budget, `maxRetries: 0` except on the last model, so a busy model hands over immediately. Free-tier quotas are per model, so the chain also multiplies daily capacity.

### Structural slips the model made repeatedly → deterministic auto-fix (`src/lib/schema/autofix.ts`)

Observed in live output: macro params written as `frequency`, `gain` or `osc1.frequency`; contour bindings aimed at incompatible nodes (`centroid → delay`, `onsets → gain_envelope`); a node named `master`; repairs that renamed nodes but kept old connection IDs. Each cost a full LLM repair round trip and often a second failure. `autoFixPatch()` now repairs these like a compiler's error recovery (alias map per node type, retargeting to the nearest compatible node, renaming `master` without creating cycles, reattaching stranded chains) and reports every change; the Studio trace shows them under "Auto-fixed N structural slips". It changes **nothing** in the 15 hand-authored presets (tested).

### Voice-follow guarantee (`ensureVoiceFollow`)

Live vocal-sketch runs failed Gate D the same way every time: the model designed a single short zap and an envelope that closed after ~0.4 s, so the 2nd and 3rd syllables of "pew… pew-pew" were silent (envelope r = 0.41–0.42, 0–1 onsets vs 3). Following the product's own framing (*text for timbre, voice for shape*), the LLM now designs the timbre and a deterministic pass guarantees the voice drives timing: bind the envelope (shared bus, else each sustained source), extend sustained sources to the imitation's length, hold envelopes on that path open, bind onsets to percussive/grain sources, follow pitch only when ≥ 30% voiced (and drop it below 25%), and flatten a fixed pitch sweep wider than 3 semitones on the pitch-bound source to its geometric centre (a later live run kept a 1414→230 Hz dive through 4 repairs, holding pitch-shape r at 0.29–0.56; replaying that exact output through the pass gives a Gate D pass). `tests/voice-follow.test.ts` reproduces the live failure (Gate D FAIL) and shows the same patch passing Gate D after the pass.

### Voice owns timing in Gate C

The live beatbox + "rain on a tin roof" run failed 4 iterations in a row on Gate C *attack*: the rain rule wants a gradual 20–320 ms onset, the voice-follow pass makes the hits sharp, and every repair undid one to satisfy the other. The same conflict made hand-authored case #11 a documented GATE FAIL. Since the product's rule is *text for timbre, voice for shape*, Gate C now treats duration and attack as informational when a sketch is present (labelled "from voice", with a note that Gate D checks timing) and keeps checking spectral class and character. Case #11 now passes all four gates; the Lab moves from 10 PASS · 3 LIMIT · 2 GATE FAIL to **11 PASS · 3 LIMIT · 1 GATE FAIL** (#15, the whisper sketch, still fails Gate D clarity and rhythm, as designed). The row for #11 in Section 2 above records the earlier result.

The live "sound of the color purple" run failed 4 times on duration (2.18 s vs 3–5 s) because the model kept lengthening the envelope while both oscillators stopped at 0.5 s. Gate C's duration diagnostic now names the source that ends first ("the longest, 'osc1', ends at 0.50 s, so envelopes alone cannot lengthen the sound") or says when the render itself is too short.

### Repair diagnostics

Live repairs oscillated (spectral centroid 731 Hz → 11,276 Hz → …; attack 5 ms → 329 ms → 8 ms). Gate C diagnostics now give a target inside the pass window (e.g. "attackSec about 0.08–0.15 s"; "aim for about 1.3 s") and, for `broadband`, name the missing band and say to add a layer while keeping the bands that pass.

### Perceptual quality check (blind critic on the 15 hand-authored presets)

All presets pass Gates A–C, but the two-stage blind critic (`gemini-2.5-flash`, 16 kHz mono) recognized only **1 of 14** without seeing the prompt (UI chime, 9/10), mean score **3.7/10** (one call hit the rate limit). Gates verify safety and acoustic *shape*; they do not prove a sound is *recognizable*. This is the main open quality problem and is tracked as the next work item; human listening (`/listen`) is the deciding measure, since short sounds are hard to identify blind even for real recordings.

## 7. Sound Quality Pass (Dec 9, 2026, night)

### Game SFX library (`src/lib/presets/library.ts`)

8 hand-built presets where procedural synthesis is strongest: coin pickup, platformer jump, damage hit, magic spell, teleport warp, game-over jingle, bubbles, cartoon punch. All pass Gates A–C with peaks between −3 and −7.5 dBFS, each has 3–4 physical knobs, and they appear in the Studio as a "Game SFX" preset group. Concepts already in the frozen eval (`eval/prompts.json`, e.g. the power-up arpeggio) were left out on purpose so the library cannot leak answers into the eval.

### Bugs found while listening

- **Knobs changed presets before anyone touched them.** Each macro's starting value did not match the parameters the patch was authored with, so loading a preset (and every repair iteration) silently overwrote them. A knob at its starting position is now a no-op, and the starting position is inferred from the authored parameter (`designedPosition`). Test: every preset renders identically with and without its macros applied.
- **The critic heard aliasing users never hear.** Critic audio was downsampled to 16 kHz behind a 12 dB/octave filter, so square-wave and noise harmonics folded back. It is now a Blackman-windowed sinc filter; a test checks that 9 kHz is cut by more than 40 dB.
- **Attack was timed on the loudest hit, not the first.** A bubbles patch failed "transient" with a 746 ms attack because its loudest bubble came last. Features now also measure the rise of the first hit that reaches half the peak, and Gate C uses it for transient and percussive checks (it reports both numbers when they differ).
- **Vocal-pew preset:** moved to a lower register (1.5 kHz FM + 1.96 kHz sine); the zero-key baseline's pitch-shape r went from 0.90 to 0.95.

### Closed-set listening harness (`npm run listen:presets`)

Each preset is rendered as the Studio plays it and Gemini, hearing only the audio, picks 3 labels from 33 (all preset labels + 16 distractors); chance is 3% top-1, 9% top-3. Two controls (siren, phone ring) check the listener. Result with `gemini-2.5-flash`, each sound played twice: controls 2/2 in top 3 (siren top-1); presets **0/17 top-1, 5/17 top-3 (29%, binomial p = 0.015)**; library 3/8, Lab 2/9 (one call hit the daily quota). The listener pulls strongly toward game-sound labels and described a 40–110 Hz punch as a high-pitched chime, so it is used as a coarse alarm only. Human `/listen` results decide.

### Few-shot recipe retrieval (`src/lib/llm/recipes.ts`)

The Architect prompt used to carry two fixed examples copied from Lab prompts ("Wooden chess piece on marble", "Laser ricochet"), which would have let recorded Lab traces copy answers. They are gone. Instead, each request gets the 1–2 hand-built recipes whose tags best match the prompt (IDF-weighted overlap on curated tags and titles, modifier words like "soft" or "distant" ignored, a stemmer that keeps "spring" apart from "sprinkle"). A recipe is never returned for its own prompt. With a sketch, one vocal recipe with contour bindings is always included; text-only requests never see bindings. The Studio trace lists the recipes sent, and `useRecipes: false` turns retrieval off.

First-shot A/B on 6 dev prompts that are not in the eval set (coin collect, spring bounce, fish-tank bubbles, healing spell, boxing punch, robot damage; order alternated; one call per arm failed with 502 busy, so n = 5 each):

| | First-shot gate pass | Critic mean | Blind match |
|---|---|---|---|
| With recipes | 2/5 | 4.8 | 1/5 |
| Without | 0/5 | 4.4 | 1/5 |

The direction is right, but at n = 5 it proves nothing; the frozen 30-prompt eval is the real measure. Live Studio check: "Cartoon spring bounce" (text only) got the jump and bubbles recipes, failed Gate C on its first try (centroid 208 Hz vs "mid") and passed after one repair.

### Tests

16 Vitest files, 101 tests passing; `typecheck`, `lint`, `build` clean.

## 8. Preparing the Live Eval Run (Dec 9, 2026, late night)

Before spending quota on the frozen eval and the Lab traces, the runners were made safe to interrupt:

- **API errors are not model failures.** If a quota or busy error cut a repair loop short, the loop used to keep its best patch and the eval would have counted that prompt as a gate failure. Such prompts are now marked `interrupted` and counted with API errors, and pass rates are over prompts that ran to completion (the old denominator counted API errors as failures).
- **Checkpoint and resume.** `eval:run` writes its result file after every prompt, and `--resume` re-runs only the prompts that did not complete, refusing to mix code versions (git SHA) or prompt sets (SHA-256). `record:traces -- --missing` does the same for Lab traces, and an interrupted case never replaces a completed trace.
- **Stop on repeated errors.** Both runners stop after 3 API errors in a row instead of burning through the remaining prompts.
- **Transparency.** Each result records LLM calls per model (failover is visible) and how many files were uncommitted, and the script warns when the tree is dirty.
- `npm run quota:check` sends one tiny request per model in the chain. Late on Dec 9, all 4 models answered, so the 429 in the listening run was most likely a per-minute limit on audio-heavy requests, not the daily quota.

Budget: with `--critic`, each prompt costs 3–7 LLM calls (1 design, 0–3 repairs, 2 critic stages, at most 1 refinement): 90–210 calls for the eval and 45–105 for the Lab traces, spread over the 4-model chain.

---

## 9. Partial Frozen Eval, Live Demo Run & Pre-Submission Verification (Dec 9–10, 2026)

### Partial 30-Prompt Frozen Eval (`eval/results/eval-critic-2026-12-09-14-35.json`)
First live `--critic` run against `eval/prompts.json` (`promptsSha256: 8bb4baf6…3756c8`, `gitSha: 0e318a2`, 4-model Gemini failover chain):

| Metric | Measured Value |
|---|---|
| Prompts attempted / completed | `19` attempted · **`13/30` completed** (`6` API errors, `3` interrupted by high-demand/quota limits) |
| Categories completed | `foley` 5 (1 → 4 pass) · `ui` 5 (1 → 4 pass) · `scifi` 3 (1 → 1 pass) · `ambient` 0 · `abstract` 0 |
| Iteration-1 gate pass rate | **3/13 (23.1%)** |
| Post-repair gate pass rate | **9/13 (69.2%)** |
| Mean repair iterations / latency | `1.69` repairs · `54.0 s` |
| Remaining gate failures (4 failing completed prompts) | Gate A `0` · Gate B `1` · Gate C `3` · Gate D `0` (text-only prompts skip Gate D) |
| Blind audio critic (`--critic`) | `12` evaluated · **1/12 (8.3%)** blind match |
| Calls per model in failover chain | `gemini-3.1-flash-lite` (20) · `gemini-3.5-flash-lite` (14) · `gemini-2.5-flash` (9) · `gemini-flash-lite-latest` (6) |

The run stopped early under free-tier rate/high-demand limits; the remaining 17 prompts (including `ambient` and `abstract`) can be resumed on the same prompt set with `npm run eval:run -- --critic --resume`.

### Re-Verified Gate D Calibration (`npm run import:sketches -- --calibrate-only`, Dec 10, 2026)
After the Section 6 Gate C timing update and Section 7 `vocal-pew` register update:
- **#7 `vocal-pew`** (`synthetic-stand-in`, 1.50 s, 58% voiced): Gate C **PASS** · Gate D **PASS** (`dry/pre-FX`) · SNR `59.2 dB` · envelope `r = 0.98 (-10 ms)` · `3 vs 3` onsets (`0 ms`) · pitch `r = 0.95` over `53` frames.
- **#11 `vocal-beatbox-rain`** (`synthetic-stand-in`, 1.36 s, 0% voiced): Gate C **PASS** · Gate D **PASS** (`dry/pre-FX`) · SNR `49.9 dB` · envelope `r = 0.89 (-10 ms)` · `4 vs 4` onsets (`0 ms`).
- **#15 `vocal-whisper`** (`synthetic-stand-in`, 1.50 s, 0% voiced): Gate C **PASS** · Gate D **FAIL** (`dry/pre-FX`) · SNR `7.2 dB` (FAIL) · envelope `r = 0.92 (0 ms)` · `9 vs 1` onsets (FAIL).

### Live Deployed Demo Run (`https://onomato-five.vercel.app`, Dec 9, 2026)
Captured directly from the production Vercel deployment for the 2:44 demo video (`https://youtu.be/LTsc_9g2pSI`) and `docs/screenshots/01`–`06`:
- **Input:** 1.32 s three-shot *"pew"* imitation (`3` onsets, `36%` voiced, `59.6 dB` SNR) + `"laser ricochet in a wet cave"`.
- **Self-repair trace:** *Wet Cave Laser Ricochet* (1.62 s), answered by `gemini-3.1-flash-lite` after 2 busy/failed models in the fallback chain. Draft #1 failed Gates C and D (centroid `348 Hz` vs `bright`, `5` vs `3` onsets, pitch `r = 0.15`); Repairs 1/3 and 2/3 still failed Gate D; Repair 3/3 passed **Verified 4/4** in 4 iterations (`67.1 s`): envelope `r = 0.92 (-10 ms)`, `3 vs 3` onsets (`0 ms` median error), pitch `r = 0.99` over `45` frames.
- **Live export footprint:** Standalone ES module **33.8 KB** (`3.1 KB` patch JSON + `29.3 KB` embedded `onomato-runtime.mjs` + `1.4 KB` wrapper); share URL **2,091 chars**.

### Final Pre-Submission Verification (Dec 10, 2026)
- **Automated tests (`npm test`):** **16 Vitest files, 102/102 tests passing** (102nd test added in `4fe427a`).
- **Static checks & build:** `npm run typecheck`, `npm run lint`, and `npm run build` all clean.
- **Repository & secret hygiene:** `demo/captions.srt` synced to the published 2:44 demo video captions; `demo-video/` ignored in `.gitignore`, `eslint.config.mjs`, and `.vercelignore`; zero API keys, tokens, or private data in tracked files, git history, or screenshots.
