/**
 * Motion design knowledge base — typed, versioned, searchable.
 * Entries are curated reference material the Director consults when turning
 * a brief into a blueprint: not LLM memory, but stored, retrievable facts.
 */

export type KnowledgeCategory =
  | "animation-principles"
  | "timing-spacing"
  | "easing-curves"
  | "anticipation-followthrough"
  | "overshoot-spring"
  | "kinetic-typography"
  | "composition-hierarchy"
  | "typography-layout"
  | "color-theory"
  | "motion-transitions"
  | "shape-morphing"
  | "particle-systems"
  | "camera-parallax"
  | "rhythm-sync"
  | "storytelling";

export interface KnowledgeParam {
  /** canonical parameter name as it appears in skills/blueprints. */
  name: string;
  /** sensible range or allowed values. */
  range: string;
  /** unit or scale ("ticks", "px", "0..1", "deg"…). */
  unit?: string;
}

export interface KnowledgeEntry {
  id: string;
  category: KnowledgeCategory;
  /** canonical concept name. */
  concept: string;
  definition: string;
  /** why it matters to the viewer / the edit. */
  why: string;
  /** situations where it earns its place. */
  when: string;
  /** situations where it's wrong — restraint is knowledge too. */
  whenNot: string;
  /** how it maps onto AIEdit's actual vocabulary (elements, keys, animators). */
  implementation: string;
  /** explicit retrieval surface — keeps long entries from winning by luck. */
  keywords: string[];
  /** skill ids this knowledge feeds (packages/motion skills registry). */
  relatedSkills: string[];
  /** named reference examples (publicly known works/styles). */
  examples: string[];
  params: KnowledgeParam[];
}
