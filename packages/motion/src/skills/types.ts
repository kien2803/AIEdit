import type { SceneElement, TimeTicks } from "@aiedit/core";

/**
 * Motion skill — a reusable, engine-honest motion-graphics capability.
 * A skill is NOT a scene template: it is a parametric builder whose output
 * is a recipe of real SceneElements the engine can render. Params are
 * schema-validated; build() output is validated against the element model.
 */

/** JSON-schema-lite param spec (same shape as agent's ArgSchema). */
export interface SkillParam {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  required?: boolean;
  enum?: readonly (string | number)[];
  min?: number;
  max?: number;
  description?: string;
  default?: unknown;
}

export interface SkillContext {
  /** project canvas — skills size elements relative to it. */
  width: number;
  height: number;
  palette: { base: string; accent: string; muted: string };
  idGen: (prefix: string) => string;
}

export interface SceneRecipe {
  durationTicks: TimeTicks;
  elements: SceneElement[];
}

export interface MotionSkill {
  id: string;
  name: string;
  /** what the skill can express — shown to the Director. */
  capabilities: string[];
  /** element kinds it emits (must ⊆ ENGINE_CAPABILITIES.elementKinds). */
  requiredElements: string[];
  params: Record<string, SkillParam>;
  timingConstraints: { minTicks: TimeTicks; maxTicks: TimeTicks };
  /** effect types it may attach — must ⊆ ENGINE_CAPABILITIES.effectTypes. */
  effectsUsed: string[];
  perfCost: "low" | "medium" | "high";
  /** e.g. "scene-renderer + frame-export" */
  renderCompat: string;
  /** knowledge-entry ids that inform this skill's parameters. */
  knowledge: string[];
  build(params: Record<string, unknown>, ctx: SkillContext): SceneRecipe;
  /** one-line example of what it produces — for the Director prompt. */
  example: string;
}
