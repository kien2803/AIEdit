import {
  applyOps, findClip, findElementIn, getPropSpec, propsForTarget, staticOf, ticks,
  validatePropValue,
  type Clip, type EaseSpec, type Op, type Project, type SceneElement, type TimeTicks, type TrackTransition, type Transform,
} from "@aiedit/core";
import type { AgentContext, AgentMode, ArgSchema, ToolDef, ToolResult } from "./types.js";

/**
 * Phase 6 — Agent Editing SDK verbs.
 *
 * Thin, structured layer over the Core Operation System: every verb validates
 * against the shared capability schema (P1), is undoable via stored inverses,
 * and returns a structured result — never a bare string.
 */

const ok = (summary: string, data?: unknown): ToolResult => ({ ok: true, summary, ...(data !== undefined ? { data } : {}) });
const fail = (summary: string, data?: unknown): ToolResult => ({ ok: false, summary, ...(data !== undefined ? { data } : {}) });
const T = (s: ArgSchema["type"], extra: Partial<ArgSchema> = {}): ArgSchema => ({ type: s, ...extra });
const REQ = (s: ArgSchema["type"], extra: Partial<ArgSchema> = {}): ArgSchema => ({ type: s, required: true, ...extra });
const TICKS = REQ("integer", { min: 0, description: "integer ticks, 90000/s" });

// ---------------------------------------------------------------------------
// commit/rollback transactions — inverses captured at commit time
// ---------------------------------------------------------------------------

interface TxRecord { ops: Op[]; inverse: Op[]; label: string }
const TX = new Map<string, TxRecord>();
let txSeq = 0;

/** Visible for tests — forgets all recorded transactions. */
export function resetTransactions(): void {
  TX.clear();
  txSeq = 0;
}

// ---------------------------------------------------------------------------
// addressing helpers
// ---------------------------------------------------------------------------

function findElement(project: Project, sceneId: string, elementId: string): SceneElement | undefined {
  const scene = project.scenes[sceneId];
  return scene ? findElementIn(scene.elements, elementId) : undefined;
}

/** Which schema target owns `prop` for a given element kind. */
function elementPropTarget(el: SceneElement, prop: string): string | null {
  const candidates = el.kind === "shape" ? ["transform", "shape"]
    : el.kind === "text" ? ["transform", "textStyle"]
    : el.kind === "footage" ? ["transform"]
    : el.kind === "emitter" ? ["transform", "particle"]
    : ["transform", "elementTiming"];
  for (const t of candidates) {
    if (getPropSpec(t, prop)) return t;
  }
  return null;
}

// ---------------------------------------------------------------------------
// tools
// ---------------------------------------------------------------------------

export function sdkTools(): ToolDef[] {
  const tools: ToolDef[] = [];

  tools.push({
    name: "inspect_composition",
    description: "Structural detail of one composition: a SceneClip (composition-time controls, param overrides) or a scene's element tree with timing + animatable props.",
    permission: "read",
    args: {
      clipId: T("string", { description: "scene clip id — inspect its composition state" }),
      sceneId: T("string", { description: "scene id — inspect the shared scene definition" }),
    },
    run: async (ctx, a) => {
      const p = ctx.getProject();
      const clipId = a["clipId"] as string | undefined;
      const sceneId = (a["sceneId"] as string | undefined)
        ?? (clipId ? (findClip(p, clipId)?.clip.kind === "scene" ? (findClip(p, clipId)!.clip as { sceneId: string }).sceneId : undefined) : undefined);
      if (!sceneId) return fail("pass clipId (of a scene clip) or sceneId");
      const scene = p.scenes[sceneId];
      if (!scene) return fail(`unknown scene ${sceneId}`);
      const elements = (function walk(els: SceneElement[], depth: number): unknown[] {
        return els.map((el) => ({
          id: el.id, kind: el.kind, name: el.name, depth,
          startSec: +ticks.toSeconds(el.start).toFixed(2), endSec: +ticks.toSeconds(el.end).toFixed(2),
          enabled: el.enabled,
          props: propsForTarget(elementPropTarget(el, "") ?? "transform").map((s) => s.id),
          ...(el.kind === "group" ? { children: walk(el.elements, depth + 1) } : {}),
        }));
      })(scene.elements, 0);
      const clip = clipId ? findClip(p, clipId)?.clip : undefined;
      return ok(`scene ${sceneId}: ${elements.length} top-level elements`, {
        sceneId, durationSec: +ticks.toSeconds(scene.duration).toFixed(2), elements,
        ...(clip?.kind === "scene" ? {
          instance: { speed: clip.speed ?? 1, loop: !!clip.loop, pingpong: !!clip.pingpong, freezeAt: clip.freezeAt, params: clip.params ?? {} },
        } : {}),
      });
    },
  });

  tools.push({
    name: "inspect_element",
    description: "Typed detail of one clip or scene element: current values + PropSpec constraints (min/max/step/enum/keyframable) per editable property.",
    permission: "read",
    args: {
      clipId: T("string"),
      sceneId: T("string"),
      elementId: T("string", { description: "requires sceneId" }),
    },
    run: async (ctx, a) => {
      const p = ctx.getProject();
      const sceneId = a["sceneId"] as string | undefined;
      const elementId = a["elementId"] as string | undefined;
      if (sceneId && elementId) {
        const el = findElement(p, sceneId, elementId);
        if (!el) return fail(`unknown element ${elementId} in ${sceneId}`);
        const target = el.kind === "shape" ? "shape" : el.kind === "text" ? "textStyle" : "transform";
        const specs = [...propsForTarget("transform"), ...propsForTarget(target), ...propsForTarget("elementTiming")];
        return ok(`element ${el.id} (${el.kind})`, {
          kind: el.kind, name: el.name, start: el.start, end: el.end,
          transform: "static" in el.transform ? el.transform.static : { keys: el.transform.keys.length },
          specs: specs.map((s) => ({ id: s.id, type: s.type, min: s.min, max: s.max, keyframable: s.keyframable })),
        });
      }
      const clipId = a["clipId"] as string | undefined;
      if (!clipId) return fail("pass clipId or sceneId+elementId");
      const loc = findClip(p, clipId);
      if (!loc) return fail(`unknown clip ${clipId}`);
      const c = loc.clip;
      const target = c.kind === "text" ? "textStyle" : c.kind === "scene" ? "sceneClip" : "clip";
      return ok(`clip ${c.id} (${c.kind})`, {
        kind: c.kind, start: c.start, duration: c.duration, enabled: c.enabled,
        specs: [...propsForTarget("transform"), ...propsForTarget(target)].map((s) => ({
          id: s.id, type: s.type, min: s.min, max: s.max, step: s.step, unit: s.unit, options: s.options, keyframable: s.keyframable,
        })),
      });
    },
  });

  tools.push({
    name: "can_apply",
    description: "Dry-run a batch of ops against current state — per-op validity, resolved op list (generated ids), touched clip/track ids. Mutates nothing.",
    permission: "read",
    args: { ops: REQ("array", { items: T("object") }) },
    run: async (ctx, a) => {
      const p = ctx.getProject();
      const ops = a["ops"] as Op[];
      try {
        const { next, resolved } = applyOps(p, ops);
        const touched = collectTouchedIds(next, p, resolved);
        return ok(`${resolved.length} op(s) valid`, { resolved, touched });
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
    },
  });

  tools.push({
    name: "set_property",
    description: "Schema-validated single-property write. Address: {clipId} for clip props (gain, pan, fades, fit, scene speed/loop/freeze/params, text), {transitionId+trackId} for A/B transitions, {sceneId+elementId} for scene elements.",
    permission: "edit",
    args: {
      prop: REQ("string"),
      value: REQ("string", { description: "value as string; numbers/booleans/coords are parsed — pass JSON for objects" }),
      clipId: T("string"),
      trackId: T("string"),
      transitionId: T("string"),
      sceneId: T("string"),
      elementId: T("string"),
    },
    run: async (ctx, a, mode) => {
      const p = ctx.getProject();
      const prop = a["prop"] as string;
      const value = parseValue(a["value"] as string);

      // scene element
      if (a["sceneId"] && a["elementId"]) {
        const el = findElement(p, a["sceneId"] as string, a["elementId"] as string);
        if (!el) return fail(`unknown element ${a["elementId"]}`);
        const target = elementPropTarget(el, prop);
        if (!target) return fail(`prop "${prop}" not editable on ${el.kind} — try: ${editableProps(el).join(", ")}`);
        const issues = validatePropValue(getPropSpec(target, prop)!, value);
        if (issues.length) return fail(`${prop}: ${issues[0]!.message}`);
        const patch = elementPatchFor(el, prop, value);
        if (!patch) return fail(`prop "${prop}" cannot be written via element.set`);
        return commitOrPropose(ctx, mode, [{ type: "element.set", sceneId: a["sceneId"] as string, elementId: el.id, patch }], `set ${el.id}.${prop}`);
      }

      // track transition
      if (a["transitionId"]) {
        const track = p.tracks.find((t) => t.id === a["trackId"]) ?? p.tracks.find((t) => t.transitions?.some((x) => x.id === a["transitionId"]));
        const tr = track?.transitions?.find((x) => x.id === a["transitionId"]);
        if (!track || !tr) return fail(`unknown transition ${a["transitionId"]}`);
        const spec = getPropSpec("trackTransition", prop);
        if (!spec) return fail(`prop "${prop}" not a transition property — try: duration, timing, presentation`);
        const issues = validatePropValue(spec, value);
        if (issues.length) return fail(`${prop}: ${issues[0]!.message}`);
        return commitOrPropose(ctx, mode, [{ type: "transition.set", trackId: track.id, transitionId: tr.id, patch: { [prop]: value } }], `set transition.${prop}`);
      }

      // clip
      const clipId = a["clipId"] as string | undefined;
      if (!clipId) return fail("pass clipId, transitionId, or sceneId+elementId");
      const loc = findClip(p, clipId);
      if (!loc) return fail(`unknown clip ${clipId}`);
      const built = clipPatchFor(loc.clip, prop, value);
      if ("error" in built) return fail(built.error);
      return commitOrPropose(ctx, mode, [{ type: "clip.set", clipId, patch: built.patch }], `set ${clipId}.${prop}`);
    },
  });

  tools.push({
    name: "set_keyframe",
    description: "Set one transform keyframe on a clip (auto-enables keyframed mode). `at` = clip-local ticks.",
    permission: "edit",
    args: {
      clipId: REQ("string"), at: TICKS,
      value: REQ("object", { description: "Partial<Transform> — merged onto the keyframe value" }),
      ease: T("object", { description: "EaseSpec {type:'linear'|'hold'|'bezier'|'spring', ...} for the segment INTO the next key" }),
    },
    run: async (ctx, a, mode) => {
      const loc = findClip(ctx.getProject(), a["clipId"] as string);
      if (!loc) return fail(`unknown clip ${a["clipId"]}`);
      const at = a["at"] as TimeTicks;
      if (at < 0 || at > loc.clip.duration) return fail(`at ${at} outside clip duration ${loc.clip.duration}`);
      const partial = a["value"] as Partial<Transform>;
      const base = "keys" in loc.clip.transform
        ? interpolateOrNearest(loc.clip, at)
        : staticOf(loc.clip.transform);
      const value = { ...base, ...partial };
      const ops: Op[] = [];
      if ("static" in loc.clip.transform) ops.push({ type: "key.toggle", clipId: loc.clip.id, field: "transform", keyframed: true });
      const ease = a["ease"] as EaseSpec | undefined;
      ops.push({ type: "key.set", clipId: loc.clip.id, field: "transform", at, value, ...(ease ? { ease } : {}) });
      return commitOrPropose(ctx, mode, ops, `keyframe ${loc.clip.id}@${ticks.toSeconds(at).toFixed(2)}s`);
    },
  });

  tools.push({
    name: "add_animation",
    description: "Write a keyframe track in one batch: keys[] = {at, value:Partial<Transform>, ease?} (clip-local ticks). Enables keyframed mode.",
    permission: "edit",
    args: {
      clipId: REQ("string"),
      keys: REQ("array", { items: T("object") }),
    },
    run: async (ctx, a, mode) => {
      const loc = findClip(ctx.getProject(), a["clipId"] as string);
      if (!loc) return fail(`unknown clip ${a["clipId"]}`);
      const keys = a["keys"] as { at: TimeTicks; value: Partial<Transform>; ease?: EaseSpec }[];
      if (!keys.length) return fail("keys[] is empty");
      const ops: Op[] = [];
      if ("static" in loc.clip.transform) ops.push({ type: "key.toggle", clipId: loc.clip.id, field: "transform", keyframed: true });
      const base = staticOf(loc.clip.transform);
      for (const k of keys.sort((x, y) => x.at - y.at)) {
        if (k.at < 0 || k.at > loc.clip.duration) return fail(`key at ${k.at} outside clip duration`);
        ops.push({ type: "key.set", clipId: loc.clip.id, field: "transform", at: k.at, value: { ...base, ...k.value }, ...(k.ease ? { ease: k.ease } : {}) });
      }
      return commitOrPropose(ctx, mode, ops, `animate ${loc.clip.id} (${keys.length} keys)`);
    },
  });

  tools.push({
    name: "apply_transition",
    description: "First-class A/B transition (P5): {clipId} is the destination; {fromClipId} optional (defaults to the previous visual clip on the track). Updates in place when a transition already exists for the pair.",
    permission: "edit",
    args: {
      clipId: REQ("string"),
      fromClipId: T("string"),
      presentation: REQ("string", { enum: ["crossfade", "dip-black", "slide-left", "slide-right", "wipe-left", "wipe-right"] }),
      timing: T("string", { enum: ["linear", "ease-in", "ease-out", "ease-in-out", "spring"] }),
      duration: REQ("integer", { min: 1, description: "blend window in ticks, anchored at clipId.start" }),
    },
    run: async (ctx, a, mode) => {
      const p = ctx.getProject();
      const loc = findClip(p, a["clipId"] as string);
      if (!loc) return fail(`unknown clip ${a["clipId"]}`);
      const { track } = loc;
      const aId = (a["fromClipId"] as string | undefined)
        ?? [...track.clips]
          .filter((c) => c.kind !== "audio" && c.kind !== "adjustment" && c.start < loc.clip.start)
          .sort((x, y) => y.start - x.start)[0]?.id;
      if (!aId) return fail("no source clip before this one on the track — pass fromClipId");
      if (!track.clips.some((c) => c.id === aId)) return fail(`fromClipId ${aId} not on track ${track.id}`);
      const duration = a["duration"] as TimeTicks;
      const presentation = a["presentation"] as TrackTransition["presentation"];
      const timing = ((a["timing"] as string | undefined) ?? "ease-in-out") as TrackTransition["timing"];
      const existing = track.transitions?.find((x) => x.bId === loc.clip.id);
      const ops: Op[] = existing
        ? [{ type: "transition.set", trackId: track.id, transitionId: existing.id, patch: { duration, timing, presentation } }]
        : [{ type: "transition.add", trackId: track.id, transition: { id: ctx.newId("tr"), aId, bId: loc.clip.id, duration, timing, presentation } }];
      return commitOrPropose(ctx, mode, ops, `transition ${presentation} → ${loc.clip.id}`);
    },
  });

  tools.push({
    name: "batch_operations",
    description: "Apply a validated op batch atomically (one undo step). Prefer the typed verbs; use this for multi-op choreography.",
    permission: "edit",
    args: { ops: REQ("array", { items: T("object") }), label: T("string") },
    run: async (ctx, a, mode) => {
      const ops = a["ops"] as Op[];
      return commitOrPropose(ctx, mode, ops, (a["label"] as string | undefined) ?? `batch ${ops.length} ops`);
    },
  });

  tools.push({
    name: "preview_changes",
    description: "Validate ops AND describe the exact diff they would produce — resolved ids, touched entities, changed fields. Mutates nothing.",
    permission: "read",
    args: { ops: REQ("array", { items: T("object") }) },
    run: async (ctx, a) => {
      const p = ctx.getProject();
      const ops = a["ops"] as Op[];
      try {
        const { next, resolved, inverse } = applyOps(p, ops);
        return ok(`${resolved.length} op(s) would apply`, {
          resolved, touched: collectTouchedIds(next, p, resolved), inverseCount: inverse.length,
        });
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
    },
  });

  tools.push({
    name: "commit_changes",
    description: "Apply ops for real and return a txId — pass it to rollback_changes to revert exactly this batch (uses stored inverse ops, not the undo stack).",
    permission: "edit",
    args: { ops: REQ("array", { items: T("object") }), label: T("string") },
    run: async (ctx, a, mode) => {
      const p = ctx.getProject();
      const ops = a["ops"] as Op[];
      let inverse: Op[] = [];
      let resolved: Op[] = ops;
      try {
        ({ inverse, resolved } = applyOps(p, ops)); // pure — captures inverse before dispatch
      } catch (e) {
        return fail(`commit aborted: ${e instanceof Error ? e.message : String(e)}`);
      }
      try {
        const r = ctx.applyOps(resolved, (a["label"] as string | undefined) ?? "agent commit", mode);
        const txId = `tx${++txSeq}`;
        TX.set(txId, { ops: resolved, inverse, label: (a["label"] as string | undefined) ?? "agent commit" });
        return ok(`committed tx${txSeq}: ${resolved.length} op(s)`, { txId, applied: r.applied, proposalId: r.proposalId });
      } catch (e) {
        return fail(`commit failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  });

  tools.push({
    name: "rollback_changes",
    description: "Revert a commit_changes batch by txId — dispatches the inverse ops captured at commit time. Undoable itself (it's a normal op batch).",
    permission: "edit",
    args: { txId: REQ("string") },
    run: async (ctx, a, mode) => {
      const tx = TX.get(a["txId"] as string);
      if (!tx) return fail(`unknown txId ${a["txId"]} — only commits from this session can roll back`);
      try {
        const r = ctx.applyOps(tx.inverse, `rollback ${tx.label}`, mode);
        TX.delete(a["txId"] as string);
        return ok(`rolled back ${tx.label}`, { applied: r.applied, proposalId: r.proposalId });
      } catch (e) {
        return fail(`rollback failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  });

  return tools;
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

function parseValue(raw: string): unknown {
  const t = raw.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (t === "null") return null;
  const n = Number(t);
  if (t !== "" && Number.isFinite(n)) return n;
  if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
    try { return JSON.parse(t); } catch { /* fall through */ }
  }
  return raw;
}

function editableProps(el: SceneElement): string[] {
  const targets = ["transform", "elementTiming", ...(el.kind === "shape" ? ["shape"] : []), ...(el.kind === "text" ? ["textStyle"] : []), ...(el.kind === "emitter" ? ["particle"] : [])];
  return [...new Set(targets.flatMap((t) => propsForTarget(t).map((s) => s.id)))];
}

/** Map a schema-validated (prop,value) onto an ElementPatch. */
function elementPatchFor(el: SceneElement, prop: string, value: unknown): import("@aiedit/core").ElementPatch | null {
  if (getPropSpec("transform", prop)) {
    const tr = "static" in el.transform ? el.transform.static : { ...staticOf(el.transform) };
    return { transform: { static: { ...tr, [prop]: value } } };
  }
  switch (prop) {
    case "start": return { start: value as TimeTicks };
    case "end": return { end: value as TimeTicks };
    case "fill": return { fill: value as string };
    case "content": return { content: value as string };
    case "fontSize": return { fontSize: value as number };
    case "color": return { color: value as string };
    case "w": return { w: value as number };
    case "h": return { h: value as number };
    case "cornerRadius": return { cornerRadius: value as number };
    default: return null;
  }
}

/** Map a schema-validated (prop,value) onto a ClipPatch, or explain the miss. */
function clipPatchFor(clip: Clip, prop: string, value: unknown): { patch: import("@aiedit/core").ClipPatch } | { error: string } {
  const spec =
    getPropSpec("clip", prop) ??
    (clip.kind === "scene" ? getPropSpec("sceneClip", prop) : undefined) ??
    (clip.kind === "text" ? getPropSpec("textStyle", prop) : undefined) ??
    getPropSpec("transform", prop);
  if (!spec) {
    return { error: `prop "${prop}" not editable on ${clip.kind} clip — inspect_element for the prop list` };
  }
  const issues = validatePropValue(spec, value);
  if (issues.length) return { error: `${prop}: ${issues[0]!.message}` };

  switch (prop) {
    case "gain": return { patch: { gain: value as number } };
    case "pan": return { patch: { pan: value as number } };
    case "fadeIn": return { patch: { fadeIn: value as TimeTicks } };
    case "fadeOut": return { patch: { fadeOut: value as TimeTicks } };
    case "fit": return { patch: { fit: value as "contain" | "cover" } };
    case "speed":
      return clip.kind === "scene" ? { patch: { speed: value as number } } : { error: "use set_clip_speed for media clips (retimes duration)" };
    case "loop": return { patch: { loop: value as boolean } };
    case "pingpong": return { patch: { pingpong: value as boolean } };
    case "freezeAt": return { patch: { freezeAt: value as number | null } };
    case "params": return { patch: { params: value as Record<string, number | string> } };
    case "fontSize": case "color": case "fontFamily": case "align":
      return { patch: { textStyle: { [prop]: value } } };
    case "content": return { patch: { content: value as string } };
    default:
      if (getPropSpec("transform", prop)) {
        const tr = "static" in clip.transform ? clip.transform.static : staticOf(clip.transform);
        return { patch: { transform: { static: { ...tr, [prop]: value } } } };
      }
      return { error: `prop "${prop}" has no clip.set mapping` };
  }
}

function interpolateOrNearest(clip: Clip, at: TimeTicks): Transform {
  const k = clip.transform;
  if ("static" in k) return k.static;
  const sorted = [...k.keys].sort((a, b) => a.at - b.at);
  const nearest = sorted.reduce((best, key) => Math.abs(key.at - at) < Math.abs(best.at - at) ? key : best, sorted[0]!);
  return nearest.value;
}

/** clip/track/scene ids an op batch touches — the "what changed" summary. */
function collectTouchedIds(next: Project, prev: Project, ops: Op[]): { clips: string[]; tracks: string[]; scenes: string[]; transitions: string[] } {
  const clips = new Set<string>();
  const tracks = new Set<string>();
  const scenes = new Set<string>();
  const transitions = new Set<string>();
  for (const op of ops as Record<string, unknown>[]) {
    for (const k of ["clipId", "clipIds", "aId", "bId", "id"] as const) {
      const v = op[k];
      if (typeof v === "string" && k !== "id") clips.add(v);
      else if (Array.isArray(v)) for (const x of v) if (typeof x === "string") clips.add(x);
    }
    if (typeof op["trackId"] === "string") tracks.add(op["trackId"] as string);
    if (typeof op["sceneId"] === "string") scenes.add(op["sceneId"] as string);
    if (typeof op["transitionId"] === "string") transitions.add(op["transitionId"] as string);
    const clip = op["clip"] as { id?: string } | undefined;
    if (clip?.id) clips.add(clip.id);
    const tr = op["transition"] as { id?: string } | undefined;
    if (tr?.id) transitions.add(tr.id);
    const scene = op["scene"] as { id?: string } | undefined;
    if (scene?.id) scenes.add(scene.id);
  }
  void next; void prev;
  return { clips: [...clips], tracks: [...tracks], scenes: [...scenes], transitions: [...transitions] };
}

function commitOrPropose(ctx: AgentContext, mode: AgentMode, ops: Op[], label: string): Promise<ToolResult> {
  try {
    const r = ctx.applyOps(ops, label, mode);
    return Promise.resolve(
      r.proposalId
        ? ok(`${label}: proposed ${ops.length} op(s) (proposal ${r.proposalId})`, { proposalId: r.proposalId, opCount: ops.length })
        : ok(`${label}: applied ${r.applied} op(s)`, { applied: r.applied }),
    );
  } catch (e) {
    return Promise.resolve(fail(`${label}: ${e instanceof Error ? e.message : String(e)}`));
  }
}
