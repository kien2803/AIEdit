import {
  capabilitySummary, clampTrimDelta, createTrack, findClip, lintProject, lintSummary,
  makeAudioClip, makeTextClip, makeVideoClip,
  propsForTarget, resolvePlacement, timelineEnd, ticks, validateOps,
  type AssetId, type Op, type Project, type TimeTicks, type Track,
} from "@aiedit/core";
import { makeEffect } from "@aiedit/engine";
import { loudnessStats, textMatchScore } from "@aiedit/media-analysis";
import { duckUnderOps, loopFillOps, speechWindows } from "@aiedit/assets";
import {
  ENGINE_CAPABILITIES, MOTION_SKILLS, searchKnowledge,
  getSkillDoc, listSkillDocs, resolveSkills,
} from "@aiedit/motion";
import type { AgentContext, AgentMode, ArgSchema, ToolDef, ToolResult } from "./types.js";
import { sdkTools } from "./sdk.js";

// ---------------------------------------------------------------------------
// arg validation (minimal JSON-schema-lite)
// ---------------------------------------------------------------------------

export function validateArgs(
  schema: Record<string, ArgSchema>,
  args: Record<string, unknown>,
): string | null {
  for (const [key, spec] of Object.entries(schema)) {
    const v = args[key];
    if (v === undefined) {
      if (spec.required) return `missing required arg "${key}"`;
      continue;
    }
    const t = spec.type;
    const ok =
      (t === "string" && typeof v === "string") ||
      ((t === "number" || t === "integer") && typeof v === "number" && Number.isFinite(v)) ||
      (t === "boolean" && typeof v === "boolean") ||
      (t === "array" && Array.isArray(v)) ||
      (t === "object" && typeof v === "object" && v !== null && !Array.isArray(v));
    if (!ok) return `arg "${key}" must be ${t}`;
    if (t === "integer" && !Number.isInteger(v)) return `arg "${key}" must be integer`;
    if (spec.enum && !spec.enum.includes(v as string | number)) return `arg "${key}" must be one of ${spec.enum.join(",")}`;
    if (typeof v === "number") {
      if (spec.min !== undefined && v < spec.min) return `arg "${key}" < ${spec.min}`;
      if (spec.max !== undefined && v > spec.max) return `arg "${key}" > ${spec.max}`;
    }
    if (t === "array" && spec.items) {
      for (const item of v as unknown[]) {
        const sub = validateArgs({ item: { ...spec.items, required: true } }, { item });
        if (sub) return `arg "${key}[]": ${sub}`;
      }
    }
  }
  return null;
}

const ok = (summary: string, data?: unknown): ToolResult => ({ ok: true, summary, ...(data !== undefined ? { data } : {}) });
const fail = (summary: string, data?: unknown): ToolResult => ({ ok: false, summary, ...(data !== undefined ? { data } : {}) });

const T = (s: ArgSchema["type"], extra: Partial<ArgSchema> = {}): ArgSchema => ({ type: s, ...extra });
const REQ = (s: ArgSchema["type"], extra: Partial<ArgSchema> = {}): ArgSchema => ({ type: s, required: true, ...extra });
const TICKS = REQ("integer", { min: 0, description: "integer ticks, 90000/s" });

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function clipLoc(ctx: AgentContext, clipId: string) {
  const loc = findClip(ctx.getProject(), clipId);
  return loc ?? null;
}

function timelineSummary(p: Project): string {
  const lines: string[] = [];
  for (const t of p.tracks) {
    lines.push(`${t.id} ${t.kind}${t.muted ? "(muted)" : ""}: ${t.clips.length} clips`);
  }
  return `end=${(ticks.toSeconds(timelineEnd(p))).toFixed(1)}s | ${lines.join(" | ") || "no tracks"}`;
}

async function editOps(
  ctx: AgentContext, mode: AgentMode, ops: Op[], label: string, failMsg = "validation failed",
): Promise<ToolResult> {
  try {
    const r = ctx.applyOps(ops, label, mode);
    return r.proposalId
      ? ok(`${label}: proposed ${ops.length} op(s) (proposal ${r.proposalId})`)
      : ok(`${label}: applied ${r.applied} op(s)`);
  } catch (e) {
    return fail(`${label}: ${failMsg} — ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ---------------------------------------------------------------------------
// tool registry
// ---------------------------------------------------------------------------

export function buildToolRegistry(): Map<string, ToolDef> {
  const tools: ToolDef[] = [];

  // ============================== READ ==================================
  tools.push({
    name: "get_project_state",
    description: "Full project document (assets, tracks, scenes, settings).",
    permission: "read",
    args: {},
    run: async (ctx) => ok("project", ctx.getProject()),
  });

  tools.push({
    name: "get_timeline_summary",
    description: "Compact per-track clip layout + end time.",
    permission: "read",
    args: {},
    run: async (ctx) => ok(timelineSummary(ctx.getProject())),
  });

  tools.push({
    name: "get_project_assets",
    description: "List imported media: id, kind, duration, analysis status.",
    permission: "read",
    args: {},
    run: async (ctx) => {
      const assets = Object.values(ctx.getProject().assets).map((a) => ({
        id: a.id, name: a.name, kind: a.kind,
        durationSec: a.durationTicks !== undefined ? +ticks.toSeconds(a.durationTicks).toFixed(2) : null,
        hasAudio: a.hasAudio ?? false,
        analysis: ctx.getAnalysis(a.id)?.status ?? "none",
      }));
      return ok(`${assets.length} assets`, assets);
    },
  });

  tools.push({
    name: "get_asset_metadata",
    description: "One asset's full metadata incl. analysis-track summary.",
    permission: "read",
    args: { assetId: REQ("string") },
    run: async (ctx, a) => {
      const asset = ctx.getProject().assets[a["assetId"] as AssetId];
      if (!asset) return fail(`unknown asset ${a["assetId"]}`);
      return ok(asset.name, { ...asset, sourceUrl: undefined, analysisDetail: ctx.getAnalysis(asset.id) ?? undefined });
    },
  });

  // ============================== ANALYZE ===============================
  tools.push({
    name: "analyze_media",
    description: "Run media intelligence on an asset (frames/scenes/audio/transcript). Idempotent — reuses cache.",
    permission: "analyze",
    args: { assetId: REQ("string") },
    run: async (ctx, a) => {
      const assetId = a["assetId"] as AssetId;
      if (!ctx.getProject().assets[assetId]) return fail(`unknown asset ${assetId}`);
      const res = await ctx.analyze(assetId);
      if (!res) return fail("analysis unavailable (no media)");
      return ok(`analysis ${res.status}: ${res.scenes.length} scenes, ${res.transcript.length} transcript segs, ${res.audioEvents.length} audio events${res.errors.length ? ` (${res.errors.length} stage errors)` : ""}`, { status: res.status });
    },
  });

  tools.push({
    name: "get_transcript",
    description: "Timestamped transcript segments for an asset (empty if none).",
    permission: "read",
    args: { assetId: REQ("string") },
    run: async (ctx, a) => {
      const an = ctx.getAnalysis(a["assetId"] as AssetId);
      const segs = an?.transcript.map((s) => ({ startSec: ticks.toSeconds(s.start), endSec: ticks.toSeconds(s.end), text: s.text, ...(s.speaker ? { speaker: s.speaker } : {}) })) ?? [];
      return ok(`${segs.length} transcript segments`, segs);
    },
  });

  tools.push({
    name: "get_scene_segments",
    description: "Detected scene/shot boundaries + descriptions for an asset.",
    permission: "read",
    args: { assetId: REQ("string") },
    run: async (ctx, a) => {
      const an = ctx.getAnalysis(a["assetId"] as AssetId);
      const segs = an?.scenes.map((s) => ({
        startSec: +ticks.toSeconds(s.start).toFixed(2), endSec: +ticks.toSeconds(s.end).toFixed(2),
        source: s.source, ...(s.description ? { description: s.description } : {}),
      })) ?? [];
      return ok(`${segs.length} scene segments`, segs);
    },
  });

  tools.push({
    name: "get_keyframes",
    description: "Sampled keyframe timestamps + luma for an asset (thumbnails are dataURLs — ask only when needed).",
    permission: "read",
    args: { assetId: REQ("string"), includeImages: T("boolean") },
    run: async (ctx, a) => {
      const an = ctx.getAnalysis(a["assetId"] as AssetId);
      const withImg = a["includeImages"] === true;
      const frames = an?.keyframes.map((f) => ({
        atSec: +ticks.toSeconds(f.at).toFixed(2), luma: +f.luma.toFixed(3),
        ...(withImg ? { dataUrl: f.dataUrl } : {}),
      })) ?? [];
      return ok(`${frames.length} keyframes`, frames);
    },
  });

  tools.push({
    name: "search_media_moments",
    description: "Find usable moments: non-silent, non-black windows matching an optional text query over transcripts/descriptions.",
    permission: "read",
    args: {
      query: T("string"),
      minDurSec: T("number", { min: 0.5 }),
      assetId: T("string"),
      limit: T("integer", { min: 1, max: 20 }),
    },
    run: async (ctx, a) => {
      const q = (a["query"] as string | undefined)?.toLowerCase();
      const minDur = ticks.fromSeconds((a["minDurSec"] as number | undefined) ?? 1.5);
      const limit = (a["limit"] as number | undefined) ?? 8;
      const out: { assetId: AssetId; sourceIn: TimeTicks; sourceOut: TimeTicks; why: string; score: number; source: string }[] = [];
      for (const asset of Object.values(ctx.getProject().assets)) {
        if (a["assetId"] && asset.id !== a["assetId"]) continue;
        if (asset.kind !== "video" && asset.kind !== "audio") continue;
        const an = ctx.getAnalysis(asset.id);
        if (!an || !asset.durationTicks) continue;
        const silences = an.audioEvents.filter((e) => e.kind === "silence");
        // candidate windows = scene segments (or whole asset), minus silence
        const windows = an.scenes.length ? an.scenes : [{ start: 0 as TimeTicks, end: asset.durationTicks, source: "histogram" as const }];
        for (const w of windows) {
          let in_ = w.start, out_ = w.end;
          for (const s of silences) {
            if (s.start > in_ && s.start < out_ - minDur / 2) out_ = s.start;
            if (s.end > in_ && s.end <= out_) in_ = Math.max(in_, s.end);
          }
          if (out_ - in_ < minDur) continue;
          // score: non-silent baseline + tokenized semantic match (multi-word
          // queries score by coverage, not substring luck)
          const meanLevel = 1 - (silences.some((s) => s.start <= in_ && s.end >= out_) ? 0.5 : 0);
          let why = `non-silent ${(ticks.toSeconds(out_ - in_)).toFixed(1)}s`;
          let score = 0.5 * meanLevel;
          let source: "transcript" | "scene" | "audio" = "audio";
          if (q) {
            const tScore = Math.max(
              0,
              ...an.transcript
                .filter((t) => t.end > in_ && t.start < out_)
                .map((t) => textMatchScore(q, t.text)),
            );
            const dScore = textMatchScore(q, (w as { description?: string }).description ?? "");
            if (tScore > 0) { score += 0.6 * tScore; source = "transcript"; why += ` — transcript match ${(tScore * 100) | 0}%`; }
            else if (dScore > 0) { score += 0.45 * dScore; source = "scene"; why += ` — scene match ${(dScore * 100) | 0}%`; }
            else { score -= 0.3; }
          }
          out.push({ assetId: asset.id, sourceIn: in_, sourceOut: out_, why, score: +score.toFixed(2), source });
        }
      }
      out.sort((x, y) => y.score - x.score);
      return ok(`${Math.min(limit, out.length)} moments`, out.slice(0, limit));
    },
  });

  // ============================== EDIT ==================================
  tools.push({
    name: "create_track",
    description: "Create a video/audio/text track.",
    permission: "edit",
    args: { kind: REQ("string", { enum: ["video", "audio", "text"] }), name: T("string") },
    run: async (ctx, a, mode) => {
      const kind = a["kind"] as Track["kind"];
      const track = createTrack(kind, (a["name"] as string | undefined) ?? `${kind[0]!.toUpperCase()}${ctx.getProject().tracks.filter((t) => t.kind === kind).length + 1}`, ctx.newId("track"));
      return editOps(ctx, mode, [{ type: "track.add", track }], `create ${kind} track`);
    },
  });

  const clipArgs = {
    trackId: REQ("string"), assetId: REQ("string"), start: TICKS,
    sourceIn: TICKS, sourceOut: TICKS,
  };
  tools.push({
    name: "add_clip",
    description: "Add a media clip from an asset onto a track.",
    permission: "edit",
    args: clipArgs,
    run: async (ctx, a, mode) => {
      const p = ctx.getProject();
      const asset = p.assets[a["assetId"] as AssetId];
      if (!asset) return fail(`unknown asset ${a["assetId"]}`);
      const track = p.tracks.find((t) => t.id === a["trackId"]);
      if (!track) return fail(`unknown track ${a["trackId"]}`);
      const sourceIn = a["sourceIn"] as TimeTicks, sourceOut = a["sourceOut"] as TimeTicks;
      const start = resolvePlacement(track, undefined, a["start"] as TimeTicks, Math.round((sourceOut - sourceIn)));
      if (start === null) return fail("no room at that position (collision)");
      const clip = asset.kind === "audio"
        ? makeAudioClip({ assetId: asset.id, start, sourceIn, sourceOut })
        : makeVideoClip({ assetId: asset.id, start, sourceIn, sourceOut });
      return editOps(ctx, mode, [{ type: "clip.add", trackId: track.id, clip }], `add clip`, "add failed");
    },
  });

  tools.push({
    name: "remove_clip",
    description: "Remove a clip by id.",
    permission: "edit",
    args: { clipId: REQ("string") },
    run: async (ctx, a, mode) => {
      if (!clipLoc(ctx, a["clipId"] as string)) return fail(`unknown clip ${a["clipId"]}`);
      return editOps(ctx, mode, [{ type: "clip.remove", clipId: a["clipId"] as string }], "remove clip");
    },
  });

  tools.push({
    name: "split_clip",
    description: "Split a clip at an absolute timeline position.",
    permission: "edit",
    args: { clipId: REQ("string"), at: TICKS },
    run: async (ctx, a, mode) =>
      editOps(ctx, mode, [{ type: "clip.split", clipId: a["clipId"] as string, at: a["at"] as TimeTicks }], "split clip"),
  });

  tools.push({
    name: "trim_clip",
    description: "Trim a clip edge by delta ticks (in = later start, out = extend/shrink end).",
    permission: "edit",
    args: { clipId: REQ("string"), edge: REQ("string", { enum: ["in", "out"] }), delta: REQ("integer") },
    run: async (ctx, a, mode) => {
      const loc = clipLoc(ctx, a["clipId"] as string);
      if (!loc) return fail(`unknown clip ${a["clipId"]}`);
      // clamp against neighbors + source-media bounds — bare clip.trim can overlap
      let delta = clampTrimDelta(loc.track, loc.clip, a["edge"] as "in" | "out", a["delta"] as TimeTicks);
      if (loc.clip.kind === "video" || loc.clip.kind === "audio") {
        const assetDur = ctx.getProject().assets[loc.clip.assetId]?.durationTicks;
        if (a["edge"] === "in") delta = Math.min(delta, loc.clip.duration - 1); // can't extend head past start=0 floor via in-edge shrink only
        if (a["edge"] === "out" && assetDur !== undefined) {
          delta = Math.min(delta, assetDur - loc.clip.sourceOut);
        }
      }
      if (delta === 0) return fail("trim clamped to zero — edge is at a bound");
      return editOps(ctx, mode, [{ type: "clip.trim", clipId: loc.clip.id, edge: a["edge"] as "in" | "out", delta }], "trim clip");
    },
  });

  tools.push({
    name: "move_clip",
    description: "Move a clip to a new start time (optional different track).",
    permission: "edit",
    args: { clipId: REQ("string"), start: TICKS, trackId: T("string") },
    run: async (ctx, a, mode) => {
      const loc = clipLoc(ctx, a["clipId"] as string);
      if (!loc) return fail(`unknown clip ${a["clipId"]}`);
      const track = a["trackId"] ? ctx.getProject().tracks.find((t) => t.id === a["trackId"]) : loc.track;
      if (!track) return fail(`unknown track ${a["trackId"]}`);
      if (track.kind !== loc.track.kind) return fail(`cannot move ${loc.clip.kind} clip onto ${track.kind} track`);
      const start = resolvePlacement(track, loc.clip.id, a["start"] as TimeTicks, loc.clip.duration);
      if (start === null) return fail("no room at that position (collision)");
      const op: Op = { type: "clip.move", clipId: loc.clip.id, start, ...(track.id !== loc.track.id ? { trackId: track.id } : {}) };
      return editOps(ctx, mode, [op], "move clip");
    },
  });

  tools.push({
    name: "set_clip_speed",
    description: "Set clip playback speed (negative = reverse).",
    permission: "edit",
    args: { clipId: REQ("string"), speed: REQ("number", { min: -16, max: 16 }) },
    run: async (ctx, a, mode) =>
      editOps(ctx, mode, [{ type: "clip.setSpeed", clipId: a["clipId"] as string, speed: a["speed"] as number }], "set speed"),
  });

  tools.push({
    name: "add_transition",
    description: "Edge fade on a clip (in/out, duration ticks).",
    permission: "edit",
    args: { clipId: REQ("string"), edge: REQ("string", { enum: ["in", "out"] }), duration: TICKS, kind: T("string", { enum: ["fade", "dip-black"] }) },
    run: async (ctx, a, mode) => {
      const loc = clipLoc(ctx, a["clipId"] as string);
      if (!loc) return fail(`unknown clip ${a["clipId"]}`);
      const edge = a["edge"] as "in" | "out";
      const transitions = { ...(loc.clip.transitions ?? {}), [edge]: { type: (a["kind"] as "fade" | "dip-black" | undefined) ?? "fade", duration: a["duration"] as TimeTicks } };
      return editOps(ctx, mode, [{ type: "clip.set", clipId: loc.clip.id, patch: { transitions } }], "add transition");
    },
  });

  tools.push({
    name: "add_effect",
    description: "Attach a registry effect (color.basic, style.grayscale, style.vignette) to a clip.",
    permission: "edit",
    args: { clipId: REQ("string"), effectType: REQ("string"), params: T("object") },
    run: async (ctx, a, mode) => {
      if (!clipLoc(ctx, a["clipId"] as string)) return fail(`unknown clip ${a["clipId"]}`);
      const effect = makeEffect(a["effectType"] as string, ctx.newId("fx"));
      if (!effect) return fail(`unknown effect type ${a["effectType"]}`);
      if (a["params"]) Object.assign(effect.params, a["params"]);
      return editOps(ctx, mode, [{ type: "effect.add", clipId: a["clipId"] as string, effect }], `effect ${a["effectType"]}`);
    },
  });

  tools.push({
    name: "create_caption",
    description: "Text clip on a text track (created if missing).",
    permission: "edit",
    args: { text: REQ("string"), start: TICKS, duration: TICKS, fontSize: T("integer", { min: 8, max: 400 }) },
    run: async (ctx, a, mode) => {
      const p = ctx.getProject();
      const ops: Op[] = [];
      let track = p.tracks.find((t) => t.kind === "text");
      if (!track) {
        track = createTrack("text", "T1", ctx.newId("track"));
        ops.push({ type: "track.add", track });
      }
      const clip = makeTextClip({ start: a["start"] as TimeTicks, duration: a["duration"] as TimeTicks, content: a["text"] as string });
      if (a["fontSize"]) clip.style.fontSize = a["fontSize"] as number;
      ops.push({ type: "clip.add", trackId: track.id, clip });
      return editOps(ctx, mode, ops, "caption");
    },
  });

  tools.push({
    name: "validate_edit",
    description: "Dry-run a batch of ops against current state (no application).",
    permission: "read",
    args: { ops: REQ("array", { items: T("object") }) },
    run: async (ctx, a) => {
      const r = validateOps(ctx.getProject(), a["ops"] as unknown[]);
      return r.ok ? ok("valid") : fail(r.issues.slice(0, 5).map((i) => `${i.op}: ${i.message}`).join("; "));
    },
  });

  // ============================== REVIEW ================================
  tools.push({
    name: "inspect_timeline",
    description: "Structural review: coverage gaps, overlaps, duration, caption collisions on V1/text tracks.",
    permission: "read",
    args: { expectedDurationSec: T("number") },
    run: async (ctx, a) => {
      const p = ctx.getProject();
      const issues: string[] = [];
      const v1 = p.tracks.find((t) => t.kind === "video");
      if (!v1 || !v1.clips.length) issues.push("no video track content");
      else {
        const sorted = [...v1.clips].sort((x, y) => x.start - y.start);
        let cursor = 0;
        for (const c of sorted) {
          if (c.start > cursor + 4500) issues.push(`gap ${(ticks.toSeconds(cursor)).toFixed(1)}s→${(ticks.toSeconds(c.start)).toFixed(1)}s on ${v1.id}`);
          if (c.start < cursor - 4500) issues.push(`overlap at ${(ticks.toSeconds(c.start)).toFixed(1)}s on ${v1.id}`);
          cursor = Math.max(cursor, c.start + c.duration);
        }
        const want = a["expectedDurationSec"] as number | undefined;
        if (want !== undefined) {
          const diff = ticks.toSeconds(timelineEnd(p)) - want;
          if (Math.abs(diff) > 1) issues.push(`duration ${(ticks.toSeconds(timelineEnd(p))).toFixed(1)}s vs target ${want}s (${diff > 0 ? "+" : ""}${diff.toFixed(1)}s)`);
        }
      }
      const tt = p.tracks.find((t) => t.kind === "text");
      if (tt) {
        const sorted = [...tt.clips].sort((x, y) => x.start - y.start);
        for (let i = 1; i < sorted.length; i++) {
          if (sorted[i]!.start < sorted[i - 1]!.start + sorted[i - 1]!.duration) {
            issues.push(`caption overlap ~${(ticks.toSeconds(sorted[i]!.start)).toFixed(1)}s`);
          }
        }
      }
      return issues.length ? fail(issues.join("; ")) : ok("timeline clean");
    },
  });

  tools.push({
    name: "lint_timeline",
    description: "Technical linter (P7): schema violations, keyframe issues, timing errors, unsupported props/params, scene overflow, track conflicts — timestamped, per category.",
    permission: "read",
    args: { clipId: T("string", { description: "scope to one clip" }) },
    run: async (ctx, a) => {
      const issues = lintProject(ctx.getProject(), { knownEffects: ENGINE_CAPABILITIES.effectTypes });
      const scoped = a["clipId"] ? issues.filter((i) => i.clipId === a["clipId"]) : issues;
      const summary = lintSummary(scoped);
      const total = scoped.length;
      return total
        ? fail(`${total} lint issue(s)`, { issues: scoped.slice(0, 40), summary })
        : ok("lint clean", { summary });
    },
  });

  tools.push({
    name: "inspect_audio",
    description: "Audio review: kept silence inside clips, gain>1 clipping risk, mute states.",
    permission: "read",
    args: {},
    run: async (ctx) => {
      const p = ctx.getProject();
      const issues: string[] = [];
      for (const t of p.tracks) {
        if (t.muted) continue;
        for (const c of t.clips) {
          if (c.kind !== "video" && c.kind !== "audio") continue;
          const asset = p.assets[c.assetId];
          const an = asset ? ctx.getAnalysis(asset.id) : null;
          if (c.gain > 1.2) issues.push(`${c.id}: gain ${c.gain}× may clip`);
          if (an) {
            const kept = an.audioEvents.filter((e) => e.kind === "silence" && e.start >= c.sourceIn && e.end <= c.sourceOut && (e.end - e.start) > 45_000);
            if (kept.length) issues.push(`${c.id}: keeps ${kept.length} silence(s) ≥0.5s in-source`);
          }
        }
      }
      const anyAudible = p.tracks.some((t) => !t.muted && t.clips.some((c) => c.kind === "video" || c.kind === "audio"));
      if (!anyAudible) issues.push("no audible content");
      return issues.length ? fail(issues.join("; ")) : ok("audio clean");
    },
  });

  tools.push({
    name: "render_frames",
    description: "Render N evenly-spaced preview frames → mean luma each (black-frame detection). Requires host render support.",
    permission: "render",
    args: { count: T("integer", { min: 1, max: 24 }) },
    run: async (ctx, a) => {
      if (!ctx.renderFrame) return fail("rendering not available in this host");
      const p = ctx.getProject();
      const end = timelineEnd(p);
      if (end <= 0) return fail("empty timeline");
      const n = (a["count"] as number | undefined) ?? 8;
      const frames: { atSec: number; luma: number }[] = [];
      let black = 0;
      for (let i = 0; i < n; i++) {
        const t = Math.round(((i + 0.5) / n) * end) as TimeTicks;
        const f = await ctx.renderFrame(t);
        if (!f) continue;
        frames.push({ atSec: +ticks.toSeconds(t).toFixed(2), luma: +f.luma.toFixed(3) });
        if (f.luma < 0.02) black++;
      }
      return ok(`${frames.length} frames rendered, ${black} near-black`, { frames, black });
    },
  });

  // ============================== MOTION ================================
  tools.push({
    name: "get_capabilities",
    description: "The engine's honest vocabulary + the shared property schema (targets, prop ids, keyframable flags, ranges). Call before choosing properties, effects, eases or transitions.",
    permission: "read",
    args: { target: T("string", { description: "optional target id (transform, textStyle, clip, transition, effect.<type>…) for full PropSpec detail" }) },
    run: async (_ctx, a) => {
      const target = a["target"] as string | undefined;
      if (target) {
        const specs = propsForTarget(target);
        if (!specs.length) return fail(`unknown target "${target}" — targets: ${Object.keys(capabilitySummary()).join(", ")}`);
        return ok(`${specs.length} props on ${target}`, specs.map((s) => ({
          id: s.id, type: s.type, default: s.default, min: s.min, max: s.max,
          step: s.step, unit: s.unit, options: s.options, keyframable: s.keyframable,
          preview: s.preview, export: s.export, perf: s.perf,
        })));
      }
      return ok("capabilities", { engine: ENGINE_CAPABILITIES, props: capabilitySummary() });
    },
  });

  tools.push({
    name: "resolve_skills",
    description: "Resolve which motion-design doctrine docs apply to a task — the SkillResolver the director uses.",
    permission: "read",
    args: {
      text: REQ("string", { description: "task/brief text" }),
      stage: T("string", { enum: ["planning", "execution", "critique"], description: "pipeline stage filter" }),
      limit: T("integer", { min: 1, max: 10 }),
    },
    run: async (_ctx, a) => {
      const docs = resolveSkills(
        { text: a["text"] as string, ...(a["stage"] ? { stage: a["stage"] as "planning" | "execution" | "critique" } : {}) },
        { limit: (a["limit"] as number | undefined) ?? 3 },
      );
      return ok(`${docs.length} skill doc(s)`, docs.map((d) => ({ id: d.id, name: d.name, stage: d.stage, sections: d.sections })));
    },
  });

  tools.push({
    name: "get_skill",
    description: "Fetch a full motion-doctrine doc (principles, params, good/bad, validation) by id, or list ids when omitted.",
    permission: "read",
    args: { id: T("string") },
    run: async (_ctx, a) => {
      const id = a["id"] as string | undefined;
      if (!id) return ok(`${listSkillDocs().length} docs`, listSkillDocs());
      const doc = getSkillDoc(id);
      if (!doc) return fail(`unknown skill doc "${id}" — ids: ${listSkillDocs().map((d) => d.id).join(", ")}`);
      return ok(`${doc.id} (${doc.stage})`, doc.body);
    },
  });

  tools.push({
    name: "search_knowledge",
    description: "Semantic search over the motion-design knowledge base (principles, easing, typography, particles…).",
    permission: "read",
    args: { query: REQ("string"), limit: T("integer", { min: 1, max: 10 }) },
    run: async (_ctx, a) => {
      const hits = await searchKnowledge(a["query"] as string, { limit: (a["limit"] as number | undefined) ?? 5 });
      return ok(`${hits.length} knowledge hits`, hits.map((h) => ({
        concept: h.entry.concept, why: h.entry.why, when: h.entry.when,
        whenNot: h.entry.whenNot, params: h.entry.params, score: +h.score.toFixed(2),
      })));
    },
  });

  tools.push({
    name: "list_motion_skills",
    description: "Catalog of motion-design skills the engine can actually render (params + timing constraints).",
    permission: "read",
    args: {},
    run: async () => {
      const list = Object.values(MOTION_SKILLS).map((s) => ({
        id: s.id, name: s.name, capabilities: s.capabilities, params: Object.keys(s.params),
        timingSec: [ticks.toSeconds(s.timingConstraints.minTicks), ticks.toSeconds(s.timingConstraints.maxTicks)],
        perfCost: s.perfCost, example: s.example,
      }));
      return ok(`${list.length} skills`, list);
    },
  });

  tools.push({
    name: "preview_skill",
    description: "Dry-run a motion skill with params — returns element count + scene duration, no mutation.",
    permission: "read",
    args: { skillId: REQ("string"), params: T("object") },
    run: async (_ctx, a) => {
      const skill = MOTION_SKILLS[a["skillId"] as string];
      if (!skill) return fail(`unknown skill ${a["skillId"]}`);
      const recipe = skill.build((a["params"] as Record<string, unknown> | undefined) ?? {}, {
        width: 1920, height: 1080,
        palette: { base: "#0e1116", accent: "#4f8cff", muted: "#9db8e8" },
        idGen: (p) => `preview-${p}`,
      });
      const kinds = recipe.elements.reduce<Record<string, number>>((m, e) => {
        m[e.kind] = (m[e.kind] ?? 0) + 1;
        return m;
      }, {});
      return ok(`${recipe.elements.length} elements, ${ticks.toSeconds(recipe.durationTicks).toFixed(1)}s`, {
        elementCount: recipe.elements.length, durationSec: +ticks.toSeconds(recipe.durationTicks).toFixed(2), kinds,
      });
    },
  });

  // ====================== CREATIVE ASSETS (ecosystem) ===================
  const noCreative = () => fail("creative asset system not available in this host");

  tools.push({
    name: "search_assets",
    description:
      "Search the Creative Asset catalog (music, SFX, voice, motion presets, user imports) by semantic intent — " +
      "tokenized match across name/type/tags/description. 'powerful impact', 'riser tension', 'whoosh transition'… " +
      "Same registry the human Assets panel sees.",
    permission: "read",
    args: {
      query: T("string", { description: "free-text intent" }),
      category: T("string", { enum: ["voice", "music", "sfx", "motion", "transition", "graphics", "footage"] }),
      type: T("string", { description: "sub-kind: whoosh, riser, motion-typography…" }),
      limit: T("integer", { min: 1, max: 50 }),
    },
    run: async (ctx, a) => {
      if (!ctx.creative) return noCreative();
      const hits = ctx.creative.search({
        ...(a["query"] ? { text: a["query"] as string } : {}),
        ...(a["category"] ? { category: a["category"] as never } : {}),
        ...(a["type"] ? { type: a["type"] as string } : {}),
        limit: (a["limit"] as number | undefined) ?? 12,
      });
      return ok(`${hits.length} assets`, hits.map((x) => ({
        id: x.id, name: x.name, category: x.category, type: x.type,
        ...(x.durationTicks !== undefined ? { durationSec: +ticks.toSeconds(x.durationTicks).toFixed(2) } : {}),
        tags: x.tags,
        ...(x.payload.kind === "procedure" ? { procedure: x.payload.procedureId } : {}),
      })));
    },
  });

  tools.push({
    name: "get_asset_info",
    description: "Full CreativeAsset record: license, tags, duration, payload (file/procedure), params spec for presets.",
    permission: "read",
    args: { assetId: REQ("string") },
    run: async (ctx, a) => {
      if (!ctx.creative) return noCreative();
      const x = ctx.creative.get(a["assetId"] as string);
      return x ? ok(x.name, x) : fail(`unknown creative asset ${a["assetId"]}`);
    },
  });

  tools.push({
    name: "insert_asset",
    description:
      "Insert a creative-library asset onto the timeline: pack/user audio (music bed, SFX) or a procedure " +
      "(motion preset → scene clip). File assets go to an audio track, procedures to a video track. " +
      "loopToEnd extends music by looping to cover the timeline. Undoable op batch.",
    permission: "edit",
    args: {
      assetId: REQ("string"),
      at: T("integer", { min: 0, description: "timeline position in ticks; default = playhead/timeline end" }),
      trackId: T("string"),
      loopToEnd: T("boolean", { description: "loop-fill music to timeline end" }),
    },
    run: async (ctx, a, mode) => {
      if (!ctx.creative) return noCreative();
      const r = await ctx.creative.insert(a["assetId"] as string, {
        ...(a["at"] !== undefined ? { at: a["at"] as TimeTicks } : {}),
        ...(a["trackId"] ? { trackId: a["trackId"] as string } : {}),
        ...(a["loopToEnd"] === true ? { loopToEnd: true } : {}),
      }, mode);
      if (!r.ok) return fail(r.error ?? "insert failed");
      return r.proposalId
        ? ok(`asset proposed (proposal ${r.proposalId})`, r)
        : ok(`asset inserted → clip ${r.clipId}`, r);
    },
  });

  tools.push({
    name: "apply_motion_preset",
    description:
      "Run a Motion Library preset. Scene-targeted presets need `at` (ticks) and create an animated SceneClip " +
      "(kinetic type, lower-third, stagger cards, parallax, confetti…). Clip-targeted presets need `clipId` " +
      "and animate an existing clip (ken-burns, camera-push, edge-fades, vignette grade, A/B transition). " +
      "Params are validated/clamped; get_asset_info on the preset returns its param spec.",
    permission: "edit",
    args: {
      presetId: REQ("string", { description: "procedureId of a motion-* asset (or its asset id 'preset_*')" }),
      params: T("object", { description: "param overrides (numbers/strings)" }),
      at: T("integer", { min: 0, description: "insertion point for scene presets" }),
      clipId: T("string", { description: "target clip for clip/clip-pair presets" }),
    },
    run: async (ctx, a, mode) => {
      if (!ctx.creative) return noCreative();
      const r = ctx.creative.runProcedure(a["presetId"] as string,
        (a["params"] as Record<string, number | string> | undefined) ?? {}, {
        ...(a["at"] !== undefined ? { at: a["at"] as TimeTicks } : {}),
        ...(a["clipId"] ? { targetClipId: a["clipId"] as string } : {}),
      }, mode);
      if (!r.ok) return fail(r.error ?? "preset failed");
      return r.proposalId
        ? ok(`${r.summary ?? "preset"}: proposed (proposal ${r.proposalId})`, r)
        : ok(`${r.summary ?? "preset"}: applied → ${(r.clipIds ?? []).join(",")}`, r);
    },
  });

  tools.push({
    name: "generate_voiceover",
    description:
      "Text-to-speech narration via the configured voice provider (BYOK): synthesizes, stores the audio as a " +
      "voice CreativeAsset, inserts it on an audio track at `at`. Fails honestly when no provider/key configured.",
    permission: "edit",
    args: {
      text: REQ("string", { description: "narration script" }),
      voiceId: T("string", { description: "provider voice id; default = host's configured voice" }),
      at: T("integer", { min: 0, description: "timeline position in ticks" }),
    },
    run: async (ctx, a, mode) => {
      if (!ctx.creative) return noCreative();
      const r = await ctx.creative.generateVoiceover({
        text: a["text"] as string,
        ...(a["voiceId"] ? { voiceId: a["voiceId"] as string } : {}),
        ...(a["at"] !== undefined ? { at: a["at"] as TimeTicks } : {}),
      }, mode);
      return r.ok
        ? ok(`voiceover → asset ${r.assetId}${r.clipId ? `, clip ${r.clipId}` : ""}${r.proposalId ? ` (proposal ${r.proposalId})` : ""}`, r)
        : fail(r.error ?? "voiceover generation failed");
    },
  });

  tools.push({
    name: "loop_music",
    description:
      "Loop a media clip forward to `targetEnd` (music-bed → video-length sync) — appends source-segment " +
      "copies, last copy clamped to land exactly on targetEnd. Single undoable batch.",
    permission: "edit",
    args: {
      clipId: REQ("string"),
      targetEndSec: T("number", { min: 0.5, description: "defaults to timeline end" }),
    },
    run: async (ctx, a, mode) => {
      const target = a["targetEndSec"] !== undefined
        ? ticks.fromSeconds(a["targetEndSec"] as number)
        : timelineEnd(ctx.getProject());
      const ops = loopFillOps(ctx.getProject(), a["clipId"] as string, target, ctx.newId);
      if (!ops.length) return ok("already covers target — nothing to add");
      return editOps(ctx, mode, ops, `loop to ${ticks.toSeconds(target).toFixed(1)}s`);
    },
  });

  tools.push({
    name: "duck_audio",
    description:
      "Duck a clip under narration/dialogue — splits a lower-gain middle segment with short fades at window " +
      "edges (gain isn't keyframable; splits are the honest mechanism). Windows auto-detected from speech " +
      "unless underClipIds given.",
    permission: "edit",
    args: {
      clipId: REQ("string", { description: "clip to duck (usually the music bed)" }),
      gain: T("number", { min: 0, max: 1, description: "gain inside speech windows, default 0.25" }),
      fadeSec: T("number", { min: 0, max: 2, description: "fade at window edges, default 0.3s" }),
      underClipIds: T("array", { items: T("string"), description: "explicit clip windows instead of auto speech detection" }),
    },
    run: async (ctx, a, mode) => {
      const p = ctx.getProject();
      let windows: { start: TimeTicks; end: TimeTicks }[];
      const ids = a["underClipIds"] as string[] | undefined;
      if (ids?.length) {
        windows = [];
        for (const id of ids) {
          const loc = findClip(p, id);
          if (!loc) return fail(`unknown clip ${id}`);
          windows.push({ start: loc.clip.start, end: loc.clip.start + loc.clip.duration });
        }
      } else {
        windows = speechWindows(p, a["clipId"] as string);
      }
      const r = duckUnderOps(p, {
        clipId: a["clipId"] as string, windows,
        duckGain: (a["gain"] as number | undefined) ?? 0.25,
        fadeTicks: ticks.fromSeconds((a["fadeSec"] as number | undefined) ?? 0.3),
      }, ctx.newId);
      if ("error" in r) return fail(r.error);
      if (!r.length) return ok("no speech overlaps — nothing to duck");
      return editOps(ctx, mode, r, `duck under ${windows.length} speech window(s)`);
    },
  });

  // ============================== SDK (P6) ==============================
  tools.push(...sdkTools());

  // per-run execution history lives in AgentRun.toolCalls (orchestrator-owned)
  return new Map(tools.map((t) => [t.name, t]));
}

/** loudness is re-exported for planners that gate on speech-like audio. */
export { loudnessStats };
