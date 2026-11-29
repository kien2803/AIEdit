import type { MotionDesignBlueprint } from "../blueprint/types.js";
import type { ArtIssue } from "../critic/types.js";

/**
 * Evaluation dataset (Phase 8) — briefs paired with their full pipeline
 * artifacts so design quality can be measured, compared and replayed.
 * Train and eval splits stay separate: tuning on eval data would lie.
 */

export interface EvalExample {
  id: string;
  split: "train" | "eval";
  /** the original creative brief, verbatim. */
  brief: string;
  /** references the brief is grounded on. */
  referenceIds: string[];
  /** gold expectations when known (not required — open-ended briefs too). */
  expected?: {
    mood?: string[];
    minScenes?: number;
    mustContainSkill?: string[];
  };
  /** filled by the harness after a run. */
  blueprint?: MotionDesignBlueprint;
  /** what the critic found on the generated composition. */
  critique?: ArtIssue[];
  /** human verdict, once reviewed. */
  humanPreference?: "accepted" | "rejected" | "needs-revision";
  /** revisions that were applied and kept. */
  acceptedRevisions?: string[];
}

export interface RunScores {
  /** blueprint passed validation + compiled cleanly. */
  technicalValidity: number;
  /** expected mood/structure coverage, 0..1. */
  briefAlignment: number;
  /** 1 - errorIssues - 0.25*warnIssues, floored at 0. */
  motionQuality: number;
  /** auto-fixed issues / fixable issues (1 when nothing was fixable). */
  revisionSuccess: number;
}

export interface RunResult {
  exampleId: string;
  ok: boolean;
  error?: string;
  blueprint?: MotionDesignBlueprint;
  sceneCount: number;
  issues: ArtIssue[];
  fixed: number;
  scores: RunScores;
}

export interface BenchmarkReport {
  runs: RunResult[];
  aggregate: {
    count: number;
    technicalValidity: number;
    briefAlignment: number;
    motionQuality: number;
    revisionSuccess: number;
  };
}

export interface PairwiseVerdict {
  winnerId: string;
  loserId: string;
  margin: number;
  /** per-dimension comparison for explainability. */
  dimensions: Record<keyof RunScores, 1 | 0 | -1>;
}
