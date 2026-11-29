import { ticks, type TimeTicks } from "@aiedit/core";
import { ENGINE_CAPABILITIES } from "../capabilities.js";
import { getSkill, resolveSkillParams } from "../skills/registry.js";
import type { MotionDesignBlueprint } from "./types.js";

/**
 * validateBlueprint — the gate between a Director's output and the
 * compiler. Rejects anything the engine cannot express: unknown skills,
 * bad params, unsupported effects/eases/transitions, absurd durations.
 * Returns null when valid, else a human-readable reason.
 */
export function validateBlueprint(bp: MotionDesignBlueprint): string | null {
  if (!bp.scenes.length) return "blueprint has no scenes";
  if (!bp.transitions || !ENGINE_CAPABILITIES.transitionTypes.includes(bp.transitions.type)) {
    return `unsupported transition type ${bp.transitions?.type}`;
  }
  const hexRe = /^#[0-9a-fA-F]{3,8}$/;
  for (const [k, c] of Object.entries(bp.palette ?? {})) {
    if (typeof c !== "string" || !hexRe.test(c)) return `palette.${k} is not a hex color: ${c}`;
  }
  for (const [i, sc] of bp.scenes.entries()) {
    const skill = getSkill(sc.skillId);
    if (!skill) return `scene ${i}: unknown skill "${sc.skillId}"`;
    const r = resolveSkillParams(skill, sc.params ?? {});
    if (!r.ok) return `scene ${i} (${sc.skillId}): ${r.error}`;
    if (sc.durationTicks <= 0) return `scene ${i}: durationTicks <= 0`;
    if (sc.durationTicks > ticks.fromSeconds(60)) return `scene ${i}: duration ${(ticks.toSeconds(sc.durationTicks)).toFixed(1)}s exceeds 60s`;
    for (const fx of skill.effectsUsed) {
      if (!ENGINE_CAPABILITIES.effectTypes.includes(fx)) {
        return `scene ${i}: skill "${sc.skillId}" uses unsupported effect "${fx}"`;
      }
    }
  }
  return null;
}

/** Clamp a scene's requested duration into its skill's timing constraints. */
export function clampSceneDuration(skillId: string, durationTicks: TimeTicks): TimeTicks {
  const skill = getSkill(skillId);
  if (!skill) return durationTicks;
  const { minTicks, maxTicks } = skill.timingConstraints;
  return Math.min(maxTicks, Math.max(minTicks, durationTicks)) as TimeTicks;
}
