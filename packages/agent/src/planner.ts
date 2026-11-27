import { ticks, type AssetId, type Project, type TimeTicks } from "@aiedit/core";
import { alignCaptions, loudnessStats, textMatchScore, type AssetAnalysis } from "@aiedit/media-analysis";
import type { AgentContext, EditingPlan, PlanCaption, PlanSegment } from "./types.js";
import { segmentOverlap } from "./compile.js";

/**
 * Planners produce an EditingPlan — a structured decision list, compiled to
 * ops deterministically by compile.ts. Two implementations:
 *   HeuristicPlanner — deterministic, offline, driven by real analysis.
 *   LLMPlanner — asks a chat model for the same schema, validates + repairs.
 */

/** Orchestrator-provided tool executor — planner requests, orchestrator runs + records. */
export type ToolCallFn = (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; summary: string; data?: unknown }>;

export interface EditPlanner {
  id: string;
  /**
   * `callTool` lets the planner gather information mid-loop (tool-using
   * agent). Planning-phase calls are restricted to read/analyze tools —
   * planners must never mutate the timeline.
   */
  plan(ctx: AgentContext, goal: string, callTool?: ToolCallFn): Promise<EditingPlan>;
}

export interface ParsedGoal {
  durationTicks: TimeTicks;
  width: number;
  height: number;
  style: EditingPlan["style"];
  wantsCaptions: boolean;
  wantsMusic: boolean;
  query?: string;
}

export function parseGoal(goal: string, project: Project): ParsedGoal {
  const g = goal.toLowerCase();
  const durM = g.match(/(\d+)\s*(?:-?\s*(?:second|sec|s\b|giây))|(\d+)\s*:\s*(\d+)/);
  let durationSec = 30;
  if (durM?.[1]) durationSec = Math.min(600, Math.max(3, Number(durM[1])));
  else if (durM?.[2]) durationSec = Math.min(600, Number(durM[2]) * 60 + Number(durM[3] ?? 0));

  let { width, height } = project.settings;
  if (/9:16|vertical|tiktok|reels|shorts|dọc/.test(g)) { width = 1080; height = 1920; }
  else if (/1:1|square|vuông/.test(g)) { width = 1080; height = 1080; }
  else if (/4:5/.test(g)) { width = 1080; height = 1350; }
  else if (/16:9|landscape|youtube|ngang/.test(g)) { width = 1920; height = 1080; }

  const style: EditingPlan["style"] = /calm|smooth|chill|nhẹ|documentary|doc/.test(g) ? "calm" : "dynamic";
  const wantsCaptions = !/no captions|không phụ đề/.test(g);
  const wantsMusic = /music|nhạc|soundtrack|bgm/.test(g);
  const qM = g.match(/(?:about|về|chủ đề|topic)\s+(.+?)(?:\.|$)/);
  return {
    durationTicks: ticks.fromSeconds(durationSec) as TimeTicks,
    width, height, style, wantsCaptions, wantsMusic,
    ...(qM ? { query: qM[1]!.trim() } : {}),
  };
}

interface Candidate {
  assetId: AssetId;
  sourceIn: TimeTicks;
  sourceOut: TimeTicks;
  onsets: number;
  speechFrac: number;
  description?: string;
}

/** windows = analysis scene segments minus silence; empty-analysis assets fall back to whole-asset. */
export function collectCandidates(ctx: AgentContext): Candidate[] {
  const out: Candidate[] = [];
  for (const asset of Object.values(ctx.getProject().assets)) {
    if (asset.kind !== "video" || !asset.durationTicks) continue;
    const an: AssetAnalysis | null = ctx.getAnalysis(asset.id);
    const silences = an?.audioEvents.filter((e) => e.kind === "silence") ?? [];
    const windows = an?.scenes.length ? an.scenes : [{ start: 0 as TimeTicks, end: asset.durationTicks, source: "histogram" as const }];
    for (const w of windows) {
      // shrink window around silence
      let in_ = w.start;
      const pieces: [TimeTicks, TimeTicks][] = [];
      let cursor = in_;
      for (const s of silences.sort((a, b) => a.start - b.start)) {
        if (s.end <= cursor || s.start >= w.end) continue;
        if (s.start > cursor) pieces.push([cursor, s.start]);
        cursor = Math.max(cursor, s.end);
      }
      if (cursor < w.end) pieces.push([cursor, w.end]);
      for (const [a, b] of pieces) {
        if (b - a < ticks.fromSeconds(0.8)) continue;
        const onsets = an?.audioEvents.filter((e) => e.kind === "onset" && e.start >= a && e.start < b).length ?? 0;
        const speech = an?.transcript.filter((t) => t.end > a && t.start < b) ?? [];
        const speechFrac = an?.transcript.length ? speech.length / an.transcript.length : 0;
        out.push({
          assetId: asset.id, sourceIn: a, sourceOut: b, onsets, speechFrac,
          ...("description" in w && w.description ? { description: w.description } : {}),
        });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// HeuristicPlanner — real, offline; explanation is derived from actual data.
// ---------------------------------------------------------------------------

export class HeuristicPlanner implements EditPlanner {
  id = "heuristic";

  plan(ctx: AgentContext, goal: string): Promise<EditingPlan> {
    const p = ctx.getProject();
    const g = parseGoal(goal, p);
    const target = g.durationTicks;
    const cands = collectCandidates(ctx);
    const notes: string[] = [];

    if (!cands.length) {
      return Promise.reject(new Error("no usable footage — import video assets (and let analysis finish) first"));
    }

    // rank: onset-rich + speech coverage wins; topic query boosts matches;
    // prefers longer usable windows
    const score = (c: Candidate) =>
      c.onsets * 0.4 + c.speechFrac * 1.2 + Math.min(1, ticks.toSeconds(c.sourceOut - c.sourceIn) / 10) * 0.3
      + (g.query ? textMatchScore(g.query, c.description ?? "") * 0.8 : 0);
    const ranked = [...cands].sort((a, b) => score(b) - score(a));

    // speech continuity: snap a candidate's end to the nearest transcript
    // boundary so a cut doesn't chop a sentence mid-word
    const snapToSpeech = (c: Candidate, out: TimeTicks): TimeTicks => {
      const an = ctx.getAnalysis(c.assetId);
      if (!an?.transcript.length) return out;
      const ends = an.transcript.map((t) => t.end).filter((e) => e > c.sourceIn && e <= c.sourceOut);
      const best = ends.reduce((b, e) => Math.abs(e - out) < Math.abs(b - out) ? e : b, out);
      return Math.abs(best - out) <= ticks.fromSeconds(1.5) ? best : out;
    };

    const segments: PlanSegment[] = [];
    let used = 0;
    const HOOK = Math.min(ticks.fromSeconds(3), Math.round(target * 0.12));

    // hook: best candidate, clamped to HOOK length
    const hookC = ranked[0]!;
    const hookLen = Math.min(HOOK, hookC.sourceOut - hookC.sourceIn);
    segments.push({
      purpose: "hook", assetId: hookC.assetId,
      sourceIn: hookC.sourceIn, sourceOut: hookC.sourceIn + hookLen,
      note: `highest-energy window (onsets=${hookC.onsets}, speech=${(hookC.speechFrac * 100) | 0}%)`,
    });
    used += hookLen;
    notes.push(`hook ${(ticks.toSeconds(hookLen)).toFixed(1)}s from ${ctx.getProject().assets[hookC.assetId]?.name ?? hookC.assetId}`);

    // body: cycle through remaining candidates, rotate assets for variety
    const rest = ranked.slice(1);
    const lastAsset = { id: hookC.assetId };
    while (used < target && rest.length) {
      const next = rest.find((c) => c.assetId !== lastAsset.id) ?? rest[0]!;
      rest.splice(rest.indexOf(next), 1);
      const remaining = target - used;
      const take = Math.min(remaining, next.sourceOut - next.sourceIn, ticks.fromSeconds(g.style === "dynamic" ? 6 : 12));
      if (take < ticks.fromSeconds(0.8)) continue;
      const out = snapToSpeech(next, next.sourceIn + take);
      if (out - next.sourceIn < ticks.fromSeconds(0.8)) continue;
      segments.push({
        purpose: segments.length === 1 ? "main" : "support",
        assetId: next.assetId, sourceIn: next.sourceIn, sourceOut: out,
        ...(next.description ? { note: next.description } : {}),
      });
      used += out - next.sourceIn;
      lastAsset.id = next.assetId;
    }

    if (used < target) notes.push(`footage exhausted — filled ${(ticks.toSeconds(used)).toFixed(1)}s of ${(ticks.toSeconds(target)).toFixed(1)}s target`);

    // captions: transcript chunks aligned to the new timeline (readable length,
    // sentence-boundary aware — not raw ASR segments pasted 1:1)
    const captions: PlanCaption[] = [];
    if (g.wantsCaptions) {
      // cursor must mirror compile.ts EXACTLY — same-asset cuts overlap by
      // segmentOverlap, so captions stay in sync with what actually renders
      const tt = g.style === "dynamic" ? ticks.fromSeconds(0.25) : ticks.fromSeconds(0.5);
      let cursor = 0, prevAssetId: string | null = null, prevDur = 0;
      for (const seg of segments) {
        const dur = seg.sourceOut - seg.sourceIn;
        const overlap = segmentOverlap(prevAssetId, seg.assetId, prevDur, dur, tt);
        const segStart = Math.max(0, cursor - overlap);
        const an = ctx.getAnalysis(seg.assetId);
        const src = an?.transcript.filter((t) => t.end > seg.sourceIn && t.start < seg.sourceOut) ?? [];
        for (const chunk of alignCaptions(src)) {
          const rel = Math.max(0, chunk.start - seg.sourceIn);
          const start = segStart + rel;
          const end = Math.min(segStart + dur, segStart + rel + (chunk.end - chunk.start));
          if (end - start > ticks.fromSeconds(0.4)) captions.push({ text: chunk.text, start, end });
        }
        cursor = segStart + dur;
        prevAssetId = seg.assetId;
        prevDur = dur;
      }
      if (captions.length) notes.push(`${captions.length} captions from transcript`);
    }

    // music: first audio asset, ducked
    const audio: EditingPlan["audio"] = {};
    if (g.wantsMusic) {
      const music = Object.values(p.assets).find((a) => a.kind === "audio" && a.durationTicks);
      if (music) {
        audio.musicAssetId = music.id;
        audio.musicGain = 0.25;
        notes.push(`music bed: ${music.name} @25%`);
      }
    }

    return Promise.resolve({
      goal,
      format: { width: g.width, height: g.height, durationTicks: used },
      style: g.style,
      segments,
      captions,
      audio,
      transitionTicks: g.style === "dynamic" ? ticks.fromSeconds(0.25) : ticks.fromSeconds(0.5),
      rationale: `${segments.length} segments / ${(ticks.toSeconds(used)).toFixed(1)}s — ${notes.join("; ")}`,
    });
  }
}

// ---------------------------------------------------------------------------
// LLMPlanner — model produces the same EditingPlan schema; validated+repaired.
// ---------------------------------------------------------------------------

export interface ModelClient {
  chat(messages: { role: "system" | "user" | "assistant"; content: string }[]): Promise<string>;
}

export const PLAN_SCHEMA = `Reply with JSON only:
{"rationale":"<why these moments, ≤200 chars>","segments":[{"purpose":"hook"|"main"|"support"|"b_roll"|"closer","assetId":"<existing asset id>","sourceIn":<int ticks>,"sourceOut":<int ticks>,"note":"<why>"}],"captions":[{"text":"...","start":<int ticks>,"end":<int ticks>}],"audio":{"musicAssetId":"<audio asset id or omit>","musicGain":0.25},"transitionTicks":<int ticks>}
Rules: 90000 ticks = 1s. sourceIn/sourceOut are SOURCE positions inside the asset (0 ≤ in < out ≤ asset duration). Total segment duration should ≈ the requested length. Only use assetIds from the provided list.`;

export class LLMPlanner implements EditPlanner {
  id = "llm";
  constructor(
    private model: ModelClient,
    private maxRepairs = 1,
    /** max tool-call turns the model may take before emitting a plan. */
    private maxToolTurns = 6,
  ) {}

  async plan(ctx: AgentContext, goal: string, callTool?: ToolCallFn): Promise<EditingPlan> {
    const p = ctx.getProject();
    const g = parseGoal(goal, p);
    const brief = {
      assets: Object.values(p.assets).map((a) => {
        const an = ctx.getAnalysis(a.id);
        return {
          id: a.id, name: a.name, kind: a.kind,
          durationTicks: a.durationTicks,
          scenes: an?.scenes.length ?? 0,
          transcriptPreview: an?.transcript.slice(0, 5).map((t) => `[${ticks.toSeconds(t.start).toFixed(1)}s] ${t.text}`) ?? [],
          visualSummary: an?.visualSummary ?? null,
        };
      }),
      target: { durationTicks: g.durationTicks, width: g.width, height: g.height },
    };

    const toolNote = callTool
      ? `Before answering you may call tools: reply {"tool_call":{"name":"<tool>","args":{...}}} to run one; the result is fed back and you continue. Available: get_project_assets, get_timeline_summary, get_transcript, get_scene_segments, get_keyframes, search_media_moments, get_asset_metadata, inspect_timeline, inspect_audio.`
      : "";
    const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
      { role: "system", content: "You are an editing planner. Output only the JSON EditingPlan described (or a tool_call when allowed)." },
      { role: "user", content: `Project assets & target:\n${JSON.stringify(brief)}\n\nGoal: ${goal}\n${toolNote}\n${PLAN_SCHEMA}` },
    ];

    let lastErr = "";
    for (let attempt = 0; attempt <= this.maxRepairs + this.maxToolTurns; attempt++) {
      const raw = await this.model.chat(messages);
      const jsonText = raw.match(/\{[\s\S]*\}/)?.[0] ?? raw;
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(jsonText); } catch { lastErr = "not JSON"; messages.push({ role: "user", content: "Reply was not valid JSON — output the schema only." }); continue; }

      // ---- tool-using turn ----
      const tc = parsed["tool_call"] as { name?: string; args?: Record<string, unknown> } | undefined;
      if (tc?.name && callTool) {
        const r = await callTool(tc.name, tc.args ?? {});
        messages.push(
          { role: "assistant", content: jsonText },
          { role: "user", content: `tool ${tc.name} result: ${r.summary}${r.data ? " " + JSON.stringify(r.data).slice(0, 3000) : ""}` },
        );
        continue;
      }

      // ---- plan turn ----
      try {
        const plan = coercePlan(parsed, goal, g, p);
        const err = validatePlan(ctx.getProject(), plan);
        if (!err) return plan;
        lastErr = err;
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
      }
      messages.push({ role: "user", content: `Invalid plan: ${lastErr}. Fix it.` });
    }
    throw new Error(`LLM planner exhausted ${this.maxRepairs + this.maxToolTurns + 1} turns: ${lastErr}`);
  }
}

export function coercePlan(raw: Record<string, unknown>, goal: string, g: ParsedGoal, p: Project): EditingPlan {
  const segments = Array.isArray(raw["segments"]) ? (raw["segments"] as Record<string, unknown>[]).map((s) => ({
    purpose: (["hook", "main", "support", "b_roll", "closer"].includes(String(s["purpose"])) ? s["purpose"] : "main") as PlanSegment["purpose"],
    assetId: String(s["assetId"] ?? ""),
    sourceIn: Math.round(Number(s["sourceIn"])) as TimeTicks,
    sourceOut: Math.round(Number(s["sourceOut"])) as TimeTicks,
    ...(s["note"] ? { note: String(s["note"]).slice(0, 200) } : {}),
  })) : [];
  const captions = Array.isArray(raw["captions"]) ? (raw["captions"] as Record<string, unknown>[]).map((c) => ({
    text: String(c["text"] ?? "").slice(0, 120),
    start: Math.round(Number(c["start"])) as TimeTicks,
    end: Math.round(Number(c["end"])) as TimeTicks,
  })).filter((c) => c.text && c.end > c.start) : [];
  const au = (raw["audio"] ?? {}) as Record<string, unknown>;
  return {
    goal,
    format: { width: g.width, height: g.height, durationTicks: g.durationTicks },
    style: g.style,
    segments,
    captions,
    audio: {
      ...(au["musicAssetId"] ? { musicAssetId: String(au["musicAssetId"]) } : {}),
      musicGain: typeof au["musicGain"] === "number" ? au["musicGain"] : 0.25,
    },
    transitionTicks: Math.max(0, Math.round(Number(raw["transitionTicks"]) || 0)) as TimeTicks,
    rationale: String(raw["rationale"] ?? "LLM plan").slice(0, 400),
  };
}

export function validatePlan(p: Project, plan: EditingPlan): string | null {
  if (!plan.segments.length) return "plan has no segments";
  for (const [i, s] of plan.segments.entries()) {
    const a = p.assets[s.assetId];
    if (!a) return `segment ${i}: unknown asset ${s.assetId}`;
    if (s.sourceOut <= s.sourceIn) return `segment ${i}: sourceOut <= sourceIn`;
    if (a.durationTicks !== undefined && s.sourceOut > a.durationTicks) {
      return `segment ${i}: sourceOut ${s.sourceOut} beyond asset duration ${a.durationTicks}`;
    }
  }
  if (plan.audio.musicAssetId && !p.assets[plan.audio.musicAssetId]) return "unknown music asset";
  return null;
}
