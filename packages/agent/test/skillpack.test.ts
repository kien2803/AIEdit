import { describe, expect, it } from "vitest";
import { createProject, Dispatcher, newId, validateOps, type Op, type Project } from "@aiedit/core";
import { EXAMPLE_SKILL_PACK } from "@aiedit/motion";
import type { AssetAnalysis } from "@aiedit/media-analysis";
import type { AgentContext, AgentMode } from "../src/types.js";
import { coerceBlueprint, enforceSkillPack, HeuristicDirector } from "../src/director.js";

/** Same real-dispatcher ctx shape as agent.test.ts. */
function makeCtx(project: Project) {
  const dispatcher = new Dispatcher(project);
  const ctx: AgentContext = {
    getProject: () => dispatcher.project,
    getAnalysis: () => null,
    analyze: async () => null as AssetAnalysis | null,
    applyOps: (ops: Op[], label: string, mode: AgentMode) => {
      const res = validateOps(dispatcher.project, ops);
      if (!res.ok) throw new Error(res.issues[0]?.message ?? "invalid ops");
      if (mode === "assist") return { applied: ops.length, proposalId: "p1" };
      dispatcher.dispatch(ops, label);
      return { applied: ops.length };
    },
    newId,
  };
  return { ctx, dispatcher };
}

describe("SkillPack → Director integration", () => {
  it("HeuristicDirector output carries pack palette + transitions + notes", async () => {
    const { ctx } = makeCtx(createProject());
    const bp = await new HeuristicDirector().direct(ctx, "premium 12s intro", {
      skillPack: EXAMPLE_SKILL_PACK,
    });
    expect(bp.palette.accent).toBe(EXAMPLE_SKILL_PACK.palette!.accent);
    expect(bp.palette.base).toBe(EXAMPLE_SKILL_PACK.palette!.base);
    expect(bp.transitions.type).toBe(EXAMPLE_SKILL_PACK.transitions!.type);
    expect(bp.transitions.durationTicks).toBe(EXAMPLE_SKILL_PACK.transitions!.durationTicks);
    expect(bp.rationale).toMatch(/skill-pack/);
  });

  it("heuristic scenes stay valid after pack pacing + param defaults", async () => {
    const { ctx } = makeCtx(createProject());
    const bp = await new HeuristicDirector().direct(ctx, "energetic 15s launch video", {
      skillPack: EXAMPLE_SKILL_PACK,
    });
    // pacing clamps every scene into [2,8]s; paramDefaults fill kinetic-type
    for (const sc of bp.scenes) {
      expect(sc.durationTicks).toBeGreaterThanOrEqual(2 * 90_000);
      expect(sc.durationTicks).toBeLessThanOrEqual(8 * 90_000);
      if (sc.skillId === "kinetic-type") expect(sc.params["selector"]).toBe("words");
    }
  });

  it("enforceSkillPack remaps a director's out-of-whitelist skill", async () => {
    const { ctx } = makeCtx(createProject());
    const raw = coerceBlueprint({
      concept: "c", style: "s",
      palette: { base: "#000", accent: "#fff", muted: "#888" },
      scenes: [
        { role: "hook", skillId: "data-bars", params: { values: [1, 2] }, durationTicks: 270_000 },
        { role: "cta", skillId: "logo-reveal", params: { wordmark: "X" }, durationTicks: 270_000 },
      ],
    }, "brief");
    const { bp, notes } = enforceSkillPack(raw, {
      format: "aiedit.skillpack", version: 1, id: "narrow", name: "Narrow",
      skills: ["logo-reveal"],
      // paramDefaults satisfy logo-reveal's required params → remap, not drop
      paramDefaults: { "logo-reveal": { wordmark: "X" } },
    });
    expect(bp.scenes[0]!.skillId).toBe("logo-reveal");
    expect(notes.some((n) => /remapped/.test(n))).toBe(true);

    // without satisfiable params the scene is dropped instead of emitting
    // an invalid blueprint
    const dropped = enforceSkillPack(raw, {
      format: "aiedit.skillpack", version: 1, id: "narrow", name: "Narrow",
      skills: ["logo-reveal"],
    });
    expect(dropped.bp.scenes.length).toBe(1);
    expect(dropped.notes.some((n) => /dropped/.test(n))).toBe(true);
    void ctx;
  });
});
