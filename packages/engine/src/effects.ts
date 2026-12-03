import type { EffectInstance } from "@aiedit/core";

/**
 * EffectRegistry — the shared "vocabulary" between UI, renderer, exporter,
 * and (later) AI. Every effect declares params + how the compositor maps them.
 */
export interface EffectSpec {
  type: string;
  label: string;
  defaults: Record<string, number>;
  /** Map params -> compositor uniform block (see compositor.ts). */
  toUniforms: (p: Record<string, number>) => Partial<EffectUniforms>;
  /**
   * The ffmpeg filter-graph path can't express this effect — any clip using
   * it exports via the frame-render path instead.
   */
  frameRenderOnly?: boolean;
}

export interface EffectUniforms {
  exposure: number;    // EV
  contrast: number;    // 1 = neutral
  saturation: number;  // 1 = neutral
  temperature: number; // -1..1
  grayscale: number;   // 0..1
  vignette: number;    // 0..1
  blurPx: number;
  // --- color v2 (M4) ---
  /** Luma-band offsets (-1..1) applied in shadows / midtones / highlights. */
  shadows: number;
  midtones: number;
  highlights: number;
  /** Global hue rotation (radians) blended by tintAmt. */
  tintHue: number;
  tintAmt: number;     // 0..1
  /** HSL adjustments. */
  hueShift: number;    // radians
  satShift: number;    // -1..1
  lightShift: number;  // -1..1
  /** Unsharp mask strength 0..1. */
  sharpen: number;
  /** 8-point luma curve (y at x = i/7); used when curveOn. */
  curve: number[];
  curveOn: number;
  /** 3D LUT strength; the texture comes from lutEffect.data (LutData). */
  lutStrength: number;
  /** Effect instance carrying the active LUT (kept for atlas building). */
  lutEffect?: EffectInstance;
  // --- chroma key (M7) ---
  chromaOn: number;
  chromaH: number;     // key hue 0..1
  chromaTol: number;   // similarity threshold on the key score
  chromaSoft: number;  // edge softness
}

const LINEAR_CURVE = [0, 1 / 7, 2 / 7, 3 / 7, 4 / 7, 5 / 7, 6 / 7, 1];

export const NEUTRAL_UNIFORMS: EffectUniforms = {
  exposure: 0,
  contrast: 1,
  saturation: 1,
  temperature: 0,
  grayscale: 0,
  vignette: 0,
  blurPx: 0,
  shadows: 0,
  midtones: 0,
  highlights: 0,
  tintHue: 0,
  tintAmt: 0,
  hueShift: 0,
  satShift: 0,
  lightShift: 0,
  sharpen: 0,
  curve: LINEAR_CURVE,
  curveOn: 0,
  lutStrength: 0,
  chromaOn: 0,
  chromaH: 1 / 3, // green
  chromaTol: 0.4,
  chromaSoft: 0.1,
};

export const EFFECT_REGISTRY: Record<string, EffectSpec> = {
  "style.grayscale": {
    type: "style.grayscale",
    label: "B&W",
    defaults: { amount: 1 },
    toUniforms: (p) => ({ grayscale: p["amount"] ?? 1 }),
  },
  "style.vignette": {
    type: "style.vignette",
    label: "Vignette",
    defaults: { amount: 0.5 },
    toUniforms: (p) => ({ vignette: p["amount"] ?? 0.5 }),
  },
  "color.basic": {
    type: "color.basic",
    label: "Color",
    defaults: { exposure: 0, contrast: 1, saturation: 1, temperature: 0 },
    toUniforms: (p) => ({
      exposure: p["exposure"] ?? 0,
      contrast: p["contrast"] ?? 1,
      saturation: p["saturation"] ?? 1,
      temperature: p["temperature"] ?? 0,
    }),
  },
  "color.wheels": {
    type: "color.wheels",
    label: "Wheels",
    defaults: { shadows: 0, midtones: 0, highlights: 0, tint: 0, tintAmt: 0 },
    toUniforms: (p) => ({
      shadows: p["shadows"] ?? 0,
      midtones: p["midtones"] ?? 0,
      highlights: p["highlights"] ?? 0,
      tintHue: ((p["tint"] ?? 0) * Math.PI) / 2, // -1..1 -> ±90°
      tintAmt: p["tintAmt"] ?? 0,
    }),
  },
  "color.hsl": {
    type: "color.hsl",
    label: "HSL",
    defaults: { hue: 0, saturation: 0, lightness: 0 },
    toUniforms: (p) => ({
      hueShift: ((p["hue"] ?? 0) * Math.PI) / 180,
      satShift: p["saturation"] ?? 0,
      lightShift: p["lightness"] ?? 0,
    }),
  },
  "color.curves": {
    type: "color.curves",
    label: "Curves",
    defaults: {
      p0: 0, p1: 1 / 7, p2: 2 / 7, p3: 3 / 7, p4: 4 / 7, p5: 5 / 7, p6: 6 / 7, p7: 1,
    },
    toUniforms: (p) => ({
      curve: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => p[`p${i}`] ?? LINEAR_CURVE[i]!),
      curveOn: 1,
    }),
  },
  "fx.sharpen": {
    type: "fx.sharpen",
    label: "Sharpen",
    defaults: { amount: 0.3 },
    toUniforms: (p) => ({ sharpen: p["amount"] ?? 0 }),
  },
  "fx.chroma": {
    type: "fx.chroma",
    label: "Chroma key",
    defaults: { hue: 120, similarity: 0.4, softness: 0.1 },
    toUniforms: (p) => ({
      chromaOn: 1,
      chromaH: ((p["hue"] ?? 120) % 360) / 360,
      chromaTol: p["similarity"] ?? 0.4,
      chromaSoft: p["softness"] ?? 0.1,
    }),
  },
  "color.lut": {
    type: "color.lut",
    label: "LUT",
    defaults: { strength: 1 },
    toUniforms: (p) => ({ lutStrength: p["strength"] ?? 1 }),
    // ffmpeg lut3d needs an on-disk .cube file — frame-render path instead.
    frameRenderOnly: true,
  },
};

/** Fold a clip's enabled effects into one uniform block (later effects win/combine). */
export function uniformsFor(effects: EffectInstance[]): EffectUniforms {
  const u: EffectUniforms = { ...NEUTRAL_UNIFORMS, curve: [...LINEAR_CURVE] };
  for (const e of effects) {
    if (!e.enabled) continue;
    const spec = EFFECT_REGISTRY[e.type];
    if (!spec) continue;
    Object.assign(u, spec.toUniforms(e.params));
    if (e.type === "color.lut" && e.data) u.lutEffect = e;
  }
  return u;
}

/** Effect types that can't run on the ffmpeg filter-graph path. */
export const FRAME_RENDER_ONLY_EFFECTS = new Set(
  Object.values(EFFECT_REGISTRY).filter((s) => s.frameRenderOnly).map((s) => s.type),
);

export function makeEffect(type: string, id: string): EffectInstance {
  const spec = EFFECT_REGISTRY[type];
  if (!spec) throw new Error(`unknown effect type ${type}`);
  return { id, type, params: { ...spec.defaults }, enabled: true };
}
