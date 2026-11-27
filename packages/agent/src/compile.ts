import {
  createTrack, makeAudioClip, makeTextClip, makeVideoClip, newId,
  type Op, type Project, type TimeTicks,
} from "@aiedit/core";
import type { EditingPlan } from "./types.js";

/**
 * EditingPlan → Op[]. Deterministic compilation — the same plan always yields
 * the same ops. Runs on NEW tracks (never clobbers existing user content);
 * the whole build is ONE op batch → single undo step, clean corpus sample.
 */

export interface CompileResult {
  ops: Op[];
  warnings: string[];
  /** ids of the tracks this batch creates — review/revise must use THESE, not a name scan. */
  trackIds: string[];
  /** clip ids per segment index — used by review fixes. */
  clipIds: string[];
  captionClipIds: string[];
}

export function planToOps(
  project: Project,
  plan: EditingPlan,
  idGen: (p: string) => string = newId,
): CompileResult {
  const ops: Op[] = [];
  const warnings: string[] = [];
  const clipIds: string[] = [];
  const captionClipIds: string[] = [];

  // canvas format
  const { width, height } = plan.format;
  if (width !== project.settings.width || height !== project.settings.height) {
    ops.push({ type: "project.set", patch: { width, height } });
  }

  // dedicated AI video track — always fresh, never touches user tracks
  const vTrack = createTrack("video", `AI-V${project.tracks.filter((t) => t.kind === "video").length + 1}`, idGen("track"));
  ops.push({ type: "track.add", track: vTrack });
  const trackIds: string[] = [vTrack.id];

  const canvasAspect = width / height;
  let cursor: TimeTicks = 0;
  let prevAssetId: string | null = null;
  for (const [i, seg] of plan.segments.entries()) {
    const asset = project.assets[seg.assetId];
    if (!asset) { warnings.push(`segment ${i}: missing asset ${seg.assetId} — skipped`); continue; }
    const dur = asset.durationTicks;
    const sourceOut = dur !== undefined ? Math.min(seg.sourceOut, dur) : seg.sourceOut;
    if (sourceOut - seg.sourceIn <= 0) { warnings.push(`segment ${i}: empty range — skipped`); continue; }
    const clip = makeVideoClip({ id: idGen("clip"), assetId: asset.id, start: cursor, sourceIn: seg.sourceIn, sourceOut });
    // aspect adaptation: cover-fit (crop) when source aspect clearly differs from canvas
    if (asset.width && asset.height) {
      const srcAspect = asset.width / asset.height;
      if (Math.abs(srcAspect - canvasAspect) / canvasAspect > 0.15) clip.fit = "cover";
    }
    // transitions: fade in on the first clip + fade out on the last;
    // dip-black ONLY across asset boundaries — same-asset cuts stay hard
    const isFirst = clipIds.length === 0;
    const assetBoundary = prevAssetId !== null && prevAssetId !== asset.id;
    if (plan.transitionTicks > 0) {
      clip.transitions = {
        ...(isFirst || assetBoundary ? { in: { type: (isFirst ? "fade" : "dip-black") as "fade" | "dip-black", duration: plan.transitionTicks } } : {}),
      };
    }
    clipIds.push(clip.id);
    ops.push({ type: "clip.add", trackId: vTrack.id, clip });
    cursor += clip.duration;
    prevAssetId = asset.id;
  }
  // program fade-out on the last clip — set on the previous clip.add op (same batch)
  if (clipIds.length && plan.transitionTicks > 0) {
    const lastAdd = ops.filter((o): o is Extract<Op, { type: "clip.add" }> => o.type === "clip.add").at(-1);
    if (lastAdd && lastAdd.clip.kind === "video") {
      lastAdd.clip.transitions = {
        ...lastAdd.clip.transitions,
        out: { type: "fade", duration: plan.transitionTicks },
      };
    }
  }

  // captions → dedicated text track
  if (plan.captions.length) {
    const tTrack = createTrack("text", `AI-T${project.tracks.filter((t) => t.kind === "text").length + 1}`, idGen("track"));
    ops.push({ type: "track.add", track: tTrack });
    trackIds.push(tTrack.id);
    for (const cap of plan.captions) {
      if (cap.end <= cap.start || !cap.text.trim()) continue;
      const clip = makeTextClip({ id: idGen("clip"), start: cap.start, duration: cap.end - cap.start, content: cap.text });
      // caption-safe defaults: centered, sized for readability on vertical too
      clip.style.fontSize = Math.max(28, Math.round(height / 26));
      captionClipIds.push(clip.id);
      ops.push({ type: "clip.add", trackId: tTrack.id, clip });
    }
  }

  // music bed
  if (plan.audio.musicAssetId) {
    const music = project.assets[plan.audio.musicAssetId];
    if (music?.durationTicks) {
      const aTrack = createTrack("audio", `AI-A${project.tracks.filter((t) => t.kind === "audio").length + 1}`, idGen("track"));
      ops.push({ type: "track.add", track: aTrack });
      trackIds.push(aTrack.id);
      const clip = makeAudioClip({
        id: idGen("clip"), assetId: music.id, start: 0,
        sourceIn: 0, sourceOut: Math.min(music.durationTicks, cursor),
      });
      clip.gain = Math.max(0, Math.min(1, plan.audio.musicGain ?? 0.25));
      clip.fadeIn = 45_000; // 0.5s
      clip.fadeOut = 90_000;
      ops.push({ type: "clip.add", trackId: aTrack.id, clip });
    } else {
      warnings.push("music asset missing — audio plan skipped");
    }
  }

  return { ops, warnings, trackIds, clipIds, captionClipIds };
}
