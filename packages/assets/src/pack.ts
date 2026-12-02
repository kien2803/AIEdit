import type { TimeTicks } from "@aiedit/core";
import type { AssetLicense, CreativeAsset } from "./types.js";
import { listPresets } from "./presets.js";
import manifest from "./pack.manifest.json";

/**
 * Built-in pack — audio files synthesized by scripts/gen-pack.mjs into
 * apps/web/public/pack (served at /pack/<file>) + procedural entries backed
 * by real in-app scene builders. All carry a redistribution-safe license.
 */
export const PACK_BASE = "/pack/";

interface PackEntry {
  id: string;
  name: string;
  category: CreativeAsset["category"];
  type: string;
  tags: string[];
  description?: string;
  file: string;
  durationTicks: number;
  peaks?: number[];
  metadata?: Record<string, unknown>;
}

interface PackManifest {
  version: number;
  license: AssetLicense;
  assets: PackEntry[];
}

const pack = manifest as PackManifest;

export function packLicense(): AssetLicense { return pack.license; }

/** File-backed built-in assets from the generated manifest. */
export function builtinAssets(): CreativeAsset[] {
  return pack.assets.map((e) => ({
    id: e.id,
    name: e.name,
    category: e.category,
    type: e.type,
    ...(e.description ? { description: e.description } : {}),
    tags: e.tags,
    source: { type: "builtin" as const },
    license: pack.license,
    preview: `${PACK_BASE}${e.file}`,
    durationTicks: e.durationTicks as TimeTicks,
    payload: { kind: "file" as const, url: `${PACK_BASE}${e.file}`, mediaKind: "audio" as const },
    metadata: { ...(e.peaks ? { peaks: e.peaks } : {}), ...(e.metadata ?? {}) },
  }));
}

/**
 * Procedural built-ins — the Motion & Animation Library. Every row maps 1:1
 * to a MotionPreset whose build() emits real ops (scene/keyframe/transition/
 * effect ops rendered by the existing engine and exported by frame-render).
 * `builtin:*` procedureIds are legacy demo scenes handled by the host shell.
 */
export function proceduralAssets(): CreativeAsset[] {
  const presetAssets: CreativeAsset[] = listPresets().map((p) => ({
    id: `preset_${p.id}`,
    name: p.name,
    category: p.family === "transition" ? "transition" as const : "motion" as const,
    type: `motion-${p.family}`,
    description: p.description,
    tags: [...p.tags, p.family],
    source: { type: "builtin" },
    license: pack.license,
    ...(p.defaultDurationTicks ? { durationTicks: p.defaultDurationTicks } : {}),
    payload: { kind: "procedure", procedureId: p.id },
    metadata: { family: p.family, target: p.target, params: p.params },
  }));
  return [
    ...presetAssets,
    {
      id: "proc_logo_intro",
      name: "Logo Intro Scene",
      category: "motion",
      type: "scene-template",
      description: "Built-in AIedit logo intro — animated brand scene.",
      tags: ["intro", "logo", "brand", "scene", "animation"],
      source: { type: "builtin" },
      license: pack.license,
      payload: { kind: "procedure", procedureId: "builtin:logo-intro" },
      metadata: {},
    },
    {
      id: "proc_motion_graphic",
      name: "Motion Graphic Scene",
      category: "motion",
      type: "scene-template",
      description: "Generated motion-graphics scene (shapes + kinetic text).",
      tags: ["motion", "graphics", "shapes", "kinetic", "animation"],
      source: { type: "builtin" },
      license: pack.license,
      payload: { kind: "procedure", procedureId: "builtin:motion-graphic" },
      metadata: {},
    },
    {
      id: "proc_app_promo",
      name: "App Promo Sequence",
      category: "motion",
      type: "scene-template",
      description: "Multi-scene product promo sequence.",
      tags: ["promo", "product", "sequence", "animation"],
      source: { type: "builtin" },
      license: pack.license,
      payload: { kind: "procedure", procedureId: "builtin:app-promo" },
      metadata: {},
    },
  ];
}

export function builtinPack(): CreativeAsset[] {
  return [...builtinAssets(), ...proceduralAssets()];
}
