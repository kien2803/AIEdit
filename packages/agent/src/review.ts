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
  let visionFrames = 0;

  // A/B-roll: clips live on alternating video tracks — coverage is the UNION
  // (crossfade overlaps are intentional, per-track holes are not gaps)
  const vTracks = p.tracks.filter((t) => aiTrackIds.includes(t.id) && t.kind === "video");
  const clips = vTracks.flatMap((t) => t.clips).sort((a, b) => a.start - b.start);

  // --- structural ---
  // review is scoped to the AI region only: [first clip start, union end] —
  // user content before/after is not the agent's responsibility
  let regionStart = 0 as TimeTicks, regionEnd = 0 as TimeTicks;
  if (!clips.length) {
    issues.push({ kind: "gap", severity: "error", message: "AI video track is empty" });
  } else {
    regionStart = clips[0]!.start;
    let cursor = regionStart;
    for (const c of clips) {
      if (c.start > cursor + 4500) {
        issues.push({ kind: "gap", severity: "error", at: cursor, message: `black gap ${ticks.toSeconds(cursor).toFixed(1)}s→${ticks.toSeconds(c.start).toFixed(1)}s` });
      }
      cursor = Math.max(cursor, clipEnd(c));
    }
    regionEnd = cursor;
    const dur = regionEnd - regionStart;
    const target = plan.format.durationTicks;
    if (dur > target + 90_000) {
      issues.push({ kind: "overrun", severity: "warn", at: regionEnd, message: `runs ${(ticks.toSeconds(dur - target)).toFixed(1)}s over target` });
    } else if (dur < target - 180_000) {
      issues.push({ kind: "underrun", severity: "warn", at: regionEnd, message: `${(ticks.toSeconds(target - dur)).toFixed(1)}s short of target` });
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

  // --- sequence continuity (Phase 5): the edit is a sequence, not slides ---
  // 1) transition repetition — same presentation chained 3+ times reads as
  //    a template, not a choice. Per-track on AI tracks.
  for (const t of vTracks) {
    const incoming = new Map<string, string>();
    for (const tr of t.transitions ?? []) incoming.set(tr.bId, tr.presentation);
    const sorted = [...t.clips].sort((a, b) => a.start - b.start);
    let run = 0, lastPres = "";
    for (const c of sorted) {
      const pres = incoming.get(c.id) ?? "";
      if (pres && pres === lastPres) run++; else run = 1;
      lastPres = pres;
      if (run === 3) {
        issues.push({ kind: "consistency", severity: "warn", at: c.start,
          message: `"${pres}" transition used on 3 consecutive clips — vary the join or use hard cuts` });
      }
    }
  }
  // 2) same-scene reuse — identical sceneId on 3+ adjacent scene clips = visual monotony
  if (vTracks.length) {
    const sorted = [...clips].sort((a, b) => a.start - b.start);
    let run = 1;
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1]!, b = sorted[i]!;
      run = a.kind === "scene" && b.kind === "scene" && a.sceneId === b.sceneId ? run + 1 : 1;
      if (run === 3) {
        issues.push({ kind: "consistency", severity: "warn", at: b.start,
          message: `same scene reused on 3 consecutive clips — vary composition or preset` });
      }
    }
  }
  // 3) music coverage — plan asked for music; measure actual audio-bed coverage of the AI region
  if (plan.audio?.musicAssetId && regionEnd > regionStart) {
    const aClips = (aTrack?.clips ?? []).filter((c) => c.kind === "audio" && (c.gain ?? 1) > 0);
    let covered = 0, cur = -1;
    for (const c of [...aClips].sort((x, y) => x.start - y.start)) {
      const s = Math.max(c.start, cur), e = Math.min(c.start + c.duration, regionEnd);
      if (e > s) covered += e - s;
      cur = Math.max(cur, e);
    }
    const pct = covered / (regionEnd - regionStart);
    if (pct < 0.4) {
      issues.push({ kind: "music_missing", severity: "warn",
        message: `music bed covers only ${(pct * 100) | 0}% of the AI region — loop it or extend the bed` });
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
    const end = regionEnd > regionStart ? regionEnd : timelineEnd(p);
    const span = end - regionStart;
    const n = Math.min(opts.frameSamples ?? 8, Math.max(2, Math.floor(ticks.toSeconds(span))));
    const sampled: { at: TimeTicks; luma: number; dataUrl?: string }[] = [];
    let prevLuma: number | null = null;
    for (let i = 0; i < n; i++) {
      const t = Math.round(regionStart + ((i + 0.5) / n) * span) as TimeTicks;
      const f = await ctx.renderFrame(t).catch(() => null);
      if (!f) continue;
      renderedFrames++;
      sampled.push({ at: t, luma: f.luma, ...(f.dataUrl ? { dataUrl: f.dataUrl } : {}) });
      if (f.luma < 0.015 && !darkWindows.some(([a, b]) => t >= a && t <= b)) {
        issues.push({ kind: "black_frame", severity: "error", at: t, message: `near-black frame at ${ticks.toSeconds(t).toFixed(1)}s` });
      }
      if (prevLuma !== null && Math.abs(f.luma - prevLuma) > 0.6) {
        // note only — cuts are normal; huge luma swings mid-segment may not be
        issues.push({ kind: "abrupt_cut", severity: "warn", at: t, message: `luma jump ${prevLuma.toFixed(2)}→${f.luma.toFixed(2)} near ${ticks.toSeconds(t).toFixed(1)}s` });
      }
      prevLuma = f.luma;
    }

    // semantic pass: vision provider describes the RENDERED frames — flags
    // what luma can't see (frozen/black-but-not-dark, unreadable text, wrong content)
    const withImg = sampled.filter((s): s is typeof s & { dataUrl: string } => !!s.dataUrl);
    if (ctx.describeFrames && withImg.length) {
      try {
        const sent = withImg.slice(0, 4);
        const v = await ctx.describeFrames(sent, {
          prompt:
            "These are rendered frames from a video edit under review. Reply JSON only: " +
            `{"summary":"<technical quality assessment, one sentence>","frames":["<technical issue — black, frozen, blank, unreadable text, wrong aspect — or 'none'>", ... ${sent.length} items]}` +
            " Do not describe content, only technical problems.",
        });
        visionFrames += sent.length;
        v.frameDescriptions.forEach((d, i) => {
          const desc = d.trim();
          if (!desc || /^(none|ok|no problems?)\b/i.test(desc)) return;
          issues.push({ kind: "semantic", severity: "warn", at: sent[i]!.at, message: `vision: ${desc.slice(0, 140)}` });
        });
      } catch { /* vision unavailable — skip honestly */ }
    }
  }

  // --- ACTUAL output audio: render the mix, measure what the viewer hears ---
  let outputAudio = false;
  if (ctx.renderAudio && regionEnd > regionStart) {
    const span = Math.min(regionEnd - regionStart, ticks.fromSeconds(120) as TimeTicks); // bound render cost
    const m = await ctx.renderAudio(regionStart, regionStart + span).catch(() => null);
    if (m) {
      outputAudio = true;
      if (m.peak > 0.98) {
        issues.push({ kind: "audio_loud", severity: "warn", at: regionStart, message: `mixed output peaks at ${m.peak.toFixed(2)} — clipping` });
      }
      if (m.rms < 0.005 && clips.some((c) => c.kind === "video" || c.kind === "audio")) {
        issues.push({ kind: "audio_gap", severity: "warn", at: regionStart, message: `rendered output is near-silent (rms ${m.rms.toFixed(4)}) over the AI region` });
      }
    }
  }

  const ok = !issues.some((i) => i.severity === "error");
  return {
    ok, issues,
    inspected: { timeline: true, renderedFrames, audioEvents: true, visionFrames, outputAudio },
  };
}
