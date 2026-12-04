import type { TimeTicks } from "@aiedit/core";
import { ENGINE_CAPABILITIES } from "../capabilities.js";
import { getSkill, resolveSkillParams } from "../skills/registry.js";
import type { BlueprintPalette, MotionDesignBlueprint } from "../blueprint/types.js";

/**
 * SkillPack — the portable, versioned style-skill format (Part 9).
 * A pack carries creative principles + tokens that ACTUALLY steer the
 * Director: palette/typography/transition overrides reach the compiled ops,
 * `skills` whitelists which motion skills may be used, `paramDefaults`
 * pre-fill scene params, and `principles` are injected into the Director's
 * context. `applySkillPack` reports `notes` for every applied/unsupported
 * part so the run feed can show what the pack changed.
 */
export interface SkillPack {
  format: "aiedit.skillpack";
  version: 1;
  id: string;
  name: string;
  description?: string;
  author?: string;
  license?: { name: string; attributionRequired?: boolean };
  /** palette tokens — override the blueprint palette for every scene. */
  palette?: Partial<BlueprintPalette>;
  typography?: { face?: string; headlineScale?: number };
  /** transition language applied to the whole piece. */
  transitions?: { type?: "fade" | "dip-black"; durationTicks?: TimeTicks };
  /** whitelist of motion-skill ids the Director may use; omitted = all. */
  skills?: string[];
  /** per-scene duration bounds guidance in seconds. */
  pacing?: { minSceneSec?: number; maxSceneSec?: number };
  /** creative principles — injected into the Director's context. */
  principles?: string[];
  /** per-skill param defaults, filled under each scene's explicit params. */
  paramDefaults?: Record<string, Record<string, unknown>>;
}

const HEX = /^#[0-9a-fA-F]{3,8}$/;
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Strict structural validation — returns the normalized pack or errors. */
export function validateSkillPack(raw: unknown):
  | { ok: true; pack: SkillPack }
  | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { ok: false, errors: ["pack is not an object"] };
  if (raw["format"] !== "aiedit.skillpack") errors.push(`format must be "aiedit.skillpack" (got ${String(raw["format"])})`);
  if (raw["version"] !== 1) errors.push(`version must be 1 (got ${String(raw["version"])})`);
  if (typeof raw["id"] !== "string" || !(raw["id"] as string).trim()) errors.push("id is required");
  if (typeof raw["name"] !== "string" || !(raw["name"] as string).trim()) errors.push("name is required");

  const pal = raw["palette"];
  if (pal !== undefined) {
    if (!isObj(pal)) errors.push("palette must be an object");
    else for (const [k, c] of Object.entries(pal)) {
      if (!["base", "accent", "muted"].includes(k)) errors.push(`palette.${k}: unknown token`);
      else if (typeof c !== "string" || !HEX.test(c)) errors.push(`palette.${k} is not a hex color: ${String(c)}`);
    }
  }

  const ty = raw["typography"];
  if (ty !== undefined) {
    if (!isObj(ty)) errors.push("typography must be an object");
    else {
      if (ty["face"] !== undefined && typeof ty["face"] !== "string") errors.push("typography.face must be a string");
      const hs = ty["headlineScale"];
      if (hs !== undefined && (typeof hs !== "number" || hs < 0.05 || hs > 0.3)) {
        errors.push("typography.headlineScale must be 0.05–0.3");
      }
    }
  }

  const tr = raw["transitions"];
  if (tr !== undefined) {
    if (!isObj(tr)) errors.push("transitions must be an object");
    else {
      if (tr["type"] !== undefined && !ENGINE_CAPABILITIES.transitionTypes.includes(String(tr["type"]))) {
        errors.push(`transitions.type unsupported: ${String(tr["type"])}`);
      }
      const d = tr["durationTicks"];
      if (d !== undefined && (typeof d !== "number" || !Number.isFinite(d) || d < 0 || d > 270_000)) {
        errors.push("transitions.durationTicks must be 0–3s (270000 ticks)");
      }
    }
  }

  const skills = raw["skills"];
  if (skills !== undefined) {
    if (!Array.isArray(skills) || skills.some((s) => typeof s !== "string")) {
      errors.push("skills must be an array of skill ids");
    } else {
      for (const s of skills as string[]) {
        if (!getSkill(s)) errors.push(`skills: unknown skill id "${s}"`);
      }
      if (!skills.length) errors.push("skills whitelist is empty");
    }
  }

  const pacing = raw["pacing"];
  if (pacing !== undefined) {
    if (!isObj(pacing)) errors.push("pacing must be an object");
    else {
      for (const k of ["minSceneSec", "maxSceneSec"] as const) {
        const v = pacing[k];
        if (v !== undefined && (typeof v !== "number" || v <= 0 || v > 60)) {
          errors.push(`pacing.${k} must be 0–60s`);
        }
      }
      if (typeof pacing["minSceneSec"] === "number" && typeof pacing["maxSceneSec"] === "number"
        && pacing["minSceneSec"] > pacing["maxSceneSec"]) {
        errors.push("pacing.minSceneSec > maxSceneSec");
      }
    }
  }

  const principles = raw["principles"];
  if (principles !== undefined && (!Array.isArray(principles) || principles.some((p) => typeof p !== "string"))) {
    errors.push("principles must be an array of strings");
  }

  const pd = raw["paramDefaults"];
  if (pd !== undefined) {
    if (!isObj(pd)) errors.push("paramDefaults must be an object");
    else for (const [skillId, params] of Object.entries(pd)) {
      if (!getSkill(skillId)) errors.push(`paramDefaults: unknown skill id "${skillId}"`);
      else if (!isObj(params)) errors.push(`paramDefaults.${skillId} must be an object`);
    }
  }

  if (errors.length) return { ok: false, errors };
  return { ok: true, pack: raw as unknown as SkillPack };
}

export function serializeSkillPack(pack: SkillPack): string {
  return JSON.stringify(pack, null, 2);
}

export function parseSkillPack(json: string):
  | { ok: true; pack: SkillPack }
  | { ok: false; errors: string[] } {
  try {
    return validateSkillPack(JSON.parse(json));
  } catch (e) {
    return { ok: false, errors: [`not JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
}

/**
 * Apply a pack to a blueprint — returns a NEW blueprint plus `notes`
 * describing exactly what the pack changed (used / unsupported / remapped).
 * Scene params always win over pack paramDefaults; the pack may only
 * constrain the palette, type, transitions, duration bounds and the skill
 * whitelist (disallowed skills are remapped to the first allowed skill).
 */
export function applySkillPack(
  bp: MotionDesignBlueprint,
  pack: SkillPack,
): { bp: MotionDesignBlueprint; notes: string[] } {
  const notes: string[] = [];
  const out: MotionDesignBlueprint = JSON.parse(JSON.stringify(bp)) as MotionDesignBlueprint;

  if (pack.palette) {
    for (const [k, v] of Object.entries(pack.palette)) {
      if (v === undefined) continue;
      out.palette[k as keyof BlueprintPalette] = v;
      notes.push(`palette.${k} → ${v}`);
    }
  }
  if (pack.typography?.face) { out.typography.face = pack.typography.face; notes.push(`typography.face → ${pack.typography.face}`); }
  if (typeof pack.typography?.headlineScale === "number") {
    out.typography.headlineScale = pack.typography.headlineScale;
    notes.push(`typography.headlineScale → ${pack.typography.headlineScale}`);
  }
  if (pack.transitions?.type) { out.transitions.type = pack.transitions.type; notes.push(`transitions.type → ${pack.transitions.type}`); }
  if (typeof pack.transitions?.durationTicks === "number") {
    out.transitions.durationTicks = Math.max(0, Math.round(pack.transitions.durationTicks)) as TimeTicks;
    notes.push(`transitions.duration → ${(out.transitions.durationTicks / 90_000).toFixed(2)}s`);
  }

  const allowed = pack.skills?.length ? new Set(pack.skills) : null;
  const whitelist = pack.skills ?? [];
  const minS = pack.pacing?.minSceneSec ?? -Infinity;
  const maxS = pack.pacing?.maxSceneSec ?? Infinity;

  out.scenes = out.scenes.flatMap((sc, i) => {
    const next = { ...sc, params: { ...sc.params } };
    if (allowed && !allowed.has(next.skillId)) {
      // remap to the first whitelisted skill whose required params can be
      // satisfied (pack paramDefaults + the scene's own params); if none
      // can, drop the scene — an invalid scene must never reach the compiler
      const fallback = whitelist.find((id) => {
        const skill = getSkill(id);
        return skill && resolveSkillParams(skill, { ...pack.paramDefaults?.[id], ...next.params }).ok;
      });
      if (!fallback) {
        notes.push(`scene ${i}: skill "${next.skillId}" not in pack whitelist and no allowed skill accepts its params — scene dropped`);
        return [];
      }
      notes.push(`scene ${i}: skill "${next.skillId}" not in pack whitelist → remapped to "${fallback}"`);
      next.skillId = fallback;
    }
    const defaults = pack.paramDefaults?.[next.skillId];
    if (defaults) {
      const missing = Object.keys(defaults).filter((k) => next.params[k] === undefined);
      if (missing.length) {
        for (const k of missing) next.params[k] = defaults[k];
        notes.push(`scene ${i} (${next.skillId}): params filled from pack (${missing.join(", ")})`);
      }
    }
    if (minS !== -Infinity || maxS !== Infinity) {
      const sec = next.durationTicks / 90_000;
      const clamped = Math.min(maxS, Math.max(minS, sec));
      if (clamped !== sec) {
        next.durationTicks = Math.round(clamped * 90_000) as TimeTicks;
        notes.push(`scene ${i}: duration ${sec.toFixed(1)}s → ${clamped.toFixed(1)}s (pack pacing)`);
      }
    }
    return [next];
  });

  if (!notes.length) notes.push("pack applied (no overrides)");
  return { bp: out, notes };
}

/** Built-in example — also serves as the canonical export sample. */
export const EXAMPLE_SKILL_PACK: SkillPack = {
  format: "aiedit.skillpack",
  version: 1,
  id: "broadcast-warm",
  name: "Broadcast Warm",
  description: "Warm broadcast-station language: dark warm base, single orange accent, confident dips.",
  license: { name: "CC0", attributionRequired: false },
  palette: { base: "#17130f", accent: "#e04e14", muted: "#a8a29e" },
  typography: { face: "sans-serif", headlineScale: 0.14 },
  transitions: { type: "dip-black", durationTicks: 54_000 },
  pacing: { minSceneSec: 2, maxSceneSec: 8 },
  principles: [
    "Station-chrome details (TX labels, ON AIR bugs) add authenticity",
    "Let each headline land with a hard hit, then breathe",
  ],
  paramDefaults: { "kinetic-type": { selector: "words", rise: 90 } },
};
