import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OfflineAudioContext } from "node-web-audio-api";
import { generateModule, measureModuleSize } from "@/lib/dsp/codegen";
import { applyVariation, renderOffline } from "@/lib/dsp/runtime";
import { encodeCriticWav, encodeWav } from "@/lib/dsp/wav";
import { LAB_CASES, resolveCasePatch } from "@/lib/presets/catalog";
import { normalizePatch } from "@/lib/schema/patch";
import {
  decodeShare,
  encodeShare,
  MAX_RECOMMENDED_URL_CHARS,
  measureShareHash,
} from "@/lib/share/url-codec";

(globalThis as unknown as { OfflineAudioContext: typeof OfflineAudioContext }).OfflineAudioContext =
  OfflineAudioContext;

describe("WAV encoding, URL sharing, PRNG determinism & standalone JS export", () => {
  it("writes a valid RIFF/WAVE PCM16 header and bounded 16 kHz critic WAV", () => {
    const sr = 44100;
    const len = sr * 6; // max 6s duration
    const ch = new Float32Array(len);
    for (let i = 0; i < len; i++) ch[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
    const wav = encodeWav([ch, ch], sr);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe("WAVE");
    expect(String.fromCharCode(...wav.slice(12, 16))).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(2); // stereo
    expect(view.getUint32(24, true)).toBe(sr);
    expect(view.getUint16(34, true)).toBe(16); // 16-bit

    const criticWav = encodeCriticWav([ch, ch], sr);
    const cView = new DataView(criticWav.buffer, criticWav.byteOffset, criticWav.byteLength);
    expect(cView.getUint16(22, true)).toBe(1); // mono
    expect(cView.getUint32(24, true)).toBe(16000);
    // Must stay comfortably below the 256 KB server payload cap even at max 6s duration
    expect(criticWav.byteLength).toBeLessThan(256 * 1024);
  });

  it("compacts vocal sketches cleanly in share URLs and round-trips", () => {
    const vocalCase = LAB_CASES.find((c) => c.id === "vocal-pew")!;
    const patch = normalizePatch(resolveCasePatch(vocalCase)).patch!;
    // Stress test with a full 6-second 600-frame sketch
    const longPatch = {
      ...patch,
      durationSec: 6,
      sketch: {
        hopSec: 0.01,
        durationSec: 6,
        envelope: Array.from({ length: 600 }, (_, i) => Math.abs(Math.sin(i / 25))),
        pitchCents: Array.from({ length: 600 }, (_, i) => (i % 5 === 0 ? null : Math.sin(i / 15) * 400)),
        centroidCents: Array.from({ length: 600 }, (_, i) => Math.cos(i / 20) * 600),
        onsetsSec: [0.06, 0.68, 1.06, 2.4, 4.1],
      },
    };
    const state = { v: 1 as const, prompt: vocalCase.prompt, patch: longPatch, macros: { pitch: 0.5 }, voiceFollow: 0.85 };
    const { hash, length, withinSoftCap } = measureShareHash(state);
    expect(length).toBeLessThanOrEqual(MAX_RECOMMENDED_URL_CHARS);
    expect(withinSoftCap).toBe(true);

    const decoded = decodeShare(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.prompt).toBe(vocalCase.prompt);
    expect(decoded!.patch.sketch!.envelope.length).toBeLessThanOrEqual(128);
    expect(decoded!.voiceFollow).toBe(0.85);
    expect(encodeShare(state).length).toBeGreaterThan(20);
  });

  it("renders identically for the same seed and differs across variation seeds", async () => {
    const snowCase = LAB_CASES.find((c) => c.id === "snow-footstep")!;
    const patch = normalizePatch(resolveCasePatch(snowCase)).patch!;
    const bufA = await renderOffline(patch);
    const bufB = await renderOffline(patch);
    const chA = bufA.getChannelData(0);
    const chB = bufB.getChannelData(0);
    let maxDiff = 0;
    for (let i = 0; i < chA.length; i++) maxDiff = Math.max(maxDiff, Math.abs(chA[i] - chB[i]));
    expect(maxDiff).toBe(0);

    const varied = applyVariation(patch, 99991, 1);
    const bufV = await renderOffline(varied);
    const chV = bufV.getChannelData(0);
    let varDiff = 0;
    for (let i = 0; i < Math.min(chA.length, chV.length); i++) {
      varDiff = Math.max(varDiff, Math.abs(chA[i] - chV[i]));
    }
    expect(varDiff).toBeGreaterThan(0.01);
  });

  it("generates a standalone ES module whose playSound() runs cleanly in node-web-audio-api", async () => {
    const runtimeSource = readFileSync(resolve(process.cwd(), "public/onomato-runtime.mjs"), "utf8");
    const laserCase = LAB_CASES.find((c) => c.id === "laser-cave")!;
    const patch = normalizePatch(resolveCasePatch(laserCase)).patch!;

    const readable = generateModule(patch, runtimeSource, { prompt: laserCase.prompt });
    const compact = generateModule(patch, runtimeSource, { prompt: laserCase.prompt, compact: true });
    expect(readable).toContain("export function playSound");
    expect(readable).not.toContain("playFoley");

    const sizeFull = measureModuleSize(patch, runtimeSource, { prompt: laserCase.prompt });
    const sizeCompact = measureModuleSize(patch, runtimeSource, { prompt: laserCase.prompt, compact: true });
    expect(sizeFull.totalBytes).toBe(sizeFull.patchBytes + sizeFull.runtimeBytes + sizeFull.wrapperBytes);
    expect(sizeCompact.totalBytes).toBeLessThan(sizeFull.totalBytes);

    // Import and execute the exported module dynamically using an offline context
    const dataUrl = `data:text/javascript;base64,${Buffer.from(compact, "utf8").toString("base64")}`;
    const mod = (await import(/* @vite-ignore */ dataUrl)) as {
      playSound: (ctx: OfflineAudioContext, macros?: Record<string, number>) => { sourceCount: number };
      PATCH: typeof patch;
    };
    expect(mod.PATCH.name).toBe(patch.name);

    const ctx = new OfflineAudioContext(2, Math.ceil(44100 * 1.2), 44100);
    const info = mod.playSound(ctx, { pitch: 0.6 });
    expect(info.sourceCount).toBeGreaterThan(0);
    const rendered = await ctx.startRendering();
    const samples = rendered.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
    expect(peak).toBeGreaterThan(0.02);
  });
});
