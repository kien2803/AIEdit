import type { SceneId, TimeTicks } from "@aiedit/core";

/**
 * Artistic critic output — structured, temporal, honest about what it
 * inspected. Categories mirror the spec's evaluation surface.
 */
export type ArtCategory =
  | "composition" | "hierarchy" | "typography" | "smoothness"
  | "timing" | "easing" | "transition" | "consistency" | "color" | "intent";

export interface ArtIssue {
  category: ArtCategory;
  severity: "warn" | "error";
  message: string;
  /** timeline position or range where the issue lives. */
  at?: TimeTicks;
  range?: { start: TimeTicks; end: TimeTicks };
  sceneId?: SceneId;
  elementId?: string;
  /** the design principle violated — knowledge-entry id where applicable. */
  principle: string;
  suggestion: string;
  /** can the reviser fix this deterministically? */
  autoFixable: boolean;
}

export interface ArtCritique {
  ok: boolean;
  issues: ArtIssue[];
  /** honesty record — what the critic actually inspected. */
  inspected: {
    scenes: number;
    elements: number;
    /** temporal positions sampled, not single screenshots. */
    sampledTimes: number;
    renderedFrames: number;
  };
}
