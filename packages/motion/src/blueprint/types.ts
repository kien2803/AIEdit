import type { TimeTicks } from "@aiedit/core";

/**
 * MotionDesignBlueprint — the creative intermediate representation.
 * A Director produces this from a brief; the compiler turns it into ops
 * deterministically. Nothing reaches the timeline except through this IR —
 * no freeform ops from unstructured text.
 */

export type SceneRole = "hook" | "body" | "cta";

export interface BlueprintPalette {
  base: string;   // canvas wash
  accent: string; // one signal color
  muted: string;  // secondary text
}

export interface BlueprintScene {
  role: SceneRole;
  /** motion skill id from the registry. */
  skillId: string;
  params: Record<string, unknown>;
  /** requested scene length; the skill's own timing constraints clamp it. */
  durationTicks: TimeTicks;
}

export interface MotionDesignBlueprint {
  brief: string;
  /** one-sentence creative concept. */
  concept: string;
  /** style language, e.g. "premium kinetic type on dark". */
  style: string;
  mood: string[];
  palette: BlueprintPalette;
  typography: {
    /** css family — kept generic until the engine supports custom faces. */
    face: string;
    /** headline size as fraction of canvas height (e.g. 0.12). */
    headlineScale: number;
  };
  scenes: BlueprintScene[];
  transitions: { type: "fade" | "dip-black"; durationTicks: TimeTicks };
  /** direction for sound design — descriptive, not audio ops (yet). */
  sound: { notes: string };
  /** design rationale — why these choices serve the brief. */
  rationale: string;
}
