import {
  sample, staticOf, ticks, type Project, type Scene, type SceneElement,
  type TimeTicks, type Transform,
} from "@aiedit/core";
import type { ArtCritique, ArtIssue } from "./types.js";

/**
 * critiqueMotion — deterministic artistic review of generated scenes.
 * Samples transforms across TIME (not isolated frames): overlap windows,
 * entrance eases, reveal pacing, palette discipline, density.
 */

const EASE_OUT = { kind: "bezier", cx1: 0, cy1: 0, cx2: 0.58, cy2: 1 } as const;

interface TextBox { el: SceneElement; x: number; y: number; halfH: number }

function textHalfHeight(el: SceneElement): number {
  return el.kind === "text" ? el.style.fontSize * 0.6 : 0;
}

function posAt(el: SceneElement, t: TimeTicks): Transform {
  const local = Math.max(0, t - el.start) as TimeTicks;
  return sample(el.transform, local);
}

export function critiqueMotion(
  scenes: { sceneId: string; scene: Scene }[],
  opts: { width: number; height: number; palette?: { base: string; accent: string; muted: string }; paletteTolerance?: boolean } = { width: 1920, height: 1080 },
): ArtCritique {
  const issues: ArtIssue[] = [];
  let elementCount = 0;
  let sampledTimes = 0;

  for (const { sceneId, scene } of scenes) {
    const els = scene.elements.filter((e) => e.enabled);

    // ---------- sample at several temporal positions (not one frame) ------
    const nSamples = Math.min(6, Math.max(3, Math.floor(ticks.toSeconds(scene.duration))));
    for (let s = 0; s < nSamples; s++) {
      const t = Math.round(((s + 0.5) / nSamples) * scene.duration) as TimeTicks;
      sampledTimes++;
      const visible = els.filter((e) => t >= e.start && t < e.end);
      // density: too many simultaneous elements fragments the read
      if (visible.length > 8) {
        issues.push({
          category: "composition", severity: "warn", sceneId, at: t,
          message: `${visible.length} elements visible at ${ticks.toSeconds(t).toFixed(1)}s — frame reads busy`,
          principle: "composition-hierarchy",
          suggestion: "stagger more entrances or let earlier elements exit",
          autoFixable: false,
        });
      }
      // text-on-text collision at this instant
      const boxes = visible
        .filter((e) => e.kind === "text")
        .map((e) => {
          const tr = posAt(e, t);
          return { el: e, x: tr.x, y: tr.y, halfH: textHalfHeight(e) };
        });
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i]!, b = boxes[j]!;
          const dy = Math.abs(a.y - b.y);
          if (dy < (a.halfH + b.halfH) * 0.8 && Math.abs(a.x - b.x) < 1) {
            issues.push({
              category: "composition", severity: "error", sceneId, at: t,
              elementId: a.el.id,
              message: `"${(a.el as { content?: string }).content}" and "${(b.el as { content?: string }).content}" overlap at ${ticks.toSeconds(t).toFixed(1)}s`,
              principle: "composition-hierarchy",
              suggestion: "separate vertically by ≥ one line height or stagger their windows",
              autoFixable: true,
            });
          }
        }
      }
    }

    for (const el of els) {
      elementCount++;
      const dur = el.end - el.start;

      // ---------- entrance ease discipline -------------------------------
      if ("keys" in el.transform) {
        const keys = el.transform.keys;
        for (let k = 0; k < keys.length - 1; k++) {
          const a = keys[k]!, b = keys[k + 1]!;
          const isEntrance = b.value.opacity > (a.value.opacity ?? 1) - 0.01
            && (a.value.opacity === 0 || a.value.scaleX !== b.value.scaleX || a.value.y !== b.value.y);
          if (isEntrance && a.ease.kind === "linear" && b.at - a.at > ticks.fromSeconds(0.25)) {
            issues.push({
              category: "easing", severity: "warn", sceneId, elementId: el.id,
              at: el.start + a.at,
              message: `${el.name}: long linear entrance (${ticks.toSeconds(b.at - a.at).toFixed(1)}s) reads mechanical`,
              principle: "easing-curves",
              suggestion: "ease-out (bezier 0,0,0.58,1) or a spring for the landing",
              autoFixable: true,
            });
            break;
          }
        }
      }

      // ---------- text animator pacing ------------------------------------
      if (el.kind === "text" && el.animators?.length) {
        for (const an of el.animators) {
          const revealTicks = (an.range[1] - an.range[0]) * dur;
          if (revealTicks < ticks.fromSeconds(0.3)) {
            issues.push({
              category: "timing", severity: "warn", sceneId, elementId: el.id,
              at: el.start,
              message: `${el.name}: reveal occupies ${ticks.toSeconds(revealTicks).toFixed(2)}s — too fast to read`,
              principle: "timing-spacing",
              suggestion: "widen animator range so the reveal spans ≥0.3s",
              autoFixable: false,
            });
          }
          if (an.range[1] > 0.6) {
            issues.push({
              category: "timing", severity: "warn", sceneId, elementId: el.id,
              at: el.start + Math.round(an.range[1] * dur),
              message: `${el.name}: reveal finishes at ${(an.range[1] * 100).toFixed(0)}% of its window — lands late`,
              principle: "timing-spacing",
              suggestion: "compress the range so the text settles in the first half of its window",
              autoFixable: false,
            });
          }
        }
      }

      // ---------- type hierarchy + readability ----------------------------
      if (el.kind === "text") {
        if (el.style.fontSize < 24) {
          issues.push({
            category: "typography", severity: "warn", sceneId, elementId: el.id,
            message: `${el.name}: fontSize ${el.style.fontSize}px — below readable floor`,
            principle: "typography-layout",
            suggestion: `raise to ≥ ${Math.max(28, Math.round(opts.height / 26))}px`,
            autoFixable: true,
          });
        }
        if (el.content.length > 60) {
          issues.push({
            category: "typography", severity: "warn", sceneId, elementId: el.id,
            message: `${el.name}: ${el.content.length} chars — likely overflows at its size`,
            principle: "typography-layout",
            suggestion: "split into multiple elements or shorten the line",
            autoFixable: false,
          });
        }
      }

      // ---------- palette discipline ---------------------------------------
      const color = el.kind === "shape" ? el.fill : el.kind === "text" ? el.style.color : null;
      if (color && opts.palette) {
        const allowed = new Set([opts.palette.base, opts.palette.accent, opts.palette.muted, "#ffffff", "#fff"]);
        if (!allowed.has(color.toLowerCase())) {
          issues.push({
            category: "consistency", severity: "warn", sceneId, elementId: el.id,
            message: `${el.name} uses ${color} outside the declared palette`,
            principle: "color-theory",
            suggestion: `remap to base/accent/muted or extend the palette deliberately`,
            autoFixable: true,
          });
        }
      }
    }
  }

  return {
    ok: !issues.some((i) => i.severity === "error"),
    issues,
    inspected: {
      scenes: scenes.length,
      elements: elementCount,
      sampledTimes,
      renderedFrames: 0, // visual pass fills this when a renderer is wired
    },
  };
}

/**
 * planMotionRevision — deterministic fixes for autoFixable issues.
 * Emits element.set ops only (the patchable surface); anything else is
 * reported for manual handling.
 */
export function planMotionRevision(
  project: Project,
  issues: ArtIssue[],
): { ops: import("@aiedit/core").Op[]; skipped: string[] } {
  const ops: import("@aiedit/core").Op[] = [];
  const skipped: string[] = [];

  for (const issue of issues) {
    if (!issue.autoFixable || !issue.sceneId || !issue.elementId) { skipped.push(issue.message); continue; }
    const scene = project.scenes[issue.sceneId];
    const el = scene?.elements.find((e) => e.id === issue.elementId);
    if (!el) { skipped.push(`element ${issue.elementId} not found`); continue; }

    if (issue.category === "composition" && el.kind === "text") {
      // vertical separation: shift this text away from the nearest same-x
      // text visible at the issue's sampled time (whole-track shift so a
      // keyframed entrance keeps its motion)
      const at = (issue.at ?? el.start) as TimeTicks;
      const tr = posAt(el, at);
      const halfH = textHalfHeight(el);
      const conflict = scene!.elements
        .filter((o) => o !== el && o.enabled && o.kind === "text" && at >= o.start && at < o.end)
        .map((o) => ({ o, tr: posAt(o, at) }))
        .filter((x) => Math.abs(x.tr.x - tr.x) < 1)
        .sort((x, y) => Math.abs(x.tr.y - tr.y) - Math.abs(y.tr.y - tr.y))[0];
      if (!conflict) { skipped.push(issue.message); continue; }
      const need = (halfH + textHalfHeight(conflict.o)) * 0.8 + 4;
      const delta = (tr.y >= conflict.tr.y ? 1 : -1) * Math.max(0, need - Math.abs(conflict.tr.y - tr.y));
      if (delta === 0) { skipped.push(issue.message); continue; }
      const transform = "keys" in el.transform
        ? { keys: el.transform.keys.map((k) => ({ ...k, value: { ...k.value, y: k.value.y + delta } })) }
        : { static: { ...el.transform.static, y: el.transform.static.y + delta } };
      ops.push({ type: "element.set", sceneId: issue.sceneId, elementId: el.id, patch: { transform } });
      continue;
    }
    if (issue.category === "easing" && "keys" in el.transform) {
      const tf = el.transform;
      const keys = tf.keys.map((k, i) =>
        i === tf.keys.length - 1 ? k : { ...k, ease: EASE_OUT });
      ops.push({ type: "element.set", sceneId: issue.sceneId, elementId: el.id, patch: { transform: { keys } } });
      continue;
    }
    if (issue.category === "typography" && el.kind === "text" && el.style.fontSize < 24) {
      ops.push({ type: "element.set", sceneId: issue.sceneId, elementId: el.id, patch: { fontSize: 32 } });
      continue;
    }
    if (issue.category === "consistency" && el.kind === "text") {
      ops.push({ type: "element.set", sceneId: issue.sceneId, elementId: el.id, patch: { color: "#ffffff" } });
      continue;
    }
    skipped.push(issue.message);
  }
  return { ops, skipped };
}
