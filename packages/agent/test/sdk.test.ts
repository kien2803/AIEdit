import { describe, expect, it } from "vitest";
import {
  createProject, createTrack, Dispatcher, findClip, makeScene, makeSceneClip, makeSceneTextElement,
  makeVideoClip, newId, ticks, validateOps,
  type MediaAsset, type Op, type Project,
} from "@aiedit/core";
import { buildToolRegistry } from "../src/tools.js";
import { resetTransactions } from "../src/sdk.js";
import type { AgentContext } from "../src/types.js";

const S = 90_000;

function asset(id: string): MediaAsset {
  return { id, name: `${id}.mp4`, kind: "video", durationTicks: 20 * S, sourceUrl: `blob:test/${id}` } as MediaAsset;
}

function makeCtx(project: Project): { ctx: AgentContext; dispatcher: Dispatcher } {
  const dispatcher = new Dispatcher(project);
  const ctx: AgentContext = {
    getProject: () => dispatcher.project,
    getAnalysis: () => null,
    analyze: async () => null,
    applyOps: (ops, label, mode) => {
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

function projectWithClip(): Project {
  const p = createProject();
  p.assets["v1"] = asset("v1");
  p.tracks.push(createTrack("video", "V1", "t1"));
  return p;
}

async function call(ctx: AgentContext, name: string, args: Record<string, unknown>) {
  const tool = buildToolRegistry().get(name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool.run(ctx, args, "autopilot");
}

describe("P6 editing SDK", () => {
  it("registers all verbs", () => {
    const tools = buildToolRegistry();
    for (const name of [
      "inspect_composition", "inspect_element", "can_apply", "set_property",
      "set_keyframe", "add_animation", "apply_transition",
      "batch_operations", "preview_changes", "commit_changes", "rollback_changes",
    ]) {
      expect(tools.has(name), name).toBe(true);
    }
  });

  it("commit_changes + rollback_changes roundtrip via stored inverses", async () => {
    resetTransactions();
    const p = projectWithClip();
    const { ctx, dispatcher } = makeCtx(p);
    const clip = makeVideoClip({ id: "c1", assetId: "v1", start: 0, sourceIn: 0, sourceOut: 5 * S });
    const r = await call(ctx, "commit_changes", { ops: [{ type: "clip.add", trackId: "t1", clip }], label: "add c1" });
    expect(r.ok).toBe(true);
    expect(findClip(dispatcher.project, "c1")).toBeDefined();
    const txId = (r.data as { txId: string }).txId;

    const rb = await call(ctx, "rollback_changes", { txId });
    expect(rb.ok).toBe(true);
    expect(findClip(dispatcher.project, "c1")).toBeUndefined();
    // unknown tx fails cleanly
    expect((await call(ctx, "rollback_changes", { txId })).ok).toBe(false);
  });

  it("preview_changes validates + reports resolved ops without mutating", async () => {
    const p = projectWithClip();
    const { ctx, dispatcher } = makeCtx(p);
    const clip = makeVideoClip({ id: "c1", assetId: "v1", start: 0, sourceIn: 0, sourceOut: 5 * S });
    const r = await call(ctx, "preview_changes", { ops: [{ type: "clip.add", trackId: "t1", clip }] });
    expect(r.ok).toBe(true);
    expect((r.data as { touched: { clips: string[] } }).touched.clips).toContain("c1");
    expect(findClip(dispatcher.project, "c1")).toBeUndefined(); // untouched
    // invalid batch reports the core error
    const bad = await call(ctx, "preview_changes", { ops: [{ type: "clip.add", trackId: "nope", clip }] });
    expect(bad.ok).toBe(false);
  });

  it("set_property validates against schema before writing", async () => {
    const p = projectWithClip();
    const clip = makeVideoClip({ id: "c1", assetId: "v1", start: 0, sourceIn: 0, sourceOut: 5 * S });
    const d0 = new Dispatcher(p);
    d0.dispatch([{ type: "clip.add", trackId: "t1", clip }], "seed");
    const { ctx, dispatcher } = makeCtx(d0.project);
    // gain within schema range
    const r = await call(ctx, "set_property", { clipId: "c1", prop: "gain", value: "0.5" });
    expect(r.ok).toBe(true);
    const c = findClip(dispatcher.project, "c1")!.clip;
    if (c.kind !== "video") throw new Error("not video");
    expect(c.gain).toBe(0.5);
    // out of schema range rejected, nothing written
    expect((await call(ctx, "set_property", { clipId: "c1", prop: "gain", value: "99" })).ok).toBe(false);
    // unknown prop names the editable vocabulary
    const miss = await call(ctx, "set_property", { clipId: "c1", prop: "bogus", value: "1" });
    expect(miss.ok).toBe(false);
  });

  it("set_property on scene-clip composition controls + params", async () => {
    const p = projectWithClip();
    const d = new Dispatcher(p);
    d.dispatch([
      { type: "scene.upsert", scene: makeScene({ id: "s1", duration: 4 * S }) },
      { type: "clip.add", trackId: "t1", clip: makeSceneClip({ id: "sc", sceneId: "s1", start: 0, duration: 8 * S }) },
    ], "seed");
    const { ctx, dispatcher } = makeCtx(d.project);
    expect((await call(ctx, "set_property", { clipId: "sc", prop: "loop", value: "true" })).ok).toBe(true);
    expect((await call(ctx, "set_property", { clipId: "sc", prop: "speed", value: "2" })).ok).toBe(true);
    const sc = findClip(dispatcher.project, "sc")!.clip;
    if (sc.kind !== "scene") throw new Error("not scene");
    expect(sc.loop).toBe(true);
    expect(sc.speed).toBe(2);
  });

  it("set_keyframe enables keyframed mode and writes the key", async () => {
    const p = projectWithClip();
    const clip = makeVideoClip({ id: "c1", assetId: "v1", start: 0, sourceIn: 0, sourceOut: 5 * S });
    const d = new Dispatcher(p);
    d.dispatch([{ type: "clip.add", trackId: "t1", clip }], "seed");
    const { ctx, dispatcher } = makeCtx(d.project);
    const r = await call(ctx, "set_keyframe", { clipId: "c1", at: S, value: { x: 100 }, ease: { type: "bezier", x1: 0.2, y1: 0.8, x2: 0.2, y2: 1 } });
    expect(r.ok).toBe(true);
    const c = findClip(dispatcher.project, "c1")!.clip;
    expect("keys" in c.transform).toBe(true);
    if ("keys" in c.transform) {
      const k = c.transform.keys.find((k) => k.at === S);
      expect(k?.value.x).toBe(100);
    }
  });

  it("apply_transition creates a first-class A/B transition, updates in place", async () => {
    const p = projectWithClip();
    const mk = (id: string, start: number, sIn: number) =>
      makeVideoClip({ id, assetId: "v1", start: start * S, sourceIn: sIn * S, sourceOut: (sIn + 5) * S });
    const d = new Dispatcher(p);
    d.dispatch([
      { type: "clip.add", trackId: "t1", clip: mk("a", 0, 0) },
      { type: "clip.add", trackId: "t1", clip: mk("b", 5, 5) },
    ], "seed");
    const { ctx, dispatcher } = makeCtx(d.project);

    const r = await call(ctx, "apply_transition", { clipId: "b", presentation: "wipe-left", duration: S });
    expect(r.ok).toBe(true);
    const trs = dispatcher.project.tracks[0]!.transitions!;
    expect(trs).toHaveLength(1);
    expect(trs[0]).toMatchObject({ aId: "a", bId: "b", presentation: "wipe-left", duration: S });

    // second call updates the same transition, not a duplicate
    const r2 = await call(ctx, "apply_transition", { clipId: "b", presentation: "crossfade", duration: S / 2 });
    expect(r2.ok).toBe(true);
    const trs2 = dispatcher.project.tracks[0]!.transitions!;
    expect(trs2).toHaveLength(1);
    expect(trs2[0]!.presentation).toBe("crossfade");
  });

  it("inspect_composition reports elements + overridable props", async () => {
    const p = projectWithClip();
    const d = new Dispatcher(p);
    d.dispatch([
      { type: "scene.upsert", scene: { ...makeScene({ id: "s1", duration: 4 * S }), elements: [makeSceneTextElement({ id: "e1", content: "Hi" })] } },
      { type: "clip.add", trackId: "t1", clip: makeSceneClip({ id: "sc", sceneId: "s1", start: 0, duration: 8 * S }) },
    ], "seed");
    const { ctx } = makeCtx(d.project);
    const r = await call(ctx, "inspect_composition", { clipId: "sc" });
    expect(r.ok).toBe(true);
    const data = r.data as { elements: { id: string }[]; instance: { speed: number } };
    expect(data.elements[0]!.id).toBe("e1");
    expect(data.instance.speed).toBe(1);
  });
});
