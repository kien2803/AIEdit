import { describe, expect, it } from "vitest";
import { createProject, makeScene, makeSceneTextElement, ticks } from "@aiedit/core";
import { critiqueMotion, planMotionRevision } from "../src/critic/critic.js";
import { ENGINE_CAPABILITIES } from "../src/capabilities.js";
import { ReferenceLibrary } from "../src/references/library.js";
import type { MotionReference } from "../src/references/types.js";
import { CreativeMemory } from "../src/memory/store.js";
import { EvalDataset, SEED_EXAMPLES } from "../src/eval/dataset.js";
import { compareRuns, runBenchmark, runExample, scoreRun } from "../src/eval/bench.js";
import type { DirectorLike } from "../src/eval/bench.js";
import { MOTION_SKILLS, runSkill } from "../src/skills/registry.js";
import type { MotionDesignBlueprint } from "../src/blueprint/types.js";

const S = 90_000;

function ref(id: string, over: Partial<MotionReference> = {}): MotionReference {
  return {
    id, title: `${id} title`, kind: "video", addedAt: Date.now(),
    frames: [
      { at: 0, note: "logo springs in" },
      { at: 2 * S, note: "headline chars rise" },
      { at: 4 * S, note: "underline wipes" },
    ],
    analysis: {
      style: ["swiss", "minimal"], composition: "centered stack",
      typography: "grotesk caps", palette: ["#0e1116", "#ff9f43"],
      motionLanguage: ["spring", "stagger", "wipe"],
      timing: { pace: "fast", avgShotSec: 1.8 },
      transitions: ["fade"], effects: [], rationale: "type leads, color accents only",
    },
    license: { type: "cc0", sourceUrl: "https://example.com" },
    tags: ["kinetic", "intro"],
    ...over,
  };
}

function bp(over: Partial<MotionDesignBlueprint> = {}): MotionDesignBlueprint {
  return {
    brief: "b", concept: "c", style: "s", mood: ["modern"],
    palette: { base: "#0e1116", accent: "#ff9f43", muted: "#9db8e8" },
    typography: { face: "sans-serif", headlineScale: 0.12 },
    scenes: [
      { role: "hook", skillId: "title-card", params: { headline: "HI" }, durationTicks: 3 * S },
      { role: "cta", skillId: "logo-reveal", params: { wordmark: "HI" }, durationTicks: 3 * S },
    ],
    transitions: { type: "fade", durationTicks: 0.3 * S },
    sound: { notes: "" }, rationale: "r",
    ...over,
  };
}

const stubDirector: DirectorLike = { id: "stub", direct: async () => bp() };

describe("ReferenceLibrary", () => {
  it("requires licensing provenance", () => {
    const lib = new ReferenceLibrary();
    const r = ref("r1");
    r.license.type = "";
    expect(() => lib.add(r)).toThrow(/license/);
  });

  it("searches by style/motion/tags, not just title", () => {
    const lib = new ReferenceLibrary();
    lib.add(ref("r1"));
    lib.add(ref("r2", {
      analysis: {
        style: ["neon"], composition: "big center type", typography: "mono",
        palette: ["#000"], motionLanguage: ["glow", "drift"],
        timing: { pace: "slow" }, transitions: ["dip-black"], effects: [],
        rationale: "dark glow",
      },
    }));
    const hits = lib.search("spring stagger kinetic");
    expect(hits[0]!.reference.id).toBe("r1");
    expect(lib.search("neon drift")[0]!.reference.id).toBe("r2");
  });

  it("extractKnowledge produces a real KnowledgeEntry-shaped summary", () => {
    const lib = new ReferenceLibrary();
    const r = ref("r1");
    lib.add(r);
    const k = lib.extractKnowledge(r);
    expect(k.id).toBe("ref-r1");
    expect(k.keywords).toContain("spring");
    expect(k.keywords).toContain("kinetic");
    expect(k.params.some((p) => p.name === "palette" && p.range.includes("#ff9f43"))).toBe(true);
  });

  it("aggregateHints merges pinned references", () => {
    const lib = new ReferenceLibrary();
    lib.add(ref("r1"));
    lib.add(ref("r2"));
    const h = lib.aggregateHints(["r1", "r2", "missing"]);
    expect(h.palette).toContain("#ff9f43");
    expect(h.pace).toBe("fast");
    expect(h.motionLanguage).toContain("spring");
  });

  it("serialize roundtrip", () => {
    const lib = new ReferenceLibrary();
    lib.add(ref("r1"));
    const back = ReferenceLibrary.deserialize(lib.serialize());
    expect(back.size).toBe(1);
    expect(back.get("r1")!.frames.length).toBe(3);
  });
});

describe("CreativeMemory", () => {
  it("derives accent/mood bias only from accepted blueprints", () => {
    const m = new CreativeMemory();
    m.record({ type: "accept", at: 1, brief: "a", blueprint: bp() });
    m.record({ type: "accept", at: 2, brief: "b", blueprint: bp({ palette: { base: "#0e1116", accent: "#3fd4d4", muted: "#9db8e8" } }) });
    const p = m.profile();
    expect(p.accentBias[0]).toBe("#ff9f43");
    expect(p.moodBias["modern"]).toBe(2);
    expect(p.eventCount).toBe(2);
  });

  it("reject cancels a previously accepted blueprint's influence", () => {
    const m = new CreativeMemory();
    const b = bp();
    m.record({ type: "accept", at: 1, brief: "a", blueprint: b });
    m.record({ type: "reject", at: 2, brief: "a", blueprint: b });
    expect(m.profile().accentBias).toEqual([]);
  });

  it("param-override records font/color bias", () => {
    const m = new CreativeMemory();
    m.record({ type: "param-override", at: 1, sceneId: "s1", elementId: "e1", patch: { fontSize: 96, color: "#ffd24d" } });
    const p = m.profile();
    expect(p.fontSizeBias).toBe(96);
    expect(p.textColorBias).toBe("#ffd24d");
  });

  it("reset + serialize roundtrip", () => {
    const m = new CreativeMemory();
    m.record({ type: "accept", at: 1, brief: "a", blueprint: bp() });
    const back = CreativeMemory.deserialize(m.serialize());
    expect(back.size).toBe(1);
    back.reset();
    expect(back.size).toBe(0);
    expect(back.profile().eventCount).toBe(0);
  });
});

describe("eval benchmark", () => {
  it("dataset splits stay separate", () => {
    const ds = new EvalDataset();
    expect(ds.list("eval").every((e) => e.split === "eval")).toBe(true);
    expect(ds.list("train").every((e) => e.split === "train")).toBe(true);
    expect(ds.list().length).toBe(SEED_EXAMPLES.length);
  });

  it("runExample produces real artifacts: scenes exist, issues structured", async () => {
    const ex = SEED_EXAMPLES[0]!;
    const r = await runExample(ex, stubDirector);
    expect(r.ok).toBe(true);
    expect(r.sceneCount).toBe(2);
    expect(r.scores.technicalValidity).toBe(1);
    for (const i of r.issues) {
      expect(i.category).toBeTruthy();
      expect(i.principle).toBeTruthy();
      expect(typeof i.autoFixable).toBe("boolean");
    }
  });

  it("runBenchmark aggregates scores over the eval split", async () => {
    const ds = new EvalDataset();
    const report = await runBenchmark(ds.list("eval"), stubDirector);
    expect(report.aggregate.count).toBe(3);
    expect(report.aggregate.technicalValidity).toBe(1);
    expect(report.aggregate.motionQuality).toBeGreaterThan(0.5);
  });

  it("compareRuns gives a per-dimension verdict", () => {
    const strong = { exampleId: "a", ok: true, sceneCount: 3, issues: [], fixed: 0, scores: { technicalValidity: 1, briefAlignment: 0.9, motionQuality: 0.9, revisionSuccess: 1 } };
    const weak = { exampleId: "b", ok: true, sceneCount: 2, issues: [], fixed: 0, scores: { technicalValidity: 1, briefAlignment: 0.4, motionQuality: 0.6, revisionSuccess: 1 } };
    const v = compareRuns(strong, weak);
    expect(v.winnerId).toBe("a");
    expect(v.dimensions.briefAlignment).toBe(1);
    expect(v.dimensions.technicalValidity).toBe(0);
  });

  it("scoreRun punishes errors and rewards valid output", () => {
    const ex = SEED_EXAMPLES[0]!;
    const good = scoreRun(ex, bp(), [], 0, true);
    const bad = scoreRun(ex, bp(), [{ severity: "error", autoFixable: false }, { severity: "warn", autoFixable: true }], 0, false);
    expect(good.technicalValidity).toBe(1);
    expect(good.motionQuality).toBe(1);
    expect(bad.technicalValidity).toBe(0);
    expect(bad.motionQuality).toBeLessThan(good.motionQuality);
    expect(bad.revisionSuccess).toBe(0);
  });
});

describe("new skills are engine-honest", () => {
  const ctx = {
    width: 1920, height: 1080,
    palette: { base: "#0e1116", accent: "#ff9f43", muted: "#9db8e8" },
    idGen: (p: string) => `${p}-1`,
  };

  it("parallax emits depth layers with different travel distances", () => {
    const r = runSkill("parallax", { layers: 3, drift: 200, caption: "DEPTH" }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const layers = r.recipe.elements.filter((e) => e.name.startsWith("Layer"));
    expect(layers.length).toBe(3);
    // nearer layers travel farther than far ones
    const dists = layers.map((e) => {
      const k = "keys" in e.transform ? e.transform.keys : [];
      return Math.abs((k[1]?.value.x ?? 0) - (k[0]?.value.x ?? 0));
    });
    expect(dists[2]!).toBeGreaterThan(dists[0]!);
  });

  it("camera-drift wraps content in one animated group", () => {
    const r = runSkill("camera-drift", { push: "in", caption: "PUSH" }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.recipe.elements.length).toBe(1);
    const g = r.recipe.elements[0]!;
    expect(g.kind).toBe("group");
    if (g.kind === "group") expect(g.elements.length).toBeGreaterThanOrEqual(3);
  });

  it("data-bars needs a values array and springs each bar", () => {
    expect(runSkill("data-bars", {}, ctx).ok).toBe(false); // values required
    const r = runSkill("data-bars", { values: [30, 80, 55], labels: ["A", "B", "C"] }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const bars = r.recipe.elements.filter((e) => e.name.startsWith("Bar"));
    expect(bars.length).toBe(3);
    const labels = r.recipe.elements.filter((e) => e.name.startsWith("Label"));
    expect(labels.length).toBe(3);
  });

  it("all 8 skills pass resolveSkillParams with defaults", () => {
    for (const s of Object.values(MOTION_SKILLS)) {
      const params = Object.fromEntries(
        Object.entries(s.params).filter(([, p]) => p.required).map(([k, p]) => {
          if (p.type === "array") return [k, [1, 2]];
          if (p.type === "number" || p.type === "integer") return [k, p.min ?? 1];
          return [k, "test"];
        }),
      );
      const r = runSkill(s.id, params, ctx);
      expect(r.ok, `skill ${s.id} failed: ${r.ok ? "" : r.error}`).toBe(true);
    }
  });
});

describe("critic auto-fixes", () => {
  it("overlapping texts are separated vertically by element.set", () => {
    const mk = (id: string, content: string, y: number) => {
      const el = makeSceneTextElement({ id, content, start: 0, end: 4 * S });
      el.transform = { static: { x: 0, y, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } };
      return el;
    };
    const scene = makeScene({ id: "s1", duration: 4 * S });
    scene.elements.push(mk("t1", "HELLO", 0), mk("t2", "WORLD", 0));
    const critique = critiqueMotion([{ sceneId: "s1", scene }], { width: 1920, height: 1080 });
    const overlap = critique.issues.find((i) => i.category === "composition");
    expect(overlap).toBeDefined();
    expect(overlap!.autoFixable).toBe(true);
    // the reviser must actually deliver on the autoFixable claim
    const p = createProject();
    p.scenes["s1"] = scene;
    const { ops, skipped } = planMotionRevision(p, critique.issues);
    expect(skipped.filter((s) => /overlap/i.test(s))).toHaveLength(0);
    const fix = ops.find((o) => o.type === "element.set" && o.elementId === "t1");
    expect(fix).toBeDefined();
    if (fix?.type === "element.set" && fix.patch.transform && "static" in fix.patch.transform) {
      expect(Math.abs(fix.patch.transform.static.y)).toBeGreaterThan(10); // moved off collision
    }
  });

  it("capabilities manifest includes camera — the M7 element kind", () => {
    expect(ENGINE_CAPABILITIES.elementKinds).toContain("camera");
  });
});
