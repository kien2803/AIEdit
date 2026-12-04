import type { Rational, TimeTicks } from "./time.js";

export type AssetId = string;
export type TrackId = string;
export type ClipId = string;

/** Serializable project document — the declarative "edit decision list". */
export interface Project {
  schemaVersion: number;
  settings: {
    fps: Rational;
    width: number;
    height: number;
    sampleRate: number;
  };
  assets: Record<AssetId, MediaAsset>;
  scenes: Record<SceneId, Scene>;
  tracks: Track[]; // index 0 = topmost video track
  /** Timeline markers (chapter points / notes). */
  markers?: Marker[];
}

export interface Marker {
  id: string;
  at: TimeTicks;
  label: string;
  color?: string;
}

export interface MediaAsset {
  id: AssetId;
  name: string;
  kind: "video" | "audio" | "image";
  /** blob: URL, file:// path, or remote URL — resolved by the engine layer. */
  sourceUrl: string;
  durationTicks?: TimeTicks;
  width?: number;
  height?: number;
  hasAudio?: boolean;
  /** Lower-res stand-in for preview; original used on export. */
  proxyUrl?: string;
  /** Analysis outputs attached to this asset (silence, scenes, onsets...). */
  analysis?: AnalysisTrack[];
}

export interface AnalysisTrack {
  kind: "silence" | "scenes" | "onsets" | "speech" | "faces" | "motion";
  segments: { start: TimeTicks; end: TimeTicks; score: number; data?: unknown }[];
}

export interface Track {
  id: TrackId;
  kind: "video" | "audio" | "text";
  name: string;
  clips: Clip[];
  muted: boolean;
  locked: boolean;
  /** A/B transitions between adjacent clips — first-class timeline objects. */
  transitions?: TrackTransition[];
}

/**
 * A transition occupies the window AFTER the cut point between two clips:
 * during [b.start, b.start + duration) the outgoing clip holds (its last
 * frame for footage, or clamped scene time for scenes) while the incoming
 * clip plays on top, blended by `presentation` shaped by `timing`.
 * Clip timing never changes — the transition borrows the outgoing tail.
 */
export interface TrackTransition {
  id: string;
  /** outgoing clip (earlier on the track). */
  aId: ClipId;
  /** incoming clip (later on the track); blend starts at bId.start. */
  bId: ClipId;
  duration: TimeTicks;
  /** progress curve of the blend. */
  timing: "linear" | "ease-in" | "ease-out" | "ease-in-out" | "spring";
  /** visual recipe — shares timing semantics across presentations. */
  presentation: "crossfade" | "dip-black" | "slide-left" | "slide-right" | "wipe-left" | "wipe-right";
}

export const TRANSITION_TIMINGS = ["linear", "ease-in", "ease-out", "ease-in-out", "spring"] as const;
export const TRANSITION_PRESENTATIONS = ["crossfade", "dip-black", "slide-left", "slide-right", "wipe-left", "wipe-right"] as const;

/** Progress 0..1 shaped by the transition timing curve. */
export function transitionProgress(timing: TrackTransition["timing"], p: number): number {
  const x = Math.max(0, Math.min(1, p));
  if (x >= 1) return 1; // every timing fully lands at the end of the window
  switch (timing) {
    case "linear": return x;
    case "ease-in": return x * x * x;
    case "ease-out": return 1 - Math.pow(1 - x, 3);
    case "ease-in-out": return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case "spring": {
      // damped spring settling at 1 — overshoot allowed for style
      const s = 1 - Math.exp(-6 * x) * Math.cos(9 * x);
      return s;
    }
  }
}

/** Scene-local time for a SceneClip at timeline time t — freeze/rate/loop/pingpong. */
export function sceneTimeAt(clip: SceneClip, t: TimeTicks, sceneDuration: TimeTicks): TimeTicks {
  if (clip.freezeAt !== undefined) return Math.max(0, clip.freezeAt);
  const rate = clip.speed ?? 1;
  let local = Math.round((t - clip.start) * rate);
  if (clip.loop && sceneDuration > 0 && local >= sceneDuration) {
    const cycle = Math.floor(local / sceneDuration);
    const pos = local - cycle * sceneDuration;
    local = clip.pingpong && cycle % 2 === 1 ? sceneDuration - 1 - pos : pos;
  }
  return Math.max(0, Math.min(Math.max(0, sceneDuration - 1), local));
}

/** Scene-level param overrides effective for one element of a clip's scene. */
export function sceneParamFor(clip: SceneClip, elementId: string, propId: string): number | string | undefined {
  return clip.params?.[`${elementId}.${propId}`];
}

export type SceneId = string;
export type Clip = VideoClip | AudioClip | TextClip | SceneClip | AdjustmentClip;

interface ClipBase {
  id: ClipId;
  /** Position on the timeline. */
  start: TimeTicks;
  /** Length on the timeline. */
  duration: TimeTicks;
  transform: Keyframed<Transform>;
  effects: EffectInstance[];
  enabled: boolean;
  /** Clips sharing a linkId act as one for move/trim/delete (A/V linking). */
  linkId?: string;
  /** Edge transitions (fade to content below / dip to black). A/B crossfade needs overlap. */
  transitions?: { in?: TransitionSpec; out?: TransitionSpec };
  /** Mirror horizontally/vertically in clip-local space (folds into the draw transform). */
  flipH?: boolean;
  flipV?: boolean;
  /** Alpha masks over the drawn quad (multiplied into alpha; export = frame-render). */
  masks?: Mask[];
  /** Keyframed gain override (clip-local time → multiplier); scalar `gain` is the fallback. */
  gainTrack?: Keyframed<number>;
  /** Keyframed pan (-1..1); scalar `pan`/0 is the fallback. Media clips only. */
  panTrack?: Keyframed<number>;
  /** Per-clip audio processing chain (media clips only). */
  audioFx?: AudioFx;
  /** Porter-Duff-ish compositing over the tracks below (M7). */
  blend?: BlendMode;
  /** Motion blur shutter fraction 0..1 — subframe-samples the transform. */
  motionBlur?: number;
}

/** Compositor-supported blend modes (blendFunc/blendEquation expressible). */
export type BlendMode = "normal" | "add" | "screen" | "multiply" | "lighten" | "darken";
export const BLEND_MODES: BlendMode[] = ["normal", "add", "screen", "multiply", "lighten", "darken"];

/** Per-clip audio processing — maps to WebAudio nodes in preview, ffmpeg filters in export. */
export interface AudioFx {
  /** Shelf gains in dB: lowshelf ~200Hz, peaking ~1kHz, highshelf ~4kHz. */
  eqLow?: number | undefined;
  eqMid?: number | undefined;
  eqHigh?: number | undefined;
  /** Dynamics compressor — presence enables it. */
  comp?: { threshold: number; ratio: number; attack: number; release: number } | undefined;
  /** Hard limiter on top. */
  limiter?: boolean | undefined;
}

export interface TransitionSpec {
  type: "fade" | "dip-black";
  duration: TimeTicks;
}

/** Fractions of each source edge removed by cropping (0..<1 each; pairs must sum < 1). */
export interface CropRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Alpha mask on a clip or scene element. Geometry lives in the drawn
 * quad's normalized space (0..1, origin top-left of the drawn content) —
 * the mask scales with whatever transform is applied.
 */
export interface Mask {
  id: string;
  shape: "rect" | "ellipse" | "poly";
  /** Center + size as fractions of the drawn quad. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Polygon points (normalized 0..1) when shape === "poly". */
  points?: { x: number; y: number }[];
  /** Edge softness, fraction of the quad (0 = hard edge). */
  feather: number;
  /** Grow (+) or shrink (-) the mask before feathering. */
  expansion: number;
  /** Keep outside instead of inside. */
  invert?: boolean;
}

export interface VideoClip extends ClipBase {
  kind: "video";
  assetId: AssetId;
  /** Frame fitting when source aspect ≠ canvas aspect. Default "contain" (letterbox). */
  fit?: "contain" | "cover";
  /** In/out points in source media time. */
  sourceIn: TimeTicks;
  sourceOut: TimeTicks;
  /** Playback rate; negative = reverse. Ignored when timeRemap is set. */
  speed: number;
  /** Speed ramp / freeze frame: clip-local ticks -> source ticks (absolute). */
  timeRemap?: Keyframed<TimeTicks>;
  gain: number; // linear multiplier, 1 = unity
  /** Scalar pan for the clip's audio (-1..1); 0 = center. */
  pan?: number;
  /** Audio fade durations at clip edges (CapCut-style). */
  fadeIn?: TimeTicks;
  fadeOut?: TimeTicks;
  /** Source-frame crop, as edge fractions. Fit/scale apply to the cropped size. */
  crop?: CropRect;
}

export interface AudioClip extends ClipBase {
  kind: "audio";
  assetId: AssetId;
  sourceIn: TimeTicks;
  sourceOut: TimeTicks;
  speed: number;
  timeRemap?: Keyframed<TimeTicks>;
  gain: number;
  pan: number; // -1..1
  fadeIn?: TimeTicks;
  fadeOut?: TimeTicks;
}

export interface TextClip extends ClipBase {
  kind: "text";
  content: string;
  style: TextStyle;
}

export interface SceneClip extends ClipBase {
  kind: "scene";
  sceneId: SceneId;
  /** Scene-time playback rate (default 1; positive only). */
  speed?: number;
  /** Loop scene content when the clip outlives the scene duration. */
  loop?: boolean;
  /** Loop alternates direction each cycle (requires loop). */
  pingpong?: boolean;
  /** Freeze the scene at this scene-local time — time stops advancing. */
  freezeAt?: TimeTicks;
  /**
   * Scene-level parameter overrides: "elementId.propId" -> value.
   * Keys must resolve to a real element and a schema-known prop
   * (transform field, w/h/cornerRadius, fill, fontSize, color).
   */
  params?: Record<string, number | string>;
}

/** Applies its effects to everything rendered below it in the stack. */
export interface AdjustmentClip extends ClipBase {
  kind: "adjustment";
}

export interface TextStyle {
  fontFamily: string;
  fontSize: number; // px at project resolution
  color: string;
  align: "left" | "center" | "right";
}

export interface Transform {
  /** Center position in project pixels (origin = frame center). */
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  /** Radians. */
  rotation: number;
  opacity: number; // 0..1
}

export type Keyframed<T> =
  | { static: T }
  | { keys: Keyframe<T>[] };

export type EaseSpec =
  | { kind: "linear" }
  | { kind: "hold" }
  | { kind: "bezier"; cx1: number; cy1: number; cx2: number; cy2: number }
  | { kind: "spring"; stiffness: number; damping: number };

export interface Keyframe<T> {
  at: TimeTicks; // clip-local time (0 = clip start)
  value: T;
  /** Interpolation to next key. */
  ease: EaseSpec;
}

export interface EffectInstance {
  id: string;
  /** Registry type id, e.g. "color.basic". */
  type: string;
  params: Record<string, number>;
  enabled: boolean;
  /** Serializable non-numeric payload (e.g. LUT table for color.lut). */
  data?: unknown;
}

/** Parsed 3D LUT payload carried in EffectInstance.data for "color.lut". */
export interface LutData {
  kind: "lut";
  /** Cube edge size n — table has n³ RGB entries, index = b·n² + g·n + r. */
  size: number;
  /** Flat RGB floats 0..1, length size³·3. */
  table: number[];
}

export const DEFAULT_TRANSFORM: Transform = {
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  opacity: 1,
};

export function createProject(over: Partial<Project["settings"]> = {}): Project {
  return {
    schemaVersion: 2,
    settings: {
      fps: { num: 30, den: 1 },
      width: 1920,
      height: 1080,
      sampleRate: 48_000,
      ...over,
    },
    assets: {},
    scenes: {},
    tracks: [],
    markers: [],
  };
}

export function createTrack(kind: Track["kind"], name: string, id: TrackId): Track {
  return { id, kind, name, clips: [], muted: false, locked: false };
}


// ---------------------------------------------------------------------------
// Scenes — nested compositions (motion graphics). Pure data, renderer-agnostic.
// ---------------------------------------------------------------------------

export interface Scene {
  id: SceneId;
  name: string;
  /** Scene duration in its own tick domain. */
  duration: TimeTicks;
  /** Draw order: index 0 = bottommost. */
  elements: SceneElement[];
}

export type SceneElement =
  | ShapeElement
  | SceneTextElement
  | FootageElement
  | GroupElement
  | EmitterElement
  | CameraElement;

interface ElementBase {
  id: string;
  name: string;
  /** Active window inside the scene's own timeline. */
  start: TimeTicks;
  end: TimeTicks;
  transform: Keyframed<Transform>;
  enabled: boolean;
  /** Locked elements reject edits — the manual user's "don't touch this" flag. */
  locked?: boolean;
  /** Alpha mask in scene-space fractions (0..1 of the scene frame). */
  mask?: Mask;
  /** Canvas2D composite mode for this element (M7). */
  blend?: BlendMode;
  /** Declarative effects mapped to ctx.filter where expressible (M7). */
  effects?: EffectInstance[];
}

/** Linear gradient across an element's own bounds — `angle` in radians
 *  (0 = left→right); stop `at` is normalized 0..1. */
export interface LinearGradient {
  angle: number;
  stops: { at: number; color: string }[];
}

export interface ShapeElement extends ElementBase {
  kind: "shape";
  shape: "rect" | "ellipse";
  fill: string;
  /** When set, fills the shape instead of `fill` (flat color). */
  gradient?: LinearGradient;
  w: number;
  h: number;
  cornerRadius?: number;
}

export interface SceneTextElement extends ElementBase {
  kind: "text";
  content: string;
  style: TextStyle;
  /** Per-range animators (AE-style); renderer may support a subset. */
  animators?: TextAnimator[];
}

export interface TextAnimator {
  selector: "chars" | "words";
  range: [number, number]; // fraction of units affected
  animate: Partial<Pick<Transform, "x" | "y" | "rotation" | "scaleX" | "scaleY" | "opacity">>;
}

export interface FootageElement extends ElementBase {
  kind: "footage";
  assetId: AssetId;
  sourceIn: TimeTicks;
  sourceOut: TimeTicks;
  speed: number;
}

export interface GroupElement extends ElementBase {
  kind: "group";
  elements: SceneElement[];
}

export interface EmitterElement extends ElementBase {
  kind: "emitter";
  particle: ParticleSpec;
}

/**
 * Virtual camera (M7): the first active camera in a scene frames the whole
 * scene render — inverse transform applied to scene space. It draws nothing.
 */
export interface CameraElement extends ElementBase {
  kind: "camera";
  /** Zoom multiplier (1 = scene frame); combines with transform.scaleX. */
  zoom: number;
}

export interface ParticleSpec {
  rate: number;        // particles/sec
  lifetime: number;    // seconds
  speed: number;       // px/sec
  spread: number;      // radians
  direction: number;   // radians
  size: number;
  color: string;
  gravity: number;     // px/sec^2
}
