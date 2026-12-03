import {
    createTrack, findClip, makeScene, makeSceneClip, makeSceneTextElement,
    makeShapeElement, ticks, DEFAULT_TRANSFORM,
    type Clip, type EaseSpec, type Keyframed, type Op, type Project,
    type Scene, type TimeTicks, type TrackTransition, type Transform,
} from "@aiedit/core";

/**
 * Motion & Animation Library — procedural presets that build REAL ops.
 *
 * Every preset produces ordinary ops (scene.upsert/clip.add/key.set/
 * transition.add/effect.add...) that render through the existing
 * CanvasSceneRenderer + WebGL compositor and export through the frame-render
 * path. Nothing here is UI-only: build() output IS the execution.
 *
 * Presets are exposed to humans and agents as CreativeAsset rows
 * (payload.procedure = preset id) — see pack.ts.
 */

// ---------------------------------------------------------------------------
// contract
// ---------------------------------------------------------------------------

export interface MotionParamSpec {
    id: string;
    label: string;
    type: "number" | "text" | "color" | "enum";
    min?: number;
    max?: number;
    step?: number;
    options?: readonly string[];
    default: number | string;
}

export type PresetFamily = "typography" | "shape" | "camera" | "transition" | "composition" | "vfx";

export interface PresetBuildInput {
    project: Project;
    /** timeline insertion point (scene-targeted presets). */
    at: TimeTicks;
    /** existing clip to animate (target=clip / clip-pair presets). */
    targetClipId?: string;
    /** validated param values via paramValues(). */
    params: Record<string, number | string>;
    newId: (prefix: string) => string;
}

export interface PresetBuildResult {
    ops: Op[];
    /** clips created or affected — for selection/reporting. */
    clipIds: string[];
    summary: string;
}

export interface MotionPreset {
    id: string;
    name: string;
    family: PresetFamily;
    description: string;
    tags: readonly string[];
    /** default scene/clip duration for scene-targeted presets (ticks). */
    defaultDurationTicks: TimeTicks;
    params: readonly MotionParamSpec[];
    /**
     * scene     — inserts a fresh SceneClip at `at` (no target needed)
     * clip      — animates `targetClipId` (keyframes/effects/edge fades)
     * clip-pair — needs targetClipId; pairs it with the previous clip
     */
    target: "scene" | "clip" | "clip-pair";
    build(i: PresetBuildInput): PresetBuildResult | { error: string };
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const S = 90_000;
const sec = (n: number): TimeTicks => Math.round(n * S) as TimeTicks;

const EASES: Record<string, () => EaseSpec> = {
    linear: () => ({ kind: "linear" }),
    hold: () => ({ kind: "hold" }),
    spring: () => ({ kind: "spring", stiffness: 180, damping: 14 }),
    out: () => ({ kind: "bezier", cx1: 0.16, cy1: 1, cx2: 0.3, cy2: 1 }),     // ease-out strong
    io: () => ({ kind: "bezier", cx1: 0.65, cy1: 0, cx2: 0.35, cy2: 1 }),    // ease-in-out
    back: () => ({ kind: "bezier", cx1: 0.34, cy1: 1.56, cx2: 0.64, cy2: 1 }), // overshoot
};

const ease = (name: string): EaseSpec => (EASES[name] ?? EASES["out"]!)();

/** Keyframed<Transform> from [at, partialTransform, easeName] triples. */
function kf(keys: Array<[TimeTicks, Partial<Transform>, string]>): Keyframed<Transform> {
    return {
        keys: keys.map(([at, patch, e]) => ({
            at, ease: ease(e),
            value: { ...DEFAULT_TRANSFORM, ...patch },
        })),
    };
}

const tr = (patch: Partial<Transform>): Keyframed<Transform> => ({ static: { ...DEFAULT_TRANSFORM, ...patch } });

/** First non-locked video track, or a fresh track.add op. */
function videoTrack(i: PresetBuildInput, ops: Op[]): string {
    const t = i.project.tracks.find((x) => x.kind === "video" && !x.locked)
        ?? i.project.tracks.find((x) => x.kind === "video");
    if (t) return t.id;
    const nt = createTrack("video", "Motion", i.newId("track"));
    ops.push({ type: "track.add", track: nt });
    return nt.id;
}

/** insert scene + clip at `at`; returns clipId. */
function emitScene(i: PresetBuildInput, ops: Op[], scene: Scene): string {
    const trackId = videoTrack(i, ops);
    ops.push({ type: "scene.upsert", scene });
    const clip = makeSceneClip({ id: i.newId("clip"), sceneId: scene.id, start: i.at, duration: scene.duration });
    ops.push({ type: "clip.add", trackId, clip });
    return clip.id;
}

function num(p: Record<string, number | string>, k: string, fb: number): number {
    const v = p[k];
    return typeof v === "number" && Number.isFinite(v) ? v : fb;
}
const str = (p: Record<string, number | string>, k: string, fb: string): string =>
    typeof p[k] === "string" && p[k] !== "" ? p[k] : fb;

function needClip(i: PresetBuildInput): Clip | { error: string } {
    if (!i.targetClipId) return { error: "preset requires a target clip" };
    const loc = findClip(i.project, i.targetClipId);
    return loc ? loc.clip : { error: `unknown clip ${i.targetClipId}` };
}

// ---------------------------------------------------------------------------
// param validation
// ---------------------------------------------------------------------------

/** defaults + overrides; clamps numbers, whitelists enums, sanitizes text. */
export function paramValues(preset: MotionPreset, over: Record<string, number | string> = {}): Record<string, number | string> {
    const out: Record<string, number | string> = {};
    for (const sp of preset.params) {
        let v = over[sp.id] ?? sp.default;
        if (sp.type === "number") {
            let n = typeof v === "string" ? parseFloat(v) : (v as number);
            if (!Number.isFinite(n)) n = sp.default as number;
            if (sp.min !== undefined) n = Math.max(sp.min, n);
            if (sp.max !== undefined) n = Math.min(sp.max, n);
            v = n;
        } else if (sp.type === "enum") {
            if (!sp.options?.includes(String(v))) v = sp.default;
        } else if (sp.type === "text") {
            v = String(v).slice(0, 400);
        } else if (sp.type === "color") {
            const c = String(v);
            v = /^#[0-9a-fA-F]{6}$/.test(c) ? c : (sp.default as string);
        }
        out[sp.id] = v;
    }
    return out;
}

// ---------------------------------------------------------------------------
// the library — every build() emits ops renderable TODAY
// ---------------------------------------------------------------------------

const P = (p: Partial<MotionParamSpec> & Pick<MotionParamSpec, "id" | "label" | "type" | "default">): MotionParamSpec => p;

export const MOTION_PRESETS: MotionPreset[] = [

    // ============================ TYPOGRAPHY ============================

    {
        id: "word-rise",
        name: "Word-by-word rise",
        family: "typography",
        description: "      —  .",
        tags: ["text", "kinetic", "stagger", "reveal", "typography", "words", "va", ""],
        defaultDurationTicks: sec(4),
        target: "scene",
        params: [
            P({ id: "text", label: "Text", type: "text", default: "Your headline here" }),
            P({ id: "fontSize", label: "Font px", type: "number", default: 110, min: 24, max: 300 }),
            P({ id: "color", label: "Color", type: "color", default: "#ffffff" }),
            P({ id: "stagger", label: "Stagger ms", type: "number", default: 140, min: 20, max: 800 }),
            P({ id: "rise", label: "Rise px", type: "number", default: 80, min: 0, max: 400 }),
            P({ id: "ease", label: "Easing", type: "enum", default: "spring", options: ["spring", "out", "back", "linear"] }),
        ],
        build(i) {
            const words = str(i.params, "text", "").trim().split(/\s+/).filter(Boolean);
            if (!words.length) return { error: "empty text" };
            const fs = num(i.params, "fontSize", 110);
            const stagger = Math.round(num(i.params, "stagger", 140) / 1000 * S);
            const rise = num(i.params, "rise", 80);
            const anim = sec(0.55);
            const cw = fs * 0.56, sp = fs * 0.32;
            const widths = words.map((w) => w.length * cw);
            const total = widths.reduce((a, b) => a + b, 0) + sp * (words.length - 1);

            const scene = makeScene({ id: i.newId("scene"), name: "Word rise", duration: sec(4) });
            let x = -total / 2;
            const dur = scene.duration;
            words.forEach((w, idx) => {
                const start = Math.min(idx * stagger, dur - anim - 1);
                scene.elements.push(makeSceneTextElement({
                    name: `w${idx}`, content: w,
                    start: start as TimeTicks, end: dur,
                    style: { fontFamily: "sans-serif", fontSize: fs, color: str(i.params, "color", "#ffffff"), align: "center" },
                    transform: kf([[0, { x: x + widths[idx]! / 2, y: rise, opacity: 0 }, str(i.params, "ease", "spring")],
                        [anim, { x: x + widths[idx]! / 2, y: 0, opacity: 1 }, "linear"]]),
                }));
                x += widths[idx]! + sp;
            });
            const ops: Op[] = [];
            const cid = emitScene(i, ops, scene);
            return { ops, clipIds: [cid], summary: `word-rise ×${words.length} @${ticks.toSeconds(i.at).toFixed(1)}s` };
        },
    },

    {
        id: "kinetic-chars",
        name: "Kinetic chars",
        family: "typography",
        description: "    TextAnimator —     .",
        tags: ["text", "kinetic", "chars", "typography", "stagger", "", ""],
        defaultDurationTicks: sec(3.5),
        target: "scene",
        params: [
            P({ id: "text", label: "Text", type: "text", default: "Kinetic title" }),
            P({ id: "fontSize", label: "Font px", type: "number", default: 120, min: 24, max: 300 }),
            P({ id: "color", label: "Color", type: "color", default: "#ffffff" }),
            P({ id: "from", label: "From", type: "enum", default: "rise", options: ["rise", "drop", "slide", "spin"] }),
            P({ id: "y", label: "Y", type: "number", default: 0, min: -400, max: 400 }),
        ],
        build(i) {
            const text = str(i.params, "text", "").trim().slice(0, 120);
            if (!text) return { error: "empty text" };
            const dur = sec(3.5);
            const from = str(i.params, "from", "rise");
            const anim: Record<string, number> = { opacity: 0 };
            if (from === "rise") anim["y"] = 90;
            else if (from === "drop") anim["y"] = -90;
            else if (from === "slide") anim["x"] = -140;
            else if (from === "spin") { anim["rotation"] = -0.5; anim["scaleX"] = 0.4; anim["scaleY"] = 0.4; }
            const scene = makeScene({ id: i.newId("scene"), name: "Kinetic chars", duration: dur });
            const el = makeSceneTextElement({
                name: "title", content: text, start: 0 as TimeTicks, end: dur,
                style: { fontFamily: "sans-serif", fontSize: num(i.params, "fontSize", 120), color: str(i.params, "color", "#ffffff"), align: "center" },
                transform: tr({ y: num(i.params, "y", 0) }),
            });
            el.animators = [{ selector: "chars", range: [0, 1], animate: anim }];
            scene.elements.push(el);
            const ops: Op[] = [];
            const cid = emitScene(i, ops, scene);
            return { ops, clipIds: [cid], summary: `kinetic-chars "${text.slice(0, 24)}"` };
        },
    },

    {
        id: "typewriter",
        name: "Typewriter reveal",
        family: "typography",
        description: "     —  .",
        tags: ["text", "typewriter", "reveal", "chars", "typography", ""],
        defaultDurationTicks: sec(4),
        target: "scene",
        params: [
            P({ id: "text", label: "Text", type: "text", default: "Typed line" }),
            P({ id: "fontSize", label: "Font px", type: "number", default: 84, min: 24, max: 200 }),
            P({ id: "color", label: "Color", type: "color", default: "#ffffff" }),
            P({ id: "y", label: "Y", type: "number", default: 0, min: -400, max: 400 }),
        ],
        build(i) {
            const text = str(i.params, "text", "").trim().slice(0, 140);
            if (!text) return { error: "empty text" };
            const dur = sec(4);
            const scene = makeScene({ id: i.newId("scene"), name: "Typewriter", duration: dur });
            const el = makeSceneTextElement({
                name: "line", content: text, start: 0 as TimeTicks, end: dur,
                style: { fontFamily: "monospace", fontSize: num(i.params, "fontSize", 84), color: str(i.params, "color", "#ffffff"), align: "left" },
                transform: tr({ x: -i.project.settings.width * 0.36, y: num(i.params, "y", 0) }),
            });
            // chars cascade via animator range — reads as a typewriter
            el.animators = [{ selector: "chars", range: [0, 0.75], animate: { opacity: 0 } }];
            scene.elements.push(el);
            const ops: Op[] = [];
            const cid = emitScene(i, ops, scene);
            return { ops, clipIds: [cid], summary: `typewriter "${text.slice(0, 24)}"` };
        },
    },

    {
        id: "title-slam",
        name: "Title slam",
        family: "typography",
        description: " «»    —   ( impact-SFX).",
        tags: ["text", "slam", "impact", "scale", "typography", "", ""],
        defaultDurationTicks: sec(3),
        target: "scene",
        params: [
            P({ id: "text", label: "Text", type: "text", default: "BOOM" }),
            P({ id: "fontSize", label: "Font px", type: "number", default: 200, min: 40, max: 400 }),
            P({ id: "color", label: "Color", type: "color", default: "#ffffff" }),
            P({ id: "shake", label: "Shake px", type: "number", default: 14, min: 0, max: 60 }),
        ],
        build(i) {
            const text = str(i.params, "text", "").trim().slice(0, 60);
            if (!text) return { error: "empty text" };
            const dur = sec(3), shake = num(i.params, "shake", 14);
            const scene = makeScene({ id: i.newId("scene"), name: "Title slam", duration: dur });
            scene.elements.push(makeSceneTextElement({
                name: "title", content: text, start: 0 as TimeTicks, end: dur,
                style: { fontFamily: "sans-serif", fontSize: num(i.params, "fontSize", 200), color: str(i.params, "color", "#ffffff"), align: "center" },
                transform: kf([
                    [0, { scaleX: 2.2, scaleY: 2.2, opacity: 0 }, "out"],
                    [sec(0.28), { scaleX: 1, scaleY: 1, opacity: 1 }, "hold"],
                    [sec(0.34), { x: -shake }, "linear"], [sec(0.42), { x: shake }, "linear"],
                    [sec(0.5), { x: -shake / 2 }, "linear"], [sec(0.6), { x: 0 }, "linear"],
                    [dur - sec(0.4), { opacity: 1 }, "out"], [dur - 1, { opacity: 0 }, "linear"],
                ]),
            }));
            const ops: Op[] = [];
            const cid = emitScene(i, ops, scene);
            return { ops, clipIds: [cid], summary: `title-slam "${text.slice(0, 24)}"` };
        },
    },

    {
        id: "lower-third",
        name: "Lower third",
        family: "typography",
        description: "  :  +  + ,  .",
        tags: ["lower third", "text", "bar", "name", "", "", "typography"],
        defaultDurationTicks: sec(6),
        target: "scene",
        params: [
            P({ id: "title", label: "Title", type: "text", default: " " }),
            P({ id: "sub", label: "Subtitle", type: "text", default: " / " }),
            P({ id: "color", label: "Bar color", type: "color", default: "#e0301e" }),
            P({ id: "textColor", label: "Text color", type: "color", default: "#ffffff" }),
        ],
        build(i) {
            const dur = sec(6);
            const W = i.project.settings.width, H = i.project.settings.height;
            const y = H * 0.30, lx = -W * 0.34;
            const tc = str(i.params, "textColor", "#ffffff"), bc = str(i.params, "color", "#e0301e");
            const scene = makeScene({ id: i.newId("scene"), name: "Lower third", duration: dur });
            scene.elements.push(makeShapeElement({ // accent bar
                name: "bar", shape: "rect", fill: bc, w: 14, h: 150,
                start: 0 as TimeTicks, end: dur,
                transform: kf([[0, { x: lx - 190, y, scaleY: 0, opacity: 0 }, "out"], [sec(0.3), { x: lx - 190, y, opacity: 1 }, "linear"],
                    [dur - sec(0.4), { opacity: 1 }, "out"], [dur - 1, { opacity: 0 }, "linear"]]),
            }));
            const nameWin = dur - sec(0.15), subWin = dur - sec(0.35); // element-local windows (keyframes sample at t - el.start)
            scene.elements.push(makeSceneTextElement({ // name
                name: "name", content: str(i.params, "title", "Name"), start: sec(0.15) as TimeTicks, end: dur,
                style: { fontFamily: "sans-serif", fontSize: 72, color: tc, align: "left" },
                transform: kf([[0, { x: lx, y: y - 30, opacity: 0 }, "out"], [sec(0.4), { x: lx, y: y - 30, opacity: 1 }, "linear"],
                    [nameWin - sec(0.4), { x: lx, y: y - 30, opacity: 1 }, "out"], [nameWin - 1, { x: lx, y: y - 30, opacity: 0 }, "linear"]]),
            }));
            scene.elements.push(makeSceneTextElement({ // subtitle
                name: "sub", content: str(i.params, "sub", ""), start: sec(0.35) as TimeTicks, end: dur,
                style: { fontFamily: "sans-serif", fontSize: 44, color: tc, align: "left" },
                transform: kf([[0, { x: lx + 20, y: y + 52, opacity: 0 }, "out"], [sec(0.4), { x: lx, y: y + 52, opacity: 1 }, "linear"],
                    [subWin - sec(0.4), { x: lx, y: y + 52, opacity: 1 }, "out"], [subWin - 1, { x: lx, y: y + 52, opacity: 0 }, "linear"]]),
            }));
            const ops: Op[] = [];
            const cid = emitScene(i, ops, scene);
            return { ops, clipIds: [cid], summary: `lower-third "${str(i.params, "title", "")}"` };
        },
    },

    // ============================ SHAPE ============================

    {
        id: "shape-burst",
        name: "Shape burst",
        family: "shape",
        description: "     — /.",
        tags: ["shape", "burst", "circles", "transition", "accent", "", ""],
        defaultDurationTicks: sec(1.6),
        target: "scene",
        params: [
            P({ id: "color", label: "Color", type: "color", default: "#4f8cff" }),
            P({ id: "rings", label: "Rings", type: "number", default: 4, min: 2, max: 8 }),
            P({ id: "maxSize", label: "Max size px", type: "number", default: 1400, min: 200, max: 3000 }),
        ],
        build(i) {
            const rings = Math.round(num(i.params, "rings", 4));
            const maxS = num(i.params, "maxSize", 1400);
            const dur = sec(1.6), color = str(i.params, "color", "#4f8cff");
            const scene = makeScene({ id: i.newId("scene"), name: "Shape burst", duration: dur });
            for (let r = 0; r < rings; r++) {
                const d = r * sec(0.09), anim = sec(0.7);
                scene.elements.push(makeShapeElement({
                    name: `ring${r}`, shape: "ellipse", fill: color,
                    w: maxS * (1 - r * 0.12), h: maxS * (1 - r * 0.12),
                    start: d as TimeTicks, end: dur,
                    transform: kf([[0, { scaleX: 0, scaleY: 0, opacity: 0.9 }, "out"],
                        [anim, { scaleX: 1, scaleY: 1, opacity: 0 }, "linear"]]),
                }));
            }
            const ops: Op[] = [];
            const cid = emitScene(i, ops, scene);
            return { ops, clipIds: [cid], summary: `shape-burst ×${rings}` };
        },
    },

    {
        id: "mask-swipe",
        name: "Mask swipe bar",
        family: "shape",
        description: "     —    .",
        tags: ["mask", "swipe", "wipe", "transition", "bar", "shape", "", ""],
        defaultDurationTicks: sec(0.9),
        target: "scene",
        params: [
            P({ id: "color", label: "Color", type: "color", default: "#111111" }),
            P({ id: "direction", label: "Direction", type: "enum", default: "right", options: ["right", "left"] }),
        ],
        build(i) {
            const W = i.project.settings.width, H = i.project.settings.height;
            const dir = str(i.params, "direction", "right") === "right" ? 1 : -1;
            const dur = sec(0.9), span = W + 200;
            const scene = makeScene({ id: i.newId("scene"), name: "Mask swipe", duration: dur });
            for (let s = 0; s < 3; s++) {
                const d = s * sec(0.06);
                scene.elements.push(makeShapeElement({
                    name: `bar${s}`, shape: "rect", fill: str(i.params, "color", "#111111"),
                    w: span, h: H, start: d as TimeTicks, end: dur,
                    transform: kf([[0, { x: -dir * span, opacity: 1 - s * 0.3 }, "io"],
                        [dur - d - 1, { x: dir * span, opacity: 1 - s * 0.3 }, "linear"]]),
                }));
            }
            const ops: Op[] = [];
            const cid = emitScene(i, ops, scene);
            return { ops, clipIds: [cid], summary: `mask-swipe ${dir > 0 ? "→" : "←"}` };
        },
    },

    // ============================ CAMERA ============================

    {
        id: "ken-burns",
        name: "Ken Burns (zoom+pan)",
        family: "camera",
        description: "       —   .",
        tags: ["camera", "zoom", "pan", "ken burns", "movement", "", ""],
        defaultDurationTicks: 0 as TimeTicks,
        target: "clip",
        params: [
            P({ id: "zoomTo", label: "Zoom to ×", type: "number", default: 1.18, min: 1.0, max: 2.0, step: 0.01 }),
            P({ id: "pan", label: "Pan", type: "enum", default: "none", options: ["none", "left", "right", "up", "down"] }),
            P({ id: "panPx", label: "Pan px", type: "number", default: 90, min: 0, max: 500 }),
        ],
        build(i) {
            const c = needClip(i);
            if ("error" in c) return c;
            const z = num(i.params, "zoomTo", 1.18);
            const px = num(i.params, "panPx", 90), pan = str(i.params, "pan", "none");
            const to: Partial<Transform> = { scaleX: z, scaleY: z };
            if (pan === "left") to.x = -px; else if (pan === "right") to.x = px;
            if (pan === "up") to.y = -px; else if (pan === "down") to.y = px;
            const ops: Op[] = [
                { type: "key.set", clipId: c.id, field: "transform", at: 0 as TimeTicks, value: { ...DEFAULT_TRANSFORM }, ease: ease("io") },
                { type: "key.set", clipId: c.id, field: "transform", at: Math.max(1, c.duration - 1) as TimeTicks, value: { ...DEFAULT_TRANSFORM, ...to }, ease: ease("linear") },
            ];
            return { ops, clipIds: [c.id], summary: `ken-burns →×${z} ${pan}` };
        },
    },

    {
        id: "parallax-drift",
        name: "Parallax drift",
        family: "camera",
        description: "      —   /.",
        tags: ["parallax", "camera", "depth", "layers", "drift", "", ""],
        defaultDurationTicks: sec(8),
        target: "scene",
        params: [
            P({ id: "color", label: "Color", type: "color", default: "#4f8cff" }),
            P({ id: "speed", label: "Drift px", type: "number", default: 260, min: 40, max: 900 }),
            P({ id: "loop", label: "Loop", type: "enum", default: "pingpong", options: ["pingpong", "one-way"] }),
        ],
        build(i) {
            const dur = sec(8);
            const sp = num(i.params, "speed", 260);
            const ping = str(i.params, "loop", "pingpong") === "pingpong";
            const W = i.project.settings.width;
            const color = str(i.params, "color", "#4f8cff");
            const scene = makeScene({ id: i.newId("scene"), name: "Parallax", duration: dur });
            const layers = [
                { n: "far", w: W * 1.4, h: 70, y: -i.project.settings.height * 0.3, amp: sp * 0.3, op: 0.18 },
                { n: "mid", w: W * 1.2, h: 110, y: i.project.settings.height * 0.05, amp: sp * 0.6, op: 0.32 },
                { n: "near", w: W * 1.6, h: 150, y: i.project.settings.height * 0.34, amp: sp, op: 0.5 },
            ];
            for (const [idx, L] of layers.entries()) {
                const keys: Array<[TimeTicks, Partial<Transform>, string]> = [
                    [0, { x: -L.amp / 2, y: L.y, opacity: L.op }, "io"],
                    [dur - 1, { x: L.amp / 2, y: L.y, opacity: L.op }, "linear"],
                ];
                if (ping) { // pingpong: keys there-and-back by doubling — use a mid key
                    keys.length = 0;
                    keys.push([0, { x: -L.amp / 2, y: L.y, opacity: L.op }, "io"],
                        [Math.floor(dur / 2) as TimeTicks, { x: L.amp / 2, y: L.y, opacity: L.op }, "io"],
                        [dur - 1, { x: -L.amp / 2, y: L.y, opacity: L.op }, "linear"]);
                }
                scene.elements.push(makeShapeElement({
                    name: `p${idx}`, shape: "rect", fill: color, w: Math.round(L.w), h: Math.round(L.h), cornerRadius: 40,
                    start: 0 as TimeTicks, end: dur, transform: kf(keys),
                }));
            }
            const ops: Op[] = [];
            const cid = emitScene(i, ops, scene);
            return { ops, clipIds: [cid], summary: `parallax ×3 layers` };
        },
    },

    {
        id: "camera-push",
        name: "Camera push",
        family: "camera",
        description: " :  -     .",
        tags: ["camera", "push", "zoom", "dolly", "", " "],
        defaultDurationTicks: 0 as TimeTicks,
        target: "clip",
        params: [
            P({ id: "zoomTo", label: "Zoom to ×", type: "number", default: 1.35, min: 1.05, max: 3.0, step: 0.05 }),
            P({ id: "portion", label: "End at %", type: "number", default: 80, min: 20, max: 100 }),
        ],
        build(i) {
            const c = needClip(i);
            if ("error" in c) return c;
            const z = num(i.params, "zoomTo", 1.35);
            const endAt = Math.round(c.duration * num(i.params, "portion", 80) / 100) as TimeTicks;
            const ops: Op[] = [
                { type: "key.set", clipId: c.id, field: "transform", at: 0 as TimeTicks, value: { ...DEFAULT_TRANSFORM }, ease: ease("out") },
                { type: "key.set", clipId: c.id, field: "transform", at: endAt, value: { ...DEFAULT_TRANSFORM, scaleX: z, scaleY: z }, ease: ease("hold") },
            ];
            return { ops, clipIds: [c.id], summary: `camera-push →×${z} @${ticks.toSeconds(endAt).toFixed(1)}s` };
        },
    },

    // ============================ TRANSITION ============================

    {
        id: "edge-fades",
        name: "Edge fades",
        family: "transition",
        description: " fade-in/fade-out    (  ).",
        tags: ["fade", "transition", "soft", "edges", "", ""],
        defaultDurationTicks: 0 as TimeTicks,
        target: "clip",
        params: [
            P({ id: "in", label: "Fade-in s", type: "number", default: 0.4, min: 0, max: 4, step: 0.1 }),
            P({ id: "out", label: "Fade-out s", type: "number", default: 0.4, min: 0, max: 4, step: 0.1 }),
            P({ id: "type", label: "Type", type: "enum", default: "fade", options: ["fade", "dip-black"] }),
        ],
        build(i) {
            const c = needClip(i);
            if ("error" in c) return c;
            const type = str(i.params, "type", "fade") as "fade" | "dip-black";
            const patch: Record<string, unknown> = {};
            const fi = sec(num(i.params, "in", 0.4)), fo = sec(num(i.params, "out", 0.4));
            const trs: { in?: { type: "fade" | "dip-black"; duration: TimeTicks }; out?: { type: "fade" | "dip-black"; duration: TimeTicks } } = {};
            if (fi > 0) trs.in = { type, duration: fi };
            if (fo > 0) trs.out = { type, duration: fo };
            if (!trs.in && !trs.out) return { error: "both fades are zero" };
            patch["transitions"] = { ...(c.transitions ?? {}), ...trs };
            return { ops: [{ type: "clip.set", clipId: c.id, patch }], clipIds: [c.id], summary: `edge-fades ${type} ${num(i.params, "in", 0)}s/${num(i.params, "out", 0)}s` };
        },
    },

    {
        id: "ab-transition",
        name: "A/B transition",
        family: "transition",
        description: "First-class        .",
        tags: ["transition", "crossfade", "wipe", "slide", "dip", "", ""],
        defaultDurationTicks: 0 as TimeTicks,
        target: "clip-pair",
        params: [
            P({ id: "presentation", label: "Style", type: "enum", default: "crossfade",
                options: ["crossfade", "dip-black", "slide-left", "slide-right", "wipe-left", "wipe-right"] }),
            P({ id: "timing", label: "Timing", type: "enum", default: "ease-in-out", options: ["linear", "ease-in", "ease-out", "ease-in-out", "spring"] }),
            P({ id: "duration", label: "Duration s", type: "number", default: 0.5, min: 0.1, max: 4, step: 0.1 }),
        ],
        build(i) {
            const c = needClip(i);
            if ("error" in c) return c;
            const loc = findClip(i.project, i.targetClipId!);
            const prev = [...loc!.track.clips].filter((x) => x.start < c.start && x.enabled).sort((a, b) => b.start - a.start)[0];
            if (!prev) return { error: "no previous clip on the track to pair with" };
            const trn: TrackTransition = {
                id: i.newId("tr"), aId: prev.id, bId: c.id,
                duration: sec(num(i.params, "duration", 0.5)),
                timing: str(i.params, "timing", "ease-in-out") as TrackTransition["timing"],
                presentation: str(i.params, "presentation", "crossfade") as TrackTransition["presentation"],
            };
            return { ops: [{ type: "transition.add", trackId: loc!.track.id, transition: trn }], clipIds: [prev.id, c.id], summary: `ab ${trn.presentation} ${ticks.toSeconds(trn.duration)}s` };
        },
    },

    // ============================ COMPOSITION ============================

    {
        id: "stagger-cards",
        name: "Stagger cards",
        family: "composition",
        description: "      — //.",
        tags: ["cards", "stagger", "layout", "composition", "features", "", ""],
        defaultDurationTicks: sec(7),
        target: "scene",
        params: [
            P({ id: "t1", label: "Card 1", type: "text", default: "Fast" }),
            P({ id: "t2", label: "Card 2", type: "text", default: "Clean" }),
            P({ id: "t3", label: "Card 3", type: "text", default: "Yours" }),
            P({ id: "card", label: "Card color", type: "color", default: "#1b1f2a" }),
            P({ id: "textColor", label: "Text color", type: "color", default: "#ffffff" }),
        ],
        build(i) {
            const dur = sec(7);
            const cardW = 460, cardH = 300, gap = 60;
            const scene = makeScene({ id: i.newId("scene"), name: "Stagger cards", duration: dur });
            for (let c = 0; c < 3; c++) {
                const x = (c - 1) * (cardW + gap), d = c * sec(0.22);
                const cardWin = dur - d, textWin = dur - d - sec(0.15); // element-local windows
                const settle: Array<[TimeTicks, Partial<Transform>, string]> = [
                    [0, { y: 240, opacity: 0 }, "spring"], [sec(0.8), { y: 0, opacity: 1 }, "linear"],
                    [cardWin - sec(0.5), { opacity: 1 }, "out"], [cardWin - 1, { opacity: 0 }, "linear"],
                ];
                scene.elements.push(makeShapeElement({
                    name: `card${c}`, shape: "rect", fill: str(i.params, "card", "#1b1f2a"), w: cardW, h: cardH, cornerRadius: 28,
                    start: d as TimeTicks, end: dur,
                    transform: kf(settle.map(([at, p, e]) => [at, { ...p, x }, e])),
                }));
                scene.elements.push(makeSceneTextElement({
                    name: `ct${c}`, content: str(i.params, `t${c + 1}`, ""), start: (d + sec(0.15)) as TimeTicks, end: dur,
                    style: { fontFamily: "sans-serif", fontSize: 64, color: str(i.params, "textColor", "#ffffff"), align: "center" },
                    transform: kf([[0, { x, y: 40, opacity: 0 }, "out"], [sec(0.5), { x, y: 0, opacity: 1 }, "linear"],
                        [textWin - sec(0.5), { x, opacity: 1 }, "out"], [textWin - 1, { x, opacity: 0 }, "linear"]]),
                }));
            }
            const ops: Op[] = [];
            const cid = emitScene(i, ops, scene);
            return { ops, clipIds: [cid], summary: "stagger-cards ×3" };
        },
    },

    // ============================ VFX ============================

    {
        id: "grade-vignette",
        name: "Vignette grade",
        family: "vfx",
        description: "  +     (  ).",
        tags: ["vignette", "grade", "color", "cinematic", "vfx", "", ""],
        defaultDurationTicks: 0 as TimeTicks,
        target: "clip",
        params: [
            P({ id: "vignette", label: "Vignette 0-1", type: "number", default: 0.45, min: 0, max: 1, step: 0.05 }),
            P({ id: "contrast", label: "Contrast", type: "number", default: 1.08, min: 0.5, max: 1.6, step: 0.01 }),
            P({ id: "saturation", label: "Saturation", type: "number", default: 1.1, min: 0, max: 2, step: 0.05 }),
        ],
        build(i) {
            const c = needClip(i);
            if ("error" in c) return c;
            const ops: Op[] = [
                { type: "effect.add", clipId: c.id, effect: { id: i.newId("fx"), type: "style.vignette", params: { strength: num(i.params, "vignette", 0.45) }, enabled: true } },
                { type: "effect.add", clipId: c.id, effect: { id: i.newId("fx"), type: "color.basic", params: { contrast: num(i.params, "contrast", 1.08), saturation: num(i.params, "saturation", 1.1) }, enabled: true } },
            ];
            return { ops, clipIds: [c.id], summary: `vignette ${num(i.params, "vignette", 0.45)} + grade` };
        },
    },

    {
        id: "particle-confetti",
        name: "Particle confetti",
        family: "vfx",
        description: " - —  /.",
        tags: ["particles", "confetti", "celebration", "vfx", "emitter", "", ""],
        defaultDurationTicks: sec(4),
        target: "scene",
        params: [
            P({ id: "color", label: "Color", type: "color", default: "#ffd166" }),
            P({ id: "rate", label: "Rate /s", type: "number", default: 120, min: 10, max: 500 }),
            P({ id: "text", label: "Caption (opt)", type: "text", default: "" }),
        ],
        build(i) {
            const dur = sec(4);
            const H = i.project.settings.height;
            const scene = makeScene({ id: i.newId("scene"), name: "Confetti", duration: dur });
            scene.elements.push({
                kind: "emitter", id: i.newId("el"), name: "confetti",
                start: 0 as TimeTicks, end: dur, enabled: true,
                transform: tr({ y: -H * 0.35 }),
                particle: { rate: num(i.params, "rate", 120), lifetime: 2.2, speed: 500, spread: Math.PI, direction: Math.PI / 2, size: 9, color: str(i.params, "color", "#ffd166"), gravity: 900 },
            });
            const cap = str(i.params, "text", "").trim();
            if (cap) {
                scene.elements.push(makeSceneTextElement({
                    name: "cap", content: cap, start: sec(0.3) as TimeTicks, end: dur,
                    style: { fontFamily: "sans-serif", fontSize: 110, color: "#ffffff", align: "center" },
                    transform: kf([[0, { scaleX: 0.7, scaleY: 0.7, opacity: 0 }, "back"], [sec(0.5), { scaleX: 1, scaleY: 1, opacity: 1 }, "linear"]]),
                }));
            }
            const ops: Op[] = [];
            const cid = emitScene(i, ops, scene);
            return { ops, clipIds: [cid], summary: "particle-confetti" };
        },
    },
];

const byId = new Map(MOTION_PRESETS.map((p) => [p.id, p]));

export function findPreset(id: string): MotionPreset | undefined {
    return byId.get(id);
}

export function listPresets(): MotionPreset[] {
    return MOTION_PRESETS;
}
