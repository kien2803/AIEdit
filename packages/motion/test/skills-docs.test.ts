import { describe, expect, it } from "vitest";
import {
  getSkillDoc, listSkillDocs, resolveSkills, SKILL_DOCS, skillContext,
} from "../src/skills-docs/resolver.js";

describe("skill docs", () => {
  it("all 10 doctrine files parse with required metadata", () => {
    const ids = listSkillDocs().map((d) => d.id).sort();
    expect(ids).toEqual([
      "camera-and-parallax", "composition-and-hierarchy", "kinetic-typography",
      "motion-blur", "motion-critique", "motion-doctrine", "scene-continuity",
      "shape-animation", "timing-and-easing", "transition-design",
    ]);
    for (const doc of Object.values(SKILL_DOCS)) {
      expect(doc.name.length).toBeGreaterThan(0);
      expect(doc.triggers.length).toBeGreaterThan(0);
      expect(doc.body.length).toBeGreaterThan(200);
      expect(doc.sections.length).toBeGreaterThanOrEqual(4);
      const heads = doc.sections.join(" ");
      if (doc.id === "motion-critique") {
        // the review doc carries categories + evidence rules, not principles
        expect(heads).toMatch(/Issue categories/i);
        expect(heads).toMatch(/Evidence/i);
      } else {
        // spec-required sections for design docs
        expect(heads).toMatch(/Principles/i);
        expect(heads).toMatch(/When to use/i);
        expect(heads).toMatch(/Validation/i);
      }
    }
  });

  it("resolver scores by trigger match", () => {
    const docs = resolveSkills({ text: "Create a kinetic typography intro" });
    expect(docs[0]?.id).toBe("kinetic-typography");
    expect(docs.length).toBeLessThanOrEqual(3);
  });

  it("motion-doctrine surfaces for generic briefs", () => {
    const docs = resolveSkills({ text: "a creative brief for an animated logo reveal" }, { limit: 5 });
    expect(docs.map((d) => d.id)).toContain("motion-doctrine");
  });

  it("stage filter excludes wrong-stage docs", () => {
    const planning = resolveSkills({ text: "camera parallax", stage: "planning" });
    expect(planning.every((d) => d.stage === "planning" || d.stage === "any")).toBe(true);
    const critique = resolveSkills({ text: "review the cut", stage: "critique" });
    expect(critique.map((d) => d.id)).toContain("motion-critique");
    expect(critique.map((d) => d.id)).not.toContain("kinetic-typography");
  });

  it("explicit ids bypass scoring", () => {
    const docs = resolveSkills({ ids: ["shape-animation", "motion-blur"], text: "unrelated" });
    expect(docs.map((d) => d.id)).toEqual(["shape-animation", "motion-blur"]);
  });

  it("skillContext produces prompt text with doc boundaries", () => {
    const docs = resolveSkills({ text: "smooth easing for a title" });
    const ctx = skillContext(docs);
    expect(ctx).toContain("--- skill:");
    expect(ctx.length).toBeGreaterThan(100);
  });

  it("getSkillDoc returns full body; unknown id is undefined", () => {
    expect(getSkillDoc("timing-and-easing")!.body).toContain("EaseSpec");
    expect(getSkillDoc("nope")).toBeUndefined();
  });
});
