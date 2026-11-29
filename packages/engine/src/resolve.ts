import type { Clip, Project, Track, TrackTransition } from "@aiedit/core";
import { clipEnd } from "@aiedit/core";
import type { TimeTicks } from "@aiedit/core";

export interface ActiveClip {
  track: Track;
  clip: Clip;
  /** true when the clip is past its end but held by an outgoing transition. */
  tailHeld?: boolean;
}

/**
 * All clips active at timeline time t, grouped per track. A clip whose end
 * is covered by a transition blend window stays active (tail-held) so the
 * outgoing side of a crossfade/dip actually renders during the blend.
 */
export function activeClipsAt(p: Project, t: TimeTicks): ActiveClip[] {
  const out: ActiveClip[] = [];
  for (const track of p.tracks) {
    for (const clip of track.clips) {
      if (clip.enabled && clip.start <= t && clipEnd(clip) > t) {
        out.push({ track, clip });
        continue;
      }
      // outgoing tail of a transition: t inside [b.start, b.start + duration)
      if (clip.enabled && track.transitions) {
        for (const tr of track.transitions) {
          if (tr.aId !== clip.id) continue;
          const b = track.clips.find((c) => c.id === tr.bId);
          if (b && clipEnd(clip) <= t && t >= b.start && t < b.start + tr.duration) {
            out.push({ track, clip, tailHeld: true });
          }
        }
      }
    }
  }
  return out;
}

/** The transition active at t for an incoming clip, if any. */
export function transitionAt(track: Track, clip: Clip, t: TimeTicks): { tr: TrackTransition; p: number } | null {
  if (!track.transitions) return null;
  for (const tr of track.transitions) {
    if (tr.bId !== clip.id) continue;
    if (t >= clip.start && t < clip.start + tr.duration) {
      return { tr, p: tr.duration > 0 ? (t - clip.start) / tr.duration : 1 };
    }
  }
  return null;
}
