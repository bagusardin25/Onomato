# Onomato

> **Make the sound with your mouth. Say what it is. Get a verified synthesizer you own.**

Onomato (from *onomatopoeia*) turns a **vocal imitation** (*"pew-pew"*, *"pshhh"*, *"tk-tk-tk"*) plus a short text description into a live, editable **Web Audio API synthesizer graph**. Your voice sets the timing and pitch shape; your words set the timbre. Text-only prompts work too.

Every patch goes through deterministic acoustic gates, including a **contour match against your own imitation**, and can optionally be reviewed by a **blind** multimodal audio critic. What you get back is a small instrument rather than a fixed audio file: you can tweak it, play variations of it, and export it as a standalone JavaScript module.

Built for [AI OpenBuild 2026](https://ai-openbuild.devpost.com/) (Dec 9–11, 2026).

| | |
|---|---|
| **Live demo** | [onomato-five.vercel.app](https://onomato-five.vercel.app) |
| **Demo video** | [Watch on YouTube (2:44)](https://youtu.be/LTsc_9g2pSI) |
| **Build log** | [`BUILD_LOG.md`](BUILD_LOG.md) |

---

## In one minute

Words are good at describing timbre (*metallic, wet, wooden*) and bad at describing timing: when a sound hits, how its pitch bends, how fast it fades. A voice is the other way round. Sound designers already imitate sounds with their mouths when they explain them, but most tools never listen.

In Onomato you record or upload a short imitation and type a few words. An LLM builds a DSP graph out of 13 node types and decides which part of your voice (envelope, pitch, brightness, onsets) drives which node. The browser renders the graph, measures it, and sends any failed check back to the model as numbers, for up to 3 repair rounds.

You end up with a playable instrument with 4–6 knobs (*Hardness*, *Room Decay*, *Voice Follow*…), a "Play 5 Variations" button for game sounds that shouldn't repeat exactly, and export to `.wav`, a standalone `.js` module or a share URL. We made it for indie game developers, web builders and UI designers who need sound effects they can edit and ship as code without learning DSP terms.

Presets, knobs, the node graph, the 15-case Test & Failure Lab, the blind listening test and all exports work without an API key or login. Raw microphone audio stays in the browser; only a small numeric summary of its contour is sent to the model.

---

## Screenshots

Frames from one recorded run of the live app (Dec 9, 2026), the same run shown in the [demo video](https://youtu.be/LTsc_9g2pSI). Prompt: *"laser ricochet in a wet cave"* plus a three-shot *"pew"* imitation.

<table>
<tr>
<td colspan="2"><img src="docs/screenshots/01-studio-input.jpg" alt="Studio: Record Voice, the text prompt and the measured imitation strip"><br><b>Record and describe.</b> The imitation is analysed in the browser (<i>Local only</i>: 1.32 s, 3 onsets, 36% voiced); a few words set the timbre.</td>
</tr>
<tr>
<td width="62%"><img src="docs/screenshots/02-verified-result.jpg" alt="Verified result with Voice Match, knobs and Gates A–D"><br><b>Verified 4/4.</b> Voice Match overlays your voice (dashed) on the synth output: envelope r = 0.92, 3 vs 3 onsets, median error 0 ms. AI-named knobs on the left, deterministic Gates A–D on the right.</td>
<td width="38%"><img src="docs/screenshots/03-self-repair-trace.jpg" alt="Self-Repair Trace with numeric gate failures"><br><b>Self-repair trace.</b> The first draft failed Gates C and D; every failure goes back to the model as a numeric fix. Repairs 1/3 and 2/3 still failed Gate D, the third passed (4 iterations, 67.1 s).</td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/04-export.jpg" alt="Export dialog: WAV, share URL, patch JSON and standalone ES module"><br><b>Export.</b> WAV, share URL, patch JSON, or a zero-dependency ES module (33.8 KB total) that embeds the same verified runtime.</td>
<td width="50%"><img src="docs/screenshots/06-test-failure-lab.jpg" alt="Test and Failure Lab summary and known failures"><br><b>Test & Failure Lab.</b> 15 cases re-verified live in the browser with no API key: PASS 11 · LIMIT 3 · FAIL 1, known failures shown on purpose.</td>
</tr>
<tr>
<td colspan="2"><img src="docs/screenshots/05-evaluation-evidence.jpg" alt="Measured evaluation evidence: prompt eval, text vs. vocal baseline, blind listening test"><br><b>Measured evidence.</b> Zero-key text vs. vocal baseline on the same imitation: <code>pew-laser</code> text only FAIL, r = 0.05 (1/3 onsets), with the vocal sketch PASS, r = 0.98 (3/3 onsets).</td>
</tr>
</table>

---

## How it works

```mermaid
flowchart LR
    U["Text prompt"] --> RAG["Recipe retrieval: 1–2 closest hand-built patches"]
    RAG --> PLAN["POST /api/generate (structured LLM output)"]
    U --> RULES["Intent rules → acoustic target (browser, deterministic)"]
    V["Vocal imitation (stays in browser)"] --> CX["Contour extraction: envelope, pitch, centroid, onsets"]
    CX -- "numeric summary only" --> PLAN
    PLAN --> SCHEMA["PatchGraphV1 + contour bindings"]
    SCHEMA --> FIX["Deterministic auto-fix + voice-follow pass"]
    FIX --> GATEA["Gate A: schema, DAG and safety bounds"]
    GATEA --> RENDER["OfflineAudioContext render (44.1 kHz)"]
    RENDER --> GATES["Gate B: headroom · Gate C: intent · Gate D: contour match"]
    RULES --> GATES
    CX --> GATES
    GATES -- "FAIL + numeric diagnostic (max 3)" --> REPAIR["POST /api/repair"]
    REPAIR --> SCHEMA
    GATES -- "PASS" --> CRITIC{"Optional 2-stage blind audio critic"}
    CRITIC -- "score < 7 (1 refinement)" --> REPAIR
    CRITIC -- "verified / skipped" --> STUDIO["Studio: play, knobs, variations, export"]
```

**What the model is given, and what is checked deterministically.** The Architect gets the 13 node types, the gate rules and, for each request, the 1–2 hand-built recipes whose tags best match the prompt (IDF-weighted word overlap; a recipe is never returned for its own prompt, so Lab cases cannot be answered by copying). Its output then passes through a deterministic auto-fix (wrong parameter names such as `frequency` → `carrierFreq`, bindings on incompatible nodes, a node called `master`, dangling chains) and, with a vocal sketch, a voice-follow pass that makes sure the voice drives the timing. Both report every change in the Studio trace.

**Why verification runs in the browser.** `OfflineAudioContext` is a browser API, so rendering, contour extraction and every measurement happen client-side. The serverless routes only make short, single structured LLM calls. The buffer the gates measure is the exact buffer you hear and export, and your voice never has to be uploaded.

### Three input modes

1. **Voice + text** (main mode): the imitation drives envelope, pitch shape, brightness and onsets; the text drives timbre and acoustics.
2. **Text only**: full synthesis without a microphone. Gate D is skipped with an explicit reason.
3. **Voice only**: an empty text box never blocks you. One-click timbre chips (*Laser ricochet*, *Metallic chime*, *Crisp percussive hit*, *Windy sci-fi whoosh*) are offered, or the planner matches a clean instrument to the sketch.

### DSP engine (`PatchGraphV1`)

All DSP lives in one self-contained file, [`src/lib/dsp/runtime.ts`](src/lib/dsp/runtime.ts), compiled strictly from JSON (no `eval()`, no audio asset files).

| Sources (6) | Processing and modulation (7) |
|---|---|
| `oscillator` (pitch envelope, detune) | `biquad_filter` (7 types, frequency sweep) |
| `noise` (seeded white / pink / brown / crackle) | `gain_envelope` (time-offset ADSR) |
| `fm_operator` (carrier + modulator) | `waveshaper` (soft / hard clip, fold, bitcrush) |
| `modal_resonator` (wood, metal, glass modes) | `delay` (comb / echo, feedback capped at 0.88) |
| `sub_impact` (pitch-drop transient body) | `reverb` (procedural impulse response) |
| `granular_burst` (seeded micro-events, can follow onsets) | `lfo` (frequency / gain / detune) |
| | `panner` |

Contour bindings map your voice onto the graph deterministically: `envelope` → a gain curve, `pitch` → a detune curve in cents (shape, not register, so a 150 Hz voice can drive a 2.6 kHz laser), `centroid` → filter brightness, `onsets` → retriggers and grain placement. The **Voice Follow** knob scales all of them from 0 to 1.

### Verification gates

| Gate | When | What it checks |
|---|---|---|
| **A: Structure and safety** | Before render | Zod schema, valid node IDs, every source reaches `master`, no zero-delay cycles, clamped bounds (0.05–6 s, 20–20,000 Hz, Q ≤ 25, ≤ 24 nodes), bindings target compatible nodes |
| **B: Audibility and headroom** | On the raw (pre-limiter) render | Not silent (peak ≥ −38 dBFS, −46 for intentionally quiet sounds), no hard clipping, no DC offset, no click at the end |
| **C: Intent** | On the full render | Duration, attack class, spectral class and character class against a target from **deterministic keyword rules**. If no rule matches, the planner's own target is used and labelled `targetSource: "llm"` in the UI. With a vocal sketch, timing (duration, attack) belongs to the voice and is checked in Gate D; Gate C then checks timbre only |
| **D: Contour match** | Only with a vocal sketch | Lag-aligned envelope correlation (r ≥ 0.75 within ±50 ms), onset count (±1) and median timing error (≤ 30 ms), relative pitch-shape correlation (r ≥ 0.70 over ≥ 8 voiced frames), input clarity (≥ 14 dB). Uses a dry render (reverb and delay muted) when spatial effects are present |

Gates C and D do not grade the model against its own claims: Gate C targets come from rules written independently of the LLM, and Gate D compares the output with the user's recording.

**Optional blind audio critic** (Gemini, needs a key): the render is sent as a 16 kHz mono WAV. In the first pass the model hears only the audio and describes it without seeing the prompt. In the second pass it compares that blind description with the prompt and returns a score, a gap diagnosis and concrete DSP fixes. A score below 7 triggers one refinement, and the Studio lets you A/B the before and after.

---

## Features

- **Game SFX library**: 8 hand-built one-click presets where procedural synthesis is strongest (coin pickup, platformer jump, damage hit, magic spell, teleport warp, game-over jingle, bubbles, cartoon punch). Each passes Gates A–C at a matched loudness, has 3–4 physical knobs, and doubles as a retrieval recipe for the model.
- **Studio (`/`)**: vocal sketch recorder (click to start/stop, or upload a file) with level meter and contour preview, prompt bar with provider and BYOK settings, accessible macro knobs, oscilloscope + FFT spectrum + imitation-vs-output contour overlay, SVG signal-flow graph with a text-list view, live gate verdicts and repair timeline.
- **Play 5 Variations**: re-seeds noise and grains and applies small bounded jitter to pitch, filter cutoff and timing.
- **Export**: 44.1 kHz `.wav`, a standalone ES module with `playSound(ctx, macros)` that embeds **the same runtime the gates verified** (with a byte breakdown and an optional compact mode), patch JSON, and a compressed `#patch=...` share URL.
- **Test & Failure Lab (`/lab`)**: 15 playable cases with provenance labels and gate tables, "Verify all 15 live in browser", eval and baseline dashboards, and a recorder for real LLM traces.
- **Blind listening test (`/listen`)**: self-contained, rendered in the participant's browser, with no login or database. Ten 4-choice identification items plus three vocal-rhythm pairs, ending in a copyable anonymous JSON tally.

### Keyboard and accessibility

| Key | Action |
|---|---|
| `Space` | Play / stop (ignored while typing in a field) |
| `↑ ↓ ← →` | Fine knob adjustment (±2%) |
| `PgUp` / `PgDn` | Coarse knob adjustment (±10%) |
| `Home` / `End` | Knob to 0% / 100% |
| `Esc` | Stop / close |
| `?` | Show shortcuts |

Knobs are `role="slider"` with full ARIA values. Every gate verdict is shown as numbers and words (never colour alone), the node graph has a text equivalent, visualizers respect `prefers-reduced-motion`, there are skip links on every page, and playback goes through a master limiter at a conservative starting volume.

---

## Testing and evaluation

Following the organizers' guidance, Onomato is tested on **typical cases, confusing inputs and known failures**. All numbers below are measured; see [`BUILD_LOG.md`](BUILD_LOG.md) for the full log.

### Test & Failure Lab: 15 cases

| Category | Cases |
|---|---|
| **Typical (7)** | Laser ricochet in a wet cave · Footstep on fresh snow · Wooden chess piece on marble · Sci-fi UI confirmation chime · Rain on a tin roof · Retro 8-bit explosion · Vocal sketch *"pew… pew-pew"* + laser |
| **Confusing (4)** | *"The sound of the color purple"* · *"Anxious elevator arriving slightly too late"* · *"Complete silence, then a tiny pin drop"* · Beatbox rhythm + *"rain on a tin roof"* (voice and text disagree) |
| **Known failures (4)** | Intelligible speech (*"Hello world"*) · Solo Stradivarius violin · Coffee shop with 20 distinct conversations · Whispered imitation in a noisy room |

All 15 shipped patches are **hand-authored**, so the engine can be checked without the model; real LLM runs on the same prompts are shown next to them, labelled **LLM-generated**. Headless verification of all 15: **11 PASS · 3 LIMIT · 1 GATE FAIL** (the whisper sketch is too quiet and noisy to follow, and Gate D says so), each matching the case's documented expected outcome.

### Text-only vs text + vocal sketch (offline baseline)

Measured with `npm run eval:baseline -- --offline-presets` ([`eval/results/baseline-presets-2026-12-09.json`](eval/results/baseline-presets-2026-12-09.json)):

| Pair | Condition | Gate D | Envelope r | Onsets (out/in · median error) |
|---|---|---|---|---|
| Laser ricochet | Text only | FAIL | 0.05 | 1/3 · 320 ms |
| Laser ricochet | Text + vocal sketch | **PASS** | **0.98** | **3/3 · 0 ms** (pitch r = 0.95) |
| Rain on a tin roof | Text only | FAIL | 0.12 | 0/4 |
| Rain on a tin roof | Text + vocal sketch | **PASS** | **0.89** | **4/4 · 0 ms** |

### Frozen 30-prompt eval set

[`eval/prompts.json`](eval/prompts.json) holds 30 held-out prompts (6 each of foley, UI, sci-fi, ambient and abstract) with no overlap with the Lab presets, SHA-256 `8bb4baf6…3756c8`. It is committed before the first live run so the list cannot be chosen after seeing results. Every result file records the git SHA (and whether the tree had uncommitted changes), prompts hash, LLM calls per model, per-prompt latency, iteration-1 vs final gate results and repair counts. Pass rates are over prompts that ran to completion: a prompt lost to an API error (quota, busy model, network), including a repair loop cut short by one, is listed as an API error rather than counted as a failure, and `--resume` re-runs exactly those prompts on the same code.

**Partial live `--critic` run** ([`eval/results/eval-critic-2026-12-09-14-35.json`](eval/results/eval-critic-2026-12-09-14-35.json), stopped under free-tier quota/high-demand limits after 19 attempted prompts): **13/30 completed** (5 foley, 5 UI, 3 sci-fi; ambient and abstract not yet reached; 6 API errors, 3 interrupted). Over the 13 completed prompts: **3/13 (23.1%)** passed on iteration 1 → **9/13 (69.2%)** passed after repair (mean 1.69 repairs, 54.0 s; remaining fails: 0 Gate A, 1 Gate B, 3 Gate C), and the blind audio critic matched **1/12 (8.3%)**. The remaining 17 prompts can be resumed with `npm run eval:run -- --critic --resume`.

### Automated listening check (are the presets recognisable?)

The gates check that a sound is safe and has the intended *shape*, but not that people would recognise it. `npm run listen:presets` renders every preset exactly as the Studio plays it and asks Gemini, which hears only the 16 kHz audio, to pick the 3 best labels out of 33 (every preset's label plus 16 common distractors). This is a closed-set identification design, so chance is known: 3% top-1 and 9% top-3. Two control sounds, a siren and a phone ring, check that the listener works at all.

| Run (gemini-2.5-flash, each sound played twice) | Top-1 | Top-3 |
|---|---|---|
| Controls (siren, phone ring) | 1/2 | 2/2 |
| Game SFX library (n = 8) | 0/8 | 3/8 |
| Lab presets (n = 9; one call hit the daily quota) | 0/9 | 2/9 |
| All presets (n = 17) | 0/17 | **5/17 (29%)**, binomial p = 0.015 vs chance |
| Chance | 3% | 9% |

So the presets are recognised above chance in the top 3, but the listener never put the right label first ([result file](eval/results/listening-presets-2026-12-09-gemini-2.5-flash-x2.json)). The automated listener named both controls, but is unreliable on sub-second sounds: it described a punch whose energy sits at 40–110 Hz as "a high-pitched, pleasant chime", and it pulls toward game-sound labels. We use it as a rough warning sign and rely on the human test below. Running it found a real bug: critic audio was downsampled behind a 12 dB/octave filter, so square-wave and noise harmonics folded back as aliasing the critic heard but users never did. It is now a windowed-sinc filter with a test that 9 kHz is cut by more than 40 dB.

### Blind human listening test

`/listen` runs 10 forced-choice identification items (chance = 25%) and 3 vocal-rhythm pairs. `npm run eval:listening` merges the anonymous tallies into [`eval/listening-test.json`](eval/listening-test.json) and computes exact binomial p-values against chance.

*No external human listener responses have been collected yet (`participantCount: 0` in [`eval/listening-test.json`](eval/listening-test.json)); the protocol is live at [`/listen`](https://onomato-five.vercel.app/listen) and ready for 3–5 non-team participants.*

### Automated tests

`npm test` runs **16 Vitest files, 102 tests, all passing**: FFT and feature math (including the anti-alias resampler and first-hit attack timing), all four gates, intent rules, YIN and contour extraction, WAV encoding, the executable JS export, URL compaction, API routes (missing key, rate limit, oversized WAV, invalid JSON, model failover on 503), the closed-loop pipeline with mocked models, the eval suite, a guard that the LLM-facing schema stays within Gemini's structured-output limits, the structural auto-fix, an end-to-end voice-follow check that turns a real failing model output into a Gate D pass, recipe retrieval (including that no recipe is ever returned for its own prompt), the Game SFX library, a check that every preset plays exactly as authored at its default knob positions, and **headless renders of all 15 Lab patches** through `node-web-audio-api`. `typecheck`, `lint` and `build` are clean.

### Measured footprint

- Standalone JS export (live demo *Wet Cave Laser Ricochet*, readable default): **33.8 KB** total = 3.1 KB patch JSON + 29.3 KB embedded verified runtime (`onomato-runtime.mjs`) + 1.4 KB wrapper; compact mode strips comments and whitespace on demand. Tiny fixed-synth generators such as ZzFX are far smaller; Onomato trades size for a readable runtime that matches the verified render exactly.
- Share URL with a quantized vocal sketch: **2,091 characters** on the live demo run (**2,364 characters** on the bundled `vocal-pew` preset; soft cap 4,000).

---

## Limitations

- **Speech, expressive instruments and crowds are out of reach.** Procedural Web Audio has no phoneme model, no bowed-string physics and no semantic chatter. The Lab includes these as expected failures, and the planner and critic show a limitation banner for them.
- **Noisy or whispered imitations are unreliable.** Pitch confidence collapses and onset detection fires on room noise. Gate D reports low input clarity, and the loop stops repairing early instead of chasing noise.
- **The bundled vocal examples are synthetic stand-ins** (generated test signals) until real recordings replace them; the UI labels them as such. Gate D thresholds are starting values to be recalibrated on real voices.
- **Fidelity is lower than text-to-audio models.** We picked sounds you can edit, inspect and export as code over raw realism.
- **Rate limiting is best-effort.** It is an in-memory sliding window per serverless instance (25 requests per 10 minutes per IP on the server key, 60 with your own key), on top of provider quotas. If quotas run out, the app falls back to zero-key mode.
- **One job only**: single sound effects up to 6 seconds. No song composer, no node-wiring editor, no accounts.

---

## Getting started

Requires **Node.js 22+**.

```powershell
npm install
```

```powershell
npm run dev
```

Open http://localhost:3000. Without an API key, everything except live generation, repair and the critic works.

To enable generation, create `.env.local` (or `.env`) in the project root; both are gitignored:

```bash
# At least one provider. Gemini is the default and the only one that powers the audio critic.
GOOGLE_GENERATIVE_AI_API_KEY=...   # or GEMINI_API_KEY
OPENAI_API_KEY=...                 # optional fallback
DEEPSEEK_API_KEY=...               # optional fallback

# Optional model overrides (defaults shown)
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_FALLBACK_MODELS=gemini-2.5-flash,gemini-3.1-flash-lite,gemini-flash-lite-latest
OPENAI_MODEL=gpt-4.1-mini
DEEPSEEK_MODEL=deepseek-flash
```

Each request tries the Gemini models in order, then OpenAI, then DeepSeek, within one 52-second budget. A busy (503), rate-limited, timed-out or unparseable model hands over to the next one immediately instead of retrying. Free-tier Gemini quotas are per model, so the chain also multiplies daily capacity. Users can also paste their own key in the Studio (BYOK); it is sent per request in the `x-byok-key` header and is never stored or logged.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Next.js dev server, production build, production server (dev and build first regenerate the runtime bundle) |
| `npm test` | Run the Vitest suite |
| `npm run typecheck` | `next typegen` + `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm run build:runtime` | Strip types from `runtime.ts` into `public/onomato-runtime.mjs`, the file every JS export embeds |
| `npm run record:traces` | Run the 15 Lab prompts through the real API routes and gates, save to `src/lib/presets/recorded-traces.json` (needs a key; `-- --missing` resumes) |
| `npm run import:sketches` | Import real vocal recordings for cases 7/11/15 and recalibrate Gate D (`-- --calibrate-only` to measure current fixtures) |
| `npm run eval:run` | Run the frozen 30-prompt eval, write to `eval/results/` after every prompt (needs a key; `-- --critic`, `-- --resume`) |
| `npm run quota:check` | Send one tiny request to each Gemini model in the chain and report which can answer now |
| `npm run eval:baseline` | Text-only vs vocal-sketch baseline (`-- --offline-presets` for the zero-key version) |
| `npm run eval:listening` | Merge `/listen` tallies into `eval/listening-test.json` |
| `npm run listen:presets` | Closed-set blind identification of every preset by Gemini, with controls (`-- --set=library`, `-- --repeat=2`, `-- --critic`; needs a key) |

### API routes

| Route | Purpose |
|---|---|
| `POST /api/generate` | Prompt (+ contour summary) → `PatchGraphV1` with bindings |
| `POST /api/repair` | Failed patch + gate diagnostics → repaired patch (iteration ≤ 3) |
| `POST /api/critic` | Two-stage blind audio critic (WAV ≤ 256 KB, Gemini only) |
| `GET /api/health` | Which providers are configured, whether the critic is available |

All AI routes cap `maxDuration` at 60 s, bound output tokens, time out upstream calls, and strip keys from any error message.

---

## Project structure

```text
src/
├── app/
│   ├── page.tsx              # Studio
│   ├── lab/page.tsx          # Test & Failure Lab + eval dashboards
│   ├── listen/page.tsx       # Blind listening test
│   └── api/                  # generate, repair, critic, health
├── components/               # StudioWorkspace, VocalSketchRecorder, MacroRack, AudioVisualizer,
│                             # NodeGraphView, VerificationPanel, ExportModal, FailureLabView, ...
└── lib/
    ├── dsp/                  # runtime.ts (all DSP), player, WAV encoder, JS codegen
    ├── analysis/             # FFT, acoustic features, intent rules, Gates A–D
    ├── vocal/                # mic capture, YIN pitch tracker, contour extraction
    ├── pipeline/             # verify.ts, loop.ts (generate → verify → repair → critic)
    ├── llm/                  # providers + failover, prompts, recipes, schemas, rate limiter
    ├── presets/              # 15 Lab cases, 8 Game SFX presets, vocal sketch fixtures, recorded traces
    ├── eval/                 # eval, baseline and listening-test runners + committed snapshots
    ├── schema/               # patch.ts (PatchGraphV1, defaults, bounds), autofix.ts
    └── share/url-codec.ts    # compressed share URLs
demo/                         # demo video subtitles (captions.srt)
docs/screenshots/             # Studio, repair trace, export, eval and Lab screenshots
eval/                         # frozen prompts, listening-test data, committed results
scripts/                      # runtime build, trace recorder, eval, quota and import tools
tests/                        # Vitest suite (16 files, 102 tests)
BUILD_LOG.md                  # engineering, calibration and verification log
LICENSE                       # MIT License
```

---

## Tech stack

| Layer | Choice |
|---|---|
| Framework | Next.js 16.5 (App Router, Turbopack), React 19.3, TypeScript 6.0 |
| Styling | Tailwind CSS 4.3 |
| AI | Vercel AI SDK 7 with Google Gemini (`gemini-3.5-flash-lite` first, then a fallback chain), OpenAI and DeepSeek providers; structured output validated with Zod 4 |
| Audio | Native Web Audio API (`OfflineAudioContext`, `AnalyserNode`, `ConvolverNode`, `WaveShaperNode`, `MediaRecorder`), HTML canvas, SVG |
| Sharing | lz-string (compressed URL hash); no database, no accounts |
| Tests | Vitest 5, `node-web-audio-api` for headless rendering |
| Hosting | Vercel |

---

## Prior art

- **sfxr / jsfxr / Bfxr and ZzFX**: parameter-based procedural sound effect generators, strong prior art for small code-based sound effects. They are tuned by hand and focus on retro sounds; Onomato starts from language and voice, adds physical primitives (modal resonators, granular bursts, procedural reverb) and verifies every patch automatically.
- **Text-to-audio models** (for example ElevenLabs Sound Effects, Stable Audio Open): high-fidelity audio files that you can't edit, inspect or export as code. Onomato gives up some fidelity to get those.
- **Vocal imitation research**: *VocalSketch* (Cartwright & Pardo, CHI 2015) showed that people communicate sounds well by imitating them. Onomato uses the same idea to drive a synthesizer instead of searching for recordings.

## Credits

- Next.js, React, Tailwind CSS, Zod, Vercel AI SDK, lz-string, Vitest, `node-web-audio-api` (tests only)
- YIN pitch estimation: A. de Cheveigné and H. Kawahara, *"YIN, a fundamental frequency estimator for speech and music"*, JASA, 2002
- Pink noise filter by Paul Kellet; Mulberry32 PRNG
- Model providers: Google Gemini (default and audio critic), OpenAI and DeepSeek (optional fallbacks)

## Built during the event and AI assistance

- **Everything in this repository was built during AI OpenBuild, Dec 9–11, 2026.** The only pre-existing parts are the `create-next-app` scaffold and the open-source packages listed above. No external datasets are used; the eval prompts and Lab cases were written for this project.
- **AI coding & media assistance:** code, tests, documentation, and pre-submission checks were written and reviewed with AI coding assistants (Claude Code and Gemini). In the demo video, the narration is an AI voice (Kokoro TTS), the background music was generated, and the *"pew"* imitation fed to the microphone is also a TTS voice (labelled on screen).
- **AI in the product:** an LLM designs and repairs the DSP graphs and, optionally, critiques the rendered audio. All rendering, measurement and gating is deterministic code.

## Team

We are a team of two.

- **Grady Xiao Yan Lupertama**, research and brainstorming: looked into the problem and existing tools, and worked out with Bagus what Onomato should be and do.
- **Bagus Ardin Prayoga** ([@bagusardin25](https://github.com/bagusardin25)), execution: turned that into the working app (with the AI coding assistants mentioned above), from the Studio, DSP engine, generate-and-repair loop and gates to the tests, the deployment and the demo video.

## License

Released under the [MIT License](LICENSE).
