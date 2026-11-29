import type { TimeTicks } from "@aiedit/core";

/**
 * Motion reference — a piece of existing motion design the system can
 * learn FROM. Not just a file: each reference carries structured design
 * knowledge (style, palette, motion language, timing) plus temporal
 * frame metadata, and its licensing provenance.
 */

export type ReferenceKind =
  | "video"        // a reference video (whole piece)
  | "image"        // a still frame / poster
  | "sequence"     // ordered frame sequence of a motion moment
  | "storyboard"   // board frames + beat notes
  | "breakdown";   // an annotated design teardown

/** One sampled moment of a reference — temporal metadata, not just pixels. */
export interface ReferenceFrame {
  /** position inside the reference's own timeline (0 for stills). */
  at: TimeTicks;
  /** what is happening here: "headline lands", "wipe begins"… */
  note?: string;
  /** measured frame statistics when available. */
  luma?: number;
  dominantColor?: string;
}

/** Structured design knowledge extracted from a reference. */
export interface ReferenceAnalysis {
  /** style vocabulary: "flat", "swiss", "neon", "3d", "editorial"… */
  style: string[];
  /** composition summary, e.g. "centered stack, heavy lower third". */
  composition: string;
  /** typography notes, e.g. "grotesk caps, huge tracking". */
  typography: string;
  /** observed colors as hex. */
  palette: string[];
  /** motion vocabulary: "spring", "wipe", "stagger", "drift", "morph"… */
  motionLanguage: string[];
  timing: {
    /** average shot/scene length when the reference is temporal. */
    avgShotSec?: number;
    pace: "slow" | "medium" | "fast";
  };
  transitions: string[];
  /** effect vocabulary used (must map to engine names when applied). */
  effects: string[];
  /** why the design works — the extractable principle. */
  rationale: string;
}

export interface ReferenceLicense {
  /** e.g. "cc0", "cc-by", "client-provided", "editorial-reference". */
  type: string;
  attribution?: string;
  sourceUrl?: string;
  note?: string;
}

export interface MotionReference {
  id: string;
  title: string;
  kind: ReferenceKind;
  /** where the file lives (asset id, blob url, path) — optional for breakdowns. */
  sourceUrl?: string;
  frames: ReferenceFrame[];
  analysis: ReferenceAnalysis;
  license: ReferenceLicense;
  tags: string[];
  addedAt: number;
}
