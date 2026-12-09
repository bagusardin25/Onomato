import type { RuntimeSketch } from "@/lib/dsp/runtime";
import { toMono } from "@/lib/analysis/features";
import {
  extractSketch,
  MAX_SKETCH_SEC,
  MIN_SKETCH_SEC,
  toRuntimeSketch,
  trimSilence,
  type VocalSketchV1,
} from "@/lib/vocal/contours";

export interface CapturedSketch {
  sketch: VocalSketchV1;
  runtimeSketch: RuntimeSketch;
  label: string;
  source: "recorded" | "uploaded";
  /** Ephemeral local mono PCM kept strictly in browser memory for replay; never uploaded. */
  localPcm?: { samples: Float32Array; sampleRate: number };
}

export interface MicSession {
  stop: () => Promise<CapturedSketch>;
  cancel: () => void;
  getLevel: () => number; // 0..1 live RMS meter
}

function bufferToMono(buf: AudioBuffer): Float32Array {
  const ch: Float32Array[] = [];
  for (let i = 0; i < buf.numberOfChannels; i++) ch.push(buf.getChannelData(i));
  return toMono(ch);
}

function processDecodedAudio(
  buf: AudioBuffer,
  label: string,
  source: "recorded" | "uploaded",
): CapturedSketch {
  const mono = bufferToMono(buf);
  const trimmed = trimSilence(mono, buf.sampleRate, -45);
  const dur = trimmed.length / buf.sampleRate;
  if (dur < MIN_SKETCH_SEC) {
    throw new Error(
      "Recording was too quiet or shorter than 50 ms. Try speaking a bit closer to the mic.",
    );
  }
  const maxSamples = Math.round(MAX_SKETCH_SEC * buf.sampleRate);
  const clamped = trimmed.length > maxSamples ? trimmed.slice(0, maxSamples) : trimmed;
  const sketch = extractSketch(clamped, buf.sampleRate);
  const runtimeSketch = toRuntimeSketch(sketch);
  return {
    sketch,
    runtimeSketch,
    label,
    source,
    localPcm: { samples: clamped, sampleRate: buf.sampleRate },
  };
}

/** Decode a user-uploaded audio file (WAV/MP3/WebM/OGG) entirely locally in the browser. */
export async function decodeUploadedSketch(file: File): Promise<CapturedSketch> {
  const arrayBuf = await file.arrayBuffer();
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    return processDecodedAudio(decoded, file.name.slice(0, 40), "uploaded");
  } catch {
    throw new Error("Could not decode audio file. Please upload a short WAV, MP3, OGG, or WebM clip.");
  } finally {
    await ctx.close();
  }
}

/**
 * Click-to-start / click-to-stop microphone capture (no press-and-hold required).
 * Raw audio stays strictly in browser memory; only numeric contours leave the device.
 */
export async function startMicCapture(opts: {
  maxSec?: number;
  onAutoStop?: (captured: CapturedSketch) => void;
  onError?: (message: string) => void;
} = {}): Promise<MicSession> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      "Microphone capture is not available in this browser or requires HTTPS. Upload a short audio clip or pick a bundled vocal example instead.",
    );
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: true,
      },
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      throw new Error(
        "Microphone permission was denied. Allow mic access in your browser bar, upload an audio file, or try a bundled vocal sketch example.",
      );
    }
    if (name === "NotFoundError") {
      throw new Error(
        "No microphone was detected. Upload a short audio file or try a bundled vocal sketch example.",
      );
    }
    throw new Error("Could not access microphone. Try uploading an audio file or using a bundled example.");
  }

  const meterCtx = new AudioContext();
  void meterCtx.resume().catch(() => {});
  const sourceNode = meterCtx.createMediaStreamSource(stream);
  const analyser = meterCtx.createAnalyser();
  analyser.fftSize = 512;
  sourceNode.connect(analyser);
  const timeBuf = new Float32Array(analyser.fftSize);

  const mimeCandidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
  const mimeType =
    typeof MediaRecorder !== "undefined"
      ? mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m))
      : undefined;

  let recorder: MediaRecorder;
  try {
    if (typeof MediaRecorder === "undefined") {
      throw new Error("MediaRecorder is not supported in this browser.");
    }
    recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  } catch {
    stream.getTracks().forEach((t) => t.stop());
    void meterCtx.close();
    throw new Error(
      "Browser microphone recording is unsupported here. Upload a short audio file or try a bundled vocal example instead.",
    );
  }
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  let settled = false;
  let cancelled = false;
  let autoTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimer = null;
    }
    stream.getTracks().forEach((t) => t.stop());
    void meterCtx.close();
  };

  const stopPromise = new Promise<CapturedSketch>((resolve, reject) => {
    recorder.onstop = async () => {
      cleanup();
      if (cancelled) {
        reject(new Error("Recording cancelled"));
        return;
      }
      try {
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        const arr = await blob.arrayBuffer();
        const decCtx = new AudioContext();
        try {
          const decoded = await decCtx.decodeAudioData(arr);
          const result = processDecodedAudio(decoded, "Mic vocal imitation", "recorded");
          resolve(result);
        } finally {
          await decCtx.close();
        }
      } catch (e) {
        reject(e instanceof Error ? e : new Error("Failed to process vocal recording."));
      }
    };
    recorder.onerror = () => {
      cleanup();
      reject(new Error("Microphone recording interrupted."));
    };
  });

  recorder.start(50);

  const maxMs = Math.min(MAX_SKETCH_SEC, opts.maxSec ?? MAX_SKETCH_SEC) * 1000;
  autoTimer = setTimeout(() => {
    if (!settled && recorder.state === "recording") {
      settled = true;
      recorder.stop();
      stopPromise.then(
        (res) => opts.onAutoStop?.(res),
        (err) => opts.onError?.(err instanceof Error ? err.message : "Recording failed"),
      );
    }
  }, maxMs);

  return {
    getLevel: () => {
      analyser.getFloatTimeDomainData(timeBuf);
      let s = 0;
      for (let i = 0; i < timeBuf.length; i++) s += timeBuf[i] * timeBuf[i];
      const rms = Math.sqrt(s / timeBuf.length);
      return Math.min(1, rms * 4.5);
    },
    stop: async () => {
      if (!settled && recorder.state === "recording") {
        settled = true;
        recorder.stop();
      }
      return stopPromise;
    },
    cancel: () => {
      cancelled = true;
      settled = true;
      if (recorder.state === "recording") recorder.stop();
      else cleanup();
    },
  };
}
