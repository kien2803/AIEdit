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

  const vTrack = p.tracks.find((t) => aiTrackIds.includes(t.id) && t.kind === "video");
  const clips = vTrack ? [...vTrack.clips].sort((a, b) => a.start - b.start) : [];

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

  // --- kept silence inside used clips ---
  if (vTrack) {
    for (const c of clips) {
      if (c.kind !== "video") continue;
      const an = ctx.getAnalysis(c.assetId);
      const kept = an?.audioEvents.filter((e) => e.kind === "silence" && e.start >= c.sourceIn && e.end <= c.sourceOut && e.end - e.start > 90_000) ?? [];
      for (const s of kept) {
        issues.push({ kind: "silence_kept", severity: "warn", at: c.start, message: `clip keeps ${(ticks.toSeconds(s.end - s.start)).toFixed(1)}s silence in-source` });
      }
    }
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
    }
  }

  // --- format ---
  if (p.settings.width !== plan.format.width || p.settings.height !== plan.format.height) {
    issues.push({ kind: "format", severity: "warn", message: `canvas ${p.settings.width}×${p.settings.height} ≠ plan ${plan.format.width}×${plan.format.height}` });
  }

  // --- rendered frames: black-frame + abrupt-change check (real pixels) ---
  if (ctx.renderFrame) {
    const end = timelineEnd(p);
    const n = Math.min(opts.frameSamples ?? 8, Math.max(2, Math.floor(ticks.toSeconds(end))));
    let prevLuma: number | null = null;
    for (let i = 0; i < n; i++) {
      const t = Math.round(((i + 0.5) / n) * end) as TimeTicks;
      const f = await ctx.renderFrame(t).catch(() => null);
      if (!f) continue;
      renderedFrames++;
      if (f.luma < 0.015) {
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
