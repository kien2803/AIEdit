import type { AudioClip, Clip, ClipId, Project, VideoClip } from "./model.js";
import type { Op } from "./ops.js";
import type { TimeTicks } from "./time.js";
import { clipEnd, findClip, sourceTimeAt } from "./query.js";
import { newId } from "./id.js";

/**
 * Expand a clip selection to include every clip sharing a linkId with any
 * member. Called by the UI before issuing move/trim/delete ops so linked
 * audio+video behave as one.
 */
export function expandLinked(project: Project, clipIds: ClipId[]): ClipId[] {
  const linkIds = new Set<string>();
  for (const id of clipIds) {
    const linkId = findClip(project, id)?.clip.linkId;
    if (linkId) linkIds.add(linkId);
  }
  if (linkIds.size === 0) return clipIds;
  const out = new Set(clipIds);
  for (const t of project.tracks) {
    for (const c of t.clips) {
      if (c.linkId && linkIds.has(c.linkId)) out.add(c.id);
    }
  }
  return [...out];
}

function isMedia(c: Clip): c is Clip & { sourceIn: TimeTicks; sourceOut: TimeTicks } {
  return c.kind === "video" || c.kind === "audio";
}

/**
 * Roll edit at an A|B joint on one track: move the cut point by `delta`
 * (positive = later). A's out-edge and B's in-edge move together; no gap.
 * Requires both neighbors abutting; media handles (source bounds) are
 * enforced by op validation at dispatch time.
 */
export function rollEditOps(project: Project, clipIdA: ClipId, delta: TimeTicks): Op[] {
  const a = findClip(project, clipIdA);
  if (!a) return [];
  const b = a.track.clips.find((c) => c.start === clipEnd(a.clip));
  if (!b) return [];
  return [
    { type: "clip.trim", clipId: a.clip.id, edge: "out", delta },
    { type: "clip.trim", clipId: b.id, edge: "in", delta },
  ];
}

/** Slip: rewindow the source media inside clip bounds. Positive = later source.
 *  Delta is clamped to the available media handles; [] when nothing to slip. */
export function slipEditOps(project: Project, clipId: ClipId, delta: TimeTicks): Op[] {
  const loc = findClip(project, clipId);
  if (!loc || !isMedia(loc.clip)) return [];
  const c = loc.clip;
  const absSpeed = Math.abs((c as { speed?: number }).speed ?? 1);
  const scale = absSpeed || 1;
  // forward room: how far sourceOut may grow before hitting the asset end
  const assetDur = project.assets[(c as { assetId: string }).assetId]?.durationTicks;
  const forward = assetDur !== undefined ? Math.max(0, assetDur - c.sourceOut) : Number.MAX_SAFE_INTEGER / 4;
  const backward = Math.max(0, c.sourceIn);
  const clamped = Math.max(-Math.round(backward / scale), Math.min(delta, Math.round(forward / scale)));
  return clamped === 0 ? [] : [{ type: "clip.slip", clipId, delta: clamped }];
}

/**
 * Slide: move the clip by `delta` while abutting neighbors absorb the
 * difference (A's out-edge + B's in-edge move with it). Returns [] unless
 * both neighbors abut exactly.
 */
export function slideEditOps(project: Project, clipId: ClipId, delta: TimeTicks): Op[] {
  const loc = findClip(project, clipId);
  if (!loc) return [];
  const { track, clip } = loc;
  const a = track.clips.find((c) => clipEnd(c) === clip.start && c.id !== clip.id);
  const b = track.clips.find((c) => c.start === clipEnd(clip) && c.id !== clip.id);
  if (!a || !b) return [];
  return [
    { type: "clip.trim", clipId: a.id, edge: "out", delta },
    { type: "clip.move", clipId: clip.id, start: clip.start + delta },
    { type: "clip.trim", clipId: b.id, edge: "in", delta },
  ];
}

export const DEFAULT_FREEZE_TICKS = 3 * 90_000;

/**
 * Freeze frame at `at` (timeline time): split the clip, hold the source
 * frame for `hold` ticks, then resume playback from the frozen frame.
 * Implemented as a timeRemap static on the held segment — so undo is a
 * normal batch inverse and export takes the frame-render path.
 * Returns [] when `at` isn't strictly inside a media clip.
 */
export function freezeClipOps(
  project: Project,
  clipId: ClipId,
  at: TimeTicks,
  hold: TimeTicks = DEFAULT_FREEZE_TICKS,
): Op[] {
  const loc = findClip(project, clipId);
  if (!loc || loc.clip.kind !== "video") return []; // freeze is video-only (held audio frames are meaningless)
  const c = loc.clip;
  if (at <= c.start || at >= clipEnd(c) || hold <= 0) return [];
  const srcAt = sourceTimeAt(c as VideoClip | AudioClip, at);
  const holdDur = Math.min(hold, clipEnd(c) - at);

  const rightId = newId("clip");
  const ops: Op[] = [
    { type: "clip.split", clipId, at, newClipId: rightId },
    { type: "clip.set", clipId: rightId, patch: { timeRemap: { static: srcAt } } },
  ];
  if (clipEnd(c) - at > holdDur) {
    // tail after the freeze resumes from srcAt (split inherits sourceIn=srcAt)
    const restId = newId("clip");
    ops.push(
      { type: "clip.split", clipId: rightId, at: at + holdDur, newClipId: restId },
      { type: "clip.set", clipId: restId, patch: { timeRemap: null } },
    );
  }
  return ops;
}

/**
 * Ripple-insert: shift every clip starting at/after `at` (on `trackIds`, or
 * all tracks) right by `duration`, then emit `insertOps` (typically clip.add).
 * Caller supplies the insert ops so this stays payload-agnostic.
 */
export function rippleInsertOps(
  project: Project,
  at: TimeTicks,
  duration: TimeTicks,
  insertOps: Op[],
  trackIds?: string[],
): Op[] {
  const ops: Op[] = [];
  const wanted = trackIds ? new Set(trackIds) : undefined;
  for (const t of project.tracks) {
    if (wanted && !wanted.has(t.id)) continue;
    for (const c of t.clips) {
      if (c.start >= at) ops.push({ type: "clip.move", clipId: c.id, start: c.start + duration });
    }
  }
  return [...ops, ...insertOps];
}
