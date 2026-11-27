import { ticks, type TimeTicks } from "@aiedit/core";
import type { FrameStat } from "./scenes.js";

/**
 * Frame sampling — browser layer. Seeks a dedicated <video> element to N
 * source positions, captures each to a canvas, computes luma + a 16-bucket
 * histogram (for scene detection) and a small JPEG (for vision/UI).
 */

export interface FrameSample extends FrameStat {
  dataUrl: string;
}

const HIST_BINS = 16;
const SAMPLE_W = 64;   // stats resolution
const THUMB_W = 320;   // vision/UI thumbnail width

export interface SampleOptions {
  /** Max frames to sample. Default 24. */
  maxFrames?: number;
  /** Per-seek timeout ms. */
  seekTimeoutMs?: number;
}

export async function sampleVideoFrames(
  sourceUrl: string,
  durationTicks: TimeTicks,
  opts: SampleOptions = {},
): Promise<FrameSample[]> {
  const max = opts.maxFrames ?? 24;
  const timeout = opts.seekTimeoutMs ?? 5000;
  const durS = ticks.toSeconds(durationTicks);
  if (durS <= 0) return [];

  const el = document.createElement("video");
  el.muted = true;
  el.preload = "auto";
  el.crossOrigin = "anonymous";
  el.src = sourceUrl;

  try {
    await new Promise<void>((res, rej) => {
      el.onloadedmetadata = () => res();
      el.onerror = () => rej(new Error("cannot load video for sampling"));
      setTimeout(() => rej(new Error("metadata timeout")), timeout);
    });
    if (!el.videoWidth) return [];

    // even spacing; skip exact 0/end (often black)
    const count = Math.min(max, Math.max(4, Math.floor(durS)));
    const times = Array.from({ length: count }, (_, i) => ((i + 0.5) / count) * durS);

    const statCanvas = document.createElement("canvas");
    const thumbCanvas = document.createElement("canvas");
    const sctx = statCanvas.getContext("2d", { willReadFrequently: true })!;
    const tctx = thumbCanvas.getContext("2d")!;

    statCanvas.width = SAMPLE_W;
    statCanvas.height = Math.max(1, Math.round((SAMPLE_W * el.videoHeight) / el.videoWidth));
    const tScale = THUMB_W / el.videoWidth;
    thumbCanvas.width = THUMB_W;
    thumbCanvas.height = Math.max(1, Math.round(el.videoHeight * tScale));

    const out: FrameSample[] = [];
    for (const t of times) {
      const ok = await seek(el, t, timeout);
      if (!ok) continue;
      sctx.drawImage(el, 0, 0, statCanvas.width, statCanvas.height);
      const { hist, luma } = statOf(sctx, statCanvas.width, statCanvas.height);
      tctx.drawImage(el, 0, 0, thumbCanvas.width, thumbCanvas.height);
      out.push({
        at: ticks.fromSeconds(t),
        luma,
        hist,
        dataUrl: thumbCanvas.toDataURL("image/jpeg", 0.6),
      });
    }
    return out;
  } finally {
    el.removeAttribute("src");
    el.load();
  }
}

function seek(el: HTMLVideoElement, t: number, timeoutMs: number): Promise<boolean> {
  return new Promise((res) => {
    const done = (ok: boolean) => res(ok);
    el.onseeked = () => done(true);
    el.onerror = () => done(false);
    el.currentTime = Math.min(t, Math.max(0, (el.duration || t) - 0.05));
    setTimeout(() => done(el.readyState >= 2), timeoutMs);
  });
}

function statOf(ctx: CanvasRenderingContext2D, w: number, h: number): { hist: number[]; luma: number } {
  const data = ctx.getImageData(0, 0, w, h).data;
  const hist = new Array<number>(HIST_BINS).fill(0);
  let sum = 0;
  const px = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    const y = (0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!) / 255;
    sum += y;
    hist[Math.min(HIST_BINS - 1, Math.floor(y * HIST_BINS))]!++;
  }
  return { hist: hist.map((c) => c / px), luma: sum / px };
}
