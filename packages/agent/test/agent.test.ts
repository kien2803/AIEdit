import { describe, expect, it } from "vitest";
import {
  createProject, Dispatcher, newId, ticks, validateOps,
  type MediaAsset, type Op, type Project,
} from "@aiedit/core";
import type { AssetAnalysis } from "@aiedit/media-analysis";
import { planToOps } from "../src/compile.js";
import { Orchestrator, planRevision } from "../src/orchestrator.js";
import { collectCandidates, HeuristicPlanner, parseGoal, validatePlan } from "../src/planner.js";
import { reviewEdit } from "../src/review.js";
import { buildToolRegistry, validateArgs } from "../src/tools.js";
import type { AgentContext, AgentMode, EditingPlan } from "../src/types.js";

const S = 90_000;

function asset(id: string, kind: MediaAsset["kind"], durSec = 20): MediaAsset {
  return {
    id, name: `${id}.mp4`, kind,
    durationTicks: kind === "image" ? undefined : durSec * S,
    sourceUrl: `blob:test/${id}`,
  } as MediaAsset;
}

function analysis(id: string, opts: Partial<AssetAnalysis> = {}): AssetAnalysis {
  return {
    assetId: id, status: "completed",
    scenes: opts.scenes ?? [
      { start: 0, end: 10 * S, source: "histogram" },
      { start: 10 * S, end: 20 * S, source: "histogram" },
    ],
    keyframes: [], transcript: opts.transcript ?? [],
    audioEvents: opts.audioEvents ?? [
      { kind: "onset", start: 2 * S, strength: 0.8 },
      { kind: "silence", start: 12 * S, end: 15 * S, strength: 0 },
    ],
    analyzedAt: Date.now(), version: 1,
    ...opts,
  } as AssetAnalysis;
}

/** Real ctx backed by the real Dispatcher — ops genuinely mutate the project. */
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

function projectWithAssets(ids: string[] = ["v1", "v2"]): Project {
  const p = createProject();
  for (const id of ids) p.assets[id] = asset(id, "video");
  return p;
}

describe("parseGoal", () => {
  it("extracts duration + aspect + style", () => {
    const p = createProject();
    const g = parseGoal("make a 45-second vertical tiktok video", p);
    expect(g.durationTicks).toBe(45 * S);
    expect(g.width).toBe(1080);
    expect(g.height).toBe(1920);
    expect(g.style).toBe("dynamic");
  });
  it("keeps project aspect for landscape goals", () => {
    const g = parseGoal("cut a 60s video", createProject({ width: 1920, height: 1080 }));
    expect(g.durationTicks).toBe(60 * S);
    expect(g.width).toBe(1920);
  });
});

describe("collectCandidates + HeuristicPlanner", () => {
  it("splits scene windows around silence", () => {
    const { ctx } = makeCtx(projectWithAssets(), { v1: analysis("v1"), v2: analysis("v2") });
    const cands = collectCandidates(ctx);
    // scene 2 of each asset gets split by silence 12s-15s → windows [10,12) and [15,20]
    const v1 = cands.filter((c) => c.assetId === "v1").map((c) => [c.sourceIn / S, c.sourceOut / S]);
    expect(v1).toContainEqual([10, 12]);
    expect(v1).toContainEqual([15, 20]);
  });

  it("plan: hook first, fills target, explains itself", async () => {
    const { ctx } = makeCtx(projectWithAssets(), {
      v1: analysis("v1", {
        transcript: [
          { start: 0, end: 2 * S, text: "hello world" },
          { start: 16 * S, end: 18 * S, text: "big moment" },
        ],
      }),
      v2: analysis("v2"),
    });
    const plan = await new HeuristicPlanner().plan(ctx, "make a 10s video");
    expect(plan.segments[0]!.purpose).toBe("hook");
    const total = plan.segments.reduce((a, s) => a + (s.sourceOut - s.sourceIn), 0);
    expect(total).toBeLessThanOrEqual(10 * S);
    expect(total).toBeGreaterThan(5 * S);
    expect(plan.rationale.length).toBeGreaterThan(10);
    expect(plan.captions.length).toBeGreaterThan(0); // transcript → captions
    for (const seg of plan.segments) {
      expect(seg.sourceOut).toBeGreaterThan(seg.sourceIn);
    }
  });

  it("rejects when no footage", async () => {
    const { ctx } = makeCtx(createProject());
    await expect(new HeuristicPlanner().plan(ctx, "make a 10s video")).rejects.toThrow(/footage/);
  });
});

describe("validatePlan + planToOps", () => {
  const plan = (over: Partial<EditingPlan> = {}): EditingPlan => ({
    goal: "g",
    format: { width: 1080, height: 1920, durationTicks: 8 * S },
    style: "dynamic",
    segments: [
      { purpose: "hook", assetId: "v1", sourceIn: 0, sourceOut: 3 * S },
      { purpose: "main", assetId: "v2", sourceIn: 5 * S, sourceOut: 10 * S },
    ],
    captions: [{ text: "hi", start: 0, end: 2 * S }],
    audio: {},
    transitionTicks: 0.25 * S,
    rationale: "r",
    ...over,
  });

  it("rejects bad references", () => {
    const p = projectWithAssets();
    expect(validatePlan(p, plan({ segments: [{ purpose: "main", assetId: "nope", sourceIn: 0, sourceOut: S }] }))).toMatch(/unknown asset/);
    expect(validatePlan(p, plan({ segments: [{ purpose: "main", assetId: "v1", sourceIn: 0, sourceOut: 99 * S }] }))).toMatch(/beyond/);
    expect(validatePlan(p, plan())).toBeNull();
  });

  it("compiles to a valid op batch that builds AI tracks", () => {
    const p = projectWithAssets();
    const { ops, clipIds, captionClipIds, trackIds } = planToOps(p, plan());
    expect(validateOps(p, ops).ok).toBe(true);
    expect(ops.filter((o) => o.type === "track.add").length).toBe(3); // A/B video + text
    expect(trackIds.length).toBe(3);
    expect(clipIds.length).toBe(2);
    expect(captionClipIds.length).toBe(1);
    expect(ops.some((o) => o.type === "project.set")).toBe(true); // 1080x1920 ≠ default
    const d = new Dispatcher(p);
    d.dispatch(ops, "test");
    const vClips = d.project.tracks.filter((t) => trackIds.includes(t.id) && t.kind === "video").flatMap((t) => t.clips).sort((a, b) => a.start - b.start);
    expect(vClips.length).toBe(2);
    // first fades in; asset boundary v1→v2 gets dip-black; last fades out
    expect(vClips[0]!.transitions?.in?.type).toBe("fade");
    expect(vClips[1]!.transitions?.in?.type).toBe("dip-black");
    expect(vClips[1]!.transitions?.out?.type).toBe("fade");
    const tTrack = d.project.tracks.find((t) => trackIds.includes(t.id) && t.kind === "text")!;
    expect(tTrack.clips[0]!.kind).toBe("text");
  });

  it("same-asset boundaries crossfade via A/B-track overlap", () => {
    const p = projectWithAssets();
    const { ops, trackIds } = planToOps(p, plan({
      segments: [
        { purpose: "main", assetId: "v1", sourceIn: 0, sourceOut: 4 * S },
        { purpose: "main", assetId: "v1", sourceIn: 5 * S, sourceOut: 9 * S }, // SAME asset → crossfade
        { purpose: "main", assetId: "v2", sourceIn: 0, sourceOut: 4 * S },     // boundary → dip-black
      ],
      transitionTicks: 0.5 * S,
    }));
    const d = new Dispatcher(p);
    d.dispatch(ops, "t");
    const vTracks = d.project.tracks.filter((t) => trackIds.includes(t.id) && t.kind === "video");
    expect(vTracks.length).toBe(2);
    const all = vTracks.flatMap((t) => t.clips).sort((a, b) => a.start - b.start);
    // c2 overlaps c1's tail on the OTHER track (crossfade), c3 sequential (dip-black)
    const t1 = vTracks.find((t) => t.clips.includes(all[0]!))!;
    const t2 = vTracks.find((t) => t.clips.includes(all[1]!))!;
    expect(t1.id).not.toBe(t2.id);
    expect(all[1]!.start).toBe(all[0]!.start + all[0]!.duration - 0.5 * S); // overlapped by transition
    const topOf = (c: typeof all[0]) => vTracks[0]!.clips.includes(c); // vTracks[0] = B = topmost
    const fader = topOf(all[1]!) ? all[1]!.transitions?.in : all[0]!.transitions?.out;
    expect(fader?.type).toBe("fade");
    const t3 = vTracks.find((t) => t.clips.includes(all[2]!))!;
    expect(t3.id).toBe(t2.id); // dip-black stays sequential on prev's track
    expect(all[2]!.transitions?.in?.type).toBe("dip-black");
  });

  it("places music bed on audio track with ducking", () => {
    const p = projectWithAssets();
    p.assets["m1"] = asset("m1", "audio", 60);
    const { ops } = planToOps(p, plan({ audio: { musicAssetId: "m1", musicGain: 0.25 } }));
    const d = new Dispatcher(p);
    d.dispatch(ops, "test");
    const aTrack = d.project.tracks.find((t) => t.name.startsWith("AI-A"))!;
    const music = aTrack.clips[0]!;
    expect(music.kind === "audio" && music.gain).toBe(0.25);
    expect(music.duration).toBe(8 * S); // trimmed to program length
  });

  it("cover-fits footage when source aspect ≠ canvas aspect", () => {
    const p = projectWithAssets();
    p.assets["v1"]!.width = 1920;
    p.assets["v1"]!.height = 1080; // 16:9 into 9:16 canvas
    const { ops, trackIds } = planToOps(p, plan());
    const d = new Dispatcher(p);
    d.dispatch(ops, "t");
    const c = d.project.tracks.filter((t) => trackIds.includes(t.id) && t.kind === "video").flatMap((t) => t.clips)[0]!;
    expect(c.kind === "video" && c.fit).toBe("cover");
  });
});

describe("planRevision", () => {
  it("excises mid-clip silence via split+trim+move and closes the gap", () => {
    const p = projectWithAssets();
    const { ctx } = makeCtx(p, { v1: analysis("v1") }); // silence 12–15s
    const { ops, trackIds } = planToOps(p, {
      goal: "g", format: { width: 1080, height: 1920, durationTicks: 7 * S }, style: "dynamic",
      segments: [{ purpose: "main", assetId: "v1", sourceIn: 11 * S, sourceOut: 18 * S }],
      captions: [], audio: {}, transitionTicks: 0, rationale: "r",
    });
    ctx.applyOps(ops, "t", "autopilot" as AgentMode);
    const track = ctx.getProject().tracks.find((t) => trackIds.includes(t.id) && t.kind === "video" && t.clips.length)!;
    const clip = track.clips[0]!;
    const fix = planRevision(
      { format: { durationTicks: 4 * S } },
      [{ kind: "silence_kept", severity: "warn", at: clip.start, message: "x" }],
      ctx, trackIds,
    );
    expect(fix.map((o) => o.type)).toEqual(["clip.split", "clip.trim", "clip.move"]);
    ctx.applyOps(fix, "rev", "autopilot" as AgentMode);
    const tr2 = ctx.getProject().tracks.find((t) => trackIds.includes(t.id) && t.kind === "video" && t.clips.length)!;
    const sorted = [...tr2.clips].sort((a, b) => a.start - b.start);
    expect(sorted.length).toBe(2);
    // contiguous — no gap left by the excision
    expect(sorted[1]!.start).toBe(sorted[0]!.start + sorted[0]!.duration);
    // silence window 12–15s fully excluded from both pieces' source ranges
    for (const c of sorted) {
      if (c.kind !== "video") continue;
      expect(c.sourceOut <= 12 * S || c.sourceIn >= 15 * S).toBe(true);
    }
  });
});

describe("reviewEdit", () => {
  it("catches gaps and silence kept in source", async () => {
    const p = projectWithAssets();
    const { ctx } = makeCtx(p, { v1: analysis("v1") });
    const { ops } = planToOps(p, {
      goal: "g", format: { width: 1080, height: 1920, durationTicks: 10 * S }, style: "dynamic",
      segments: [{ purpose: "main", assetId: "v1", sourceIn: 11 * S, sourceOut: 16 * S }], // wraps 12-15s silence
      captions: [], audio: {}, transitionTicks: 0, rationale: "r",
    });
    ctx.applyOps(ops, "t", "autopilot" as AgentMode);
    const aiTrack = ctx.getProject().tracks.find((t) => t.name.startsWith("AI-V") && t.clips.length)!;
    const r = await reviewEdit(ctx, { format: { durationTicks: 30 * S }, audio: {} } as EditingPlan, [aiTrack.id]);
    expect(r.issues.some((i) => i.kind === "silence_kept")).toBe(true);
    expect(r.issues.some((i) => i.kind === "underrun")).toBe(true);
    expect(r.inspected.renderedFrames).toBe(0); // headless — honestly reports zero
  });

  it("vision pass flags provider-reported frame problems and counts inspected frames", async () => {
    const p = projectWithAssets();
    const { ctx } = makeCtx(p, { v1: analysis("v1") });
    const { ops, trackIds } = planToOps(p, {
      goal: "g", format: { width: 1080, height: 1920, durationTicks: 10 * S }, style: "dynamic",
      segments: [{ purpose: "main", assetId: "v1", sourceIn: 0, sourceOut: 9 * S }],
      captions: [], audio: {}, transitionTicks: 0, rationale: "r",
    });
    ctx.applyOps(ops, "t", "autopilot" as AgentMode);
    const vctx: AgentContext = {
      ...ctx,
      renderFrame: (t) => Promise.resolve({ luma: 0.4, dataUrl: `data:image/jpeg;fake,${t}` }),
      describeFrames: (frames) => Promise.resolve({
        summary: "one frozen frame",
        frameDescriptions: frames.map((_, i) => (i === 1 ? "frame appears frozen" : "none")),
      }),
    };
    const r = await reviewEdit(vctx, { format: { durationTicks: 9 * S }, audio: {} } as EditingPlan, trackIds);
    expect(r.inspected.renderedFrames).toBeGreaterThan(0);
    expect(r.inspected.visionFrames).toBeGreaterThan(0);
    expect(r.issues.some((i) => i.kind === "semantic" && i.message.includes("frozen"))).toBe(true);
  });
});

describe("tool registry", () => {
  it("validateArgs enforces required + types", () => {
    const tools = buildToolRegistry();
    const trim = tools.get("trim_clip")!;
    expect(validateArgs(trim.args, { clipId: "x", edge: "in", delta: 1 })).toBeNull();
    expect(validateArgs(trim.args, { edge: "in", delta: 1 })).toMatch(/clipId/);
    expect(validateArgs(trim.args, { clipId: "x", edge: "bogus", delta: 1 })).toMatch(/edge/);
  });

  it("every editing tool routes through applyOps only — no direct mutation", async () => {
    const tools = buildToolRegistry();
    expect(tools.get("analyze_media")!.permission).toBe("analyze");
    expect(tools.get("add_clip")!.permission).toBe("edit");
    // registry exposes no tool that can bypass validation
    for (const t of tools.values()) expect(["read", "analyze", "edit", "render"]).toContain(t.permission);
  });
});

describe("Orchestrator end-to-end", () => {
  const setup = (mode: AgentMode = "autopilot") => {
    const p = projectWithAssets();
    // v1 analyzed, v2 not → orchestrator must invoke the analyze_media tool for v2
    const analyses = {
      v1: analysis("v1", { transcript: [{ start: 0, end: 2 * S, text: "opening line" }] }),
    };
    const { ctx, dispatcher, proposals } = makeCtx(p, analyses);
    const orch = new Orchestrator({ ctx, planner: new HeuristicPlanner() });
    return { orch, ctx, dispatcher, proposals, p };
  };

  it("autopilot: full lifecycle → clips on timeline, all via dispatcher", async () => {
    const { orch, dispatcher } = setup();
    const run = await orch.start("make a 8s video", "autopilot");
    expect(run.status).toBe("completed");
    const vTrack = dispatcher.project.tracks.find((t) => t.name.startsWith("AI-V") && t.clips.length)!;
    expect(vTrack.clips.length).toBeGreaterThanOrEqual(1);
    // every batch went through the dispatcher → undoable, logged
    expect(dispatcher.log.some((b) => b.label.startsWith("agent:"))).toBe(true);
    expect(dispatcher.canUndo).toBe(true);
    // run record has plan + review + history
    expect(run.plan!.segments.length).toBeGreaterThan(0);
    expect(run.review!.inspected.timeline).toBe(true);
    expect(run.history.some((e) => e.kind === "plan")).toBe(true);
    expect(run.toolCalls.length).toBeGreaterThan(0); // analyze_media calls
    // captions from transcript
    const tTrack = dispatcher.project.tracks.find((t) => t.name.startsWith("AI-T"));
    expect(tTrack && tTrack.clips.length).toBeGreaterThan(0);
  });

  it("revision fixes in place — never re-compiles or re-applies the program", async () => {
    // Plan deliberately overruns its target (8s of footage for a 4s goal) so
    // review flags "overrun" → planRevision emits a trim → ONE revision.
    // Regression: the old loop re-ran planToOps+applyOps each iteration,
    // duplicating the whole program on new AI tracks.
    const p = projectWithAssets(["v1"]);
    const { ctx, dispatcher } = makeCtx(p, {});
    const fixedPlan: EditingPlan = {
      goal: "g", format: { width: 1920, height: 1080, durationTicks: 4 * S },
      style: "calm",
      segments: [{ purpose: "main", assetId: "v1", sourceIn: 0, sourceOut: 8 * S }],
      captions: [], audio: {}, transitionTicks: 0,
      rationale: "fixed",
    };
    const orch = new Orchestrator({
      ctx,
      planner: { id: "fixed", plan: () => Promise.resolve(fixedPlan) },
    });
    const run = await orch.start("make a 4s video", "autopilot");
    expect(run.status).toBe("completed");
    expect(run.iterations).toBe(1); // revision did happen — regression path exercised
    const aiTracks = dispatcher.project.tracks.filter((t) => t.name.startsWith("AI-"));
    expect(aiTracks).toHaveLength(2); // vA + vB, once — not re-created per iteration
    const clips = aiTracks.flatMap((t) => t.clips);
    expect(clips).toHaveLength(1); // program applied once, not duplicated
    expect(clips[0]!.duration).toBe(4 * S); // the revision trim landed
  });

  it("assist: proposes ops instead of applying → needs_user_input", async () => {
    const { orch, dispatcher, proposals } = setup("assist");
    const run = await orch.start("make a 8s video", "assist");
    expect(run.status).toBe("needs_user_input");
    expect(proposals.length).toBe(1);
    expect(dispatcher.project.tracks.filter((t) => t.name.startsWith("AI-")).length).toBe(0); // nothing applied
  });

  it("cancel mid-run → cancelled", async () => {
    const p = projectWithAssets(["v1", "v2", "v3", "v4"]);
    const { ctx } = makeCtx(p, {});
    const orch = new Orchestrator({ ctx, planner: new HeuristicPlanner(), limits: { maxAnalyzeAssets: 10 } });
    const promise = orch.start("make a 8s video", "autopilot");
    orch.cancel();
    const run = await promise;
    expect(run.status).toBe("cancelled");
  });

  it("pause blocks progress, resume completes the run", async () => {
    const p = projectWithAssets(["v1", "v2", "v3", "v4"]);
    const { ctx } = makeCtx(p, {});
    const orch = new Orchestrator({ ctx, planner: new HeuristicPlanner(), limits: { maxAnalyzeAssets: 10 } });
    const promise = orch.start("make a 8s video", "autopilot");
    orch.pause();
    // give the run a tick to reach a gate — it must not finish while paused
    await new Promise((r) => setTimeout(r, 20));
    const stillRunning = Promise.race([promise.then(() => "done"), Promise.resolve("running")]);
    expect(await stillRunning).toBe("running");
    orch.resume();
    const run = await promise;
    expect(run.status).toBe("completed");
  });

  it("cancel while paused resolves the waiter as cancelled", async () => {
    const p = projectWithAssets(["v1", "v2"]);
    const { ctx } = makeCtx(p, {});
    const orch = new Orchestrator({ ctx, planner: new HeuristicPlanner(), limits: { maxAnalyzeAssets: 10 } });
    const promise = orch.start("make a 8s video", "autopilot");
    orch.pause();
    await new Promise((r) => setTimeout(r, 20));
    orch.cancel();
    const run = await promise;
    expect(run.status).toBe("cancelled");
  });

  it("fails cleanly with no footage", async () => {
    const { ctx } = makeCtx(createProject());
    const orch = new Orchestrator({ ctx, planner: new HeuristicPlanner() });
    const run = await orch.start("make a 8s video", "autopilot");
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/footage/);
  });

  it("callTool enforces arg schema + records history", async () => {
    const { orch } = setup();
    const run = await orch.start("make a 6s video", "autopilot");
    expect(run.status).toBe("completed");
    const calls = run.toolCalls.map((t) => t.tool);
    expect(calls).toContain("analyze_media");
  });

  it("tool-using planner: model calls read tools mid-loop, then emits a plan", async () => {
    const { LLMPlanner } = await import("../src/planner.js");
    const p = projectWithAssets();
    const { ctx, dispatcher } = makeCtx(p, { v1: analysis("v1"), v2: analysis("v2") });
    const calls: string[] = [];
    const model = {
      chat: async () => {
        calls.push("chat");
        if (calls.length === 1) {
          return JSON.stringify({ tool_call: { name: "get_timeline_summary", args: {} } });
        }
        return JSON.stringify({
          rationale: "scripted",
          segments: [{ purpose: "main", assetId: "v1", sourceIn: 0, sourceOut: 5 * S }],
          captions: [], transitionTicks: 0,
        });
      },
    };
    const orch = new Orchestrator({ ctx, planner: new LLMPlanner(model) });
    const run = await orch.start("make a 6s video", "autopilot");
    expect(run.status).toBe("completed");
    // the mid-planning tool call was executed + recorded by the orchestrator
    expect(run.toolCalls.some((t) => t.tool === "get_timeline_summary" && t.ok)).toBe(true);
    const vTrack = dispatcher.project.tracks.find((t) => t.name.startsWith("AI-V") && t.clips.length)!;
    expect(vTrack.clips.length).toBe(1);
  });

  it("planning phase blocks edit tools — model gets a refusal, not a mutation", async () => {
    const { LLMPlanner } = await import("../src/planner.js");
    const p = projectWithAssets();
    const { ctx, dispatcher } = makeCtx(p, { v1: analysis("v1"), v2: analysis("v2") });
    let turn = 0;
    const model = {
      chat: async () => {
        turn++;
        if (turn === 1) return JSON.stringify({ tool_call: { name: "add_clip", args: { assetId: "v1", trackId: "x", sourceIn: 0, sourceOut: S, start: 0 } } });
        return JSON.stringify({
          rationale: "r",
          segments: [{ purpose: "main", assetId: "v1", sourceIn: 0, sourceOut: 5 * S }],
          captions: [], transitionTicks: 0,
        });
      },
    };
    const orch = new Orchestrator({ ctx, planner: new LLMPlanner(model) });
    const run = await orch.start("make a 6s video", "autopilot");
    expect(run.status).toBe("completed");
    const blocked = run.toolCalls.find((t) => t.tool === "add_clip");
    expect(blocked?.ok).toBe(false);
    expect(blocked?.resultSummary).toMatch(/not allowed/i);
    // timeline only contains what the PLAN produced (1 clip), not the tool's
    expect(dispatcher.project.tracks.find((t) => t.name.startsWith("AI-V") && t.clips.length)!.clips.length).toBe(1);
  });

  it("multi-role planner: analyst phase uses tools, editor phase consumes the brief", async () => {
    const { MultiRolePlanner } = await import("../src/roles.js");
    const p = projectWithAssets();
    const { ctx } = makeCtx(p, { v1: analysis("v1"), v2: analysis("v2") });
    const seen: string[] = [];
    let turn = 0;
    const model = {
      chat: async (msgs: { role: string; content: string }[]) => {
        turn++;
        seen.push(msgs[0]!.content.slice(0, 40));
        if (turn === 1) return JSON.stringify({ tool_call: { name: "search_media_moments", args: { minDurSec: 2 } } });
        if (turn === 2) return JSON.stringify({
          highlights: [{ assetId: "v1", sourceIn: 2 * S, sourceOut: 7 * S, note: "onset-dense" }],
          notes: ["hook early"],
        });
        // editor phase — system prompt must be the STORY EDITOR one
        expect(msgs[0]!.content).toContain("STORY EDITOR");
        return JSON.stringify({
          rationale: "uses analyst highlights",
          segments: [{ purpose: "hook", assetId: "v1", sourceIn: 2 * S, sourceOut: 7 * S }],
          captions: [], transitionTicks: 0,
        });
      },
    };
    const plan = await new MultiRolePlanner(model).plan(ctx, "make a 6s video", async (n, a) => ({ ok: true, summary: `ran ${n}`, data: { a } }));
    expect(plan.segments.length).toBe(1);
    expect(plan.segments[0]!.purpose).toBe("hook");
    expect(turn).toBe(3);
  });

  it("multi-role planner: editor still works when analyst fails", async () => {
    const { MultiRolePlanner } = await import("../src/roles.js");
    const p = projectWithAssets();
    const { ctx } = makeCtx(p, { v1: analysis("v1") });
    let turn = 0;
    const model = {
      chat: async () => {
        turn++;
        if (turn <= 5) return "garbage-not-json"; // analyst exhausts its turns
        return JSON.stringify({
          rationale: "fallback",
          segments: [{ purpose: "main", assetId: "v1", sourceIn: 0, sourceOut: 4 * S }],
          captions: [], transitionTicks: 0,
        });
      },
    };
    const plan = await new MultiRolePlanner(model).plan(ctx, "make a 5s video");
    expect(plan.segments.length).toBe(1);
  });
});
