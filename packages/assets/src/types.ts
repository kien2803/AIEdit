import type { TimeTicks } from "@aiedit/core";

/**
 * Creative Asset Ecosystem — unified metadata for everything a user or the
 * agent can pull onto the timeline: built-in pack media, user imports,
 * provider content (TTS voices, stock), and procedural motion presets.
 */

/** Top-level library the asset lives in. Drives workspace navigation. */
export type AssetCategory = "voice" | "music" | "sfx" | "motion" | "transition" | "graphics" | "footage";

export type AssetSourceType = "builtin" | "user" | "provider";

export interface AssetSource {
  type: AssetSourceType;
  /** Provider id when type === "provider" (e.g. "elevenlabs"). */
  provider?: string;
  /** Remote id inside the provider's catalog. */
  remoteId?: string;
}

export interface AssetLicense {
  name: string;
  attributionRequired: boolean;
  commercialUseAllowed: boolean;
  redistributionAllowed: boolean;
  sourceUrl?: string;
}

/**
 * Physical media vs procedural assets — different execution + storage needs:
 * - file: bytes reachable at `url`. URL schemes:
 *     "/pack/x.wav"      built-in pack file served by the app shell (stable across sessions)
 *     "idb:<key>"        blob in the local media store (user imports / generated audio)
 *     "https://…"        remote provider content
 * - procedure: an engine recipe referenced by id (scene builders, motion
 *   presets). Nothing to download — it compiles to ops at insert time.
 */
export type AssetPayload =
  | { kind: "file"; url: string; mediaKind: "audio" | "video" | "image" }
  | { kind: "procedure"; procedureId: string; params?: Record<string, number | string> };

export interface CreativeAsset {
  id: string;
  name: string;
  category: AssetCategory;
  /** Sub-kind within the category: "whoosh", "riser", "pad", "kinetic-type"… */
  type: string;
  description?: string;
  tags: string[];
  source: AssetSource;
  license?: AssetLicense;
  /** URL or idb: key for inline preview (audio file, thumbnail, demo clip). */
  preview?: string;
  durationTicks?: TimeTicks;
  payload: AssetPayload;
  metadata: Record<string, unknown>;
}

export interface AssetQuery {
  /** free text — tokenized match across name/type/tags/description/category. */
  text?: string;
  category?: AssetCategory | AssetCategory[];
  type?: string;
  tags?: string[];
  sourceType?: AssetSourceType;
  favoritesOnly?: boolean;
  includeMissing?: boolean;
  limit?: number;
}
