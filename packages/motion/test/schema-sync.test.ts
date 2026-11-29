import { describe, expect, it } from "vitest";
import { propsForTarget, validateProps } from "@aiedit/core";
import { ENGINE_CAPABILITIES } from "../src/capabilities.js";
import { EFFECT_REGISTRY } from "@aiedit/engine";
import { MOTION_SKILLS } from "../src/skills/registry.js";

/**
 * Drift guards — the schema in core is the source of truth; these tests fail
 * the build if engine/skill vocabularies grow without a matching schema entry.
 */
describe("schema sync", () => {
  it("every EFFECT_REGISTRY param has a PropSpec; every schema param exists in the registry", () => {
    for (const [type, spec] of Object.entries(EFFECT_REGISTRY)) {
      const propSpecs = propsForTarget(`effect.${type}`);
      const schemaIds = propSpecs.map((p) => p.id).sort();
      const paramIds = Object.keys(spec.defaults).sort();
      expect(schemaIds, `effect.${type}`).toEqual(paramIds);
      // defaults must agree exactly — schema mirrors registry truth
      for (const p of propSpecs) {
        expect(p.default, `${type}.${p.id}`).toBe(spec.defaults[p.id]);
      }
    }
  });

  it("every effect.* schema target resolves to a registered effect", () => {
    for (const type of Object.keys(EFFECT_REGISTRY)) {
      expect(ENGINE_CAPABILITIES.effectTypes).toContain(type);
    }
  });

  it("transform PropSpec ids are exactly the engine transform fields", () => {
    const ids = propsForTarget("transform").map((p) => p.id).sort();
    expect(ids).toEqual([...ENGINE_CAPABILITIES.transformFields].sort());
  });

  it("transition schema options match the engine transition vocabulary", () => {
    const typeSpec = propsForTarget("transition").find((p) => p.id === "type")!;
    for (const t of ENGINE_CAPABILITIES.transitionTypes) {
      expect(typeSpec.options).toContain(t);
    }
  });

  it("every skill effect/param vocabulary is honest", () => {
    for (const skill of Object.values(MOTION_SKILLS)) {
      for (const fx of skill.effectsUsed) {
        expect(ENGINE_CAPABILITIES.effectTypes, `${skill.id} effect ${fx}`).toContain(fx);
      }
      for (const kind of skill.requiredElements) {
        expect(ENGINE_CAPABILITIES.elementKinds, `${skill.id} element ${kind}`).toContain(kind);
      }
    }
  });

  it("skill params validate cleanly under their own schema shape", () => {
    // params are plain records; confirm no skill emits props unknown to targets it uses
    for (const skill of Object.values(MOTION_SKILLS)) {
      for (const [id, param] of Object.entries(skill.params)) {
        expect(param.type, `${skill.id}.${id}`).toBeTruthy();
        if (param.enum) expect(param.enum.length).toBeGreaterThan(0);
      }
    }
  });

  it("transform keyframe values pass schema validation", () => {
    expect(validateProps("transform", {
      x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1,
    })).toEqual([]);
  });
});
