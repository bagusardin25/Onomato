import { createSafeOutput } from "./runtime";

export interface PlaybackState {
  playing: boolean;
  progress: number; // 0..1
  durationSec: number;
}

/**
 * Browser AudioContext playback controller with safety limiter, analyser tap,
 * clean interruption on retrigger, and conservative initial volume.
 */
export class StudioPlayer {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private volume = 0.75;
  private rafId: number | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private sequenceCancelled = false;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      const limiter = createSafeOutput(this.ctx, 1);
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.75;
      this.masterGain.connect(this.analyser);
      this.analyser.connect(limiter);
    }
    return this.ctx;
  }

  async resume(): Promise<AudioContext> {
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    return ctx;
  }

  getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  getVolume(): number {
    return this.volume;
  }

  setVolume(next: number): void {
    this.volume = Math.max(0, Math.min(1, next));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
  }

  stop(cancelSequence = true): void {
    if (cancelSequence) this.sequenceCancelled = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stopTimer !== null) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        /* ignore already stopped */
      }
      this.activeSource = null;
    }
  }

  /** Play an already-verified rendered AudioBuffer (exact parity with Gates B–D). */
  async playBuffer(
    buffer: AudioBuffer,
    onProgress?: (state: PlaybackState) => void,
    internalSequence = false,
  ): Promise<void> {
    this.stop(!internalSequence);
    const ctx = await this.resume();
    if (!this.masterGain) return;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.masterGain);
    this.activeSource = src;

    const startTime = ctx.currentTime + 0.01;
    const durationSec = buffer.duration;

    const tick = () => {
      if (this.activeSource !== src) return;
      const elapsed = Math.max(0, ctx.currentTime - startTime);
      const progress = durationSec > 0 ? Math.min(1, elapsed / durationSec) : 1;
      onProgress?.({ playing: true, progress, durationSec });
      if (progress < 1) {
        this.rafId = requestAnimationFrame(tick);
      }
    };

    return new Promise<void>((resolve) => {
      src.onended = () => {
        if (this.activeSource === src) {
          this.activeSource = null;
          if (this.rafId !== null) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
          }
          onProgress?.({ playing: false, progress: 0, durationSec });
        }
        resolve();
      };
      src.start(startTime);
      this.rafId = requestAnimationFrame(tick);
    });
  }

  /** Play a sequence of buffers (e.g., "Play 5 Variations") with a crisp gap between hits. */
  async playSequence(
    buffers: AudioBuffer[],
    opts: {
      gapMs?: number;
      onItemStart?: (index: number, total: number) => void;
      onProgress?: (state: PlaybackState) => void;
      onComplete?: () => void;
    } = {},
  ): Promise<void> {
    this.stop(true);
    this.sequenceCancelled = false;
    const gapMs = opts.gapMs ?? 160;
    for (let i = 0; i < buffers.length; i++) {
      if (this.sequenceCancelled) break;
      opts.onItemStart?.(i, buffers.length);
      await this.playBuffer(buffers[i], opts.onProgress, true);
      if (this.sequenceCancelled || i === buffers.length - 1) break;
      await new Promise<void>((resolve) => {
        this.stopTimer = setTimeout(resolve, gapMs);
      });
    }
    opts.onComplete?.();
  }

  dispose(): void {
    this.stop(true);
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.masterGain = null;
      this.analyser = null;
    }
  }
}
