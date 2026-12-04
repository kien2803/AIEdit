import { clipEnd, lintProject, newId, ticks, validateOps, type Op, type TimeTicks } from "@aiedit/core";
import { blueprintToOps, critiqueMotion, planMotionRevision, resolveSkills, validateBlueprint, ENGINE_CAPABILITIES } from "@aiedit/motion";
import type { DirectorDeps, MotionDirector } from "./director.js";
import { planToOps } from "./compile.js";
import type { EditPlanner } from "./planner.js";
import { validatePlan } from "./planner.js";
import { reviewEdit } from "./review.js";
import { buildToolRegistry, validateArgs } from "./tools.js";
import type {
  AgentContext, AgentEvent, AgentMode, AgentRun, AgentRunStatus,
  ReviewIssue, ToolCallRecord, ToolDef,
} from "./types.js";

/**
 * Orchestrator — the AI Director. Drives one bounded state machine:
 *   analyzing → planning → validating_plan → executing → reviewing
 *   → revising (≤ maxRevisions) → completed | failed | cancelled | paused
 *
 * Only the orchestrator authorizes ops; every op batch goes through
 * ctx.applyOps (validateOps → dispatcher/proposal). In assist mode the
 * execution step produces proposals instead of mutating the timeline.
 */

export interface OrchestratorLimits {
  maxRevisions: number;      // revise cycles. default 2
  maxAnalyzeAssets: number;  // assets to analyze per run. default 8
  toolTimeoutMs: number;     // per-tool cap. default 30_000
  maxToolCalls: number;      // per run. default 64
}

const DEF_LIMITS: OrchestratorLimits = { maxRevisions: 2, maxAnalyzeAssets: 8, toolTimeoutMs: 30_000, maxToolCalls: 64 };

export interface OrchestratorDeps {
  ctx: AgentContext;
  planner: EditPlanner;
  /** required for `startMotion` — turns a brief into a MotionDesignBlueprint. */
  director?: MotionDirector;
  tools?: Map<string, ToolDef>;
  limits?: Partial<OrchestratorLimits>;
  onEvent?: (run: AgentRun) => void;
}

export class Orchestrator {
  readonly tools: Map<string, ToolDef>;
  private limits: OrchestratorLimits;
  private paused = false;
  private cancelled = false;
  private pauseWaiters: (() => void)[] = [];

  constructor(private deps: OrchestratorDeps) {
    this.tools = deps.tools ?? buildToolRegistry();
    this.limits = { ...DEF_LIMITS, ...deps.limits };
  }

  pause(): void { this.paused = true; }
  resume(): void {
    this.paused = false;
    for (const w of this.pauseWaiters.splice(0)) w();
  }
  cancel(): void {
    this.cancelled = true;
    this.resume();
  }

  private async gate(run: AgentRun): Promise<void> {
    if (this.cancelled) throw new Error("cancelled");
    if (this.paused) {
      this.setStatus(run, "paused");
      await new Promise<void>((res) => this.pauseWaiters.push(res));
      if (this.cancelled) throw new Error("cancelled");
    }
  }

  private emit(run: AgentRun, kind: AgentEvent["kind"], message: string, data?: unknown): void {
    run.history.push({ at: Date.now(), kind, message, ...(data !== undefined ? { data } : {}) });
    this.deps.onEvent?.(run);
  }

  private setStatus(run: AgentRun, status: AgentRunStatus): void {
    run.status = status;
    this.emit(run, "status", status);
  }

  /** Execute a registered tool with timeout + recording. `planning` phase blocks edit tools. */
  async callTool(
    run: AgentRun, name: string, args: Record<string, unknown>,
    opts: { planning?: boolean } = {},
  ): Promise<{ ok: boolean; summary: string; data?: unknown }> {
    const tool = this.tools.get(name);
    const at = Date.now();
    const rec = (ok_: boolean, summary: string): void => {
      run.toolCalls.push({ tool: name, args, ok: ok_, resultSummary: summary.slice(0, 200), at, durationMs: Date.now() - at });
      this.emit(run, "tool", `${name}: ${summary.slice(0, 120)}`);
    };
    if (!tool) { rec(false, `unknown tool ${name}`); return { ok: false, summary: `unknown tool ${name}` }; }
    if (opts.planning && tool.permission !== "read" && tool.permission !== "analyze") {
      rec(false, `tool ${name} (${tool.permission}) not allowed while planning`);
      return { ok: false, summary: `tool ${name} requires ${tool.permission} permission — not allowed while planning` };
    }
    if (run.toolCalls.length >= this.limits.maxToolCalls) { rec(false, "tool-call budget exhausted"); return { ok: false, summary: "budget exhausted" }; }
    const argErr = validateArgs(tool.args, args);
    if (argErr) { rec(false, argErr); return { ok: false, summary: `bad args: ${argErr}` }; }
    try {
      const r = await Promise.race([
        tool.run(this.deps.ctx, args, run.mode),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("tool timeout")), this.limits.toolTimeoutMs)),
      ]);
      rec(r.ok, r.summary);
      return r;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      rec(false, msg);
      return { ok: false, summary: msg };
    }
  }

  async start(goal: string, mode: AgentMode): Promise<AgentRun> {
    const { ctx } = this.deps;
    const run: AgentRun = {
      runId: newId("run"), goal, kind: "edit", mode, status: "idle", currentStep: "init",
      iterations: 0, history: [], toolCalls: [], startedAt: Date.now(), appliedBatches: [],
    };
    this.paused = false;
    this.cancelled = false;
    const finish = (status: AgentRunStatus, err?: string) => {
      this.setStatus(run, status);
      run.finishedAt = Date.now();
      if (err) run.error = err;
      this.deps.onEvent?.(run);
      return run;
    };

    try {
      await this.gate(run);

      // ---------- ANALYZING ----------
      this.setStatus(run, "analyzing");
      const assets = Object.values(ctx.getProject().assets)
        .filter((a) => a.kind === "video" || a.kind === "audio")
        .slice(0, this.limits.maxAnalyzeAssets);
      for (const a of assets) {
        await this.gate(run);
        const existing = ctx.getAnalysis(a.id);
        if (existing && existing.status !== "failed") continue;
        const r = await this.callTool(run, "analyze_media", { assetId: a.id });
        if (!r.ok) this.emit(run, "note", `analysis failed for ${a.name}: ${r.summary}`);
      }

      // ---------- PLANNING ----------
      await this.gate(run);
      this.setStatus(run, "planning");
      // planner may call read/analyze tools mid-loop — recorded in run.toolCalls
      const plan = await this.deps.planner.plan(
        ctx, goal,
        (n, a) => this.callTool(run, n, a, { planning: true }),
      );
      run.plan = plan;
      this.emit(run, "plan", plan.rationale, plan);

      // ---------- VALIDATING ----------
      this.setStatus(run, "validating_plan");
      const planErr = validatePlan(ctx.getProject(), plan);
      if (planErr) return finish("failed", `invalid plan: ${planErr}`);

      // ---------- EXECUTING (once — revisions fix in place, never recompile
      // or re-apply the program; re-running planToOps would mint new tracks +
      // duplicate every clip) ----------
      await this.gate(run);
      this.setStatus(run, "executing");
      const compiled = planToOps(ctx.getProject(), plan);
      const aiTrackIds = compiled.trackIds;
      for (const w of compiled.warnings) this.emit(run, "note", w);
      const check = validateOps(ctx.getProject(), compiled.ops);
      if (!check.ok) {
        return finish("failed", `compiled ops invalid: ${check.issues[0]?.message}`);
      }
      const applied = ctx.applyOps(compiled.ops, `agent:${goal.slice(0, 40)}`, mode);
      run.appliedBatches.push(`batch:${run.iterations}:${applied.applied}`);
      this.emit(run, "ops", mode === "assist"
        ? `proposed ${applied.applied} ops for review`
        : `applied ${applied.applied} ops (${plan.segments.length} segments, ${plan.captions.length} captions)`);
      if (mode === "assist") {
        this.emit(run, "decision", "Assist mode — ops are proposals; approve them in the Proposals bar.");
        return finish("needs_user_input");
      }

      // ---------- REVIEW → REVISE loop ----------
      for (;;) {
        // ---------- REVIEWING ----------
        await this.gate(run);
        this.setStatus(run, "reviewing");
        const review = await reviewEdit(ctx, plan, aiTrackIds);
        run.review = review;
        this.emit(run, "review", review.ok
          ? `review clean (${review.inspected.renderedFrames} frames inspected)`
          : `${review.issues.filter((i) => i.severity === "error").length} errors, ${review.issues.filter((i) => i.severity === "warn").length} warnings`,
          review.issues);

        // revision is driven by FIXABLE issues, not just errors — warnings
        // (silence_kept, caption_overflow, underrun…) deserve auto-fixes too
        const hasBudget = run.iterations < this.limits.maxRevisions;
        const fix = review.issues.length && hasBudget
          ? planRevision(plan, review.issues, ctx, aiTrackIds)
          : [];

        if (!fix.length) {
          if (!review.ok) this.emit(run, "note", hasBudget
            ? `no automatic revision for ${review.issues.length} issue(s) — finishing for manual polish`
            : `revision budget used — ${review.issues.length} issue(s) left for the user`);
          return finish("completed");
        }

        // ---------- REVISING ----------
        this.setStatus(run, "revising");
        run.iterations++;
        const rc = validateOps(ctx.getProject(), fix);
        if (!rc.ok) {
          this.emit(run, "note", `revision ops invalid (${rc.issues[0]?.message}) — finishing`);
          return finish("completed");
        }
        const r = ctx.applyOps(fix, `agent:revise ${run.iterations}`, mode);
        this.emit(run, "ops", `revision ${run.iterations}: ${r.applied} ops applied`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return finish(msg === "cancelled" ? "cancelled" : "failed", msg === "cancelled" ? undefined : msg);
    }
  }

  /**
   * Motion-pipeline run — the creative sibling of `start`:
   *   brief → director (MotionDesignBlueprint) → validate → compile → apply
   *   → artistic critique → auto-revise loop.
   * No footage analysis: motion scenes are generated, not assembled.
   */
  async startMotion(brief: string, mode: AgentMode, deps: DirectorDeps = {}): Promise<AgentRun> {
    const { ctx, director } = this.deps;
    const run: AgentRun = {
      runId: newId("run"), goal: brief, kind: "motion", mode, status: "idle",
      currentStep: "init", iterations: 0, history: [], toolCalls: [],
      startedAt: Date.now(), appliedBatches: [],
    };
    this.paused = false;
    this.cancelled = false;
    const finish = (status: AgentRunStatus, err?: string) => {
      this.setStatus(run, status);
      run.finishedAt = Date.now();
      if (err) run.error = err;
      this.deps.onEvent?.(run);
      return run;
    };
    if (!director) return finish("failed", "no motion director configured");

    try {
      await this.gate(run);

      // ---------- DIRECTING (creative planning) ----------
      this.setStatus(run, "planning");
      const blueprint = await director.direct(ctx, brief, deps);
      run.blueprint = blueprint;
      this.emit(run, "plan", blueprint.rationale || blueprint.concept, blueprint);

      // ---------- VALIDATING ----------
      this.setStatus(run, "validating_plan");
      const bpErr = validateBlueprint(blueprint);
      if (bpErr) return finish("failed", `invalid blueprint: ${bpErr}`);

      const compiled = blueprintToOps(ctx.getProject(), blueprint, ctx.newId);
      const check = validateOps(ctx.getProject(), compiled.ops);
      if (!check.ok) return finish("failed", `compiled ops invalid: ${check.issues[0]?.message}`);
      for (const w of compiled.warnings) this.emit(run, "note", w);

      // ---------- EXECUTING (once — see note in start()) ----------
      await this.gate(run);
      this.setStatus(run, "executing");
      const applied = ctx.applyOps(compiled.ops, `motion:${brief.slice(0, 40)}`, mode);
      run.appliedBatches.push(`batch:${run.iterations}:${applied.applied}`);
      this.emit(run, "ops", mode === "assist"
        ? `proposed ${applied.applied} ops for review`
        : `applied ${applied.applied} ops (${compiled.sceneIds.length} scenes)`);
      if (mode === "assist") {
        this.emit(run, "decision", "Assist mode — ops are proposals; approve them in the Proposals bar.");
        return finish("needs_user_input");
      }

      // ---------- CRITIQUE → REVISE loop ----------
      for (;;) {

        // ---------- ARTISTIC CRITIQUE ----------
        await this.gate(run);
        this.setStatus(run, "reviewing");
        const allScenes = ctx.getProject().scenes ?? {};
        const pairs = compiled.sceneIds
          .map((id) => ({ sceneId: id, scene: allScenes[id] }))
          .filter((p): p is { sceneId: string; scene: NonNullable<typeof p.scene> } => Boolean(p.scene));
        const proj = ctx.getProject();
        const critiqueDocs = resolveSkills({ text: brief, stage: "critique" });
        const critique = critiqueMotion(pairs, {
          width: proj.settings.width, height: proj.settings.height,
          palette: blueprint.palette,
        });
        const issues = critique.issues;

        // ---------- TECHNICAL LINT (P7) ----------
        const lintIssues = lintProject(ctx.getProject(), { knownEffects: ENGINE_CAPABILITIES.effectTypes })
          .filter((i) => !i.clipId || sceneClipIds(ctx.getProject(), compiled.sceneIds).has(i.clipId));

        // ---------- FRAME EVIDENCE (P7 critic) ----------
        // Boundary + transition-window pixels — the critic's temporal evidence.
        let renderedFrames = critique.inspected.renderedFrames;
        const frameIssues: { kind: "black_frame" | "abrupt_cut" | "transition"; severity: "warn" | "error"; message: string; at: TimeTicks }[] = [];
        if (ctx.renderFrame) {
          const ids = sceneClipIds(ctx.getProject(), compiled.sceneIds);
          for (const track of ctx.getProject().tracks) {
            for (const c of track.clips) {
              if (!ids.has(c.id)) continue;
              for (const at of [c.start, clipEnd(c)]) {
                if (at <= 2) continue;
                const before = await ctx.renderFrame((at - 2) as TimeTicks).catch(() => null);
                const after = await ctx.renderFrame((at + 2) as TimeTicks).catch(() => null);
                if (!before || !after) continue;
                renderedFrames += 2;
                if (Math.abs(after.luma - before.luma) > 0.45) {
                  frameIssues.push({ kind: "abrupt_cut", severity: "warn", at, message: `hard visual jump at ${ticks.toSeconds(at).toFixed(2)}s (luma ${before.luma.toFixed(2)}→${after.luma.toFixed(2)})` });
                }
                if (after.luma < 0.015 && before.luma > 0.05) {
                  frameIssues.push({ kind: "black_frame", severity: "warn", at, message: `drops to black at ${ticks.toSeconds(at).toFixed(2)}s` });
                }
              }
            }
            for (const tr of track.transitions ?? []) {
              const b = track.clips.find((c) => c.id === tr.bId);
              if (!b || !ids.has(b.id)) continue;
              const mid = (b.start + Math.round(tr.duration / 2)) as TimeTicks;
              const f = await ctx.renderFrame(mid).catch(() => null);
              if (!f) continue;
              renderedFrames++;
              // dip-black intentionally passes through black — don't flag it
              if (f.luma < 0.015 && tr.presentation !== "dip-black") {
                frameIssues.push({ kind: "transition", severity: "warn", at: mid, message: `${tr.presentation} transition renders near-black at midpoint ${ticks.toSeconds(mid).toFixed(2)}s` });
              }
            }
          }
        }

        const reviewIssues = [
          ...issues.map((i) => ({
            kind: i.category, severity: i.severity, message: i.message,
            ...(i.at !== undefined ? { at: i.at } : {}),
            fixable: i.autoFixable,
          })),
          ...lintIssues.map((i) => ({
            kind: "lint" as const, severity: i.severity, message: `[${i.category}] ${i.message}`,
            ...(i.at !== undefined ? { at: i.at } : {}),
          })),
          ...frameIssues.map((i) => ({ ...i, fixable: false })),
        ];
        run.review = {
          ok: critique.ok && !lintIssues.some((i) => i.severity === "error") && !frameIssues.some((i) => i.severity === "error"),
          issues: reviewIssues,
          inspected: {
            timeline: true, renderedFrames,
            audioEvents: false, visionFrames: 0, outputAudio: false,
          },
        };
        this.emit(run, "review", issues.length
          ? `${issues.length} artistic issue(s): ${issues.slice(0, 2).map((i) => i.category).join(", ")}`
          : "critique clean", { issues, doctrine: critiqueDocs.map((d) => d.id) });

        const fixable = issues.filter((i) => i.autoFixable);
        const hasBudget = run.iterations < this.limits.maxRevisions;
        const revision = fixable.length && hasBudget
          ? planMotionRevision(ctx.getProject(), fixable)
          : { ops: [], skipped: [] as string[] };
        for (const s of revision.skipped.slice(0, 3)) this.emit(run, "note", `no auto-fix: ${s}`);
        const fix = revision.ops;
        if (!fix.length) {
          if (issues.length) this.emit(run, "note", hasBudget
            ? `${issues.length} issue(s) need manual polish (no auto-fix)`
            : `revision budget used — ${issues.length} issue(s) left`);
          return finish("completed");
        }

        // ---------- REVISING ----------
        this.setStatus(run, "revising");
        run.iterations++;
        const rc = validateOps(ctx.getProject(), fix);
        if (!rc.ok) {
          this.emit(run, "note", `revision ops invalid (${rc.issues[0]?.message}) — finishing`);
          return finish("completed");
        }
        const r = ctx.applyOps(fix, `motion:revise ${run.iterations}`, mode);
        this.emit(run, "ops", `revision ${run.iterations}: ${r.applied} ops applied`);
        return finish("completed");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return finish(msg === "cancelled" ? "cancelled" : "failed", msg === "cancelled" ? undefined : msg);
    }
  }
}

/** Clip ids of the scene clips this motion run placed on the timeline. */
function sceneClipIds(p: import("@aiedit/core").Project, sceneIds: string[]): Set<string> {
  const want = new Set(sceneIds);
  const out = new Set<string>();
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (c.kind === "scene" && want.has(c.sceneId)) out.add(c.id);
    }
  }
  return out;
}

/**
 * Map review issues → corrective ops (deterministic, conservative):
 * overrun → trim last clip's tail; gap → shift the next clip closed;
 * silence_kept → excise the silent range mid-clip via split+trim+move
 * (split at silence start, trim the right piece's in-edge past the
 * silence, move it back to close the gap).
 */
export function planRevision(
  plan: { format: { durationTicks: TimeTicks } },
  issues: ReviewIssue[],
  ctx: AgentContext,
  aiTrackIds: string[],
): Op[] {
  const p = ctx.getProject();
  const ops: Op[] = [];
  const clips = p.tracks
    .filter((t) => aiTrackIds.includes(t.id) && t.kind === "video")
    .flatMap((t) => t.clips)
    .sort((a, b) => a.start - b.start);
  if (!clips.length) return ops;

  for (const issue of issues) {
    const fixable = new Set(["gap", "overrun", "silence_kept", "caption_overflow"]);
    if (!fixable.has(issue.kind)) continue;
    if (issue.severity !== "error" && !["overrun", "silence_kept", "caption_overflow"].includes(issue.kind)) continue;
    if (issue.kind === "gap" && issue.at !== undefined) {
      const next = clips.find((c) => c.start > (issue.at ?? 0));
      if (next) ops.push({ type: "clip.move", clipId: next.id, start: issue.at });
    } else if (issue.kind === "overrun") {
      const last = clips[clips.length - 1];
      if (last) {
        const over = last.start + last.duration - plan.format.durationTicks;
        ops.push({ type: "clip.trim", clipId: last.id, edge: "out", delta: -over });
      }
    } else if (issue.kind === "caption_overflow" && issue.at !== undefined) {
      // overlapping captions: push the later one to the previous caption's end
      const tTrack = p.tracks.find((t) => aiTrackIds.includes(t.id) && t.kind === "text");
      if (tTrack) {
        const caps = [...tTrack.clips].sort((a, b) => a.start - b.start);
        const idx = caps.findIndex((c) => c.start === issue.at);
        if (idx > 0) {
          const prevEnd = caps[idx - 1]!.start + caps[idx - 1]!.duration;
          if (caps[idx]!.start < prevEnd) {
            ops.push({ type: "clip.move", clipId: caps[idx]!.id, start: prevEnd });
          }
        }
      }
    } else if (issue.kind === "silence_kept" && issue.at !== undefined) {
      const clip = clips.find((c) => c.start === issue.at);
      if (clip?.kind === "video") {
        const an = ctx.getAnalysis(clip.assetId);
        const s = an?.audioEvents.find((e) => e.kind === "silence" && e.start >= clip.sourceIn && e.end <= clip.sourceOut && e.end - e.start > 90_000);
        if (s && Math.abs(clip.speed) === 1) {
          const silStartTl = clip.start + (s.start - clip.sourceIn); // silence start on timeline
          const silLen = s.end - s.start;
          const rightId = ctx.newId("clip");
          ops.push(
            { type: "clip.split", clipId: clip.id, at: silStartTl, newClipId: rightId },
            { type: "clip.trim", clipId: rightId, edge: "in", delta: silLen },
            { type: "clip.move", clipId: rightId, start: silStartTl },
          );
          // ripple-close on AI tracks: shift everything after the cut left
          for (const t of p.tracks) {
            if (!aiTrackIds.includes(t.id)) continue;
            for (const other of t.clips) {
              if (other.id !== clip.id && other.start >= silStartTl + silLen) {
                ops.push({ type: "clip.move", clipId: other.id, start: other.start - silLen });
              }
            }
          }
        }
      }
    }
  }
  return ops;
}
