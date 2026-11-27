import type { TimeTicks } from "@aiedit/core";
import type { SceneBoundary, SceneSegment } from "./types.js";

/**
 * Scene boundary detection via per-frame luminance-histogram distance.
 * Pure — the browser layer samples frames into FrameStat; this only decides.
 * Honest heuristic: detects hard cuts and strong flashes, NOT semantic scenes.
 */

export interface FrameStat {
  at: TimeTicks;
  /** normalized 16-bucket luma histogram (sums to 1). */
  hist: number[];
  /** mean luminance 0..1. */
  luma: number;
}

export interface SceneDetectOpts {
  /** Histogram distance (chi-square/2) above this = cut. Default 0.25. */
  threshold?: number;
  /** Minimum scene length in ticks — debounces flicker. */
  minSceneTicks?: TimeTicks;
  /** Luma-jump fraction that alone triggers a cut (flash detection). */
  lumaJump?: number;
}

/** chi-square distance between two normalized histograms, scaled 0..~1. */
export function histDistance(a: number[], b: number[]): number {
  let d = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const sum = a[i]! + b[i]!;
    if (sum > 1e-6) d += ((a[i]! - b[i]!) ** 2) / sum;
  }
  return d / 2;
}

/**
 * Adaptive threshold: cut distance = mean + k·σ over consecutive-frame
 * distances, clamped — a static vlog needs a lower bar than an action reel.
 * Explicit `opts.threshold` still wins.
 */
export function adaptiveThreshold(stats: FrameStat[], k = 2.5): number {
  if (stats.length < 3) return 0.25;
  const ds: number[] = [];
  for (let i = 1; i < stats.length; i++) ds.push(histDistance(stats[i - 1]!.hist, stats[i]!.hist));
  const mean = ds.reduce((a, b) => a + b, 0) / ds.length;
  const sd = Math.sqrt(ds.reduce((a, b) => a + (b - mean) ** 2, 0) / ds.length);
  return Math.min(0.5, Math.max(0.12, mean + k * sd));
}

export function detectSceneBoundaries(stats: FrameStat[], opts: SceneDetectOpts = {}): SceneBoundary[] {
  const threshold = opts.threshold ?? adaptiveThreshold(stats);
  const minGap = opts.minSceneTicks ?? 90_000; // ≥1s between cuts
  const lumaJump = opts.lumaJump ?? 0.45;

  const out: SceneBoundary[] = [];
  for (let i = 1; i < stats.length; i++) {
    const prev = stats[i - 1]!;
    const cur = stats[i]!;
    const dist = histDistance(prev.hist, cur.hist);
    const jump = Math.abs(cur.luma - prev.luma);
    const isCut = dist >= threshold || jump >= lumaJump;
    if (!isCut) continue;
    const last = out[out.length - 1];
    if (last && cur.at - last.at < minGap) continue;
    out.push({ at: cur.at, score: Math.min(1, dist / (threshold * 2)), kind: "cut" });
  }
  return out;
}

/** Boundaries → segments covering [0, durationTicks], with representative keyframe index. */
export function boundariesToSegments(
  boundaries: SceneBoundary[],
  stats: FrameStat[],
  durationTicks: TimeTicks,
): SceneSegment[] {
  const cuts = [0, ...boundaries.map((b) => b.at), durationTicks];
  const segments: SceneSegment[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const start = cuts[i]!;
    const end = cuts[i + 1]!;
    if (end - start <= 0) continue;
    // representative frame = sample inside the segment whose histogram is
    // closest to the segment mean — not just "nearest the middle"; near-black
    // frames are skipped (a black frame can't represent a scene).
    const inside = stats
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s.at >= start && s.at < end && s.luma >= 0.02);
    let keyframeIndex: number | undefined;
    if (inside.length) {
      const meanHist = new Array<number>(inside[0]!.s.hist.length).fill(0);
      for (const { s } of inside) for (let b = 0; b < meanHist.length; b++) meanHist[b]! += s.hist[b]! / inside.length;
      let best = Infinity;
      for (const { s, i } of inside) {
        const d = histDistance(s.hist, meanHist);
        if (d < best) { best = d; keyframeIndex = i; }
      }
    } else {
      const mid = start + (end - start) / 2;
      let best = Infinity;
      for (let f = 0; f < stats.length; f++) {
        const d = Math.abs(stats[f]!.at - mid);
        if (d < best) { best = d; keyframeIndex = f; }
      }
    }
    segments.push({
      start, end,
      ...(keyframeIndex !== undefined ? { keyframeIndex } : {}),
      source: "histogram",
    });
  }
  return segments;
}
