import { describe, expect, it } from "vitest";
import {
  createProject, deserializeProject, Dispatcher, findElementIn,
  lintProject, newId, serializeProject,
} from "@aiedit/core";
import { blueprintToOps } from "../src/compile.js";
import { validateBlueprint } from "../src/blueprint/validate.js";
import {
  applySkillPack, EXAMPLE_SKILL_PACK, parseSkillPack, serializeSkillPack,
  validateSkillPack, type SkillPack,
} from "../src/skillpack/pack.js";
import type { MotionDesignBlueprint } from "../src/blueprint/types.js";

const S = 90_000;

function bp(over: Partial<MotionDesignBlueprint> = {}): MotionDesignBlueprint {
  return {
    brief: "b", concept: "c", style: "s", mood: ["modern"],
    palette: { base: "#0e1116", accent: "#4f8cff", muted: "#9db8e8" },
    typography: { face: "sans-serif", headlineScale: 0.12 },
    scenes: [
      { role: "hook", skillId: "title-card", params: { headline: "HI" }, durationTicks: 3 * S },
      { role: "body", skillId: "particle-burst", params: {}, durationTicks: 2.5 * S },
      { role: "cta", skillId: "logo-reveal", params: { wordmark: "HI" }, durationTicks: 3 * S },
    ],
    transitions: { type: "fade", durationTicks: 0.3 * S },
    sound: { notes: "" }, rationale: "r",
    ...over,
  };
}

describe("SkillPack validation", () => {
  it("accepts the bundled example pack", () => {
    const r = validateSkillPack(EXAMPLE_SKILL_PACK);
    expect(r.ok, r.ok ? "" : r.errors.join("; ")).toBe(true);
  });

  it("round-trips through serialize → parse", () => {
    const r = parseSkillPack(serializeSkillPack(EXAMPLE_SKILL_PACK));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.pack.id).toBe("broadcast-warm");
  });

  it("rejects bad packs with specific errors", () => {
    const cases: { raw: unknown; expect: RegExp }[] = [
      { raw: {}, expect: /format/ },
      { raw: { ...EXAMPLE_SKILL_PACK, version: 2 }, expect: /version/ },
      { raw: { ...EXAMPLE_SKILL_PACK, palette: { accent: "orange" } }, expect: /hex/ },
      { raw: { ...EXAMPLE_SKILL_PACK, skills: ["nope"] }, expect: /unknown skill/ },
      { raw: { ...EXAMPLE_SKILL_PACK, skills: [] }, expect: /empty/ },
      { raw: { ...EXAMPLE_SKILL_PACK, transitions: { type: "wipe-left" } }, expect: /unsupported/ },
      { raw: { ...EXAMPLE_SKILL_PACK, paramDefaults: { "ghost-skill": {} } }, expect: /unknown skill/ },
      { raw: { ...EXAMPLE_SKILL_PACK, pacing: { minSceneSec: 9, maxSceneSec: 2 } }, expect: /minSceneSec/ },
    ];
    for (const c of cases) {
      const r = validateSkillPack(c.raw);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.join("; ")).toMatch(c.expect);
    }
  });

  it("rejects non-JSON gracefully", () => {
    const r = parseSkillPack("{not json");
    expect(r.ok).toBe(false);
  });
});

describe("applySkillPack", () => {
  const pack: SkillPack = {
    format: "aiedit.skillpack", version: 1, id: "p", name: "P",
    palette: { accent: "#e04e14" },
    transitions: { type: "dip-black", durationTicks: 0.6 * S },
    skills: ["title-card", "logo-reveal"],
    pacing: { minSceneSec: 4 },
    paramDefaults: { "title-card": { bgGradient: true, subline: "from pack" } },
  };

  it("overrides palette + transitions and reports notes", () => {
    const { bp: out, notes } = applySkillPack(bp(), pack);
    expect(out.palette.accent).toBe("#e04e14");
    expect(out.palette.base).toBe("#0e1116"); // untouched token
    expect(out.transitions.type).toBe("dip-black");
    expect(out.transitions.durationTicks).toBe(0.6 * S);
    expect(notes.some((n) => /palette\.accent/.test(n))).toBe(true);
  });

  it("remaps a scene when an allowed skill accepts its params — drops it otherwise", () => {
    // particle-burst is outside the whitelist; title-card needs `headline`,
    // logo-reveal needs `wordmark` — neither is satisfiable → scene dropped
    const { bp: out, notes } = applySkillPack(bp(), pack);
    expect(notes.some((n) => /dropped/.test(n))).toBe(true);
    expect(out.scenes).toHaveLength(2);
    expect(out.scenes.every((s) => pack.skills!.includes(s.skillId))).toBe(true);
    expect(validateBlueprint(out)).toBeNull();

    // when pack paramDefaults supply the required param, the remap succeeds
    const p2: SkillPack = {
      ...pack,
      skills: ["title-card", "logo-reveal"],
      paramDefaults: { "title-card": { headline: "from pack" } },
    };
    const { bp: out2, notes: n2 } = applySkillPack(bp(), p2);
    expect(n2.some((n) => /remapped/.test(n))).toBe(true);
    expect(out2.scenes).toHaveLength(3);
    expect(out2.scenes[1]!.skillId).toBe("title-card");
    expect(out2.scenes[1]!.params["headline"]).toBe("from pack");
    expect(validateBlueprint(out2)).toBeNull();
  });

  it("fills param defaults only where scene params are missing", () => {
    const { bp: out } = applySkillPack(bp({
      scenes: [
        { role: "hook", skillId: "title-card", params: { headline: "HI", subline: "explicit" }, durationTicks: 5 * S },
      ],
    }), pack);
    expect(out.scenes[0]!.params["subline"]).toBe("explicit");
    expect(out.scenes[0]!.params["bgGradient"]).toBe(true);
  });

  it("clamps scene duration into pack pacing bounds", () => {
    const { bp: out } = applySkillPack(bp(), pack);
    expect(out.scenes[0]!.durationTicks).toBe(4 * S); // 3s → clamped to min 4s
  });

  it("returns the blueprint untouched (a copy) with no pack fields matching", () => {
    const { bp: out, notes } = applySkillPack(bp(), {
      format: "aiedit.skillpack", version: 1, id: "empty", name: "Empty",
    });
    expect(out).toEqual(bp());
    expect(notes).toEqual(["pack applied (no overrides)"]);
  });
});

describe("SkillPack end-to-end: pack output differs in the compiled project", () => {
  it("palette tokens reach actual element fills in ops", () => {
    const project = createProject();
    const withPack = applySkillPack(bp(), EXAMPLE_SKILL_PACK);
    const compiled = blueprintToOps(project, withPack.bp, newId);
    const upserts = compiled.ops.filter((o) => o.type === "scene.upsert");
    // backdrop shapes should carry the pack's warm base
    const fills = upserts.flatMap((o) =>
      o.type === "scene.upsert"
        ? o.scene.elements.filter((e) => e.kind === "shape").map((e) => (e as { fill: string }).fill)
        : []);
    expect(fills).toContain(EXAMPLE_SKILL_PACK.palette!.base);
  });
});

describe("compiler determinism", () => {
  it("same blueprint + same idGen produces identical ops", () => {
    const project = createProject();
    let n = 0;
    const idGen = () => `id-${n++}`;
    n = 0;
    const a = blueprintToOps(project, bp(), idGen);
    n = 0;
    const b = blueprintToOps(createProject(), bp(), idGen);
    expect(JSON.stringify(a.ops)).toBe(JSON.stringify(b.ops));
  });
});

describe("vertical slice gate", () => {
  it("multi-skill blueprint → ops → editable project → lint clean → roundtrip", () => {
    const slice = bp({
      scenes: [
        { role: "hook", skillId: "title-card", params: { headline: "SLICE", bgGradient: true }, durationTicks: 4 * S },
        { role: "body", skillId: "kinetic-type", params: { text: "editable words", selector: "words" }, durationTicks: 3 * S },
        { role: "body", skillId: "data-bars", params: { values: [40, 70, 100], labels: ["a", "b", "c"] }, durationTicks: 3.5 * S },
        { role: "cta", skillId: "logo-reveal", params: { wordmark: "DONE", particles: true }, durationTicks: 4 * S },
      ],
    });
    expect(validateBlueprint(slice)).toBeNull();
    const project = createProject();
    const dispatcher = new Dispatcher(project);
    const compiled = blueprintToOps(project, slice, newId);
    dispatcher.dispatch(compiled.ops, "slice");

    // multi-scene, layered, kinetic-type, data-viz, particles — all editable elements
    expect(compiled.sceneIds).toHaveLength(4);
    const els = compiled.sceneIds.flatMap((id) => dispatcher.project.scenes[id]!.elements);
    expect(els.some((e) => e.kind === "text" && e.animators?.length)).toBe(true);
    expect(els.some((e) => e.kind === "emitter")).toBe(true);
    expect(els.some((e) => e.kind === "shape" && (e as { gradient?: unknown }).gradient)).toBe(true);
    // clips carry edge transitions (preview/export parity path)
    const sceneTrack = dispatcher.project.tracks.find((t) => t.clips.some((c) => c.kind === "scene"))!;
    expect(sceneTrack.clips.every((c) => c.kind === "scene" && c.transitions)).toBe(true);

    // human edit: rename a generated element by stable id, then undo
    const targetScene = compiled.sceneIds[1]!;
    const textEl = dispatcher.project.scenes[targetScene]!.elements.find((e) => e.kind === "text")!;
    dispatcher.dispatch([{
      type: "element.set", sceneId: targetScene, elementId: textEl.id,
      patch: { name: "renamed by user" },
    }], "manual edit");
    expect(findElementIn(dispatcher.project.scenes[targetScene]!.elements, textEl.id)!.name)
      .toBe("renamed by user");
    dispatcher.undo();
    expect(findElementIn(dispatcher.project.scenes[targetScene]!.elements, textEl.id)!.name)
      .toBe(textEl.name);

    // lint clean + serialize roundtrip preserves everything
    const issues = lintProject(dispatcher.project).filter((i) => i.severity === "error");
    expect(issues).toEqual([]);
    const back = deserializeProject(serializeProject(dispatcher.project));
    expect(back).toEqual(dispatcher.project);
  });
});
