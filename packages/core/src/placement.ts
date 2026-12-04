import type { Clip, ClipId, Project, Track } from "./model.js";
import type { Op } from "./ops.js";
import type { TimeTicks } from "./time.js";
import { clipEnd, findClip } from "./query.js";
import { findElementIn } from "./ops.js";

export interface Interval {
  start: TimeTicks;
  end: TimeTicks;
  clipId: ClipId;
}

export function occupiedIntervals(track: Track, ignore?: ClipId): Interval[] {
  return track.clips
    .filter((c) => c.id !== ignore)
    .map((c) => ({ start: c.start, end: clipEnd(c), clipId: c.id }))
    .sort((a, b) => a.start - b.start);
}

function overlaps(start: TimeTicks, end: TimeTicks, iv: Interval): boolean {
  return start < iv.end && end > iv.start;
}

/**
 * Find the nearest non-overlapping start on a track for a clip of `duration`.
 * Returns null if no placement exists near the desired position (caller should
 * snap back / reject the drop).
 */
export function resolvePlacement(
  track: Track,
  ignoreClipId: ClipId | undefined,
  desiredStart: TimeTicks,
  duration: TimeTicks,
): TimeTicks | null {
  if (track.locked) return null; // locked tracks accept no new placement
  const ivs = occupiedIntervals(track, ignoreClipId);
  const fits = (s: TimeTicks) =>
    s >= 0 && !ivs.some((iv) => overlaps(s, s + duration, iv));
  if (fits(desiredStart)) return desiredStart;

  // Candidate placements: abutting each occupied interval on either side.
  const candidates: TimeTicks[] = [];
  for (const iv of ivs) {
    candidates.push(iv.end);
    candidates.push(iv.start - duration);
  }
  candidates.push(0);
  let best: TimeTicks | null = null;
  for (const c of candidates) {
    if (!fits(c)) continue;
    if (best === null || Math.abs(c - desiredStart) < Math.abs(best - desiredStart)) best = c;
  }
  return best;
}

/**
 * Clamp a trim delta so the resized edge does not overlap neighbors on the
 * same track. (Source-media bounds are clamped separately by the caller.)
 */
export function clampTrimDelta(track: Track, clip: Clip, edge: "in" | "out", delta: TimeTicks): TimeTicks {
  if (track.locked) return 0; // locked clips can't be retimed
  const ivs = occupiedIntervals(track, clip.id);
  if (edge === "in") {
    const nearestEndBefore = ivs
      .filter((iv) => iv.end <= clip.start)
      .reduce((m, iv) => Math.max(m, iv.end), 0);
    const minStart = Math.max(0, nearestEndBefore);
    return Math.min(Math.max(delta, minStart - clip.start), clip.duration - 1);
  }
  const nearestStartAfter = ivs
    .filter((iv) => iv.start >= clipEnd(clip))
    .reduce((m, iv) => Math.min(m, iv.start), Number.MAX_SAFE_INTEGER);
  const maxEnd = nearestStartAfter === Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER / 4 : nearestStartAfter;
  return Math.max(Math.min(delta, maxEnd - clipEnd(clip)), 1 - clip.duration);
}

/**
 * Ripple-delete: ops that remove `clipIds` and shift later clips on the same
 * track left by the removed duration. Returns [] if nothing selected.
 */
export function rippleDeleteOps(tracks: Track[], clipIds: ClipId[]): import("./ops.js").Op[] {
  const ops: import("./ops.js").Op[] = [];
  const idSet = new Set(clipIds);
  for (const track of tracks) {
    if (track.locked) continue; // locked tracks are untouchable
    const removed = track.clips.filter((c) => idSet.has(c.id)).sort((a, b) => a.start - b.start);
    if (removed.length === 0) continue;
    for (const c of track.clips) {
      if (idSet.has(c.id)) {
        ops.push({ type: "clip.remove", clipId: c.id });
        continue;
      }
      const shift = removed
        .filter((r) => clipEnd(r) <= c.start)
        .reduce((s, r) => s + r.duration, 0);
      if (shift > 0) ops.push({ type: "clip.move", clipId: c.id, start: c.start - shift });
    }
  }
  return ops;
}

/**
 * Conflict guard for agent/tool-issued op batches: lists every op that would
 * touch locked content — a locked track, a clip living on one, or a locked
 * scene element / a scene referenced from a locked track. The ops system
 * itself stays semantics-only; callers (agent applyOps, proposal acceptance)
 * run this to honour the user's "don't touch this" flags. An empty result
 * means the batch leaves locked content alone.
 */
export function lockedOpViolations(p: Project, ops: Op[]): string[] {
  const violations: string[] = [];
  const lockedTrack = (id: string | undefined) =>
    id !== undefined && p.tracks.some((t) => t.id === id && t.locked);
  const clipTrack = (clipId: string) => findClip(p, clipId)?.track;
  // a scene is protected when any locked track plays it — editing it would
  // silently change what the locked clip renders
  const sceneLocked = (sceneId: string) =>
    p.tracks.some((t) => t.locked && t.clips.some((c) => c.kind === "scene" && c.sceneId === sceneId));
  const elementLocked = (sceneId: string, elementId: string) => {
    const el = findElementIn(p.scenes[sceneId]?.elements ?? [], elementId);
    return el?.locked === true;
  };
  const clipOp = (type: string, clipId: string) => {
    const t = clipTrack(clipId);
    if (t?.locked) violations.push(`${type}: clip ${clipId} is on locked track "${t.name}"`);
  };

  for (const op of ops) {
    switch (op.type) {
      case "clip.add":
        if (lockedTrack(op.trackId)) violations.push(`clip.add: track "${op.trackId}" is locked`);
        break;
      case "clip.move":
        clipOp("clip.move", op.clipId);
        if (op.trackId && lockedTrack(op.trackId)) violations.push(`clip.move: target track "${op.trackId}" is locked`);
        break;
      case "clip.remove": case "clip.replace": case "clip.trim":
      case "clip.split": case "clip.setSpeed": case "clip.set": case "clip.slip":
      case "key.set": case "key.remove": case "key.toggle":
      case "effect.add": case "effect.remove": case "effect.setParam": case "effect.setData":
        clipOp(op.type, op.clipId);
        break;
      case "clip.link": case "clip.unlink":
        for (const id of op.clipIds) clipOp(op.type, id);
        break;
      case "track.remove": case "track.set": case "track.reorder":
        if (lockedTrack(op.trackId)) violations.push(`${op.type}: track "${op.trackId}" is locked`);
        break;
      case "transition.add": case "transition.remove": case "transition.set":
        if (lockedTrack(op.trackId)) violations.push(`${op.type}: track "${op.trackId}" is locked`);
        break;
      case "scene.upsert":
        if (sceneLocked(op.scene.id)) violations.push(`scene.upsert: scene ${op.scene.id} is referenced by a locked track`);
        break;
      case "scene.remove":
        if (sceneLocked(op.sceneId)) violations.push(`scene.remove: scene ${op.sceneId} is referenced by a locked track`);
        break;
      case "element.add":
        if (sceneLocked(op.sceneId)) violations.push(`element.add: scene ${op.sceneId} is referenced by a locked track`);
        break;
      case "element.remove": case "element.set":
        if (sceneLocked(op.sceneId)) violations.push(`${op.type}: scene ${op.sceneId} is referenced by a locked track`);
        else if (elementLocked(op.sceneId, op.elementId)) violations.push(`${op.type}: element "${op.elementId}" is locked`);
        break;
      default:
        break;
    }
  }
  return violations;
}
