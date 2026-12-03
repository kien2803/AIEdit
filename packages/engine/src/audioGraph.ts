import type { AudioFx } from "@aiedit/core";

/**
 * Per-clip WebAudio chain (M5). Each media element is tapped once with a
 * MediaElementSource and routed through:
 *
 *   source → gain → lowshelf → peaking → highshelf → compressor → panner → out
 *
 * Gain/pan are smoothed per frame (setTargetAtTime) so keyframed values glide
 * without zipper noise. Falls back transparently when AudioContext is
 * unavailable (headless export uses the plain element volume path).
 */

interface ClipNodes {
  src: MediaElementAudioSourceNode;
  gain: GainNode;
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  comp: DynamicsCompressorNode;
  pan: StereoPannerNode;
}

export class AudioGraph {
  private ctx: AudioContext | null = null;
  private failed = false;
  private nodes = new WeakMap<HTMLMediaElement, ClipNodes>();
  private lastFx = new WeakMap<HTMLMediaElement, string>();

  private ensureCtx(): AudioContext | null {
    if (this.ctx || this.failed) return this.ctx;
    try {
      this.ctx = new AudioContext();
    } catch {
      this.failed = true;
    }
    return this.ctx;
  }

  /** Resume after a user gesture (autoplay policy). Safe to call often. */
  resume(): void {
    void this.ctx?.resume().catch(() => {});
  }

  private ensure(el: HTMLMediaElement): ClipNodes | null {
    const ctx = this.ensureCtx();
    if (!ctx) return null;
    let n = this.nodes.get(el);
    if (n) return n;
    try {
      const src = ctx.createMediaElementSource(el);
      const gain = ctx.createGain();
      const low = ctx.createBiquadFilter();
      low.type = "lowshelf"; low.frequency.value = 200;
      const mid = ctx.createBiquadFilter();
      mid.type = "peaking"; mid.frequency.value = 1000; mid.Q.value = 1;
      const high = ctx.createBiquadFilter();
      high.type = "highshelf"; high.frequency.value = 4000;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = 0; comp.ratio.value = 1; comp.attack.value = 0.01; comp.release.value = 0.25;
      const pan = ctx.createStereoPanner();
      src.connect(gain).connect(low).connect(mid).connect(high).connect(comp).connect(pan).connect(ctx.destination);
      n = { src, gain, low, mid, high, comp, pan };
      this.nodes.set(el, n);
      return n;
    } catch {
      return null; // element already routed or CORS-tainted
    }
  }

  /**
   * Apply the current per-frame audio state. `gain` already includes fades,
   * transitions and the (possibly keyframed) gain value. `fx` key changes
   * trigger node reconfiguration.
   */
  apply(el: HTMLVideoElement, gain: number, pan: number, fx: AudioFx | undefined): boolean {
    const n = this.ensure(el);
    if (!n) return false;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    el.muted = false;
    el.volume = 1;
    n.gain.gain.setTargetAtTime(Math.max(0, Math.min(4, gain)), t, 0.02);
    n.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.03);
    const key = JSON.stringify(fx ?? null);
    if (this.lastFx.get(el) !== key) {
      this.lastFx.set(el, key);
      n.low.gain.value = fx?.eqLow ?? 0;
      n.mid.gain.value = fx?.eqMid ?? 0;
      n.high.gain.value = fx?.eqHigh ?? 0;
      const c = fx?.comp;
      n.comp.threshold.value = c ? c.threshold : 0;
      n.comp.ratio.value = c ? c.ratio : 1;
      n.comp.attack.value = c?.attack ?? 0.01;
      n.comp.release.value = c?.release ?? 0.25;
      // limiter ≈ comp with maxed ratio catching the ceiling
      if (fx?.limiter && !c) {
        n.comp.threshold.value = -0.5;
        n.comp.ratio.value = 20;
      }
    }
    return true;
  }
}
