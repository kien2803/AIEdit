import {
  createTrack, makeAudioClip, makeVideoClip, newId, resolvePlacement, sec,
  type MediaAsset, type Op, type Project, type TimeTicks,
} from "@aiedit/core";
import type { CreativeAsset } from "./types.js";

/**
 * Materialization — a CreativeAsset is a catalog entry; inserting it into a
 * project produces regular ops (asset.add + clip.add) so undo/redo, the op
 * log, export and proposal review all work unchanged.
 */

/** Deterministic MediaAsset id for a library asset — stable across sessions. */
export function mediaAssetIdFor(creativeAssetId: string): string {
  return `ca_${creativeAssetId}`;
}

/** Inverse of mediaAssetIdFor — recover the library id from a MediaAsset. */
export function creativeAssetIdFor(mediaAssetId: string): string | null {
  return mediaAssetId.startsWith("ca_") ? mediaAssetId.slice(3) : null;
}

/**
 * Project-level MediaAsset for a file-backed creative asset.
 * `resolvedUrl` overrides payload.url — the host resolves "idb:<key>" to a
 * live object URL; builtin pack URLs pass through unchanged.
 */
export function toMediaAsset(asset: CreativeAsset, resolvedUrl?: string): MediaAsset | null {
  if (asset.payload.kind !== "file") return null;
  const kind = asset.payload.mediaKind;
  return {
    id: mediaAssetIdFor(asset.id),
    name: asset.name,
    kind,
    sourceUrl: resolvedUrl ?? asset.payload.url,
    ...(asset.durationTicks !== undefined ? { durationTicks: asset.durationTicks } : {}),
    ...(kind === "audio" ? { hasAudio: true } : {}),
  };
}

export type InsertResult = { ok: true; ops: Op[]; clipId: string } | { ok: false; error: string };

/**
 * Build the op batch that inserts a file-backed asset onto the timeline.
 * Finds (or creates) a kind-matching track, resolves placement against
 * neighbors, materializes the MediaAsset once. Returns an error object
 * instead of throwing so callers (UI + agent) report cleanly.
 */
export function insertOpsFor(
  project: Project,
  asset: CreativeAsset,
  opts: { at?: TimeTicks; trackId?: string; resolvedUrl?: string } = {},
): InsertResult {
  if (asset.payload.kind !== "file") {
    return { ok: false, error: "procedural asset — resolve its procedureId instead" };
  }
  const mediaKind = asset.payload.mediaKind;
  // images have no intrinsic duration — default like the media bin does
  const dur = asset.durationTicks ?? (mediaKind === "image" ? sec(5) : undefined);
  if (dur === undefined || dur <= 0) return { ok: false, error: "asset has no known duration" };

  const wantKind = mediaKind === "audio" ? "audio" : "video";
  const ops: Op[] = [];
  let track = opts.trackId
    ? project.tracks.find((t) => t.id === opts.trackId)
    : project.tracks.find((t) => t.kind === wantKind);
  if (!track) {
    const n = project.tracks.filter((t) => t.kind === wantKind).length + 1;
    track = createTrack(wantKind, `${wantKind === "video" ? "V" : "A"}${n}`, newId("track"));
    ops.push({ type: "track.add", track });
  }
  if (track.kind !== wantKind) {
    return { ok: false, error: `cannot place ${mediaKind} asset on a ${track.kind} track` };
  }

  const media = toMediaAsset(asset, opts.resolvedUrl);
  if (!media) return { ok: false, error: "asset is not file-backed" };
  if (!project.assets[media.id]) ops.push({ type: "asset.add", asset: media });

  const at = opts.at ?? track.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  const start = resolvePlacement(track, undefined, at, dur);
  if (start === null) return { ok: false, error: "no room at that position (collision)" };

  const clip = mediaKind === "audio"
    ? makeAudioClip({ assetId: media.id, start, sourceIn: 0 as TimeTicks, sourceOut: dur })
    : makeVideoClip({ assetId: media.id, start, sourceIn: 0 as TimeTicks, sourceOut: dur });
  ops.push({ type: "clip.add", trackId: track.id, clip });
  return { ok: true, ops, clipId: clip.id };
}
