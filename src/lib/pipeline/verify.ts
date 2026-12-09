import { renderOffline, type Patch } from "@/lib/dsp/runtime";
import { normalizePatch, type AcousticTarget } from "@/lib/schema/patch";
import { detectLimits, inferIntent, type LimitResult } from "@/lib/analysis/intent-rules";
import {
  gateA,
  hasSpatialFx,
  toDryPatch,
  verifyRender,
  type VerificationReport,
} from "@/lib/analysis/gates";

export interface VerifyOptions {
  prompt: string;
  declaredTarget?: AcousticTarget | null;
  sampleRate?: number;
  voiceFollow?: number;
}

export interface VerifyPipelineResult {
  patch: Patch | null;
  buffer: AudioBuffer | null;
  channels: Float32Array[] | null;
  dryChannels: Float32Array[] | null;
  report: VerificationReport;
  clamps: string[];
  limits: LimitResult;
}

function bufferToChannels(buffer: AudioBuffer): Float32Array[] {
  const out: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    out.push(new Float32Array(buffer.getChannelData(c)));
  }
  return out;
}

/**
 * Full deterministic verification pipeline:
 * normalize -> Gate A -> offline render (+ dry pre-FX pass when Gate D & reverb/delay apply) -> Gates B-D.
 */
export async function verifyPatch(
  input: unknown,
  opts: VerifyOptions,
): Promise<VerifyPipelineResult> {
  const sampleRate = opts.sampleRate ?? 44100;
  const intent = inferIntent(opts.prompt);
  const limits = detectLimits(opts.prompt);
  const target = intent.target ?? opts.declaredTarget ?? null;
  const targetSource: "rule" | "llm" | "none" = intent.target
    ? "rule"
    : opts.declaredTarget
      ? "llm"
      : "none";

  const norm = normalizePatch(input);
  if (!norm.patch) {
    const failedA = {
      gate: "A" as const,
      title: "Structure & safety",
      pass: false,
      skipped: false,
      checks: [
        {
          id: "schema",
          label: "Patch schema",
          pass: false,
          measured: `${norm.errors.length} schema error(s)`,
          expected: "valid PatchGraphV1",
        },
      ],
      diagnostics: norm.errors,
    };
    return {
      patch: null,
      buffer: null,
      channels: null,
      dryChannels: null,
      report: {
        pass: false,
        gates: [failedA],
        features: null,
        targetSource,
        target,
        ruleId: intent.ruleId,
      },
      clamps: norm.clamps,
      limits,
    };
  }

  const patch = norm.patch;
  const aRes = gateA(patch, norm.clamps);
  if (!aRes.pass) {
    return {
      patch,
      buffer: null,
      channels: null,
      dryChannels: null,
      report: {
        pass: false,
        gates: [aRes],
        features: null,
        targetSource,
        target,
        ruleId: intent.ruleId,
      },
      clamps: norm.clamps,
      limits,
    };
  }

  const buffer = await renderOffline(patch, { sampleRate, voiceFollow: opts.voiceFollow });
  const channels = bufferToChannels(buffer);

  let dryChannels: Float32Array[] | null = null;
  if (patch.sketch && hasSpatialFx(patch)) {
    const dryBuf = await renderOffline(toDryPatch(patch), {
      sampleRate,
      voiceFollow: opts.voiceFollow,
    });
    dryChannels = bufferToChannels(dryBuf);
  }

  const report = verifyRender(patch, channels, sampleRate, {
    gateA: aRes,
    target,
    targetSource,
    ruleId: intent.ruleId,
    quiet: intent.quiet,
    loop: intent.loop,
    dryChannels: dryChannels ?? undefined,
  });

  return {
    patch,
    buffer,
    channels,
    dryChannels,
    report,
    clamps: norm.clamps,
    limits,
  };
}
