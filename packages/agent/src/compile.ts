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

/**
 * Overlap ticks between two adjacent segments — shared by compile + the
 * planner's caption cursor so both compute IDENTICAL timeline positions.
 * Crossfade only happens on same-asset cuts (asset boundaries dip through
 * black instead — no overlap).
 */
export function segmentOverlap(
  prevAssetId: string | null,
  assetId: string,
  prevDur: number,
  curDur: number,
  transitionTicks: number,
): number {
  if (!transitionTicks || prevAssetId === null || prevAssetId !== assetId) return 0;
  // same-asset cut → crossfade overlap; asset boundary → dip-black, no overlap
  return Math.min(transitionTicks, Math.floor(prevDur / 2), Math.floor(curDur / 2));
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

  // dedicated AI video tracks — never touches user tracks.
  // A/B-roll: two alternating video tracks so adjacent segments can OVERLAP
  // → real crossfades (top track fades in over the bottom's tail).
  const n = project.tracks.filter((t) => t.kind === "video").length;
  const vB = createTrack("video", `AI-V${n + 1}B`, idGen("track"));
  const vA = createTrack("video", `AI-V${n + 1}`, idGen("track"));
  // track.add appends at array end = BOTTOM of draw order (tracks[0] is
  // topmost, drawn last). Emit reorders after all track.adds so the AI
  // program renders ABOVE user tracks: captions topmost, then B (the
  // crossfade top track), then A.
  ops.push({ type: "track.add", track: vB }, { type: "track.add", track: vA });
  const trackIds: string[] = [vB.id, vA.id];
  const useCrossfade = plan.transitionTicks > 0;

  const canvasAspect = width / height;
  let cursor: TimeTicks = 0;
  let prevAssetId: string | null = null;
  let prevTrackId = vA.id;
  const videoAdds: Extract<Op, { type: "clip.add" }>[] = [];
  for (const [i, seg] of plan.segments.entries()) {
    const asset = project.assets[seg.assetId];
    if (!asset) { warnings.push(`segment ${i}: missing asset ${seg.assetId} — skipped`); continue; }
    const dur = asset.durationTicks;
    const sourceOut = dur !== undefined ? Math.min(seg.sourceOut, dur) : seg.sourceOut;
    if (sourceOut - seg.sourceIn <= 0) { warnings.push(`segment ${i}: empty range — skipped`); continue; }

    const isFirst = clipIds.length === 0;
    const assetBoundary = prevAssetId !== null && prevAssetId !== asset.id;
    const prevAdd = videoAdds.at(-1);
    // crossfade = incoming overlaps prev tail on the OTHER track.
    // symmetric: whichever clip sits on TOP during overlap carries the fade
    // (top in-fade OR bottom-out-fade — visually identical dissolve).
    const prevDur = prevAdd ? prevAdd.clip.duration : 0;
    const curDur = sourceOut - seg.sourceIn;
    const overlap = useCrossfade && !isFirst
      ? segmentOverlap(prevAssetId, asset.id, prevDur, curDur, plan.transitionTicks)
      : 0;
    const start = Math.max(0, cursor - overlap);
    const trackId = overlap
      ? (prevTrackId === vA.id ? vB.id : vA.id)   // alternate → real crossfade
      : prevTrackId;                              // sequential stays on prev's track
    const clip = makeVideoClip({ id: idGen("clip"), assetId: asset.id, start, sourceIn: seg.sourceIn, sourceOut });

    if (asset.width && asset.height) {
      const srcAspect = asset.width / asset.height;
      if (Math.abs(srcAspect - canvasAspect) / canvasAspect > 0.15) clip.fit = "cover";
    }
    if (plan.transitionTicks > 0) {
      if (isFirst) {
        clip.transitions = { in: { type: "fade" as const, duration: plan.transitionTicks } };
        clip.fadeIn = plan.transitionTicks;
      } else if (assetBoundary) {
        clip.transitions = { in: { type: "dip-black" as const, duration: plan.transitionTicks } };
      } else if (overlap && prevAdd?.clip.kind === "video") {
        if (trackId === vB.id) {
          // incoming on TOP → it carries the in-fade (dissolve over prev's tail)
          clip.transitions = { in: { type: "fade" as const, duration: overlap } };
          clip.fadeIn = overlap;
        } else {
          // incoming on BOTTOM → outgoing top clip fades out instead
          prevAdd.clip.transitions = { ...prevAdd.clip.transitions, out: { type: "fade", duration: overlap } };
          prevAdd.clip.fadeOut = overlap;
        }
      }
    }

    clipIds.push(clip.id);
    videoAdds.push({ type: "clip.add", trackId, clip });
    ops.push(videoAdds[videoAdds.length - 1]!);
    cursor = start + clip.duration;
    prevTrackId = trackId;
    prevAssetId = asset.id;
  }
  // program fade-out on the last video clip — patch the previous clip.add in-batch
  const lastVideo = videoAdds.at(-1);
  if (lastVideo && lastVideo.clip.kind === "video" && plan.transitionTicks > 0) {
    lastVideo.clip.transitions = { ...lastVideo.clip.transitions, out: { type: "fade", duration: plan.transitionTicks } };
    lastVideo.clip.fadeOut = plan.transitionTicks;
  }

  // captions → dedicated text track
  let tTrackId: string | null = null;
  if (plan.captions.length) {
    const tTrack = createTrack("text", `AI-T${project.tracks.filter((t) => t.kind === "text").length + 1}`, idGen("track"));
    ops.push({ type: "track.add", track: tTrack });
    tTrackId = tTrack.id;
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

  // lift the AI program above user tracks: captions topmost → B → A.
  // (audio track order is irrelevant — audio has no draw pass)
  const reorder: Op[] = [];
  const aiTop = [...(tTrackId ? [tTrackId] : []), vB.id, vA.id];
  aiTop.forEach((id, i) => reorder.push({ type: "track.reorder", trackId: id, index: i }));
  ops.push(...reorder);

  return { ops, warnings, trackIds, clipIds, captionClipIds };
}
