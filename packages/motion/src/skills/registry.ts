import { BUILTIN_SKILLS } from "./builtin.js";
import type { MotionSkill, SkillContext, SceneRecipe } from "./types.js";

export const MOTION_SKILLS: Record<string, MotionSkill> =
  Object.fromEntries(BUILTIN_SKILLS.map((s) => [s.id, s]));

export function getSkill(id: string): MotionSkill | undefined {
  return MOTION_SKILLS[id];
}

/**
 * Fill defaults and validate params against the skill's schema.
 * Returns the resolved params or an error string.
 */
export function resolveSkillParams(
  skill: MotionSkill,
  params: Record<string, unknown>,
): { ok: true; params: Record<string, unknown> } | { ok: false; error: string } {
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(skill.params)) {
    let v = params[key];
    if (v === undefined) {
      if (spec.default !== undefined) v = spec.default;
      else if (spec.required) return { ok: false, error: `missing required param "${key}"` };
      else continue;
    }
    const t = spec.type;
    const okType =
      (t === "string" && typeof v === "string") ||
      ((t === "number" || t === "integer") && typeof v === "number" && Number.isFinite(v)) ||
      (t === "boolean" && typeof v === "boolean") ||
      (t === "array" && Array.isArray(v)) ||
      (t === "object" && typeof v === "object" && v !== null && !Array.isArray(v));
    if (!okType) return { ok: false, error: `param "${key}" must be ${t}` };
    if (t === "integer" && !Number.isInteger(v)) return { ok: false, error: `param "${key}" must be integer` };
    if (spec.enum && !spec.enum.includes(v as string | number)) {
      return { ok: false, error: `param "${key}" must be one of ${spec.enum.join(",")}` };
    }
    if (typeof v === "number") {
      if (spec.min !== undefined && v < spec.min) return { ok: false, error: `param "${key}" < ${spec.min}` };
      if (spec.max !== undefined && v > spec.max) return { ok: false, error: `param "${key}" > ${spec.max}` };
    }
    out[key] = v;
  }
  return { ok: true, params: out };
}

export function runSkill(
  id: string,
  params: Record<string, unknown>,
  ctx: SkillContext,
): { ok: true; recipe: SceneRecipe } | { ok: false; error: string } {
  const skill = getSkill(id);
  if (!skill) return { ok: false, error: `unknown skill "${id}"` };
  const r = resolveSkillParams(skill, params);
  if (!r.ok) return r;
  return { ok: true, recipe: skill.build(r.params, ctx) };
}
