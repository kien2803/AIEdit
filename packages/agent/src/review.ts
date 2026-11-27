import { clipEnd, timelineEnd, ticks, type Clip, type Project, type TimeTicks } from "@aiedit/core";
import type { AgentContext, EditingPlan, ReviewIssue, ReviewResult } from "./types.js";

/**
 * reviewEdit — inspects the ACTUAL timeline + (when available) rendered
 * frames. Only claims what it measured: `inspected` records coverage.
 */

export async function reviewEdit(
  ctx: AgentContext,
  plan: EditingPlan,
  aiTrackIds: string[],
  opts: { frameSamples?: number } = {},
): Promise<ReviewResult> {
  const p = ctx.getProject();
  const issues: ReviewIssue[] = [];
  let renderedFrames = 0;

  // A/B-roll: clips live on alternating video tracks — coverage is the UNION
  // (crossfade overlaps are intentional, per-track holes are not gaps)
  const vTracks = p.tracks.filter((t) => aiTrackIds.includes(t.id) && t.kind === "video");
  const clips = vTracks.flatMap((t) => t.clips).sort((a, b) => a.start - b.start);

  // --- structural ---
  if (!clips.length) {
    issues.push({ kind: "gap", severity: "error", message: "AI video track is empty" });
  } else {
    let cursor = 0;
    for (const c of clips) {
      if (c.start > cursor + 4500) {
        issues.push({ kind: "gap", severity: "error", at: cursor, message: `black gap ${ticks.toSeconds(cursor).toFixed(1)}s→${ticks.toSeconds(c.start).toFixed(1)}s` });
      }
      cursor = Math.max(cursor, clipEnd(c));
    }
    const end = cursor;
    const target = plan.format.durationTicks;
    if (end > target + 90_000) {
      issues.push({ kind: "overrun", severity: "warn", at: end, message: `runs ${(ticks.toSeconds(end - target)).toFixed(1)}s over target` });
    } else if (end < target - 180_000) {
      issues.push({ kind: "underrun", severity: "warn", at: end, message: `${(ticks.toSeconds(target - end)).toFixed(1)}s short of target` });
    }
  }

  // --- kept silence + missing audio inside used clips ---
  if (vTracks.length) {
    for (const c of clips) {
      if (c.kind !== "video") continue;
      const an = ctx.getAnalysis(c.assetId);
      if (an?.status === "completed" && !an.audioEvents.length) {
        issues.push({ kind: "no_audio", severity: "warn", at: c.start, message: `${p.assets[c.assetId]?.name ?? c.assetId}: no audio events — source likely silent` });
      }
      const kept = an?.audioEvents.filter((e) => e.kind === "silence" && e.start >= c.sourceIn && e.end <= c.sourceOut && e.end - e.start > 90_000) ?? [];
      for (const s of kept) {
        issues.push({ kind: "silence_kept", severity: "warn", at: c.start, message: `clip keeps ${(ticks.toSeconds(s.end - s.start)).toFixed(1)}s silence in-source` });
      }
    }
  }

  // --- audio levels: gain outside sane range risks clipping/invisibility ---
  if (vTracks.length) {
    for (const c of clips) {
      if (c.kind === "video" && (c.gain ?? 1) > 1.5) {
        issues.push({ kind: "audio_loud", severity: "warn", at: c.start, message: `clip gain ${(c.gain ?? 1).toFixed(2)} — clipping risk` });
      }
    }
  }

  // --- pacing: shot length vs declared style ---
  if (vTracks.length && clips.length >= 2) {
    const shotLens = clips.map((c) => ticks.toSeconds(c.duration));
    const avg = shotLens.reduce((a, b) => a + b, 0) / shotLens.length;
    if (plan.style === "dynamic" && avg > 10) {
      issues.push({ kind: "pacing", severity: "warn", message: `avg shot ${avg.toFixed(1)}s — too slow for "dynamic"` });
    } else if (plan.style === "calm" && avg < 2) {
      issues.push({ kind: "pacing", severity: "warn", message: `avg shot ${avg.toFixed(1)}s — jarring for "calm"` });
    }
  }

  // --- audio bed: plan asked for music but none landed ---
  const aTrack = p.tracks.find((t) => aiTrackIds.includes(t.id) && t.kind === "audio");
  if (plan.audio?.musicAssetId && (!aTrack || !aTrack.clips.length)) {
    issues.push({ kind: "music_missing", severity: "warn", message: "plan has music but no audio clip was created" });
  }
  if (aTrack?.clips.length && aTrack.clips.every((c) => c.kind === "audio" && (c.gain ?? 1) <= 0)) {
    issues.push({ kind: "music_missing", severity: "warn", message: "music bed gain is 0 — inaudible" });
  }

  // --- captions: overlap + overflow ---
  const tTrack = p.tracks.find((t) => aiTrackIds.includes(t.id) && t.kind === "text");
  if (tTrack) {
    const caps = [...tTrack.clips].sort((a, b) => a.start - b.start);
    for (let i = 1; i < caps.length; i++) {
      if (caps[i]!.start < clipEnd(caps[i - 1]!)) {
        issues.push({ kind: "caption_overflow", severity: "warn", at: caps[i]!.start, message: "captions overlap" });
      }
    }
    for (const c of caps) {
      if (c.kind === "text" && c.content.length > 42) {
        issues.push({ kind: "caption_overflow", severity: "warn", at: c.start, message: `caption ${c.content.length} chars — likely overflows` });
      }
      if (c.duration < ticks.fromSeconds(0.5)) {
        issues.push({ kind: "caption_timing", severity: "warn", at: c.start, message: `caption only ${(ticks.toSeconds(c.duration)).toFixed(1)}s — unreadable` });
      }
      if (c.duration > ticks.fromSeconds(6)) {
        issues.push({ kind: "caption_timing", severity: "warn", at: c.start, message: `caption stays ${(ticks.toSeconds(c.duration)).toFixed(1)}s — stale` });
      }
    }
  }

  // --- format ---
  if (p.settings.width !== plan.format.width || p.settings.height !== plan.format.height) {
    issues.push({ kind: "format", severity: "warn", message: `canvas ${p.settings.width}×${p.settings.height} ≠ plan ${plan.format.width}×${plan.format.height}` });
  }

  // --- rendered frames: black-frame + abrupt-change check (real pixels) ---
  if (ctx.renderFrame) {
    // dip-black transitions intentionally pass through black — don't flag them
    const darkWindows = clips.flatMap((c) => {
      const w: Array<[number, number]> = [];
      if (c.transitions?.in?.type === "dip-black") w.push([c.start, c.start + c.transitions.in.duration]);
      if (c.transitions?.out?.type === "dip-black") w.push([clipEnd(c) - c.transitions.out.duration, clipEnd(c)]);
      return w;
    });
    const end = timelineEnd(p);
    const n = Math.min(opts.frameSamples ?? 8, Math.max(2, Math.floor(ticks.toSeconds(end))));
    let prevLuma: number | null = null;
    for (let i = 0; i < n; i++) {
      const t = Math.round(((i + 0.5) / n) * end) as TimeTicks;
      const f = await ctx.renderFrame(t).catch(() => null);
      if (!f) continue;
      renderedFrames++;
      if (f.luma < 0.015 && !darkWindows.some(([a, b]) => t >= a && t <= b)) {
        issues.push({ kind: "black_frame", severity: "error", at: t, message: `near-black frame at ${ticks.toSeconds(t).toFixed(1)}s` });
      }
      if (prevLuma !== null && Math.abs(f.luma - prevLuma) > 0.6) {
        // note only — cuts are normal; huge luma swings mid-segment may not be
        issues.push({ kind: "abrupt_cut", severity: "warn", at: t, message: `luma jump ${prevLuma.toFixed(2)}→${f.luma.toFixed(2)} near ${ticks.toSeconds(t).toFixed(1)}s` });
      }
      prevLuma = f.luma;
    }
  }

  const ok = !issues.some((i) => i.severity === "error");
  return {
    ok, issues,
    inspected: { timeline: true, renderedFrames, audioEvents: true },
  };
}
