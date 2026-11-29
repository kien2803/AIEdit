import type { Clip, ClipId, Project } from "./model.js";
import type { Op } from "./ops.js";
import type { TimeTicks } from "./time.js";
import { clipEnd, findClip } from "./query.js";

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
