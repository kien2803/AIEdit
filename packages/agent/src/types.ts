import type { AssetId, Op, TimeTicks } from "@aiedit/core";

// ---------------------------------------------------------------------------
// Agent run lifecycle
// ---------------------------------------------------------------------------

export type AgentRunStatus =
  | "idle"
  | "analyzing"
  | "planning"
  | "validating_plan"
  | "executing"
  | "reviewing"
  | "revising"
  | "completed"
  | "failed"
  | "cancelled"
  | "needs_user_input"
  | "paused";

export type AgentMode = "assist" | "autopilot";

export interface AgentEvent {
  at: number; // epoch ms
  kind: "status" | "tool" | "plan" | "review" | "ops" | "note" | "error" | "decision";
  /** short human-readable line shown in the workspace feed. */
  message: string;
  data?: unknown;
}

export interface ToolCallRecord {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  resultSummary: string;
  at: number;
  durationMs: number;
}

export interface ReviewIssue {
  kind:
    | "black_frame" | "gap" | "overrun" | "underrun" | "abrupt_cut"
    | "caption_overflow" | "caption_timing" | "audio_gap" | "silence_kept"
    | "no_audio" | "music_missing" | "audio_loud" | "pacing" | "format"
    | "semantic"
    // artistic critic categories (motion runs)
    | "composition" | "hierarchy" | "typography" | "smoothness"
    | "timing" | "easing" | "transition" | "consistency" | "color" | "intent"
    // technical linter (P7)
    | "lint";
  severity: "warn" | "error";
  message: string;
  at?: TimeTicks;
  /** the artistic critic marks issues a deterministic reviser can fix. */
  fixable?: boolean;
}

export interface ReviewResult {
  ok: boolean;
  issues: ReviewIssue[];
  /** what was actually inspected — honesty requirement. */
  inspected: { timeline: boolean; renderedFrames: number; audioEvents: boolean; visionFrames: number; outputAudio: boolean };
}

export interface AgentRun {
  runId: string;
  goal: string;
  /** "edit" = footage pipeline (EditingPlan); "motion" = creative pipeline (MotionDesignBlueprint). */
  kind: "edit" | "motion";
  mode: AgentMode;
  status: AgentRunStatus;
  currentStep: string;
  iterations: number;
  plan?: EditingPlan;
  /** motion runs carry the creative IR instead of an EditingPlan. */
  blueprint?: import("@aiedit/motion").MotionDesignBlueprint;
  history: AgentEvent[];
  toolCalls: ToolCallRecord[];
  review?: ReviewResult;
  startedAt: number;
  finishedAt?: number;
  error?: string;
  /** ops applied by this run (for one-click undo of AI edits). */
  appliedBatches: string[];
}

// ---------------------------------------------------------------------------
// EditingPlan — structured decision list; compiled to Op[] deterministically.
// ---------------------------------------------------------------------------

export interface PlanSegment {
  /** why this segment exists — shown to the user, trains the corpus. */
  purpose: "hook" | "main" | "support" | "b_roll" | "closer";
  assetId: AssetId;
  sourceIn: TimeTicks;
  sourceOut: TimeTicks;
  note?: string;
}

export interface PlanCaption {
  text: string;
  start: TimeTicks;
  end: TimeTicks;
}

export interface PlanAudio {
  /** background music asset, ducked under speech. */
  musicAssetId?: AssetId;
  musicGain?: number; // 0..1
}

export interface EditingPlan {
  goal: string;
  format: { width: number; height: number; durationTicks: TimeTicks };
  style: "dynamic" | "calm" | "documentary";
  segments: PlanSegment[];
  captions: PlanCaption[];
  audio: PlanAudio;
  /** per-segment edge fade durations in ticks (0 = hard cut). */
  transitionTicks: TimeTicks;
  /** planner's reasoning summary — displayed, not private CoT. */
  rationale: string;
}

// ---------------------------------------------------------------------------
// Tool system
// ---------------------------------------------------------------------------

export type ToolPermission = "read" | "analyze" | "edit" | "render";

/** minimal JSON-schema-lite for tool args (no external deps). */
export interface ArgSchema {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  required?: boolean;
  enum?: readonly (string | number)[];
  items?: ArgSchema;
  min?: number;
  max?: number;
  description?: string;
}

export interface ToolResult {
  ok: boolean;
  /** compact summary for the run feed + model context. */
  summary: string;
  data?: unknown;
}

export interface ToolDef {
  name: string;
  description: string;
  permission: ToolPermission;
  args: Record<string, ArgSchema>;
  run(ctx: AgentContext, args: Record<string, unknown>, mode: AgentMode): Promise<ToolResult>;
}

/** Everything a tool may touch — supplied by the host (ui store). */
export interface AgentContext {
  getProject(): import("@aiedit/core").Project;
  getAnalysis(assetId: AssetId): import("@aiedit/media-analysis").AssetAnalysis | null;
  /** run or reuse media analysis. */
  analyze(assetId: AssetId): Promise<import("@aiedit/media-analysis").AssetAnalysis | null>;
  /**
   * The ONLY way ops reach the timeline: validateOps → dispatch (autopilot)
   * or propose (assist). Returns applied count or throws a validation error.
   */
  applyOps(ops: Op[], label: string, mode: AgentMode): { applied: number; proposalId?: string };
  /** render one frame for review — null when headless. */
  renderFrame?(t: TimeTicks): Promise<{ luma: number; dataUrl?: string } | null>;
  /** describe rendered frames via a vision provider — semantic review signal; absent when no provider configured. */
  describeFrames?(frames: { at: TimeTicks; luma: number; dataUrl: string }[], opts?: { prompt?: string }): Promise<{ summary: string; frameDescriptions: string[] }>;
  /** Render the ACTUAL mixed output audio for [start,end) and measure it — not source analysis. Null when unavailable (headless, no decodable media). */
  renderAudio?(start: TimeTicks, end: TimeTicks): Promise<{ peak: number; rms: number } | null>;
  newId(prefix: string): string;
}
