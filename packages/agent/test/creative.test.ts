import { describe, expect, it } from "vitest";
import {
  applyOps, createProject, createTrack, Dispatcher, makeAudioClip, makeVideoClip,
  newId, ticks, validateOps,
  type MediaAsset, type Op, type Project, type TimeTicks,
} from "@aiedit/core";
import type { AssetAnalysis } from "@aiedit/media-analysis";
import {
  builtinPack, insertOpsFor, findPreset, paramValues,
  type CreativeAsset, type AssetQuery,
} from "@aiedit/assets";
import { buildToolRegistry } from "../src/tools.js";
import type { AgentContext, AgentMode, CreativeHost } from "../src/types.js";

const S = 90_000;
const sec = (n: number) => n * S as TimeTicks;

function asset(id: string, kind: MediaAsset["kind"], durSec = 20): MediaAsset {
  return {
    id, name: `${id}.mp4`, kind,
    durationTicks: kind === "image" ? undefined : durSec * S,
    sourceUrl: `blob:test/${id}`,
  } as MediaAsset;
}

function makeCtx(project: Project): { ctx: AgentContext; dispatcher: Dispatcher; proposals: { ops: Op[]; label: string }[] } {
  const dispatcher = new Dispatcher(project);
  const proposals: { ops: Op[]; label: string }[] = [];
  const ctx: AgentContext = {
    getProject: () => dispatcher.project,
    getAnalysis: () => null,
    analyze: async () => null,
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

/**
 * Host-side creative bridge backed by the REAL builtin pack + insertOpsFor —
 * mirrors what the ui store wires, minus IndexedDB (pack URLs pass through).
 * Mutations go through the dispatcher — undoable, like the real host.
 */
function makeCreative(project: Project, ctx: AgentContext, dispatcher: Dispatcher): CreativeHost {
  const catalog = new Map(builtinPack().map((a) => [a.id, a]));
  const query = (q: AssetQuery) => [...catalog.values()].filter((a) => {
    if (q.category && !(Array.isArray(q.category) ? q.category : [q.category]).includes(a.category)) return false;
    if (q.type && a.type !== q.type) return false;
    if (q.text) {
      const hay = `${a.name} ${a.type} ${a.category} ${a.tags.join(" ")} ${a.description ?? ""}`.toLowerCase();
      if (!q.text.toLowerCase().split(/\s+/).every((t) => hay.includes(t))) return false;
    }
    return true;
  }).slice(0, q.limit ?? 20);
  return {
    search: query,
    get: (id) => catalog.get(id),
    insert: async (assetId, opts, mode) => {
      const a = catalog.get(assetId);
      if (!a) return { ok: false, error: `unknown asset ${assetId}` };
      const r = insertOpsFor(ctx.getProject(), a, { ...(opts.at !== undefined ? { at: opts.at } : {}) });
      if (!r.ok) return { ok: false, error: r.error };
      // asset.add isn't agent-whitelisted — host widens the whitelist for catalog ops
      const allowed = new Set(["asset.add", "track.add", "clip.add", "clip.remove"]);
      const res = validateOps(ctx.getProject(), r.ops, { allowedTypes: allowed });
      if (!res.ok) return { ok: false, error: res.issues[0]?.message ?? "invalid" };
      if (mode === "assist") return { ok: true, proposalId: "prop1" };
      dispatcher.dispatch(r.ops, `insert ${a.name}`);
      return { ok: true, clipId: r.clipId };
    },
    runProcedure: (procedureId, params, opts, mode) => {
      const preset = findPreset(procedureId) ?? findPreset(procedureId.replace(/^preset_/, ""));
      if (!preset) return { ok: false, error: `unknown preset ${procedureId}` };
      const r = preset.build({
        project: ctx.getProject(), newId,
        params: paramValues(preset, params),
        at: opts.at ?? (0 as TimeTicks),
        ...(opts.targetClipId ? { targetClipId: opts.targetClipId } : {}),
      });
      if ("error" in r) return { ok: false, error: r.error };
      const res = validateOps(ctx.getProject(), r.ops);
      if (!res.ok) return { ok: false, error: res.issues[0]?.message ?? "invalid" };
      if (mode === "assist") return { ok: true, clipIds: r.clipIds, proposalId: "prop1", summary: r.summary };
      dispatcher.dispatch(r.ops, r.summary);
      return { ok: true, clipIds: r.clipIds, summary: r.summary };
    },
    generateVoiceover: async () => ({ ok: false, error: "no voice provider configured" }),
  };
}

const tools = buildToolRegistry();
const call = (name: string, ctx: AgentContext, args: Record<string, unknown>, mode: AgentMode = "autopilot") =>
  tools.get(name)!.run(ctx, args, mode);

describe("creative asset tools", () => {
  it("search_assets finds pack SFX by semantic intent", async () => {
    const p = createProject();
    const { ctx, dispatcher } = makeCtx(p);
    ctx.creative = makeCreative(p, ctx, dispatcher);
    const r = await call("search_assets", ctx, { query: "impact boom" });
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/assets/);
    const items = r.data as { id: string; category: string }[];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((x) => x.category === "sfx" || x.category === "music" || x.category === "motion")).toBe(true);
  });

  it("search_assets filters by category", async () => {
    const p = createProject();
    const { ctx, dispatcher } = makeCtx(p);
    ctx.creative = makeCreative(p, ctx, dispatcher);
    const r = await call("search_assets", ctx, { category: "sfx" });
    const items = r.data as { category: string }[];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((x) => x.category === "sfx")).toBe(true);
  });

  it("insert_asset materializes a pack audio onto an audio track", async () => {
    const p = createProject();
    const { ctx, dispatcher } = makeCtx(p);
    ctx.creative = makeCreative(p, ctx, dispatcher);
    const sfx = [...builtinPack()].find((a) => a.category === "sfx" && a.payload.kind === "file")!;
    const r = await call("insert_asset", ctx, { assetId: sfx.id, at: sec(5) });
    expect(r.ok, r.summary).toBe(true);
    const next = dispatcher.project; // dispatcher.project is authoritative post-dispatch
    expect(next.tracks.some((t) => t.kind === "audio" && t.clips.length)).toBe(true);
    expect(Object.keys(next.assets).some((id) => id === `ca_${sfx.id}`)).toBe(true);
  });

  it("insert_asset in assist mode produces a proposal, not a mutation", async () => {
    const p = createProject();
    const { ctx, dispatcher } = makeCtx(p);
    ctx.creative = makeCreative(p, ctx, dispatcher);
    const sfx = [...builtinPack()].find((a) => a.category === "sfx" && a.payload.kind === "file")!;
    const r = await call("insert_asset", ctx, { assetId: sfx.id }, "assist");
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(/proposal/);
    expect(p.tracks.length).toBe(0); // nothing applied
  });

  it("apply_motion_preset builds a real scene clip", async () => {
    const p = createProject();
    const { ctx, dispatcher } = makeCtx(p);
    ctx.creative = makeCreative(p, ctx, dispatcher);
    const r = await call("apply_motion_preset", ctx, {
      presetId: "kinetic-chars", at: sec(1), params: { text: "Hello world" },
    });
    expect(r.ok, r.summary).toBe(true);
    const np = dispatcher.project;
    const sceneClips = np.tracks.flatMap((t) => t.clips).filter((c) => c.kind === "scene");
    expect(sceneClips.length).toBe(1);
    const scene = np.scenes[(sceneClips[0] as { sceneId: string }).sceneId]!;
    expect(scene.elements[0]!.kind).toBe("text");
  });

  it("apply_motion_preset fails honestly for clip presets without clipId", async () => {
    const p = createProject();
    const { ctx, dispatcher } = makeCtx(p);
    ctx.creative = makeCreative(p, ctx, dispatcher);
    const r = await call("apply_motion_preset", ctx, { presetId: "ken-burns" });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/target clip/i);
  });

  it("loop_music extends a clip to the timeline end", async () => {
    const p = createProject();
    p.assets["a1"] = asset("a1", "audio", 10);
    p.tracks.push(createTrack("audio", "A1", "t1"));
    p.tracks[0]!.clips.push(makeAudioClip({ id: "m1", assetId: "a1", start: sec(0), sourceIn: sec(0), sourceOut: sec(10) }));
    p.tracks.push(createTrack("video", "V1", "t2"));
    p.assets["v1"] = asset("v1", "video", 45);
    p.tracks[1]!.clips.push(makeVideoClip({ id: "v1", assetId: "v1", start: sec(0), sourceIn: sec(0), sourceOut: sec(45) }));
    const { ctx, dispatcher } = makeCtx(p);
    const r = await call("loop_music", ctx, { clipId: "m1" });
    expect(r.ok, r.summary).toBe(true);
    const clips = dispatcher.project.tracks[0]!.clips;
    expect(clips.length).toBe(5); // 10+10+10+10+5 = 45s
    expect(clips[clips.length - 1]!.start + clips[clips.length - 1]!.duration).toBe(sec(45));
  });

  it("duck_audio splits the music clip under a speech window", async () => {
    const p = createProject();
    p.assets["a1"] = asset("a1", "audio", 30);
    p.tracks.push(createTrack("audio", "A1", "t1"));
    p.tracks[0]!.clips.push(makeAudioClip({ id: "m1", assetId: "a1", start: sec(0), sourceIn: sec(0), sourceOut: sec(30) }));
    p.tracks[0]!.clips.push(makeAudioClip({ id: "vo1", assetId: "a1", start: sec(10), sourceIn: sec(0), sourceOut: sec(8) }));
    const { ctx, dispatcher } = makeCtx(p);
    const r = await call("duck_audio", ctx, { clipId: "m1", gain: 0.25 });
    expect(r.ok, r.summary).toBe(true);
    const clips = [...dispatcher.project.tracks[0]!.clips].sort((a, b) => a.start - b.start);
    const ducked = clips.filter((c) => (c as { gain?: number }).gain === 0.25);
    expect(ducked.length).toBe(1);
    expect(ducked[0]!.start).toBe(sec(10));
    expect(ducked[0]!.start + ducked[0]!.duration).toBe(sec(18));
    expect(clips.length).toBe(4); // 3 music pieces + the voice clip
  });

  it("duck_audio undoes cleanly — middle segment rejoins", async () => {
    const p = createProject();
    p.assets["a1"] = asset("a1", "audio", 30);
    p.tracks.push(createTrack("audio", "A1", "t1"));
    p.tracks[0]!.clips.push(makeAudioClip({ id: "m1", assetId: "a1", start: sec(0), sourceIn: sec(0), sourceOut: sec(30) }));
    p.tracks[0]!.clips.push(makeAudioClip({ id: "vo1", assetId: "a1", start: sec(10), sourceIn: sec(0), sourceOut: sec(8) }));
    const { ctx, dispatcher } = makeCtx(p);
    await call("duck_audio", ctx, { clipId: "m1", gain: 0.25 });
    dispatcher.undo();
    const clips = dispatcher.project.tracks[0]!.clips;
    expect(clips.length).toBe(2); // m1 + vo1 back
    const m1 = clips.find((c) => c.id === "m1")!;
    expect((m1 as { gain?: number }).gain ?? 1).toBe(1);
    expect(m1.duration).toBe(sec(30));
  });

  it("generate_voiceover fails honestly without a provider", async () => {
    const p = createProject();
    const { ctx, dispatcher } = makeCtx(p);
    ctx.creative = makeCreative(p, ctx, dispatcher);
    const r = await call("generate_voiceover", ctx, { text: "Hello" });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/provider/i);
  });

  it("tools degrade honestly without the creative host", async () => {
    const p = createProject();
    const { ctx } = makeCtx(p); // no ctx.creative
    const r = await call("search_assets", ctx, { query: "boom" });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/not available/i);
  });
});

describe("sequence lint", () => {
  it("flags 3+ identical consecutive track transitions as consistency", async () => {
    const { reviewEdit } = await import("../src/review.js");
    const p = createProject();
    p.assets["v1"] = asset("v1", "video", 10);
    p.tracks.push(createTrack("video", "V1", "t1"));
    for (let i = 0; i < 4; i++) {
      p.tracks[0]!.clips.push(makeVideoClip({ id: `c${i}`, assetId: "v1", start: sec(i * 10), sourceIn: sec(0), sourceOut: sec(10) }));
      if (i > 0) {
        p.tracks[0]!.transitions = [...(p.tracks[0]!.transitions ?? []), {
          id: `tr${i}`, aId: `c${i - 1}`, bId: `c${i}`, duration: sec(0.5),
          timing: "ease-in-out", presentation: "crossfade",
        }];
      }
    }
    const { ctx } = makeCtx(p);
    const plan = {
      goal: "t", format: { width: 1920, height: 1080, durationTicks: sec(40) },
      style: "calm" as const, segments: [], captions: [], audio: {},
      transitionTicks: sec(0.5), rationale: "",
    };
    const r = await reviewEdit(ctx, plan, ["t1"], { frameSamples: 0 });
    const trans = r.issues.filter((i) => i.kind === "consistency");
    expect(trans.length).toBeGreaterThan(0);
    expect(trans[0]!.message).toMatch(/crossfade/);
  });
});
