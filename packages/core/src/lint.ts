import type { Clip, EaseSpec, Keyframed, Project, Scene, SceneElement, Transform } from "./model.js";
import { clipEnd } from "./query.js";
import { getPropSpec, validatePropValue } from "./schema.js";
import type { TimeTicks } from "./time.js";

/**
 * Phase 7 — technical linter.
 *
 * Deterministic, pure structural checks over a Project — distinct from the
 * artistic critic (motion) and the rendered review (agent/review.ts):
 *   schema       — values outside the capability schema
 *   keyframes    — malformed/unsorted/out-of-window key tracks
 *   timing       — bad durations, source ranges, freezes, markers
 *   unsupported  — props/params the renderer can't honour
 *   overflow     — scene elements spilling past scene duration
 *   conflict     — same-track overlaps, duplicate/broken transitions
 *   export       — features the export pipeline can't express
 */
export type LintCategory = "schema" | "keyframes" | "timing" | "unsupported" | "overflow" | "conflict" | "export";

export interface LintIssue {
  category: LintCategory;
  severity: "warn" | "error";
  message: string;
  at?: TimeTicks;
  clipId?: string;
  elementId?: string;
}

const KNOWN_EASES = new Set(["linear", "hold", "bezier", "spring"]);

/** Effect types the Canvas2D scene renderer can express via ctx.filter —
 *  wheels/curves/LUT/chroma/sharpen/vignette are compositor-only and are
 *  silently dropped on scene elements, so lint must surface that. */
const ELEMENT_CSS_EFFECTS = new Set(["color.basic", "style.grayscale", "color.hsl"]);

function lintKeyframed(k: Keyframed<Transform>, window: TimeTicks, out: LintIssue[], where: { clipId?: string; elementId?: string }): void {
  if ("static" in k) return;
  let prev = -1;
  const seen = new Set<number>();
  for (const key of k.keys) {
    if (key.at < 0 || key.at > window) {
      out.push({ category: "keyframes", severity: "warn", message: `key at ${key.at} outside clip window [0,${window}]`, at: key.at, ...where });
    }
    if (key.at < prev) {
      out.push({ category: "keyframes", severity: "error", message: "keyframe track not sorted ascending", at: key.at, ...where });
    }
    if (seen.has(key.at)) {
      out.push({ category: "keyframes", severity: "warn", message: `duplicate keyframe at ${key.at}`, at: key.at, ...where });
    }
    seen.add(key.at);
    prev = key.at;
    const ease = key.ease as EaseSpec | undefined;
    if (ease && !KNOWN_EASES.has((ease as { kind: string }).kind)) {
      out.push({ category: "keyframes", severity: "error", message: `unknown ease "${(ease as { kind: string }).kind}"`, at: key.at, ...where });
    }
  }
}

function lintElements(scene: Scene, els: SceneElement[], out: LintIssue[], path: string, opts: { knownEffects?: readonly string[] }): void {
  for (const el of els) {
    const tag = `${path}/${el.id}`;
    if (el.start >= el.end) {
      out.push({ category: "timing", severity: "error", message: `element "${el.name}" has empty window`, elementId: el.id });
    }
    if (el.end > scene.duration) {
      out.push({ category: "overflow", severity: "warn", message: `element "${el.name}" ends ${el.end - scene.duration} ticks past scene duration`, elementId: el.id });
    }
    lintKeyframed(el.transform, el.end - el.start, out, { elementId: el.id });
    for (const fx of el.effects ?? []) {
      if (!fx.enabled) continue;
      if (opts.knownEffects && !opts.knownEffects.includes(fx.type)) {
        out.push({ category: "unsupported", severity: "error", message: `element "${el.name}": unknown effect "${fx.type}"`, elementId: el.id });
      } else if (!ELEMENT_CSS_EFFECTS.has(fx.type)) {
        out.push({ category: "unsupported", severity: "warn", message: `element "${el.name}": effect "${fx.type}" can't render on scene elements (compositor-only) — ignored in preview`, elementId: el.id });
      }
    }
    if (el.kind === "group") lintElements(scene, el.elements, out, tag, opts);
  }
}

function lintSceneClip(clip: Clip & { kind: "scene" }, p: Project, out: LintIssue[]): void {
  const scene = p.scenes[clip.sceneId];
  if (!scene) {
    out.push({ category: "timing", severity: "error", message: `scene clip references missing scene ${clip.sceneId}`, clipId: clip.id });
    return;
  }
  if (clip.speed !== undefined && clip.speed <= 0) {
    out.push({ category: "timing", severity: "error", message: "scene speed must be > 0", clipId: clip.id });
  }
  if (clip.pingpong && !clip.loop) {
    out.push({ category: "unsupported", severity: "warn", message: "pingpong has no effect without loop", clipId: clip.id });
  }
  if (clip.freezeAt !== undefined && clip.freezeAt >= scene.duration) {
    out.push({ category: "timing", severity: "warn", message: `freezeAt ${clip.freezeAt} past scene end (${scene.duration}) — freezes on the last frame`, clipId: clip.id });
  }
  // param overrides must address real elements + real props
  for (const [key, value] of Object.entries(clip.params ?? {})) {
    const dot = key.lastIndexOf(".");
    const elId = dot > 0 ? key.slice(0, dot) : "";
    const prop = dot > 0 ? key.slice(dot + 1) : "";
    const el = elId ? findEl(scene.elements, elId) : undefined;
    if (!el) {
      out.push({ category: "unsupported", severity: "warn", message: `param "${key}" targets unknown element`, clipId: clip.id });
      continue;
    }
    const targets = el.kind === "shape" ? ["transform", "shape"]
      : el.kind === "text" ? ["transform", "textStyle"]
      : el.kind === "emitter" ? ["transform", "particle"]
      : ["transform"];
    const spec = targets.map((t) => getPropSpec(t, prop)).find(Boolean);
    if (!spec) {
      out.push({ category: "unsupported", severity: "warn", message: `param "${key}": "${prop}" not overridable on ${el.kind}`, clipId: clip.id, elementId: elId });
      continue;
    }
    for (const i of validatePropValue(spec, value)) {
      out.push({ category: "schema", severity: "error", message: `param "${key}": ${i.message}`, clipId: clip.id, elementId: elId });
    }
  }
}

function findEl(els: SceneElement[], id: string): SceneElement | undefined {
  for (const el of els) {
    if (el.id === id) return el;
    if (el.kind === "group") {
      const f = findEl(el.elements, id);
      if (f) return f;
    }
  }
  return undefined;
}

/** Lint a project. `opts.knownEffects` = EFFECT_REGISTRY keys (from engine). */
export function lintProject(p: Project, opts: { knownEffects?: readonly string[] } = {}): LintIssue[] {
  const out: LintIssue[] = [];

  for (const m of p.markers ?? []) {
    if (m.at < 0) out.push({ category: "timing", severity: "warn", message: `marker "${m.label ?? m.id}" before 0`, at: m.at });
  }

  for (const scene of Object.values(p.scenes)) {
    if (scene.duration <= 0) out.push({ category: "timing", severity: "error", message: `scene ${scene.id} has no duration` });
    lintElements(scene, scene.elements, out, scene.id, opts);
  }

  for (const track of p.tracks) {
    // same-track overlap (sorted sweep)
    const sorted = [...track.clips].sort((a, b) => a.start - b.start);
    let cursor = -Infinity;
    for (const c of sorted) {
      if (c.start < cursor) {
        out.push({ category: "conflict", severity: "error", message: `clip ${c.id} overlaps previous clip on ${track.id}`, at: c.start, clipId: c.id });
      }
      cursor = Math.max(cursor, clipEnd(c));
    }

    // first-class transitions
    const seenPairs = new Set<string>();
    for (const tr of track.transitions ?? []) {
      const a = track.clips.find((c) => c.id === tr.aId);
      const b = track.clips.find((c) => c.id === tr.bId);
      const pair = `${tr.aId}->${tr.bId}`;
      if (seenPairs.has(pair)) out.push({ category: "conflict", severity: "error", message: `duplicate transition ${pair}` });
      seenPairs.add(pair);
      if (!a || !b) {
        out.push({ category: "conflict", severity: "error", message: `transition ${tr.id} references missing clip(s)` });
        continue;
      }
      if (a.start >= b.start) out.push({ category: "conflict", severity: "error", message: `transition ${tr.id}: aId must precede bId` });
      if (a.kind === "audio" || b.kind === "audio") {
        out.push({ category: "unsupported", severity: "warn", message: `transition ${tr.id} on audio clips — transitions render on visual tracks only` });
      }
      if (b.start + tr.duration > clipEnd(b)) {
        out.push({ category: "conflict", severity: "warn", message: `transition ${tr.id} window outlives destination clip`, at: b.start });
      }
      if (clipEnd(a) > b.start + tr.duration) {
        out.push({ category: "conflict", severity: "warn", message: `transition ${tr.id} window ends before source clip's tail — blend truncated`, at: b.start });
      }
    }

    for (const clip of track.clips) {
      if (clip.duration <= 0) out.push({ category: "timing", severity: "error", message: `clip ${clip.id} has no duration`, clipId: clip.id });
      if (clip.start < 0) out.push({ category: "timing", severity: "error", message: `clip ${clip.id} starts before 0`, clipId: clip.id });

      lintKeyframed(clip.transform, clip.duration, out, { clipId: clip.id });

      if (clip.kind === "video" || clip.kind === "audio") {
        if (clip.sourceOut <= clip.sourceIn) out.push({ category: "timing", severity: "error", message: `clip ${clip.id}: sourceOut ≤ sourceIn`, clipId: clip.id });
        if (clip.speed === 0) out.push({ category: "timing", severity: "error", message: `clip ${clip.id}: speed 0`, clipId: clip.id });
        const assetDur = p.assets[clip.assetId]?.durationTicks;
        if (assetDur !== undefined && clip.sourceOut > assetDur) {
          out.push({ category: "timing", severity: "warn", message: `clip ${clip.id}: sourceOut past asset duration`, clipId: clip.id });
        }
        if (clip.fadeIn !== undefined && clip.fadeOut !== undefined && clip.fadeIn + clip.fadeOut > clip.duration) {
          out.push({ category: "timing", severity: "warn", message: `clip ${clip.id}: fadeIn+fadeOut exceeds duration`, clipId: clip.id });
        }
      }
      if (clip.kind === "scene") lintSceneClip(clip, p, out);

      // effects: registry membership (unsupported) + schema ranges (schema)
      for (const fx of clip.effects) {
        if (opts.knownEffects && !opts.knownEffects.includes(fx.type)) {
          out.push({ category: "unsupported", severity: "error", message: `clip ${clip.id}: unknown effect "${fx.type}"`, clipId: clip.id });
          continue;
        }
        for (const [k, v] of Object.entries(fx.params)) {
          const spec = getPropSpec(`effect.${fx.type}`, k);
          if (!spec) {
            out.push({ category: "unsupported", severity: "warn", message: `clip ${clip.id}: effect ${fx.type} has no "${k}" param`, clipId: clip.id });
            continue;
          }
          for (const i of validatePropValue(spec, v)) {
            out.push({ category: "schema", severity: "error", message: `clip ${clip.id}: ${fx.type}.${k} ${i.message}`, clipId: clip.id });
          }
        }
      }
    }
  }
  return out;
}

/** Compact rollup for tool responses. */
export function lintSummary(issues: LintIssue[]): Record<LintCategory, number> {
  const out = {} as Record<LintCategory, number>;
  for (const c of ["schema", "keyframes", "timing", "unsupported", "overflow", "conflict", "export"] as const) out[c] = 0;
  for (const i of issues) out[i.category]++;
  return out;
}
