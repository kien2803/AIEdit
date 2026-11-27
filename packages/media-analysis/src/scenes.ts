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

export function detectSceneBoundaries(stats: FrameStat[], opts: SceneDetectOpts = {}): SceneBoundary[] {
  const threshold = opts.threshold ?? 0.25;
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
    // representative frame = sample closest to segment middle
    const mid = start + (end - start) / 2;
    let keyframeIndex: number | undefined;
    let best = Infinity;
    for (let f = 0; f < stats.length; f++) {
      const d = Math.abs(stats[f]!.at - mid);
      if (d < best) { best = d; keyframeIndex = f; }
    }
    segments.push({
      start, end,
      ...(keyframeIndex !== undefined ? { keyframeIndex } : {}),
      source: "histogram",
    });
  }
  return segments;
}
