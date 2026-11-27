import { ticks, type Project, type TimeTicks } from "@aiedit/core";
import type { AgentContext, EditingPlan, ToolResult } from "./types.js";
import type { EditPlanner, ModelClient, ToolCallFn } from "./planner.js";
import { parseGoal, validatePlan, coercePlan, PLAN_SCHEMA } from "./planner.js";

/**
 * M5 — specialized agent roles inside ONE orchestrator.
 *
 * Not independent agents mutating the timeline — they are sequential reasoning
 * phases the orchestrator delegates to, each with a narrow job and its own
 * bounded turn loop. Only the orchestrator ever calls applyOps.
 *
 *   MEDIA ANALYST  — studies footage (may call read tools) → footage brief
 *   STORY EDITOR   — turns the brief + goal into an EditingPlan
 *   TIMELINE EDITOR— planToOps (deterministic, in compile.ts)
 *   QUALITY REVIEWER— reviewEdit + planRevision (deterministic, in review.ts)
 */

/** What the analyst phase emits — compact, JSON-only, feeds the editor. */
export interface FootageBrief {
  /** per-asset: the moments worth using, with source times + why. */
  highlights: { assetId: string; sourceIn: TimeTicks; sourceOut: TimeTicks; note: string }[];
  /** one-line story observations (hook candidates, pacing notes). */
  notes: string[];
}

const ANALYST_SCHEMA = `Reply with JSON only:
{"highlights":[{"assetId":"<id>","sourceIn":<int ticks>,"sourceOut":<int ticks>,"note":"<why this moment, ≤80 chars>"}],"notes":["<story/pacing observation, ≤100 chars>"]}
Rules: 90000 ticks = 1s. sourceIn/sourceOut are SOURCE positions (0 ≤ in < out ≤ asset duration). Only use assetIds provided.`;

export class MultiRolePlanner implements EditPlanner {
  id = "multi-role";
  constructor(
    private model: ModelClient,
    /** bounded turns per phase — analyst tool calls + editor repairs. */
    private maxAnalystTurns = 5,
    private maxEditorTurns = 3,
  ) {}

  async plan(ctx: AgentContext, goal: string, callTool?: ToolCallFn): Promise<EditingPlan> {
    const p = ctx.getProject();
    const g = parseGoal(goal, p);
    const brief = await this.analystPhase(ctx, p, goal, callTool);
    return this.editorPhase(ctx, p, goal, g, brief, callTool);
  }

  /** MEDIA ANALYST — inspect footage via tools, emit a FootageBrief. */
  private async analystPhase(
    ctx: AgentContext, p: Project, goal: string, callTool?: ToolCallFn,
  ): Promise<FootageBrief | null> {
    const assetLines = Object.values(p.assets)
      .filter((a) => a.kind === "video" || a.kind === "audio")
      .map((a) => {
        const an = ctx.getAnalysis(a.id);
        const scenes = an?.scenes.length ? `${an.scenes.length} scenes` : "no scene data";
        const transcript = an?.transcript.length
          ? `transcript: ${an.transcript.slice(0, 3).map((t) => t.text).join(" / ").slice(0, 140)}`
          : "no transcript";
        return `- ${a.id} "${a.name}" ${a.kind} ${ticks.toSeconds(a.durationTicks ?? 0).toFixed(1)}s | ${scenes} | ${transcript}${an?.visualSummary ? ` | ${an.visualSummary.slice(0, 100)}` : ""}`;
      })
      .join("\n");
    if (!assetLines) return null;

    const toolNote = callTool
      ? `You may call tools by replying {"tool_call":{"name":"<tool>","args":{...}}} — result is fed back, then continue. Available: get_transcript, get_scene_segments, get_keyframes, search_media_moments, get_asset_metadata.`
      : "";
    const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
      { role: "system", content: "You are a MEDIA ANALYST for a video editing agent. Study the footage, find the most usable moments, ignore silence/black/dead air. Output JSON only (or a tool_call when allowed)." },
      { role: "user", content: `Footage:\n${assetLines}\n\nGoal: ${goal}\n${toolNote}\n${ANALYST_SCHEMA}` },
    ];

    for (let turn = 0; turn < this.maxAnalystTurns; turn++) {
      const raw = await this.model.chat(messages);
      const jsonText = raw.match(/\{[\s\S]*\}/)?.[0] ?? raw;
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(jsonText); } catch { messages.push({ role: "user", content: "Not valid JSON — output the schema only." }); continue; }

      const tc = parsed["tool_call"] as { name?: string; args?: Record<string, unknown> } | undefined;
      if (tc?.name && callTool) {
        const r: ToolResult = await callTool(tc.name, tc.args ?? {});
        messages.push(
          { role: "assistant", content: jsonText },
          { role: "user", content: `tool ${tc.name} result: ${r.summary}${r.data ? " " + JSON.stringify(r.data).slice(0, 3000) : ""}` },
        );
        continue;
      }

      const brief = coerceBrief(parsed, p);
      if (brief) return brief;
      messages.push({ role: "user", content: "Invalid brief — follow the schema exactly." });
    }
    return null; // analyst failed → editor proceeds with raw asset data
  }

  /** STORY EDITOR — brief + goal → validated EditingPlan. */
  private async editorPhase(
    ctx: AgentContext, p: Project, goal: string,
    g: ReturnType<typeof parseGoal>,
    brief: FootageBrief | null, callTool?: ToolCallFn,
  ): Promise<EditingPlan> {
    const briefText = brief
      ? `Media analyst brief (trusted, verified against assets):\n${JSON.stringify(brief)}\n\n`
      : "";
    const assets = Object.values(p.assets).map((a) => ({
      id: a.id, name: a.name, kind: a.kind, durationTicks: a.durationTicks,
      visualSummary: ctx.getAnalysis(a.id)?.visualSummary ?? null,
    }));
    const toolNote = callTool
      ? `You may call tools: {"tool_call":{"name":"<tool>","args":{...}}} — result fed back. Available: search_media_moments, get_scene_segments, get_transcript.`
      : "";
    const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
      { role: "system", content: "You are a STORY EDITOR for a video editing agent. Build a narrative: hook first, tight pacing, coherent order. Output only the EditingPlan JSON (or a tool_call when allowed)." },
      { role: "user", content: `${briefText}Assets: ${JSON.stringify(assets)}\nTarget: ${JSON.stringify({ durationTicks: g.durationTicks, width: g.width, height: g.height })}\nGoal: ${goal}\n${toolNote}\n${PLAN_SCHEMA}` },
    ];

    let lastErr = "no plan produced";
    for (let turn = 0; turn < this.maxEditorTurns; turn++) {
      const raw = await this.model.chat(messages);
      const jsonText = raw.match(/\{[\s\S]*\}/)?.[0] ?? raw;
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(jsonText); } catch { lastErr = "not JSON"; messages.push({ role: "user", content: "Not valid JSON — output the schema only." }); continue; }

      const tc = parsed["tool_call"] as { name?: string; args?: Record<string, unknown> } | undefined;
      if (tc?.name && callTool) {
        const r: ToolResult = await callTool(tc.name, tc.args ?? {});
        messages.push(
          { role: "assistant", content: jsonText },
          { role: "user", content: `tool ${tc.name} result: ${r.summary}${r.data ? " " + JSON.stringify(r.data).slice(0, 3000) : ""}` },
        );
        continue;
      }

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
    throw new Error(`story editor exhausted ${this.maxEditorTurns} turns: ${lastErr}`);
  }
}

function coerceBrief(raw: Record<string, unknown>, p: Project): FootageBrief | null {
  const hl = raw["highlights"];
  if (!Array.isArray(hl)) return null;
  const highlights: FootageBrief["highlights"] = [];
  for (const h of hl as Record<string, unknown>[]) {
    const assetId = String(h["assetId"] ?? "");
    const a = p.assets[assetId];
    const si = Math.round(Number(h["sourceIn"]));
    const so = Math.round(Number(h["sourceOut"]));
    if (!a || !a.durationTicks || !(si >= 0 && so > si && so <= a.durationTicks)) continue;
    highlights.push({ assetId, sourceIn: si as TimeTicks, sourceOut: so as TimeTicks, note: String(h["note"] ?? "").slice(0, 80) });
  }
  const notes = Array.isArray(raw["notes"]) ? (raw["notes"] as unknown[]).map(String).slice(0, 6) : [];
  return highlights.length || notes.length ? { highlights, notes } : null;
}
