import { describe, expect, it } from "vitest";
import {
  createProject, Dispatcher, newId, ticks, validateOps,
  type MediaAsset, type Op, type Project,
} from "@aiedit/core";
import type { AssetAnalysis } from "@aiedit/media-analysis";
import { MOTION_SKILLS, validateBlueprint } from "@aiedit/motion";
import { Orchestrator } from "../src/orchestrator.js";
import { coerceBlueprint, HeuristicDirector, LLMDirector, parseBrief } from "../src/director.js";
import { HeuristicPlanner } from "../src/planner.js";
import { buildToolRegistry } from "../src/tools.js";
import type { AgentContext } from "../src/types.js";

const S = 90_000;

function makeCtx(project: Project, analyses: Record<string, AssetAnalysis> = {}): {
  ctx: AgentContext; dispatcher: Dispatcher; proposals: { ops: Op[]; label: string }[];
} {
  const dispatcher = new Dispatcher(project);
  const proposals: { ops: Op[]; label: string }[] = [];
  const ctx: AgentContext = {
    getProject: () => dispatcher.project,
    getAnalysis: (id) => analyses[id] ?? null,
    analyze: async (id) => analyses[id] ?? null,
    applyOps: (ops, label, mode) => {
      const res = validateOps(dispatcher.project, ops);
      if (!res.ok) throw new Error(res.issues[0]?.message ?? "invalid ops");
      if (mode === "assist") { proposals.push({ ops, label }); return { applied: ops.length, proposalId: "p1" }; }
      dispatcher.dispatch(ops, label);
      return { applied: ops.length };
    },
    newId,
  };
  return { ctx, dispatcher, proposals };
}

describe("parseBrief", () => {
  it("extracts duration, mood, accent, headline", () => {
    const p = parseBrief('create a 15-second premium kinetic intro with orange accents, text "HELLO"');
    expect(p.durationTicks).toBe(15 * S);
    expect(p.mood).toContain("premium");
    expect(p.accent).toBe("#ff9f43");
    expect(p.headline).toBe("HELLO");
    expect(p.wantsSmooth).toBe(true);
  });
  it("defaults to 12s hook→body→cta", () => {
    const p = parseBrief("elegant motion intro");
    expect(p.durationTicks).toBe(12 * S);
    expect(p.structure).toEqual(["hook", "body", "cta"]);
  });
});

describe("HeuristicDirector", () => {
  it("produces a valid blueprint from the spec's demo brief", async () => {
    const { ctx } = makeCtx(createProject());
    const bp = await new HeuristicDirector().direct(
      ctx,
      "Create a modern, premium kinetic typography intro with elegant motion, strong typography and smooth transitions.",
    );
    expect(validateBlueprint(bp)).toBeNull();
    expect(bp.scenes.length).toBeGreaterThanOrEqual(3);
    expect(bp.scenes.map((s) => s.role)).toContain("hook");
    expect(bp.scenes.map((s) => s.role)).toContain("cta");
    for (const s of bp.scenes) expect(MOTION_SKILLS[s.skillId]).toBeTruthy();
    expect(bp.rationale.length).toBeGreaterThan(0);
    expect(bp.transitions.type).toBe("fade"); // "smooth transitions" → fade
  });
});

describe("LLMDirector", () => {
  const goodBp = {
    concept: "neon kinetic intro", style: "bold", mood: ["energetic"],
    palette: { base: "#0e1116", accent: "#3fd4d4", muted: "#9db8e8" },
    typography: { face: "sans-serif", headlineScale: 0.12 },
    scenes: [
      { role: "hook", skillId: "title-card", params: { headline: "NEON" }, durationTicks: 3 * S },
      { role: "cta", skillId: "logo-reveal", params: { wordmark: "NEON" }, durationTicks: 3 * S },
    ],
    transitions: { type: "fade", durationTicks: 0.3 * S },
    sound: { notes: "riser" }, rationale: "punchy type",
  };

  it("coerces model JSON into a valid blueprint", async () => {
    const { ctx } = makeCtx(createProject());
    const model = { chat: async () => `sure! here you go: ${JSON.stringify(goodBp)}` };
    const bp = await new LLMDirector(model).direct(ctx, "neon intro");
    expect(validateBlueprint(bp)).toBeNull();
    expect(bp.scenes.length).toBe(2);
  });

  it("repairs invalid output via model feedback", async () => {
    const { ctx } = makeCtx(createProject());
    let turn = 0;
    const model = {
      chat: async () => {
        turn++;
        if (turn === 1) return JSON.stringify({ ...goodBp, scenes: [{ role: "hook", skillId: "warp-drive", params: {}, durationTicks: 3 * S }] });
        return JSON.stringify(goodBp);
      },
    };
    const bp = await new LLMDirector(model).direct(ctx, "neon intro");
    expect(turn).toBe(2);
    expect(validateBlueprint(bp)).toBeNull();
  });

  it("coerceBlueprint fills defaults for missing fields", () => {
    const bp = coerceBlueprint({ scenes: [{ role: "hook", skillId: "title-card", params: { headline: "X" }, durationTicks: 2 * S }] }, "test brief");
    expect(bp.palette.base).toMatch(/^#/);
    expect(bp.transitions.type).toBe("fade");
    expect(validateBlueprint(bp)).toBeNull();
  });
});

describe("Orchestrator.startMotion", () => {
  const setup = () => {
    const p = createProject();
    p.assets["v1"] = { id: "v1", name: "v1.mp4", kind: "video", durationTicks: 20 * S, sourceUrl: "blob:x" } as MediaAsset;
    const { ctx, dispatcher, proposals } = makeCtx(p);
    const orch = new Orchestrator({ ctx, planner: new HeuristicPlanner(), director: new HeuristicDirector() });
    return { orch, ctx, dispatcher, proposals };
  };

  it("autopilot: brief → blueprint → scenes on timeline → critique → completed", async () => {
    const { orch, dispatcher } = setup();
    const run = await orch.startMotion(
      "Create a modern, premium kinetic typography intro with elegant motion and smooth transitions.",
      "autopilot",
    );
    expect(run.status).toBe("completed");
    expect(run.kind).toBe("motion");
    expect(run.blueprint).toBeTruthy();
    // scenes exist in project + clips on an AI-M track
    const sceneCount = Object.keys(dispatcher.project.scenes ?? {}).length;
    expect(sceneCount).toBe(run.blueprint!.scenes.length);
    const mTrack = dispatcher.project.tracks.find((t) => t.name.startsWith("AI-M"))!;
    expect(mTrack.clips.length).toBe(sceneCount);
    expect(mTrack.clips.every((c) => c.kind === "scene")).toBe(true);
    // review ran and honestly reports what it inspected
    expect(run.review).toBeTruthy();
    expect(run.history.some((e) => e.kind === "plan")).toBe(true);
    // everything went through the dispatcher → undoable
    expect(dispatcher.log.some((b) => b.label.startsWith("motion:"))).toBe(true);
    expect(dispatcher.canUndo).toBe(true);
  });

  it("assist: proposes ops instead of applying → needs_user_input", async () => {
    const { orch, dispatcher, proposals } = setup();
    const run = await orch.startMotion("elegant kinetic intro", "assist");
    expect(run.status).toBe("needs_user_input");
    expect(proposals.length).toBe(1);
    expect(Object.keys(dispatcher.project.scenes ?? {}).length).toBe(0);
  });

  it("fails cleanly without a director", async () => {
    const { ctx } = makeCtx(createProject());
    const orch = new Orchestrator({ ctx, planner: new HeuristicPlanner() });
    const run = await orch.startMotion("intro", "autopilot");
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/director/);
  });
});

describe("motion tools", () => {
  const tools = buildToolRegistry();
  const { ctx } = makeCtx(createProject());

  it("search_knowledge returns ranked entries", async () => {
    const r = await tools.get("search_knowledge")!.run(ctx, { query: "kinetic typography", limit: 3 }, "autopilot");
    expect(r.ok).toBe(true);
    const data = r.data as { concept: string }[];
    expect(data.length).toBeGreaterThan(0);
  });

  it("list_motion_skills exposes the catalog", async () => {
    const r = await tools.get("list_motion_skills")!.run(ctx, {}, "autopilot");
    expect(r.ok).toBe(true);
    const data = r.data as { id: string }[];
    expect(data.map((s) => s.id)).toContain("kinetic-type");
    expect(data.map((s) => s.id)).toContain("title-card");
  });

  it("preview_skill dry-runs without mutating the project", async () => {
    const r = await tools.get("preview_skill")!.run(ctx, { skillId: "particle-burst", params: { count: 12 } }, "autopilot");
    expect(r.ok).toBe(true);
    expect(ctx.getProject().tracks.length).toBe(0);
    expect((r.data as { elementCount: number }).elementCount).toBeGreaterThan(0);
    expect((await tools.get("preview_skill")!.run(ctx, { skillId: "nope" }, "autopilot")).ok).toBe(false);
  });
});
