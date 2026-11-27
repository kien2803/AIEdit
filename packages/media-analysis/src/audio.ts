import { ticks, type TimeTicks } from "@aiedit/core";
import type { AudioEvent } from "./types.js";

/**
 * Audio event analysis on the shared normalized peak curve (0..1 per bucket).
 * Pure — peaks are produced by the store's decode pass; this only interprets.
 */

export interface AudioAnalysisOpts {
  /** RMS-ish level below this is silence (0..1 peaks ≈ amplitude). Default ~ -28dBFS. */
  silenceThreshold?: number;
  /** Minimum silence duration, seconds. */
  minSilenceSec?: number;
  /** Onset = bucket whose level jumps by at least this factor over the local floor. */
  onsetDelta?: number;
  /** Level above this counts as "loud" event start. */
  loudThreshold?: number;
}

const DEF: Required<AudioAnalysisOpts> = {
  silenceThreshold: 0.045,
  minSilenceSec: 0.4,
  onsetDelta: 0.25,
  loudThreshold: 0.85,
};

interface Run { start: number; end: number } // bucket indices

function runs(mask: boolean[], minLen: number): Run[] {
  const out: Run[] = [];
  let s = -1;
  for (let i = 0; i <= mask.length; i++) {
    const on = i < mask.length && mask[i]!;
    if (on && s < 0) s = i;
    if (!on && s >= 0) {
      if (i - s >= minLen) out.push({ start: s, end: i - 1 });
      s = -1;
    }
  }
  return out;
}

export function analyzeAudio(
  peaks: number[],
  durationTicks: TimeTicks,
  opts: AudioAnalysisOpts = {},
): { events: AudioEvent[]; silence: { start: TimeTicks; end: TimeTicks; score: number }[] } {
  const o = { ...DEF, ...opts };
  const n = peaks.length;
  if (!n || durationTicks <= 0) return { events: [], silence: [] };
  const toTicks = (i: number): TimeTicks => Math.round((i / n) * durationTicks);

  const events: AudioEvent[] = [];

  // --- silence runs ---
  const silent = peaks.map((p) => p < o.silenceThreshold);
  const minBuckets = Math.max(1, Math.round((o.minSilenceSec * n) / ticks.toSeconds(durationTicks)));
  const silenceRuns = runs(silent, minBuckets);
  const silence = silenceRuns.map((r) => ({
    start: toTicks(r.start),
    end: toTicks(r.end + 1),
    score: 1 - Math.max(...peaks.slice(r.start, r.end + 1), 0),
  }));
  for (const r of silenceRuns) {
    events.push({ kind: "silence", start: toTicks(r.start), end: toTicks(r.end + 1), level: Math.max(...peaks.slice(r.start, r.end + 1), 0) });
  }

  // --- onsets: sudden energy rise above the trailing floor ---
  const FLOOR_WIN = Math.max(2, Math.round(n * 0.02)); // ~2% trailing window
  for (let i = FLOOR_WIN; i < n; i++) {
    const floor = Math.max(...peaks.slice(Math.max(0, i - FLOOR_WIN), i), o.silenceThreshold);
    if (peaks[i]! - floor >= o.onsetDelta && !silent[i]) {
      events.push({ kind: "onset", start: toTicks(i), end: toTicks(i + 1), level: peaks[i]! });
      i += FLOOR_WIN; // don't double-fire inside the same transient
    }
  }

  // --- loud sections (clipping risk indicators for review) ---
  const loud = peaks.map((p) => p >= o.loudThreshold);
  for (const r of runs(loud, 1)) {
    events.push({ kind: "loud", start: toTicks(r.start), end: toTicks(r.end + 1), level: Math.max(...peaks.slice(r.start, r.end + 1)) });
  }

  events.sort((a, b) => a.start - b.start);
  return { events, silence };
}

/** Loudness curve summary used by the planner (speech-vs-music gating). */
export function loudnessStats(peaks: number[]): { mean: number; max: number; speechLike: boolean } {
  if (!peaks.length) return { mean: 0, max: 0, speechLike: false };
  const mean = peaks.reduce((a, b) => a + b, 0) / peaks.length;
  const max = Math.max(...peaks);
  // crude heuristic: voiced content has moderate mean but sparse peaks
  const above = peaks.filter((p) => p > mean * 1.5).length / peaks.length;
  return { mean, max, speechLike: mean > 0.05 && above > 0.05 && above < 0.7 };
}
