/**
 * Capability/property schema — the single source of truth for what is
 * editable, on which target, with what constraints.
 *
 * Consumers (do NOT redefine property metadata elsewhere):
 *   ui      — Inspector controls derive label/min/max/step/unit from here.
 *   core    — validatePropValue() is the value validator for property ops.
 *   agent   — tool schemas and get_capabilities are built from this table.
 *   motion  — blueprint validation and skill params resolve against it.
 *   engine  — EFFECT_REGISTRY param names/defaults are synced via tests.
 *
 * Add a property here; never fork a parallel schema for one consumer.
 */

import { BLEND_MODES, TRANSITION_PRESENTATIONS, TRANSITION_TIMINGS } from "./model.js";

export type PropType =
  | "number"
  | "integer"
  | "boolean"
  | "string"
  | "enum"
  | "color"
  | "ticks"
  | "object";

/** Named extra validation rules, kept serializable for tool schemas. */
export type PropRule = "positive" | "nonNegative" | "nonEmpty" | "unitInterval";

export interface PropSpec {
  id: string;
  type: PropType;
  label: string;
  default: unknown;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  /** Allowed values for type "enum". */
  options?: readonly (string | number)[];
  /** Whether this property accepts keyframe tracks. */
  keyframable: boolean;
  /** Whether keyframe easing applies (keyframable numeric-ish values). */
  easable?: boolean;
  /** Extra named rules applied by validatePropValue. */
  rules?: readonly PropRule[];
  /** Renderer support flags — the honesty layer. */
  preview: boolean;
  export: boolean;
  perf?: "low" | "medium" | "high";
  description?: string;
}

export type PropTargetId = string;

const P = (p: Omit<PropSpec, "preview" | "export"> & Partial<Pick<PropSpec, "preview" | "export">>): PropSpec =>
  ({ preview: true, export: true, ...p });

export const PROP_TARGETS: Record<PropTargetId, PropSpec[]> = {
  /* Keyframable transform — shared by clips and scene elements. */
  transform: [
    P({ id: "x", type: "number", label: "X", default: 0, step: 1, unit: "px", keyframable: true, easable: true, perf: "low" }),
    P({ id: "y", type: "number", label: "Y", default: 0, step: 1, unit: "px", keyframable: true, easable: true, perf: "low" }),
    P({ id: "scaleX", type: "number", label: "Scale X", default: 1, min: 0.001, step: 0.01, keyframable: true, easable: true, rules: ["positive"], perf: "low" }),
    P({ id: "scaleY", type: "number", label: "Scale Y", default: 1, min: 0.001, step: 0.01, keyframable: true, easable: true, rules: ["positive"], perf: "low" }),
    P({ id: "rotation", type: "number", label: "Rotation", default: 0, step: 0.01, unit: "rad", keyframable: true, easable: true, perf: "low" }),
    P({ id: "opacity", type: "number", label: "Opacity", default: 1, min: 0, max: 1, step: 0.01, keyframable: true, easable: true, rules: ["unitInterval"], perf: "low" }),
  ],

  /* Text styling — TextClip.style and SceneTextElement.style. */
  textStyle: [
    P({ id: "fontFamily", type: "string", label: "Font", default: "system-ui", keyframable: false, rules: ["nonEmpty"] }),
    P({ id: "fontSize", type: "number", label: "Size", default: 48, min: 1, step: 1, unit: "px", keyframable: true, easable: true, rules: ["positive"] }),
    P({ id: "color", type: "color", label: "Color", default: "#ffffff", keyframable: false }),
    P({ id: "align", type: "enum", label: "Align", default: "center", options: ["left", "center", "right"], keyframable: false }),
  ],

  /* Shape element geometry. */
  shape: [
    P({ id: "shape", type: "enum", label: "Shape", default: "rect", options: ["rect", "ellipse"], keyframable: false }),
    P({ id: "fill", type: "color", label: "Fill", default: "#ffffff", keyframable: false }),
    P({ id: "w", type: "number", label: "Width", default: 100, min: 1, unit: "px", keyframable: true, easable: true, rules: ["positive"] }),
    P({ id: "h", type: "number", label: "Height", default: 100, min: 1, unit: "px", keyframable: true, easable: true, rules: ["positive"] }),
    P({ id: "cornerRadius", type: "number", label: "Radius", default: 0, min: 0, unit: "px", keyframable: true, easable: true, rules: ["nonNegative"] }),
  ],

  /* AV clip playback (video + audio share most of these). */
  clip: [
    P({ id: "speed", type: "number", label: "Speed", default: 1, min: -8, max: 8, step: 0.05, unit: "×", keyframable: false, description: "negative = reverse" }),
    P({ id: "gain", type: "number", label: "Gain", default: 1, min: 0, max: 4, step: 0.01, keyframable: true, easable: true, rules: ["nonNegative"] }),
    P({ id: "pan", type: "number", label: "Pan", default: 0, min: -1, max: 1, step: 0.01, keyframable: true, easable: true }),
    P({ id: "fadeIn", type: "ticks", label: "Fade in", default: 0, min: 0, keyframable: false, rules: ["nonNegative"], unit: "ticks" }),
    P({ id: "fadeOut", type: "ticks", label: "Fade out", default: 0, min: 0, keyframable: false, rules: ["nonNegative"], unit: "ticks" }),
    P({ id: "fit", type: "enum", label: "Fit", default: "contain", options: ["contain", "cover"], keyframable: false }),
    P({ id: "flipH", type: "boolean", label: "Flip H", default: false, keyframable: false }),
    P({ id: "flipV", type: "boolean", label: "Flip V", default: false, keyframable: false }),
    P({ id: "crop", type: "object", label: "Crop", default: null, keyframable: false, description: "{left,top,right,bottom} edge fractions (video only)" }),
    P({ id: "timeRemap", type: "object", label: "Time remap", default: null, keyframable: false, description: "Keyframed<sourceTicks>; static value = freeze frame" }),
    P({ id: "masks", type: "object", label: "Masks", default: null, keyframable: false, description: "Mask[] in drawn-quad fractions (export = frame render)" }),
    P({ id: "audioFx", type: "object", label: "Audio FX", default: null, keyframable: false, description: "{eqLow/eqMid/eqHigh dB, comp{threshold,ratio,attack,release}, limiter}" }),
    P({ id: "blend", type: "enum", label: "Blend", default: "normal", options: [...BLEND_MODES], keyframable: false, description: "export = frame render" }),
    P({ id: "motionBlur", type: "number", label: "Motion blur", default: 0, min: 0, max: 1, step: 0.05, keyframable: false, description: "shutter fraction; export = frame render" }),
  ],

  /* Mask geometry (normalized 0..1 in the drawn quad / scene frame). */
  mask: [
    P({ id: "shape", type: "enum", label: "Shape", default: "rect", options: ["rect", "ellipse", "poly"], keyframable: false }),
    P({ id: "x", type: "number", label: "Center X", default: 0.5, min: 0, max: 1, step: 0.01, keyframable: true, easable: true }),
    P({ id: "y", type: "number", label: "Center Y", default: 0.5, min: 0, max: 1, step: 0.01, keyframable: true, easable: true }),
    P({ id: "w", type: "number", label: "Width", default: 0.5, min: 0, max: 1, step: 0.01, keyframable: true, easable: true }),
    P({ id: "h", type: "number", label: "Height", default: 0.5, min: 0, max: 1, step: 0.01, keyframable: true, easable: true }),
    P({ id: "feather", type: "number", label: "Feather", default: 0, min: 0, max: 0.5, step: 0.01, keyframable: true, easable: true, rules: ["nonNegative"] }),
    P({ id: "expansion", type: "number", label: "Expand", default: 0, min: -0.5, max: 0.5, step: 0.01, keyframable: true, easable: true }),
    P({ id: "invert", type: "boolean", label: "Invert", default: false, keyframable: false }),
  ],

  /* Element active window inside a scene (scene-local ticks). */
  elementTiming: [
    P({ id: "start", type: "ticks", label: "In", default: 0, min: 0, keyframable: false, rules: ["nonNegative"], unit: "ticks" }),
    P({ id: "end", type: "ticks", label: "Out", default: 0, min: 0, keyframable: false, rules: ["nonNegative"], unit: "ticks" }),
  ],

  /* Edge transitions on clips (TransitionSpec). */
  transition: [
    P({ id: "type", type: "enum", label: "Type", default: "fade", options: ["fade", "dip-black"], keyframable: false }),
    P({ id: "duration", type: "ticks", label: "Duration", default: 27000, min: 0, keyframable: false, rules: ["nonNegative"], unit: "ticks" }),
  ],

  /* First-class A/B track transitions (TrackTransition, P5). */
  trackTransition: [
    P({ id: "duration", type: "ticks", label: "Duration", default: 45000, min: 1, max: 360000, keyframable: false, rules: ["positive"], unit: "ticks" }),
    P({ id: "timing", type: "enum", label: "Timing", default: "ease-in-out", options: [...TRANSITION_TIMINGS], keyframable: false }),
    P({ id: "presentation", type: "enum", label: "Style", default: "crossfade", options: [...TRANSITION_PRESENTATIONS], keyframable: false }),
  ],

  /* SceneClip composition-time controls (P4). */
  sceneClip: [
    P({ id: "speed", type: "number", label: "Speed", default: 1, min: 0.1, max: 8, step: 0.1, unit: "×", keyframable: false, rules: ["positive"] }),
    P({ id: "loop", type: "boolean", label: "Loop", default: false, keyframable: false }),
    P({ id: "pingpong", type: "boolean", label: "Pingpong", default: false, keyframable: false }),
    P({ id: "freezeAt", type: "ticks", label: "Freeze at", default: 0, min: 0, keyframable: false, rules: ["nonNegative"], unit: "ticks" }),
    P({ id: "params", type: "object", label: "Param overrides", default: {}, keyframable: false }),
  ],

  /* Emitter element particle spec. */
  particle: [
    P({ id: "rate", type: "number", label: "Rate", default: 20, min: 0, max: 500, unit: "/s", keyframable: false, rules: ["nonNegative"], perf: "medium" }),
    P({ id: "lifetime", type: "number", label: "Lifetime", default: 1, min: 0.05, max: 10, unit: "s", keyframable: false, rules: ["positive"] }),
    P({ id: "speed", type: "number", label: "Speed", default: 200, min: 0, unit: "px/s", keyframable: false, rules: ["nonNegative"] }),
    P({ id: "spread", type: "number", label: "Spread", default: Math.PI, min: 0, max: Math.PI * 2, unit: "rad", keyframable: false }),
    P({ id: "direction", type: "number", label: "Direction", default: -Math.PI / 2, unit: "rad", keyframable: false }),
    P({ id: "size", type: "number", label: "Size", default: 4, min: 0.5, max: 64, unit: "px", keyframable: false, rules: ["positive"] }),
    P({ id: "color", type: "color", label: "Color", default: "#ffffff", keyframable: false }),
    P({ id: "gravity", type: "number", label: "Gravity", default: 0, unit: "px/s²", keyframable: false }),
  ],

  /* Text animator range (per-char/word offset animation). */
  animator: [
    P({ id: "selector", type: "enum", label: "By", default: "chars", options: ["chars", "words"], keyframable: false }),
    P({ id: "range.0", type: "number", label: "Range start", default: 0, min: 0, max: 1, step: 0.01, keyframable: false, rules: ["unitInterval"] }),
    P({ id: "range.1", type: "number", label: "Range end", default: 1, min: 0, max: 1, step: 0.01, keyframable: false, rules: ["unitInterval"] }),
  ],

  /* Effect param specs — MUST mirror engine EFFECT_REGISTRY param names,
   * types and defaults. Drift is caught by motion/test/schema-sync.test.ts. */
  "effect.style.grayscale": [
    P({ id: "amount", type: "number", label: "Amount", default: 1, min: 0, max: 1, step: 0.01, keyframable: false, rules: ["unitInterval"] }),
  ],
  "effect.style.vignette": [
    P({ id: "amount", type: "number", label: "Amount", default: 0.5, min: 0, max: 1, step: 0.01, keyframable: false, rules: ["unitInterval"] }),
  ],
  "effect.color.basic": [
    P({ id: "exposure", type: "number", label: "Exposure", default: 0, min: -4, max: 4, step: 0.05, unit: "EV", keyframable: false }),
    P({ id: "contrast", type: "number", label: "Contrast", default: 1, min: 0, max: 4, step: 0.01, keyframable: false, rules: ["nonNegative"] }),
    P({ id: "saturation", type: "number", label: "Saturation", default: 1, min: 0, max: 4, step: 0.01, keyframable: false, rules: ["nonNegative"] }),
    P({ id: "temperature", type: "number", label: "Temperature", default: 0, min: -1, max: 1, step: 0.01, keyframable: false }),
  ],
  "effect.color.wheels": [
    P({ id: "shadows", type: "number", label: "Shadows", default: 0, min: -1, max: 1, step: 0.01, keyframable: false }),
    P({ id: "midtones", type: "number", label: "Midtones", default: 0, min: -1, max: 1, step: 0.01, keyframable: false }),
    P({ id: "highlights", type: "number", label: "Highlights", default: 0, min: -1, max: 1, step: 0.01, keyframable: false }),
    P({ id: "tint", type: "number", label: "Tint", default: 0, min: -1, max: 1, step: 0.01, keyframable: false }),
    P({ id: "tintAmt", type: "number", label: "Tint amount", default: 0, min: 0, max: 1, step: 0.01, keyframable: false, rules: ["unitInterval"] }),
  ],
  "effect.color.hsl": [
    P({ id: "hue", type: "number", label: "Hue", default: 0, min: -180, max: 180, step: 1, unit: "°", keyframable: false }),
    P({ id: "saturation", type: "number", label: "Saturation", default: 0, min: -1, max: 1, step: 0.01, keyframable: false }),
    P({ id: "lightness", type: "number", label: "Lightness", default: 0, min: -1, max: 1, step: 0.01, keyframable: false }),
  ],
  "effect.color.curves": [
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
      P({ id: `p${i}`, type: "number" as const, label: `Curve ${(i / 7).toFixed(2)}`, default: i / 7, min: 0, max: 1, step: 0.01, keyframable: false, rules: ["unitInterval" as const] }),
    ),
  ],
  "effect.fx.sharpen": [
    P({ id: "amount", type: "number", label: "Amount", default: 0.3, min: 0, max: 1, step: 0.01, keyframable: false, rules: ["unitInterval"] }),
  ],
  "effect.fx.chroma": [
    P({ id: "hue", type: "number", label: "Key hue", default: 120, min: 0, max: 360, step: 1, unit: "°", keyframable: false }),
    P({ id: "similarity", type: "number", label: "Similarity", default: 0.4, min: 0, max: 1, step: 0.01, keyframable: false, rules: ["unitInterval"] }),
    P({ id: "softness", type: "number", label: "Softness", default: 0.1, min: 0, max: 1, step: 0.01, keyframable: false, rules: ["unitInterval"] }),
  ],
  "effect.color.lut": [
    P({ id: "strength", type: "number", label: "Strength", default: 1, min: 0, max: 1, step: 0.01, keyframable: false, rules: ["unitInterval"] }),
  ],
};

export function propsForTarget(target: PropTargetId): PropSpec[] {
  return PROP_TARGETS[target] ?? [];
}

export function getPropSpec(target: PropTargetId, propId: string): PropSpec | undefined {
  return PROP_TARGETS[target]?.find((p) => p.id === propId);
}

export function listTargets(): PropTargetId[] {
  return Object.keys(PROP_TARGETS);
}

export interface PropIssue {
  prop: string;
  message: string;
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const RULE_MESSAGES: Record<PropRule, string> = {
  positive: "must be > 0",
  nonNegative: "must be >= 0",
  nonEmpty: "must be non-empty",
  unitInterval: "must be in [0,1]",
};

/** Validate one value against its spec. Returns issues, empty = ok. */
export function validatePropValue(spec: PropSpec, value: unknown): PropIssue[] {
  const bad = (message: string): PropIssue[] => [{ prop: spec.id, message }];

  switch (spec.type) {
    case "number":
    case "integer":
    case "ticks": {
      if (typeof value !== "number" || !Number.isFinite(value)) return bad("expected a finite number");
      if (spec.type === "integer" && !Number.isInteger(value)) return bad("expected an integer");
      if (spec.type === "ticks" && (!Number.isInteger(value) || value < 0)) {
        if (!Number.isInteger(value)) return bad("expected integer ticks");
      }
      if (spec.min !== undefined && value < spec.min) return bad(`below min ${spec.min}`);
      if (spec.max !== undefined && value > spec.max) return bad(`above max ${spec.max}`);
      break;
    }
    case "boolean":
      if (typeof value !== "boolean") return bad("expected a boolean");
      break;
    case "string":
      if (typeof value !== "string") return bad("expected a string");
      break;
    case "color":
      if (typeof value !== "string" || !HEX_COLOR.test(value)) return bad("expected a #rrggbb color");
      break;
    case "enum":
      if (spec.options && !spec.options.includes(value as string | number)) {
        return bad(`not one of ${spec.options.join("|")}`);
      }
      break;
    case "object":
      if (typeof value !== "object" || value === null || Array.isArray(value)) return bad("expected an object");
      break;
  }

  for (const rule of spec.rules ?? []) {
    switch (rule) {
      case "positive": if (typeof value === "number" && value <= 0) return bad(RULE_MESSAGES[rule]); break;
      case "nonNegative": if (typeof value === "number" && value < 0) return bad(RULE_MESSAGES[rule]); break;
      case "nonEmpty": if (typeof value === "string" && value.trim() === "") return bad(RULE_MESSAGES[rule]); break;
      case "unitInterval": if (typeof value === "number" && (value < 0 || value > 1)) return bad(RULE_MESSAGES[rule]); break;
    }
  }
  return [];
}

/** Validate a flat props object against a target's spec table. */
export function validateProps(target: PropTargetId, props: Record<string, unknown>): PropIssue[] {
  const issues: PropIssue[] = [];
  for (const [id, value] of Object.entries(props)) {
    const spec = getPropSpec(target, id);
    if (!spec) {
      issues.push({ prop: id, message: `unknown property on ${target}` });
      continue;
    }
    issues.push(...validatePropValue(spec, value));
  }
  return issues;
}

/** Compact summary for agent/tool consumers: target -> prop ids + flags. */
export function capabilitySummary(): Record<string, { props: string[]; keyframable: string[] }> {
  const out: Record<string, { props: string[]; keyframable: string[] }> = {};
  for (const [target, specs] of Object.entries(PROP_TARGETS)) {
    out[target] = {
      props: specs.map((s) => s.id),
      keyframable: specs.filter((s) => s.keyframable).map((s) => s.id),
    };
  }
  return out;
}
