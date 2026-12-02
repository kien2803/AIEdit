import { findClip, ticks, type Clip, type Op, type Project, type TimeTicks } from "@aiedit/core";

/**
 * Audio arrangement ops — looping and ducking expressed as ordinary ops so
 * undo/redo, export and proposal review work unchanged.
 */

/** media clip guard — loops/splits need source windows. */
function isMedia(c: Clip): c is Clip & { sourceIn: TimeTicks; sourceOut: TimeTicks; speed: number } {
  return c.kind === "video" || c.kind === "audio";
}

/**
 * Loop a media clip forward until it covers `targetEnd` — appends copies of
 * its used source segment ([sourceIn, sourceOut) replayed), last copy clamped
 * to land exactly at targetEnd. Returns [] when the clip already covers it.
 */
export function loopFillOps(
  project: Project,
  clipId: string,
  targetEnd: TimeTicks,
  newId: (prefix: string) => string,
): Op[] {
  const loc = findClip(project, clipId);
  if (!loc || !isMedia(loc.clip)) return [];
  const clip = loc.clip;
  const segLen = clip.sourceOut - clip.sourceIn;
  if (segLen <= 0) return [];

  const ops: Op[] = [];
  let cursor = clip.start + clip.duration;
  let guard = 0;
  while (cursor < targetEnd && guard++ < 200) {
    const remaining = targetEnd - cursor;
    const take = Math.min(segLen, remaining);
    const copy = JSON.parse(JSON.stringify(clip)) as typeof clip;
    copy.id = newId("clip");
    copy.start = cursor;
    copy.duration = Math.round(take / Math.abs(copy.speed));
    copy.sourceIn = clip.sourceIn;
    copy.sourceOut = clip.sourceIn + take;
    // edge fades on the original clip shouldn't repeat on loop copies
    delete (copy as { fadeIn?: unknown }).fadeIn;
    delete (copy as { fadeOut?: unknown }).fadeOut;
    ops.push({ type: "clip.add", trackId: loc.track.id, clip: copy });
    cursor += copy.duration;
  }
  return ops;
}

export interface DuckWindow { start: TimeTicks; end: TimeTicks }

/**
 * Duck one clip under a set of time windows (narration, dialogue) using
 * split + gain + fade ops — gain isn't keyframable, so the honest mechanism
 * is a lower-gain middle segment with short fades at both edges.
 * Windows are clipped to the clip range and merged when overlapping.
 */
export function duckUnderOps(
  project: Project,
  opts: {
    clipId: string;
    windows: DuckWindow[];
    /** gain multiplier inside the windows (0..1). */
    duckGain: number;
    /** fade duration at window edges (ticks). */
    fadeTicks?: TimeTicks;
  },
  newId: (prefix: string) => string,
): Op[] | { error: string } {
  const loc = findClip(project, opts.clipId);
  if (!loc) return { error: `unknown clip ${opts.clipId}` };
  const c = loc.clip;
  const cEnd = c.start + c.duration;
  const duck = Math.max(0, Math.min(1, opts.duckGain));
  const fade = Math.max(0, opts.fadeTicks ?? ticks.fromSeconds(0.3));

  // clip windows to the clip's range, merge overlaps, drop slivers
  const wins = opts.windows
    .map((w) => ({ start: Math.max(w.start, c.start), end: Math.min(w.end, cEnd) }))
    .filter((w) => w.end - w.start > 200)
    .sort((a, b) => a.start - b.start);
  const merged: DuckWindow[] = [];
  for (const w of wins) {
    const last = merged[merged.length - 1];
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
    else merged.push({ ...w });
  }
  if (!merged.length) return [];

  const ops: Op[] = [];
  let curId = c.id;
  let curStart = c.start;
  for (const w of merged) {
    let segId = curId;
    if (w.start > curStart) {
      // split: [curStart, w.start) keeps curId; [w.start, end) becomes segId
      segId = newId("clip");
      ops.push({ type: "clip.split", clipId: curId, at: w.start, newClipId: segId });
    }
    if (w.end < cEnd) {
      // split the windowed piece: [w.start, w.end) keeps segId; tail gets tailId
      const tailId = newId("clip");
      ops.push({ type: "clip.split", clipId: segId, at: w.end, newClipId: tailId });
      curId = tailId;
    }
    ops.push({
      type: "clip.set", clipId: segId,
      patch: { gain: duck, fadeIn: fade, fadeOut: fade },
    });
    curStart = w.end;
    if (w.end >= cEnd) break;
  }
  return ops;
}

/**
 * Convenience: compute duck windows for "narration + dialogue" — every audio
 * clip except the ducked one, plus video clips whose source asset has audio.
 */
export function speechWindows(project: Project, excludeClipId: string): DuckWindow[] {
  const out: DuckWindow[] = [];
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.id === excludeClipId || !clip.enabled) continue;
      if (clip.kind === "audio") {
        out.push({ start: clip.start, end: clip.start + clip.duration });
      } else if (clip.kind === "video") {
        const asset = project.assets[clip.assetId];
        if (asset?.hasAudio) out.push({ start: clip.start, end: clip.start + clip.duration });
      }
    }
  }
  return out;
}
