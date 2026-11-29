import type { MotionDesignBlueprint } from "../blueprint/types.js";

/**
 * Creative memory (Phase 7) — the user's taste, learned ONLY from recorded
 * events. Stored separately from global design knowledge; every entry is
 * a real observed signal, never an inferred claim.
 */

export type PreferenceEvent =
  | {
      /** a generated blueprint the user kept (run completed, ops applied). */
      type: "accept";
      at: number;
      brief: string;
      blueprint: MotionDesignBlueprint;
    }
  | {
      /** a design direction the user rejected or rolled back. */
      type: "reject";
      at: number;
      brief: string;
      reason?: string;
      blueprint?: MotionDesignBlueprint;
    }
  | {
      /** the user hand-edited an element the pipeline generated. */
      type: "param-override";
      at: number;
      sceneId: string;
      elementId: string;
      patch: Record<string, unknown>;
    }
  | {
      /** the user pinned a reference for a run. */
      type: "reference-pin";
      at: number;
      referenceId: string;
    }
  | {
      /** freeform feedback text. */
      type: "feedback";
      at: number;
      text: string;
      sentiment?: "like" | "dislike";
    };

/** Derived taste profile — recomputed from events, never hand-written. */
export interface PreferenceProfile {
  /** accent hexes the user keeps, most frequent first. */
  accentBias: string[];
  /** mood words across accepted blueprints. */
  moodBias: Record<string, number>;
  /** accepted scenes favor springs (>50%) → true, beziers → false, no signal → null. */
  prefersSprings: boolean | null;
  /** mean accepted scene duration (s), null with no accepts. */
  avgSceneSec: number | null;
  /** references the user pins, most recent last. */
  pinnedReferenceIds: string[];
  /** fonts/colors the user keeps overriding toward. */
  fontSizeBias: number | null;
  textColorBias: string | null;
  /** total recorded events — provenance for "did we actually learn this". */
  eventCount: number;
}
