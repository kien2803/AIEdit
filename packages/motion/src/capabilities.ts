import { EFFECT_REGISTRY } from "@aiedit/engine";

/**
 * EngineCapabilities — the honesty layer. Everything the motion brain may
 * emit (blueprints, skills, director output, critic fixes) must resolve
 * against this manifest. It is derived from the real renderer/model
 * vocabulary — when the engine grows, this grows with it. A skill or
 * blueprint referencing anything outside this fails validation rather than
 * silently emitting an unsupported effect.
 *
 * Sources of truth:
 *   elementKinds / animatorSelectors / shapeKinds / transformFields —
 *     core/src/model.ts (SceneElement union, TextAnimator, ShapeElement, Transform)
 *   easeKinds — core/src/model.ts (EaseSpec union)
 *   transitionTypes — core/src/model.ts (TransitionSpec)
 *   effectTypes — engine/src/effects.ts (EFFECT_REGISTRY keys)
 */
export interface EngineCapabilities {
  elementKinds: readonly string[];
  textAnimatorSelectors: readonly string[];
  shapeKinds: readonly string[];
  easeKinds: readonly string[];
  transitionTypes: readonly string[];
  effectTypes: readonly string[];
  transformFields: readonly string[];
}

export const ENGINE_CAPABILITIES: EngineCapabilities = {
  elementKinds: ["shape", "text", "footage", "group", "emitter", "camera"],
  textAnimatorSelectors: ["chars", "words"],
  shapeKinds: ["rect", "ellipse"],
  easeKinds: ["linear", "hold", "bezier", "spring"],
  transitionTypes: ["fade", "dip-black"],
  effectTypes: Object.keys(EFFECT_REGISTRY),
  transformFields: ["x", "y", "scaleX", "scaleY", "rotation", "opacity"],
};

export function isEffectType(type: string): boolean {
  return ENGINE_CAPABILITIES.effectTypes.includes(type);
}

export function isEaseKind(kind: string): boolean {
  return ENGINE_CAPABILITIES.easeKinds.includes(kind);
}
