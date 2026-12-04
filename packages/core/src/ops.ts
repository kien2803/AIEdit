import { produce, type Draft } from "immer";
import type {
  AdjustmentClip, AudioClip, AudioFx, Clip, ClipId, CropRect, EffectInstance, EaseSpec, Keyframed, LinearGradient, Marker, Mask, MediaAsset,
  Project, Scene, SceneClip, SceneElement, SceneId, SceneTextElement, ShapeElement, TextClip,
  TextStyle, Track, TrackId, TrackTransition, Transform, VideoClip,
} from "./model.js";
import { BLEND_MODES, DEFAULT_TRANSFORM, TRANSITION_PRESENTATIONS, TRANSITION_TIMINGS } from "./model.js";
import type { TimeTicks } from "./time.js";
import { clipEnd, findClip, findTrack, sourceTimeAt } from "./query.js";
import { removeKey, setKey, staticOf, toKeyframed } from "./anim.js";
import { newId } from "./id.js";

/**
 * Every edit is an immutable Operation. The dispatcher records ops + context;
 * that append-only log is what later becomes behavioral training data.
 */
export type Op =
  | { type: "asset.add"; asset: MediaAsset }
  | { type: "asset.remove"; assetId: string }
  | { type: "asset.set"; assetId: string; patch: AssetPatch }
  | { type: "project.set"; patch: Partial<Project["settings"]> }
  | { type: "track.add"; track: Track }
  | { type: "track.remove"; trackId: TrackId }
  | { type: "track.set"; trackId: TrackId; patch: Partial<Pick<Track, "name" | "muted" | "locked">> }
  /** Move a track to a new index — index 0 is topmost in draw order. */
  | { type: "track.reorder"; trackId: TrackId; index: number }
  | { type: "clip.add"; trackId: TrackId; clip: Clip }
  | { type: "clip.remove"; clipId: ClipId }
  /** Replace the whole clip object — generic escape hatch; also the universal inverse. */
  | { type: "clip.replace"; clipId: ClipId; clip: Clip }
  | { type: "clip.move"; clipId: ClipId; start: TimeTicks; trackId?: TrackId }
  /** delta is timeline ticks; positive 'in' trims later, positive 'out' extends. */
  | { type: "clip.trim"; clipId: ClipId; edge: "in" | "out"; delta: TimeTicks }
  | { type: "clip.split"; clipId: ClipId; at: TimeTicks; newClipId?: ClipId }
  | { type: "clip.setSpeed"; clipId: ClipId; speed: number }
  | { type: "clip.set"; clipId: ClipId; patch: ClipPatch }
  /** Slip: shift sourceIn/sourceOut by delta without touching timeline bounds. */
  | { type: "clip.slip"; clipId: ClipId; delta: TimeTicks }
  /** Assign a shared linkId to a set of clips (A/V linking). */
  | { type: "clip.link"; clipIds: ClipId[]; linkId: string }
  | { type: "clip.unlink"; clipIds: ClipId[] }
  | { type: "marker.add"; marker: Marker }
  | { type: "marker.remove"; markerId: string }
  | { type: "marker.set"; markerId: string; patch: Partial<Pick<Marker, "at" | "label" | "color">> }
  | { type: "effect.add"; clipId: ClipId; effect: EffectInstance }
  | { type: "effect.remove"; clipId: ClipId; effectId: string }
  | { type: "effect.setParam"; clipId: ClipId; effectId: string; key: string; value: number }
  /** Replace an effect's non-numeric payload (LUT table, etc.); undefined clears. */
  | { type: "effect.setData"; clipId: ClipId; effectId: string; data: unknown }
  | { type: "scene.upsert"; scene: Scene }
  | { type: "scene.remove"; sceneId: SceneId }
  | { type: "element.add"; sceneId: SceneId; element: SceneElement; parentGroupId?: string }
  | { type: "element.remove"; sceneId: SceneId; elementId: string }
  | { type: "element.set"; sceneId: SceneId; elementId: string; patch: ElementPatch }
  /** Set a keyframe on a clip's animatable field (transform, or scalar gain/pan on media clips). */
  | { type: "key.set"; clipId: ClipId; field: ClipKeyField; at: TimeTicks; value: Transform | number; ease?: EaseSpec }
  | { type: "key.remove"; clipId: ClipId; field: ClipKeyField; at: TimeTicks }
  /** Convert a field between static and keyframed. */
  | { type: "key.toggle"; clipId: ClipId; field: ClipKeyField; keyframed: boolean }
  /** First-class A/B transition objects on a track (see TrackTransition). */
  | { type: "transition.add"; trackId: TrackId; transition: TrackTransition }
  | { type: "transition.remove"; trackId: TrackId; transitionId: string }
  | { type: "transition.set"; trackId: TrackId; transitionId: string; patch: Partial<TrackTransition> };

/** Animatable clip fields reachable via key.* ops. */
export type ClipKeyField = "transform" | "gain" | "pan";

export interface AssetPatch {
  name?: string;
  analysis?: MediaAsset["analysis"];
  /** Alternate playback-only media URL (M6 proxies); null clears. */
  proxyUrl?: string | null;
}

export interface ElementPatch {
  name?: string;
  enabled?: boolean;
  start?: TimeTicks;
  end?: TimeTicks;
  transform?: Keyframed<Transform>;
  fill?: string;
  content?: string;
  fontSize?: number;
  color?: string;
  /** Scene-space mask on the element; null clears. */
  mask?: Mask | null;
  /** Element composite mode (M7); null clears. */
  blend?: SceneElement["blend"] | null;
  /** Element-level effect chain (M7); null clears. */
  effects?: EffectInstance[] | null;
  /** Camera element zoom (M7). */
  zoom?: number;
  /** Shape element geometry (px). */
  w?: number;
  h?: number;
  cornerRadius?: number;
  /** Shape gradient fill (replaces flat `fill` when set); null clears. */
  gradient?: LinearGradient | null;
  /** Element lock flag. */
  locked?: boolean;
}

export interface ClipPatch {
  enabled?: boolean;
  gain?: number;
  pan?: number;
  fadeIn?: TimeTicks;
  fadeOut?: TimeTicks;
  content?: string;
  textStyle?: Partial<TextStyle>;
  /** Replace transform with a static value (keyframe editing comes later). */
  transform?: Clip["transform"];
  transitions?: Clip["transitions"];
  fit?: VideoClip["fit"];
  /** SceneClip composition-time controls (ignored on other kinds). */
  speed?: number;
  loop?: boolean;
  pingpong?: boolean;
  /** Scene-local freeze time; null clears the freeze. */
  freezeAt?: TimeTicks | null;
  params?: SceneClip["params"];
  /** Mirror flags on any clip kind. */
  flipH?: boolean;
  flipV?: boolean;
  /** Source-frame crop on video clips; null clears. */
  crop?: CropRect | null;
  /** Speed ramp / freeze map on media clips; null clears. */
  timeRemap?: Keyframed<TimeTicks> | null;
  /** Replace the clip's mask list (drawn-quad space; export = frame-render). */
  masks?: Mask[];
  /** Per-clip audio chain (media clips only); null clears. */
  audioFx?: Clip["audioFx"] | null;
  /** Blend mode over tracks below (M7); null clears (export = frame-render). */
  blend?: Clip["blend"] | null;
  /** Motion blur shutter fraction 0..1 (M7); null clears. */
  motionBlur?: number | null;
}

/** Context recorded with every dispatched batch — the future training signal. */
export interface EditContext {
  playheadAt: TimeTicks;
  selection: ClipId[];
  activeTool: string;
  sessionId: string;
  timestamp: number;
}

export interface OpBatch {
  ops: Op[];
  inverse: Op[];
  context: EditContext;
  label: string;
}

export function defaultContext(partial: Partial<EditContext> = {}): EditContext {
  return {
    playheadAt: 0,
    selection: [],
    activeTool: "select",
    sessionId: "unknown",
    timestamp: Date.now(),
    ...partial,
  };
}

// ---------------------------------------------------------------------------
// apply + inverse
// ---------------------------------------------------------------------------

function isMediaClip(c: Clip): c is VideoClip | AudioClip {
  return c.kind === "video" || c.kind === "audio";
}

function assertValid(p: Project, op: Op): void {
  switch (op.type) {
    case "clip.add": {
      const clip = op.clip;
      if (clip.duration <= 0) throw new Error("clip.add: duration must be > 0");
      if (clip.kind === "scene" && !p.scenes[clip.sceneId]) {
        throw new Error(`clip.add: unknown scene ${clip.sceneId}`);
      }
      if (isMediaClip(clip)) {
        if (!p.assets[clip.assetId]) throw new Error(`clip.add: unknown asset ${clip.assetId}`);
        if (clip.sourceOut <= clip.sourceIn) throw new Error("clip.add: sourceOut <= sourceIn");
        const dur = p.assets[clip.assetId]!.durationTicks;
        if (dur !== undefined && clip.sourceOut > dur + 1) {
          throw new Error("clip.add: sourceOut beyond asset duration");
        }
      }
      break;
    }
    case "clip.trim": {
      const loc = findClip(p, op.clipId);
      if (!loc) throw new Error(`clip.trim: unknown clip ${op.clipId}`);
      const c = loc.clip;
      if (op.edge === "in") {
        const newDur = c.duration - op.delta;
        if (newDur <= 0) throw new Error("clip.trim: would produce non-positive duration");
        if (isMediaClip(c) && c.sourceIn + Math.round(op.delta * Math.abs(c.speed)) < 0) {
          throw new Error("clip.trim: sourceIn out of range");
        }
      } else {
        const newDur = c.duration + op.delta;
        if (newDur <= 0) throw new Error("clip.trim: would produce non-positive duration");
      }
      break;
    }
    case "clip.split": {
      const loc = findClip(p, op.clipId);
      if (!loc) throw new Error(`clip.split: unknown clip ${op.clipId}`);
      const c = loc.clip;
      if (op.at <= c.start || op.at >= clipEnd(c)) {
        throw new Error("clip.split: at must be strictly inside the clip");
      }
      break;
    }
    case "clip.setSpeed": {
      if (op.speed === 0 || !Number.isFinite(op.speed)) throw new Error("clip.setSpeed: bad speed");
      break;
    }
    case "clip.slip": {
      const loc = findClip(p, op.clipId);
      if (!loc) throw new Error(`clip.slip: unknown clip ${op.clipId}`);
      const c = loc.clip;
      if (!isMediaClip(c)) throw new Error("clip.slip: not a media clip");
      const delta = Math.round(op.delta * Math.abs(c.speed));
      if (c.sourceIn + delta < 0) throw new Error("clip.slip: sourceIn would go below 0");
      const dur = p.assets[c.assetId]?.durationTicks;
      if (dur !== undefined && c.sourceOut + delta > dur + 1) {
        throw new Error("clip.slip: sourceOut beyond asset duration");
      }
      break;
    }
    case "marker.add": {
      if (!op.marker.id || op.marker.at < 0) throw new Error("marker.add: bad marker");
      break;
    }
    case "transition.add": {
      const track = p.tracks.find((t) => t.id === op.trackId);
      if (!track) throw new Error("transition.add: unknown track");
      const tr = op.transition;
      if (!tr.id || tr.aId === tr.bId) throw new Error("transition.add: bad ids");
      const a = track.clips.find((c) => c.id === tr.aId);
      const b = track.clips.find((c) => c.id === tr.bId);
      if (!a || !b) throw new Error("transition.add: clips not on track");
      if (a.start >= b.start) throw new Error("transition.add: aId must precede bId");
      if (track.transitions?.some((x) => x.id === tr.id || (x.aId === tr.aId && x.bId === tr.bId))) {
        throw new Error("transition.add: duplicate transition");
      }
      if (tr.duration <= 0 || tr.duration > 4 * 90_000) throw new Error("transition.add: duration out of range (0, 4s]");
      if (!(TRANSITION_TIMINGS as readonly string[]).includes(tr.timing)) throw new Error("transition.add: bad timing");
      if (!(TRANSITION_PRESENTATIONS as readonly string[]).includes(tr.presentation)) throw new Error("transition.add: bad presentation");
      break;
    }
    case "transition.set": {
      const track = p.tracks.find((t) => t.id === op.trackId);
      const tr = track?.transitions?.find((x) => x.id === op.transitionId);
      if (!tr) throw new Error("transition.set: unknown transition");
      if (op.patch.duration !== undefined && (op.patch.duration <= 0 || op.patch.duration > 4 * 90_000)) {
        throw new Error("transition.set: duration out of range (0, 4s]");
      }
      if (op.patch.timing && !(TRANSITION_TIMINGS as readonly string[]).includes(op.patch.timing)) throw new Error("transition.set: bad timing");
      if (op.patch.presentation && !(TRANSITION_PRESENTATIONS as readonly string[]).includes(op.patch.presentation)) throw new Error("transition.set: bad presentation");
      break;
    }
    case "clip.set": {
      const loc = findClip(p, op.clipId);
      if (!loc) throw new Error(`clip.set: unknown clip ${op.clipId}`);
      const c = loc.clip;
      if (c.kind === "scene") {
        if (op.patch.speed !== undefined && (op.patch.speed <= 0 || !Number.isFinite(op.patch.speed))) {
          throw new Error("clip.set: scene speed must be > 0");
        }
        if (op.patch.freezeAt !== undefined && op.patch.freezeAt !== null && op.patch.freezeAt < 0) throw new Error("clip.set: freezeAt < 0");
      }
      if (op.patch.crop !== undefined && op.patch.crop !== null) {
        if (c.kind !== "video") throw new Error("clip.set: crop only applies to video clips");
        const cr = op.patch.crop;
        for (const v of [cr.left, cr.top, cr.right, cr.bottom]) {
          if (typeof v !== "number" || v < 0 || v >= 1) throw new Error("clip.set: crop edges must be in [0,1)");
        }
        if (cr.left + cr.right >= 1 || cr.top + cr.bottom >= 1) {
          throw new Error("clip.set: crop would remove the whole frame");
        }
      }
      if (op.patch.timeRemap !== undefined && op.patch.timeRemap !== null && !isMediaClip(c)) {
        throw new Error("clip.set: timeRemap only applies to media clips");
      }
      if (op.patch.masks) {
        for (const m of op.patch.masks) {
          const bad = validateMask(m);
          if (bad) throw new Error(`clip.set: ${bad}`);
        }
      }
      if (op.patch.audioFx !== undefined && op.patch.audioFx !== null && !isMediaClip(c)) {
        throw new Error("clip.set: audioFx only applies to media clips");
      }
      if (op.patch.motionBlur !== undefined && op.patch.motionBlur !== null
        && (op.patch.motionBlur < 0 || op.patch.motionBlur > 1)) {
        throw new Error("clip.set: motionBlur must be 0..1");
      }
      if (op.patch.blend !== undefined && op.patch.blend !== null && !BLEND_MODES.includes(op.patch.blend)) {
        throw new Error(`clip.set: unknown blend mode ${op.patch.blend}`);
      }
      break;
    }
    case "key.set": {
      const loc = findClip(p, op.clipId);
      if (!loc) throw new Error(`key.set: unknown clip ${op.clipId}`);
      if (op.field !== "transform") {
        if (!isMediaClip(loc.clip)) throw new Error(`key.set: ${op.field} requires a media clip`);
        if (typeof op.value !== "number" || !Number.isFinite(op.value)) {
          throw new Error(`key.set: ${op.field} value must be a number`);
        }
      }
      break;
    }
    case "key.remove":
    case "key.toggle": {
      const loc = findClip(p, op.clipId);
      if (!loc) throw new Error(`${op.type}: unknown clip ${op.clipId}`);
      if (op.field !== "transform" && !isMediaClip(loc.clip)) {
        throw new Error(`${op.type}: ${op.field} requires a media clip`);
      }
      break;
    }
    case "element.set": {
      if (op.patch.mask !== undefined && op.patch.mask !== null) {
        const bad = validateMask(op.patch.mask);
        if (bad) throw new Error(`element.set: ${bad}`);
      }
      if (op.patch.blend !== undefined && op.patch.blend !== null && !BLEND_MODES.includes(op.patch.blend)) {
        throw new Error(`element.set: unknown blend mode ${op.patch.blend}`);
      }
      break;
    }
    default:
      break;
  }
}

function validateMask(m: Mask): string | null {
  if (!m.id || !["rect", "ellipse", "poly"].includes(m.shape)) return "mask needs id + valid shape";
  for (const [k, v] of [["x", m.x], ["y", m.y], ["w", m.w], ["h", m.h]] as const) {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) return `mask.${k} must be 0..1`;
  }
  if (m.shape === "poly" && (!Array.isArray(m.points) || m.points.length < 3)) {
    return "poly mask needs >= 3 points";
  }
  if (typeof m.feather !== "number" || m.feather < 0 || m.feather > 0.5) return "mask.feather must be 0..0.5";
  if (typeof m.expansion !== "number" || m.expansion < -0.5 || m.expansion > 0.5) return "mask.expansion must be -0.5..0.5";
  return null;
}

function applyOne(d: Draft<Project>, op: Op): void {
  switch (op.type) {
    case "asset.add":
      d.assets[op.asset.id] = op.asset as Draft<MediaAsset>;
      break;
    case "asset.remove":
      delete d.assets[op.assetId];
      break;
    case "asset.set": {
      const a = d.assets[op.assetId];
      if (a) Object.assign(a, op.patch);
      break;
    }
    case "project.set":
      Object.assign(d.settings, op.patch);
      break;
    case "track.add":
      d.tracks.push(op.track);
      break;
    case "track.remove": {
      const i = d.tracks.findIndex((t) => t.id === op.trackId);
      if (i >= 0) d.tracks.splice(i, 1);
      break;
    }
    case "track.set": {
      const t = d.tracks.find((t) => t.id === op.trackId);
      if (t) Object.assign(t, op.patch);
      break;
    }
    case "track.reorder": {
      const i = d.tracks.findIndex((t) => t.id === op.trackId);
      if (i < 0) throw new Error("track.reorder: unknown track");
      const idx = Math.max(0, Math.min(d.tracks.length - 1, Math.round(op.index)));
      const [t] = d.tracks.splice(i, 1);
      d.tracks.splice(idx, 0, t!);
      break;
    }
    case "clip.add": {
      const t = d.tracks.find((t) => t.id === op.trackId);
      if (!t) throw new Error(`clip.add: unknown track ${op.trackId}`);
      t.clips.push(op.clip as Draft<Clip>);
      t.clips.sort((a, b) => a.start - b.start);
      break;
    }
    case "clip.remove": {
      for (const t of d.tracks) {
        const i = t.clips.findIndex((c) => c.id === op.clipId);
        if (i >= 0) {
          t.clips.splice(i, 1);
          break;
        }
      }
      break;
    }
    case "clip.replace": {
      for (const t of d.tracks) {
        const i = t.clips.findIndex((c) => c.id === op.clipId);
        if (i >= 0) {
          t.clips[i] = op.clip as Draft<Clip>;
          t.clips.sort((a, b) => a.start - b.start);
          break;
        }
      }
      break;
    }
    case "clip.move": {
      const loc = locate(d, op.clipId);
      loc.clip.start = op.start;
      if (op.trackId && op.trackId !== loc.track.id) {
        const target = d.tracks.find((t) => t.id === op.trackId);
        if (!target) throw new Error(`clip.move: unknown track ${op.trackId}`);
        loc.track.clips.splice(loc.clipIndex, 1);
        target.clips.push(loc.clip);
      }
      loc.track.clips.sort((a, b) => a.start - b.start);
      break;
    }
    case "clip.trim": {
      const loc = locate(d, op.clipId);
      const c = loc.clip;
      if (op.edge === "in") {
        if (isMediaClip(c)) c.sourceIn += Math.round(op.delta * Math.abs(c.speed));
        c.start += op.delta;
        c.duration -= op.delta;
      } else {
        c.duration += op.delta;
        if (isMediaClip(c)) c.sourceOut += Math.round(op.delta * Math.abs(c.speed));
      }
      break;
    }
    case "clip.split": {
      const loc = locate(d, op.clipId);
      const c = loc.clip;
      const right: Clip = splitClip(c, op.at, op.newClipId ?? newId("clip"));
      loc.track.clips.splice(loc.clipIndex + 1, 0, right as Draft<Clip>);
      break;
    }
    case "clip.setSpeed": {
      const loc = locate(d, op.clipId);
      const c = loc.clip;
      if (!isMediaClip(c)) throw new Error("clip.setSpeed: not a media clip");
      c.speed = op.speed;
      c.sourceOut = c.sourceIn + Math.round(c.duration * Math.abs(op.speed));
      break;
    }
    case "scene.upsert":
      d.scenes[op.scene.id] = op.scene as Draft<Scene>;
      break;
    case "scene.remove":
      delete d.scenes[op.sceneId];
      break;
    case "element.add": {
      const s = d.scenes[op.sceneId];
      if (!s) throw new Error(`element.add: unknown scene ${op.sceneId}`);
      const list = op.parentGroupId ? findElementIn(s.elements, op.parentGroupId) : undefined;
      if (op.parentGroupId && (!list || list.kind !== "group")) {
        throw new Error(`element.add: parent ${op.parentGroupId} is not a group`);
      }
      (list?.kind === "group" ? list.elements : s.elements).push(op.element as Draft<SceneElement>);
      break;
    }
    case "element.remove": {
      const s = d.scenes[op.sceneId];
      if (s) removeElementFrom(s.elements, op.elementId);
      break;
    }
    case "element.set": {
      const s = d.scenes[op.sceneId];
      const el = s && findElementIn(s.elements, op.elementId);
      if (el) {
        const p = op.patch;
        if (p.name !== undefined) el.name = p.name;
        if (p.enabled !== undefined) el.enabled = p.enabled;
        if (p.start !== undefined) el.start = p.start;
        if (p.end !== undefined) el.end = p.end;
        if (p.transform !== undefined) el.transform = p.transform as never;
        if (p.locked !== undefined) {
          if (p.locked) el.locked = true;
          else delete el.locked;
        }
        if (p.mask !== undefined) {
          if (p.mask === null) delete el.mask;
          else el.mask = p.mask as Draft<Mask>;
        }
        if (p.blend !== undefined) {
          if (p.blend === null) delete el.blend;
          else el.blend = p.blend;
        }
        if (p.effects !== undefined) {
          if (p.effects === null) delete el.effects;
          else el.effects = p.effects as Draft<EffectInstance[]>;
        }
        if (el.kind === "camera" && p.zoom !== undefined) el.zoom = p.zoom;
        if (el.kind === "shape") {
          if (p.fill !== undefined) el.fill = p.fill;
          if (p.w !== undefined) el.w = p.w;
          if (p.h !== undefined) el.h = p.h;
          if (p.cornerRadius !== undefined) el.cornerRadius = p.cornerRadius;
          if (p.gradient !== undefined) {
            if (p.gradient === null) delete el.gradient;
            else el.gradient = p.gradient as Draft<LinearGradient>;
          }
        }
        if (el.kind === "text") {
          if (p.content !== undefined) el.content = p.content;
          if (p.fontSize !== undefined) el.style.fontSize = p.fontSize;
          if (p.color !== undefined) el.style.color = p.color;
        }
      }
      break;
    }
    case "key.set": {
      const loc = locate(d, op.clipId);
      if (op.field === "transform") {
        loc.clip.transform = setKey(loc.clip.transform as Keyframed<Transform>, op.at, op.value as Transform, op.ease) as never;
      } else if (isMediaClip(loc.clip)) {
        const c = loc.clip;
        const base = op.field === "gain"
          ? (c.gainTrack ?? { static: c.gain })
          : (c.panTrack ?? { static: c.pan ?? 0 });
        const next = setKey(base as Keyframed<number>, op.at, op.value as number, op.ease);
        if (op.field === "gain") c.gainTrack = next;
        else c.panTrack = next;
      }
      break;
    }
    case "key.remove": {
      const loc = locate(d, op.clipId);
      if (op.field === "transform") {
        loc.clip.transform = removeKey(loc.clip.transform as Keyframed<Transform>, op.at) as never;
      } else if (isMediaClip(loc.clip)) {
        const c = loc.clip;
        const cur = op.field === "gain" ? c.gainTrack : c.panTrack;
        if (!cur) break;
        const next = removeKey(cur as Keyframed<number>, op.at);
        if (op.field === "gain") c.gainTrack = next;
        else c.panTrack = next;
      }
      break;
    }
    case "key.toggle": {
      const loc = locate(d, op.clipId);
      const c = loc.clip;
      if (op.field === "transform") {
        const k = c.transform as Keyframed<Transform>;
        c.transform = op.keyframed
          ? (toKeyframed(k) as never)
          : ({ static: staticOf(k) } as never);
      } else if (isMediaClip(c)) {
        if (op.field === "gain") {
          if (op.keyframed) c.gainTrack = toKeyframed(c.gainTrack ?? { static: c.gain });
          else { if (c.gainTrack) c.gain = staticOf(c.gainTrack); delete c.gainTrack; }
        } else {
          if (op.keyframed) c.panTrack = toKeyframed(c.panTrack ?? { static: c.pan ?? 0 });
          else { if (c.panTrack) c.pan = staticOf(c.panTrack); delete c.panTrack; }
        }
      }
      break;
    }
    case "clip.slip": {
      const loc = locate(d, op.clipId);
      const c = loc.clip;
      if (!isMediaClip(c)) throw new Error("clip.slip: not a media clip");
      const delta = Math.round(op.delta * Math.abs(c.speed));
      c.sourceIn += delta;
      c.sourceOut += delta;
      break;
    }
    case "clip.link": {
      for (const id of op.clipIds) {
        const loc = findClip(d as Project, id);
        if (loc) loc.clip.linkId = op.linkId;
      }
      break;
    }
    case "clip.unlink": {
      for (const id of op.clipIds) {
        const loc = findClip(d as Project, id);
        if (loc) delete loc.clip.linkId;
      }
      break;
    }
    case "marker.add": {
      d.markers = d.markers ?? [];
      d.markers.push(op.marker as Draft<Marker>);
      d.markers.sort((a, b) => a.at - b.at);
      break;
    }
    case "marker.remove": {
      if (d.markers) {
        const i = d.markers.findIndex((m) => m.id === op.markerId);
        if (i >= 0) d.markers.splice(i, 1);
      }
      break;
    }
    case "marker.set": {
      const m = d.markers?.find((m) => m.id === op.markerId);
      if (m) Object.assign(m, op.patch);
      break;
    }
    case "clip.set": {
      const loc = locate(d, op.clipId);
      const c = loc.clip;
      const p = op.patch;
      if (p.enabled !== undefined) c.enabled = p.enabled;
      if (p.transform !== undefined) c.transform = p.transform as Draft<Clip["transform"]>;
      if (p.transitions !== undefined) c.transitions = p.transitions;
      if (p.flipH !== undefined) c.flipH = p.flipH;
      if (p.flipV !== undefined) c.flipV = p.flipV;
      if (p.masks !== undefined) c.masks = p.masks as Draft<Mask[]>;
      if (p.blend !== undefined) {
        if (p.blend === null) delete c.blend;
        else c.blend = p.blend;
      }
      if (p.motionBlur !== undefined) {
        if (p.motionBlur === null) delete c.motionBlur;
        else c.motionBlur = p.motionBlur;
      }
      if (isMediaClip(c)) {
        if (p.gain !== undefined) c.gain = p.gain;
        if (p.fadeIn !== undefined) c.fadeIn = p.fadeIn;
        if (p.fadeOut !== undefined) c.fadeOut = p.fadeOut;
        if (p.timeRemap !== undefined) {
          if (p.timeRemap === null) delete c.timeRemap;
          else c.timeRemap = p.timeRemap as Draft<Keyframed<TimeTicks>>;
        }
        if (p.audioFx !== undefined) {
          if (p.audioFx === null) delete c.audioFx;
          else c.audioFx = p.audioFx as Draft<AudioFx>;
        }
        if (c.kind === "video") {
          if (p.fit !== undefined) c.fit = p.fit;
          if (p.crop !== undefined) {
            if (p.crop === null) delete c.crop;
            else c.crop = p.crop as Draft<CropRect>;
          }
        }
      }
      if ((c.kind === "audio" || c.kind === "video") && p.pan !== undefined) c.pan = p.pan;
      if (c.kind === "text") {
        if (p.content !== undefined) c.content = p.content;
        if (p.textStyle) Object.assign(c.style, p.textStyle);
      }
      if (c.kind === "scene") {
        if (p.speed !== undefined) c.speed = p.speed;
        if (p.loop !== undefined) c.loop = p.loop;
        if (p.pingpong !== undefined) c.pingpong = p.pingpong;
        if (p.freezeAt !== undefined) {
          if (p.freezeAt === null) delete c.freezeAt;
          else c.freezeAt = p.freezeAt;
        }
        if (p.params !== undefined) c.params = p.params;
      }
      break;
    }
    case "transition.add": {
      const t = d.tracks.find((t) => t.id === op.trackId);
      if (!t) throw new Error("transition.add: unknown track");
      (t.transitions ??= []).push(op.transition as Draft<TrackTransition>);
      break;
    }
    case "transition.remove": {
      const t = d.tracks.find((t) => t.id === op.trackId);
      const i = t?.transitions?.findIndex((x) => x.id === op.transitionId) ?? -1;
      if (i >= 0) t!.transitions!.splice(i, 1);
      break;
    }
    case "transition.set": {
      const t = d.tracks.find((t) => t.id === op.trackId);
      const tr = t?.transitions?.find((x) => x.id === op.transitionId);
      if (tr) Object.assign(tr, op.patch);
      break;
    }
    case "effect.add": {
      const loc = locate(d, op.clipId);
      loc.clip.effects.push(op.effect as Draft<EffectInstance>);
      break;
    }
    case "effect.remove": {
      const loc = locate(d, op.clipId);
      const i = loc.clip.effects.findIndex((e) => e.id === op.effectId);
      if (i >= 0) loc.clip.effects.splice(i, 1);
      break;
    }
    case "effect.setParam": {
      const loc = locate(d, op.clipId);
      const e = loc.clip.effects.find((e) => e.id === op.effectId);
      if (e) e.params[op.key] = op.value;
      break;
    }
    case "effect.setData": {
      const loc = locate(d, op.clipId);
      const e = loc.clip.effects.find((e) => e.id === op.effectId);
      if (e) {
        if (op.data === undefined) delete e.data;
        else e.data = op.data;
      }
      break;
    }
  }
}

function locate(d: Draft<Project>, clipId: ClipId) {
  for (const t of d.tracks) {
    const i = t.clips.findIndex((c) => c.id === clipId);
    if (i >= 0) return { track: t, clip: t.clips[i]!, clipIndex: i };
  }
  throw new Error(`unknown clip ${clipId}`);
}

/** Split clip c at timeline time `at`; mutates c (left part) and returns the right part. */
function splitClip(c: Clip, at: TimeTicks, rightId: ClipId): Clip {
  const leftDur = at - c.start;
  const rightDur = c.start + c.duration - at;

  const right = JSON.parse(JSON.stringify(c)) as Clip;
  right.id = rightId;
  right.start = at;
  right.duration = rightDur;
  if (isMediaClip(c) && isMediaClip(right)) {
    const mid = sourceTimeAt(c, at);
    right.sourceIn = mid;
    right.sourceOut = c.sourceOut;
    c.sourceOut = mid;
    if (c.timeRemap) {
      right.timeRemap = sliceKeys(c.timeRemap, leftDur) as never;
      c.timeRemap = sliceKeys(c.timeRemap, 0, leftDur) as never;
    }
  }
  right.transform = sliceKeys(c.transform, leftDur) as never;
  c.transform = sliceKeys(c.transform, 0, leftDur) as never;
  c.duration = leftDur;
  return right;
}

// ---------------------------------------------------------------------------
// inverse computation (runs against pre-state)
// ---------------------------------------------------------------------------

function inverseOf(p: Project, op: Op): Op[] {
  switch (op.type) {
    case "asset.add":
      return [{ type: "asset.remove", assetId: op.asset.id }];
    case "asset.remove": {
      const a = p.assets[op.assetId];
      return a ? [{ type: "asset.add", asset: snapshot(a) }] : [];
    }
    case "asset.set": {
      const a = p.assets[op.assetId];
      if (!a) return [];
      const patch: AssetPatch = {};
      const rec = a as unknown as Record<string, unknown>;
      for (const k of Object.keys(op.patch) as (keyof AssetPatch)[]) {
        const v = rec[k];
        if (v !== undefined) (patch as Record<string, unknown>)[k] = v;
        else if (k === "proxyUrl") patch.proxyUrl = null; // undefined -> clear on undo
      }
      return [{ type: "asset.set", assetId: op.assetId, patch }];
    }
    case "project.set": {
      const patch: Partial<Project["settings"]> = {};
      for (const k of Object.keys(op.patch) as (keyof Project["settings"])[]) {
        (patch as Record<string, unknown>)[k] = p.settings[k];
      }
      return [{ type: "project.set", patch }];
    }
    case "track.add":
      return [{ type: "track.remove", trackId: op.track.id }];
    case "track.reorder": {
      const i = p.tracks.findIndex((t) => t.id === op.trackId);
      return i < 0 ? [] : [{ type: "track.reorder", trackId: op.trackId, index: i }];
    }
    case "track.remove": {
      const t = findTrack(p, op.trackId);
      if (!t) return [];
      return [
        { type: "track.add", track: snapshot(t) },
        // track.add appends at end; restoring index would need extra op — accept for now
      ];
    }
    case "track.set": {
      const t = findTrack(p, op.trackId);
      if (!t) return [];
      const patch: Partial<Pick<Track, "name" | "muted" | "locked">> = {};
      for (const k of Object.keys(op.patch) as (keyof typeof patch)[]) {
        (patch as Record<string, unknown>)[k] = t[k];
      }
      return [{ type: "track.set", trackId: op.trackId, patch }];
    }
    case "clip.add":
      return [{ type: "clip.remove", clipId: op.clip.id }];
    case "clip.remove": {
      const loc = findClip(p, op.clipId);
      if (!loc) return [];
      return [{ type: "clip.add", trackId: loc.track.id, clip: snapshot(loc.clip) }];
    }
    case "clip.replace": {
      const loc = findClip(p, op.clipId);
      return loc ? [{ type: "clip.replace", clipId: op.clipId, clip: snapshot(loc.clip) }] : [];
    }
    case "clip.move": {
      const loc = findClip(p, op.clipId);
      if (!loc) return [];
      const inv: Op = { type: "clip.move", clipId: op.clipId, start: loc.clip.start };
      if (op.trackId) inv.trackId = loc.track.id;
      return [inv];
    }
    case "clip.trim":
      return [{ type: "clip.trim", clipId: op.clipId, edge: op.edge, delta: -op.delta }];
    case "clip.split": {
      const loc = findClip(p, op.clipId);
      if (!loc) return [];
      const rightId = op.newClipId ?? "(generated)";
      // We must know the generated id at dispatch time — dispatcher injects it.
      void rightId;
      return [{ type: "clip.replace", clipId: op.clipId, clip: snapshot(loc.clip) }, { type: "clip.remove", clipId: "" }];
    }
    case "clip.setSpeed": {
      const loc = findClip(p, op.clipId);
      if (!loc || !isMediaClip(loc.clip)) return [];
      return [{ type: "clip.setSpeed", clipId: op.clipId, speed: loc.clip.speed }];
    }
    case "clip.set": {
      const loc = findClip(p, op.clipId);
      if (!loc) return [];
      return [{ type: "clip.replace", clipId: op.clipId, clip: snapshot(loc.clip) }];
    }
    case "clip.slip":
      return [{ type: "clip.slip", clipId: op.clipId, delta: -op.delta }];
    case "clip.link": {
      const inv: Op[] = [{ type: "clip.unlink", clipIds: op.clipIds }];
      // restore previous linkIds where clips already had one
      for (const id of op.clipIds) {
        const loc = findClip(p, id);
        if (loc?.clip.linkId) inv.push({ type: "clip.link", clipIds: [id], linkId: loc.clip.linkId });
      }
      return inv;
    }
    case "clip.unlink": {
      const inv: Op[] = [];
      for (const id of op.clipIds) {
        const loc = findClip(p, id);
        if (loc?.clip.linkId) inv.push({ type: "clip.link", clipIds: [id], linkId: loc.clip.linkId });
      }
      return inv;
    }
    case "marker.add":
      return [{ type: "marker.remove", markerId: op.marker.id }];
    case "marker.remove": {
      const m = p.markers?.find((m) => m.id === op.markerId);
      return m ? [{ type: "marker.add", marker: snapshot(m) }] : [];
    }
    case "marker.set": {
      const m = p.markers?.find((m) => m.id === op.markerId);
      if (!m) return [];
      const patch: Partial<Pick<Marker, "at" | "label" | "color">> = {};
      for (const k of Object.keys(op.patch) as (keyof typeof patch)[]) {
        if (m[k] !== undefined) (patch as Record<string, unknown>)[k] = m[k];
      }
      return [{ type: "marker.set", markerId: op.markerId, patch }];
    }
    case "effect.add":
      return [{ type: "effect.remove", clipId: op.clipId, effectId: op.effect.id }];
    case "effect.remove": {
      const loc = findClip(p, op.clipId);
      const e = loc?.clip.effects.find((e) => e.id === op.effectId);
      return loc && e ? [{ type: "effect.add", clipId: op.clipId, effect: snapshot(e) }] : [];
    }
    case "scene.upsert": {
      const old = p.scenes[op.scene.id];
      return old
        ? [{ type: "scene.upsert", scene: snapshot(old) }]
        : [{ type: "scene.remove", sceneId: op.scene.id }];
    }
    case "scene.remove": {
      const s = p.scenes[op.sceneId];
      return s ? [{ type: "scene.upsert", scene: snapshot(s) }] : [];
    }
    case "element.add":
      return [{ type: "element.remove", sceneId: op.sceneId, elementId: op.element.id }];
    case "element.remove": {
      const s = p.scenes[op.sceneId];
      const el = s && findElementIn(s.elements, op.elementId);
      return el ? [{ type: "element.add", sceneId: op.sceneId, element: snapshot(el) }] : [];
    }
    case "element.set": {
      const s = p.scenes[op.sceneId];
      const el = s && findElementIn(s.elements, op.elementId);
      if (!el) return [];
      const cur: ElementPatch = {
        name: el.name, enabled: el.enabled, start: el.start, end: el.end,
        transform: el.transform, locked: el.locked ?? false,
      };
      if (el.kind === "shape") {
        cur.fill = el.fill;
        cur.w = el.w;
        cur.h = el.h;
        cur.cornerRadius = el.cornerRadius ?? 0;
        cur.gradient = el.gradient ?? null; // null → undo clears it
      }
      if (el.kind === "text") {
        cur.content = el.content;
        cur.fontSize = el.style.fontSize;
        cur.color = el.style.color;
      }
      const patch: ElementPatch = {};
      for (const k of Object.keys(op.patch) as (keyof ElementPatch)[]) {
        if (cur[k] !== undefined) (patch as Record<string, unknown>)[k] = cur[k];
      }
      return [{ type: "element.set", sceneId: op.sceneId, elementId: op.elementId, patch }];
    }
    case "key.set":
    case "key.remove":
    case "key.toggle": {
      const loc = findClip(p, op.clipId);
      return loc ? [{ type: "clip.replace", clipId: op.clipId, clip: snapshot(loc.clip) }] : [];
    }
    case "effect.setParam": {
      const loc = findClip(p, op.clipId);
      const e = loc?.clip.effects.find((e) => e.id === op.effectId);
      const prev = e?.params[op.key];
      return prev !== undefined
        ? [{ type: "effect.setParam", clipId: op.clipId, effectId: op.effectId, key: op.key, value: prev }]
        : [];
    }
    case "effect.setData": {
      const loc = findClip(p, op.clipId);
      const e = loc?.clip.effects.find((e) => e.id === op.effectId);
      return e ? [{ type: "effect.setData", clipId: op.clipId, effectId: op.effectId, data: e.data === undefined ? undefined : snapshot(e.data) }] : [];
    }
    case "transition.add":
      return [{ type: "transition.remove", trackId: op.trackId, transitionId: op.transition.id }];
    case "transition.remove": {
      const t = p.tracks.find((t) => t.id === op.trackId);
      const tr = t?.transitions?.find((x) => x.id === op.transitionId);
      return tr ? [{ type: "transition.add", trackId: op.trackId, transition: snapshot(tr) }] : [];
    }
    case "transition.set": {
      const t = p.tracks.find((t) => t.id === op.trackId);
      const tr = t?.transitions?.find((x) => x.id === op.transitionId);
      if (!tr) return [];
      const patch: Partial<TrackTransition> = {};
      for (const k of Object.keys(op.patch) as (keyof TrackTransition)[]) {
        if (tr[k] !== undefined) (patch as Record<string, unknown>)[k] = tr[k];
      }
      return [{ type: "transition.set", trackId: op.trackId, transitionId: op.transitionId, patch }];
    }
  }
}

export function findElementIn(elements: SceneElement[], id: string): SceneElement | undefined {
  for (const el of elements) {
    if (el.id === id) return el;
    if (el.kind === "group") {
      const found = findElementIn(el.elements, id);
      if (found) return found;
    }
  }
  return undefined;
}

function removeElementFrom(elements: SceneElement[], id: string): boolean {
  const i = elements.findIndex((el) => el.id === id);
  if (i >= 0) {
    elements.splice(i, 1);
    return true;
  }
  return elements.some((el) => el.kind === "group" && removeElementFrom(el.elements, id));
}

/** Keys shifted so [from, to) of the source becomes the new key set starting at 0. */
function sliceKeys<T>(k: Keyframed<T>, from: TimeTicks, to?: TimeTicks): Keyframed<T> {
  if ("static" in k) return k;
  const keys = k.keys
    .filter((key) => key.at >= from && (to === undefined || key.at < to))
    .map((key) => ({ ...key, at: key.at - from }));
  return { keys };
}

function snapshot<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/**
 * Apply a user-intent batch of ops. Returns next project + inverse ops (for undo).
 * Ops in a batch apply in order; inverse ops are stored in reverse order.
 */
export function applyOps(project: Project, ops: Op[]): { next: Project; inverse: Op[]; resolved: Op[] } {
  // Fill in generated split ids up-front so inverses can reference them.
  const resolved = ops.map((op) =>
    op.type === "clip.split" && !op.newClipId ? { ...op, newClipId: newId("clip") } : op,
  );

  // Validate + capture inverses against the EVOLVING state so ops can depend
  // on earlier ops in the same batch (e.g., scene.upsert then clip.add).
  const inverse: Op[] = [];
  let cur = project;
  const perOp: Op[][] = [];
  for (const op of resolved) {
    assertValid(cur, op);
    perOp.push(inverseOf(cur, op));
    cur = produce(cur, (d) => applyOne(d, op));
  }
  for (let i = perOp.length - 1; i >= 0; i--) {
    for (const io of perOp[i]!) {
      if (io.type === "clip.remove" && io.clipId === "") {
        io.clipId = (resolved[i] as { newClipId: string }).newClipId;
      }
      inverse.push(io);
    }
  }
  return { next: cur, inverse, resolved };
}

/** Apply inverse/undo ops (already computed). Does not produce new inverses. */
export function applyRaw(project: Project, ops: Op[]): Project {
  return produce(project, (d) => {
    for (const op of ops) applyOne(d, op);
  });
}

export function makeVideoClip(input: {
  id?: ClipId;
  assetId: string;
  start: TimeTicks;
  sourceIn: TimeTicks;
  sourceOut: TimeTicks;
  speed?: number;
}): VideoClip {
  const speed = input.speed ?? 1;
  return {
    kind: "video",
    id: input.id ?? newId("clip"),
    assetId: input.assetId,
    start: input.start,
    duration: Math.round((input.sourceOut - input.sourceIn) / Math.abs(speed)),
    sourceIn: input.sourceIn,
    sourceOut: input.sourceOut,
    speed,
    gain: 1,
    transform: { static: { ...DEFAULT_TRANSFORM } },
    effects: [],
    enabled: true,
  };
}

export function makeTextClip(input: {
  id?: ClipId;
  start: TimeTicks;
  duration: TimeTicks;
  content: string;
}): TextClip {
  return {
    kind: "text",
    id: input.id ?? newId("clip"),
    start: input.start,
    duration: input.duration,
    content: input.content,
    style: { fontFamily: "sans-serif", fontSize: 64, color: "#ffffff", align: "center" },
    transform: { static: { ...DEFAULT_TRANSFORM } },
    effects: [],
    enabled: true,
  };
}

export function makeAudioClip(input: {
  id?: ClipId;
  assetId: string;
  start: TimeTicks;
  sourceIn: TimeTicks;
  sourceOut: TimeTicks;
  speed?: number;
}): AudioClip {
  const speed = input.speed ?? 1;
  return {
    kind: "audio",
    id: input.id ?? newId("clip"),
    assetId: input.assetId,
    start: input.start,
    duration: Math.round((input.sourceOut - input.sourceIn) / Math.abs(speed)),
    sourceIn: input.sourceIn,
    sourceOut: input.sourceOut,
    speed,
    gain: 1,
    pan: 0,
    transform: { static: { ...DEFAULT_TRANSFORM } },
    effects: [],
    enabled: true,
  };
}

export function makeScene(input: { id?: SceneId; name?: string; duration: TimeTicks }): Scene {
  return { id: input.id ?? newId("scene"), name: input.name ?? "Scene", duration: input.duration, elements: [] };
}

export function makeShapeElement(input: Partial<ShapeElement> & { shape?: ShapeElement["shape"] }): ShapeElement {
  return {
    kind: "shape",
    id: input.id ?? newId("el"),
    name: input.name ?? "Shape",
    start: input.start ?? 0,
    end: input.end ?? 9_007_199_254_740_991 / 2,
    shape: input.shape ?? "rect",
    fill: input.fill ?? "#4f8cff",
    w: input.w ?? 400,
    h: input.h ?? 300,
    transform: input.transform ?? { static: { ...DEFAULT_TRANSFORM } },
    enabled: input.enabled ?? true,
    ...(input.cornerRadius !== undefined ? { cornerRadius: input.cornerRadius } : {}),
    ...(input.gradient !== undefined ? { gradient: input.gradient } : {}),
    ...(input.locked !== undefined ? { locked: input.locked } : {}),
    ...(input.mask !== undefined ? { mask: input.mask } : {}),
    ...(input.blend !== undefined ? { blend: input.blend } : {}),
    ...(input.effects !== undefined ? { effects: input.effects } : {}),
  };
}

export function makeSceneTextElement(input: Partial<SceneTextElement> & { content: string }): SceneTextElement {
  return {
    kind: "text",
    id: input.id ?? newId("el"),
    name: input.name ?? "Text",
    start: input.start ?? 0,
    end: input.end ?? 9_007_199_254_740_991 / 2,
    content: input.content,
    style: input.style ?? { fontFamily: "sans-serif", fontSize: 96, color: "#ffffff", align: "center" },
    transform: input.transform ?? { static: { ...DEFAULT_TRANSFORM } },
    enabled: input.enabled ?? true,
    ...(input.animators !== undefined ? { animators: input.animators } : {}),
    ...(input.locked !== undefined ? { locked: input.locked } : {}),
    ...(input.mask !== undefined ? { mask: input.mask } : {}),
    ...(input.blend !== undefined ? { blend: input.blend } : {}),
    ...(input.effects !== undefined ? { effects: input.effects } : {}),
  };
}

export function makeSceneClip(input: { id?: ClipId; sceneId: SceneId; start: TimeTicks; duration: TimeTicks }): SceneClip {
  return {
    kind: "scene",
    id: input.id ?? newId("clip"),
    sceneId: input.sceneId,
    start: input.start,
    duration: input.duration,
    transform: { static: { ...DEFAULT_TRANSFORM } },
    effects: [],
    enabled: true,
  };
}

export function makeAdjustmentClip(input: { id?: ClipId; start: TimeTicks; duration: TimeTicks }): AdjustmentClip {
  return {
    kind: "adjustment",
    id: input.id ?? newId("clip"),
    start: input.start,
    duration: input.duration,
    transform: { static: { ...DEFAULT_TRANSFORM } },
    effects: [],
    enabled: true,
  };
}
