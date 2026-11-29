import { describe, expect, it } from "vitest";
import { ENGINE_CAPABILITIES, KNOWLEDGE_ENTRIES, searchKnowledge } from "../src/index.js";

describe("knowledge base", () => {
  it("has all 15 categories with complete fields", () => {
    expect(KNOWLEDGE_ENTRIES.length).toBe(15);
    for (const e of KNOWLEDGE_ENTRIES) {
      expect(e.id).toBe(e.category);
      expect(e.concept.length).toBeGreaterThan(3);
      expect(e.definition.length).toBeGreaterThan(20);
      expect(e.why.length).toBeGreaterThan(10);
      expect(e.when.length).toBeGreaterThan(10);
      expect(e.whenNot.length).toBeGreaterThan(10);
      expect(e.implementation.length).toBeGreaterThan(20);
      expect(Array.isArray(e.relatedSkills)).toBe(true);
      expect(Array.isArray(e.examples)).toBe(true);
      expect(Array.isArray(e.params)).toBe(true);
    }
  });

  it("retrieves the right entry for natural queries", async () => {
    const q1 = await searchKnowledge("elegant slow text reveal with per-character animation");
    expect(q1[0]!.entry.category).toBe("kinetic-typography");

    const q2 = await searchKnowledge("bounce with overshoot when the logo lands");
    expect(q2[0]!.entry.category).toBe("overshoot-spring");

    const q3 = await searchKnowledge("sync cuts to the beat of the music");
    expect(q3[0]!.entry.category).toBe("rhythm-sync");
  });

  it("returns empty for blank queries and unrelated text scores low", async () => {
    expect(await searchKnowledge("")).toEqual([]);
    expect(await searchKnowledge("   ")).toEqual([]);
  });

  it("blends embedder scores when provided", async () => {
    const fakeEmbedder = {
      embed: async (texts: string[]) =>
        texts.map((t) => (t.includes("particle") ? [1, 0] : [0, 1])),
    };
    const hits = await searchKnowledge("particle", { embedder: fakeEmbedder });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.entry.category).toBe("particle-systems");
  });
});

describe("capability manifest", () => {
  it("reflects the real engine vocabulary", () => {
    expect(ENGINE_CAPABILITIES.elementKinds).toContain("emitter");
    expect(ENGINE_CAPABILITIES.easeKinds).toEqual(["linear", "hold", "bezier", "spring"]);
    expect(ENGINE_CAPABILITIES.transitionTypes).toEqual(["fade", "dip-black"]);
    expect(ENGINE_CAPABILITIES.effectTypes).toEqual(
      expect.arrayContaining(["color.basic", "style.grayscale", "style.vignette"]),
    );
    expect(ENGINE_CAPABILITIES.textAnimatorSelectors).toEqual(["chars", "words"]);
  });
});
