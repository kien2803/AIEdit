import {
  makeShapeElement, makeSceneTextElement, sec,
  type EaseSpec, type SceneElement, type TimeTicks,
} from "@aiedit/core";
import type { MotionSkill, SkillContext, SceneRecipe } from "./types.js";

/**
 * Built-in motion skills — each maps 1:1 onto the engine's real vocabulary.
 * Nothing here emits an element kind, ease, effect or transition the
 * capability manifest doesn't declare.
 */

const EASE_OUT = { kind: "bezier", cx1: 0, cy1: 0, cx2: 0.58, cy2: 1 } as const;
const EASE_IN_OUT = { kind: "bezier", cx1: 0.33, cy1: 0, cx2: 0.67, cy2: 1 } as const;
const SPRING = { kind: "spring", stiffness: 140, damping: 10 } as const;
const LINEAR = { kind: "linear" } as const;

function staticTransform(x = 0, y = 0, opacity = 1) {
  return { static: { x, y, scaleX: 1, scaleY: 1, rotation: 0, opacity } };
}

function keysTransform(keys: { at: TimeTicks; x: number; y: number; scale?: number; scaleX?: number; scaleY?: number; rotation?: number; opacity?: number; ease: EaseSpec }[]) {
  return {
    keys: keys.map((k) => ({
      at: k.at,
      value: {
        x: k.x, y: k.y,
        scaleX: k.scaleX ?? k.scale ?? 1, scaleY: k.scaleY ?? k.scale ?? 1,
        rotation: k.rotation ?? 0, opacity: k.opacity ?? 1,
      },
      ease: k.ease,
    })),
  };
}

// ---------------------------------------------------------------------------
// kinetic-type — per-unit text reveal (chars or words)
// ---------------------------------------------------------------------------
export const kineticType: MotionSkill = {
  id: "kinetic-type",
  name: "Kinetic typography",
  capabilities: ["per-character reveal", "per-word reveal", "rise + fade", "rotation settle"],
  requiredElements: ["text"],
  params: {
    text: { type: "string", required: true, description: "the line to animate" },
    selector: { type: "string", enum: ["chars", "words"], default: "chars", description: "animation unit" },
    fontSize: { type: "number", min: 20, max: 400, description: "px at project resolution (default: height/9)" },
    color: { type: "string", default: "#ffffff" },
    rise: { type: "number", min: 0, max: 200, default: 70, description: "px each unit travels up" },
    rotation: { type: "number", min: -0.5, max: 0.5, default: 0, description: "radians each unit un-rotates" },
    y: { type: "number", default: 0, description: "vertical center position" },
    revealFraction: { type: "number", min: 0.05, max: 0.8, default: 0.3, description: "how much of the element duration the reveal occupies" },
    durationSec: { type: "number", min: 1, max: 30, default: 4 },
  },
  timingConstraints: { minTicks: sec(1), maxTicks: sec(30) },
  effectsUsed: [],
  perfCost: "low",
  renderCompat: "scene-renderer + frame-export",
  knowledge: ["kinetic-typography", "easing-curves", "timing-spacing"],
  example: '"MOTION" rising per-character with a slight rotation settle',
  build(params, ctx): SceneRecipe {
    const dur = sec(Math.min(30, Math.max(1, Number(params["durationSec"]) || 4)));
    const el = makeSceneTextElement({ id: ctx.idGen("el"),
      name: "Kinetic",
      content: String(params["text"]),
      start: 0, end: dur,
      style: {
        fontFamily: "sans-serif",
        fontSize: Number(params["fontSize"]) || Math.round(ctx.height / 9),
        color: String(params["color"] ?? "#ffffff"),
        align: "center",
      },
      transform: staticTransform(0, Number(params["y"]) || 0),
      animators: [{
        selector: (params["selector"] === "words" ? "words" : "chars"),
        range: [0, Math.min(0.8, Math.max(0.05, Number(params["revealFraction"]) || 0.3))],
        animate: {
          y: Number(params["rise"] ?? 70),
          rotation: Number(params["rotation"] ?? 0),
          opacity: 0,
        },
      }],
    });
    return { durationTicks: dur, elements: [el] };
  },
};

// ---------------------------------------------------------------------------
// logo-reveal — spring mark + wordmark + underline + optional burst
// ---------------------------------------------------------------------------
export const logoReveal: MotionSkill = {
  id: "logo-reveal",
  name: "Logo reveal",
  capabilities: ["spring-scale mark", "wordmark char reveal", "underline wipe", "particle accent"],
  requiredElements: ["shape", "text", "emitter"],
  params: {
    wordmark: { type: "string", required: true, description: "brand/product text" },
    markSize: { type: "number", min: 40, max: 600, default: 200, description: "logo mark px" },
    particles: { type: "boolean", default: true },
    markShape: { type: "string", enum: ["rect", "ellipse"], default: "rect" },
  },
  timingConstraints: { minTicks: sec(2), maxTicks: sec(10) },
  effectsUsed: [],
  perfCost: "medium",
  renderCompat: "scene-renderer + frame-export",
  knowledge: ["overshoot-spring", "anticipation-followthrough", "particle-systems"],
  example: "rounded mark springs in, wordmark chars rise, underline wipes",
  build(params, ctx): SceneRecipe {
    const dur = sec(4);
    const size = Number(params["markSize"]) || 200;
    const ACCENT = ctx.palette.accent;
    const elements: SceneElement[] = [
      makeShapeElement({ id: ctx.idGen("el"),
        name: "Mark", shape: params["markShape"] === "ellipse" ? "ellipse" : "rect",
        fill: ACCENT, w: size, h: size, cornerRadius: size * 0.22, end: dur,
        transform: keysTransform([
          { at: 0, x: 0, y: -size * 0.4, scale: 0.2, rotation: -0.5, opacity: 0, ease: SPRING },
          { at: sec(0.9), x: 0, y: -size * 0.4, scale: 1, rotation: 0, opacity: 1, ease: LINEAR },
        ]),
      }),
      makeSceneTextElement({ id: ctx.idGen("el"),
        name: "Wordmark", content: String(params["wordmark"]),
        start: sec(0.4), end: dur,
        style: { fontFamily: "sans-serif", fontSize: Math.round(ctx.height / 10), color: "#ffffff", align: "center" },
        transform: staticTransform(0, size * 0.45),
        animators: [{ selector: "chars", range: [0, 0.4], animate: { y: 70, opacity: 0 } }],
      }),
      // underline: wipes left→right via scaleX 0→1 (scale is center-origin, so x compensates)
      makeShapeElement({ id: ctx.idGen("el"),
        name: "Underline", shape: "rect", fill: ACCENT,
        w: size * 2.8, h: Math.max(8, size * 0.06), cornerRadius: 4,
        start: sec(1.2), end: dur,
        transform: keysTransform([
          { at: 0, x: -size * 1.4, y: size * 0.75, scaleX: 0, opacity: 1, ease: EASE_OUT },
          { at: sec(0.45), x: 0, y: size * 0.75, scaleX: 1, opacity: 1, ease: LINEAR },
        ]),
      }),
    ];
    if (params["particles"] !== false) {
      elements.push({
        kind: "emitter", id: ctx.idGen("el"), name: "Burst",
        start: sec(0.9), end: dur,
        transform: staticTransform(0, -size * 0.4),
        enabled: true,
        particle: {
          rate: 90, lifetime: 1.3, speed: 380, spread: Math.PI * 2,
          direction: -Math.PI / 2, size: 4, color: ACCENT, gravity: 300,
        },
      });
    }
    return { durationTicks: dur, elements };
  },
};

// ---------------------------------------------------------------------------
// title-card — kicker + headline + subline on a backdrop with accent orbs
// ---------------------------------------------------------------------------
export const titleCard: MotionSkill = {
  id: "title-card",
  name: "Title card",
  capabilities: ["kicker + headline + subline stack", "backdrop wash", "accent orbs", "underline wipe"],
  requiredElements: ["shape", "text"],
  params: {
    headline: { type: "string", required: true },
    kicker: { type: "string", default: "" },
    subline: { type: "string", default: "" },
    orbs: { type: "boolean", default: true },
    bgGradient: { type: "boolean", default: false, description: "diagonal gradient backdrop (base → black) instead of flat wash" },
  },
  timingConstraints: { minTicks: sec(2.5), maxTicks: sec(12) },
  effectsUsed: [],
  perfCost: "low",
  renderCompat: "scene-renderer + frame-export",
  knowledge: ["composition-hierarchy", "typography-layout", "color-theory", "kinetic-typography"],
  example: "kicker fades, headline chars rise, underline wipes, subline settles",
  build(params, ctx): SceneRecipe {
    const dur = sec(4.5);
    const { width: W, height: H } = ctx;
    const ACCENT = ctx.palette.accent;
    const backdrop = makeShapeElement({ id: ctx.idGen("el"), name: "Backdrop", shape: "rect", fill: ctx.palette.base, w: W, h: H, end: dur });
    if (params["bgGradient"] === true) {
      backdrop.gradient = {
        angle: -Math.PI / 3,
        stops: [{ at: 0, color: ctx.palette.base }, { at: 1, color: "#000000" }],
      };
    }
    const elements: SceneElement[] = [backdrop];
    if (params["orbs"] !== false) {
      for (const [i, cfg] of ([
        { x: W * 0.38, y: -H * 0.3, s: 340, o: 0.22, t0: sec(0.15) },
        { x: -W * 0.42, y: H * 0.32, s: 220, o: 0.15, t0: sec(0.3) },
      ] as const).entries()) {
        elements.push(makeShapeElement({ id: ctx.idGen("el"),
          name: `Orb ${i + 1}`, shape: "ellipse", fill: ACCENT, w: cfg.s, h: cfg.s,
          start: cfg.t0, end: dur,
          transform: keysTransform([
            { at: 0, x: cfg.x, y: cfg.y, scale: 0, opacity: cfg.o, ease: SPRING },
            { at: sec(0.7), x: cfg.x, y: cfg.y, scale: 1, opacity: cfg.o, ease: LINEAR },
          ]),
        }));
      }
    }
    const kicker = String(params["kicker"] ?? "");
    if (kicker) {
      elements.push(makeSceneTextElement({ id: ctx.idGen("el"),
        name: "Kicker", content: kicker,
        start: sec(0.3), end: dur,
        style: { fontFamily: "sans-serif", fontSize: Math.round(H / 22), color: ACCENT, align: "center" },
        transform: staticTransform(0, -H * 0.18),
        animators: [{ selector: "chars", range: [0, 0.25], animate: { y: 30, opacity: 0 } }],
      }));
    }
    elements.push(
      makeSceneTextElement({ id: ctx.idGen("el"),
        name: "Headline", content: String(params["headline"]),
        start: sec(0.55), end: dur,
        style: { fontFamily: "sans-serif", fontSize: Math.round(H / 8), color: "#ffffff", align: "center" },
        transform: staticTransform(0, -H * 0.03),
        animators: [{ selector: "chars", range: [0, 0.3], animate: { y: 90, rotation: 0.15, opacity: 0 } }],
      }),
      makeShapeElement({ id: ctx.idGen("el"),
        name: "Underline", shape: "rect", fill: ACCENT, w: W * 0.32, h: Math.max(8, H * 0.012), cornerRadius: 4,
        start: sec(1.8), end: dur,
        transform: keysTransform([
          { at: 0, x: -W * 0.16, y: H * 0.09, scaleX: 0, opacity: 1, ease: EASE_OUT },
          { at: sec(0.45), x: 0, y: H * 0.09, scaleX: 1, opacity: 1, ease: LINEAR },
        ]),
      }),
    );
    const subline = String(params["subline"] ?? "");
    if (subline) {
      elements.push(makeSceneTextElement({ id: ctx.idGen("el"),
        name: "Subline", content: subline,
        start: sec(2.2), end: dur,
        style: { fontFamily: "sans-serif", fontSize: Math.round(H / 19), color: ctx.palette.muted, align: "center" },
        transform: keysTransform([
          { at: 0, x: 0, y: H * 0.2, opacity: 0, ease: EASE_OUT },
          { at: sec(0.5), x: 0, y: H * 0.18, opacity: 1, ease: LINEAR },
        ]),
      }));
    }
    return { durationTicks: dur, elements };
  },
};

// ---------------------------------------------------------------------------
// particle-burst — standalone emitter accent
// ---------------------------------------------------------------------------
export const particleBurst: MotionSkill = {
  id: "particle-burst",
  name: "Particle burst",
  capabilities: ["burst", "fountain", "ambient drift"],
  requiredElements: ["emitter"],
  params: {
    rate: { type: "number", min: 10, max: 300, default: 110 },
    lifetime: { type: "number", min: 0.3, max: 4, default: 1.4 },
    speed: { type: "number", min: 50, max: 1200, default: 400 },
    size: { type: "number", min: 1, max: 20, default: 4 },
    gravity: { type: "number", min: -800, max: 800, default: 300 },
    direction: { type: "string", enum: ["up", "down", "radial"], default: "radial" },
    x: { type: "number", default: 0 },
    y: { type: "number", default: 0 },
    color: { type: "string", default: "" },
    durationSec: { type: "number", min: 1, max: 10, default: 2.5 },
  },
  timingConstraints: { minTicks: sec(0.5), maxTicks: sec(15) },
  effectsUsed: [],
  perfCost: "medium",
  renderCompat: "scene-renderer + frame-export",
  knowledge: ["particle-systems", "rhythm-sync"],
  example: "accent burst fired once behind a landing element",
  build(params, ctx): SceneRecipe {
    const dur = sec(Math.min(10, Math.max(0.5, Number(params["durationSec"]) || 2.5)));
    const dir = params["direction"] === "up" ? -Math.PI / 2 : params["direction"] === "down" ? Math.PI / 2 : -Math.PI / 2;
    const spread = params["direction"] === "radial" ? Math.PI * 2 : Math.PI / 3;
    const el: SceneElement = {
      kind: "emitter", id: ctx.idGen("el"), name: "Burst",
      start: 0, end: dur,
      transform: staticTransform(Number(params["x"]) || 0, Number(params["y"]) || 0),
      enabled: true,
      particle: {
        rate: Math.min(300, Math.max(10, Number(params["rate"]) || 110)),
        lifetime: Math.min(4, Math.max(0.3, Number(params["lifetime"]) || 1.4)),
        speed: Math.min(1200, Math.max(50, Number(params["speed"]) || 400)),
        spread, direction: dir,
        size: Math.min(20, Math.max(1, Number(params["size"]) || 4)),
        color: String(params["color"] || ctx.palette.accent),
        gravity: Math.min(800, Math.max(-800, Number(params["gravity"]) || 300)),
      },
    };
    return { durationTicks: dur, elements: [el] };
  },
};

// ---------------------------------------------------------------------------
// lower-third — name plate sliding in from the left
// ---------------------------------------------------------------------------
export const lowerThird: MotionSkill = {
  id: "lower-third",
  name: "Lower third",
  capabilities: ["name plate slide-in", "accent bar", "role line"],
  requiredElements: ["shape", "text"],
  params: {
    name: { type: "string", required: true },
    role: { type: "string", default: "" },
    side: { type: "string", enum: ["left", "right"], default: "left" },
  },
  timingConstraints: { minTicks: sec(1.5), maxTicks: sec(12) },
  effectsUsed: [],
  perfCost: "low",
  renderCompat: "scene-renderer + frame-export",
  knowledge: ["typography-layout", "easing-curves", "composition-hierarchy"],
  example: "accent bar + name slides in lower-left, role fades under it",
  build(params, ctx): SceneRecipe {
    const dur = sec(4);
    const { width: W, height: H } = ctx;
    const ACCENT = ctx.palette.accent;
    const left = params["side"] !== "right";
    const sgn = left ? -1 : 1;
    const plateX = sgn * -W * 0.28;
    const barX = sgn * -W * 0.44;
    const elements: SceneElement[] = [
      makeShapeElement({ id: ctx.idGen("el"),
        name: "Bar", shape: "rect", fill: ACCENT, w: Math.max(10, H * 0.018), h: H * 0.16, cornerRadius: 4,
        start: 0, end: dur,
        transform: keysTransform([
          { at: 0, x: barX + sgn * 60, y: H * 0.32, scaleY: 0, opacity: 1, ease: SPRING },
          { at: sec(0.35), x: barX, y: H * 0.32, scaleY: 1, opacity: 1, ease: LINEAR },
        ]),
      }),
      makeSceneTextElement({ id: ctx.idGen("el"),
        name: "Name", content: String(params["name"]),
        start: sec(0.15), end: dur,
        style: { fontFamily: "sans-serif", fontSize: Math.round(H / 14), color: "#ffffff", align: left ? "left" : "right" },
        transform: keysTransform([
          { at: 0, x: plateX + sgn * 80, y: H * 0.3, opacity: 0, ease: EASE_OUT },
          { at: sec(0.45), x: plateX, y: H * 0.3, opacity: 1, ease: LINEAR },
        ]),
      }),
    ];
    const role = String(params["role"] ?? "");
    if (role) {
      elements.push(makeSceneTextElement({ id: ctx.idGen("el"),
        name: "Role", content: role,
        start: sec(0.5), end: dur,
        style: { fontFamily: "sans-serif", fontSize: Math.round(H / 24), color: ctx.palette.muted, align: left ? "left" : "right" },
        transform: keysTransform([
          { at: 0, x: plateX, y: H * 0.37, opacity: 0, ease: EASE_OUT },
          { at: sec(0.4), x: plateX, y: H * 0.37, opacity: 1, ease: LINEAR },
        ]),
      }));
    }
    return { durationTicks: dur, elements };
  },
};

// ---------------------------------------------------------------------------
// parallax — depth-layered drift: far/mid/near elements slide at different speeds
// ---------------------------------------------------------------------------
export const parallax: MotionSkill = {
  id: "parallax",
  name: "Parallax layers",
  capabilities: ["depth-separated drift", "layered accent field", "slow lateral motion"],
  requiredElements: ["shape", "text"],
  params: {
    layers: { type: "integer", min: 2, max: 5, default: 3, description: "depth layers" },
    drift: { type: "number", min: 20, max: 600, default: 160, description: "px the nearest layer travels" },
    direction: { type: "string", enum: ["left", "right"], default: "left" },
    durationSec: { type: "number", min: 2, max: 20, default: 6 },
    caption: { type: "string", default: "", description: "near-layer text (optional)" },
  },
  timingConstraints: { minTicks: sec(2), maxTicks: sec(20) },
  effectsUsed: [],
  perfCost: "low",
  renderCompat: "scene-renderer + frame-export",
  knowledge: ["camera-parallax", "composition-hierarchy", "easing-curves"],
  example: "orbs drift at 0.25×/0.6×/1× speeds while a caption stays pinned",
  build(params, ctx): SceneRecipe {
    const dur = sec(Math.min(20, Math.max(2, Number(params["durationSec"]) || 6)));
    const { width: W, height: H } = ctx;
    const n = Math.min(5, Math.max(2, Math.round(Number(params["layers"]) || 3)));
    const sgn = params["direction"] === "right" ? 1 : -1;
    const drift = Math.min(600, Math.max(20, Number(params["drift"]) || 160));
    const elements: SceneElement[] = [
      makeShapeElement({ id: ctx.idGen("el"), name: "Backdrop", shape: "rect", fill: ctx.palette.base, w: W, h: H, end: dur }),
    ];
    for (let i = 0; i < n; i++) {
      const depth = (i + 1) / n;                      // 0..1 far→near
      const speed = 0.25 + depth * 0.75;              // parallax factor
      const size = H * (0.28 - depth * 0.16);         // nearer = smaller marks read sharper
      const x = -W * 0.35 + (i * W * 0.7) / Math.max(1, n - 1);
      const y = (i % 2 === 0 ? -1 : 1) * H * 0.22;
      elements.push(makeShapeElement({ id: ctx.idGen("el"),
        name: `Layer ${i + 1}`, shape: "ellipse", fill: ctx.palette.accent,
        w: size, h: size, start: 0, end: dur,
        transform: keysTransform([
          { at: 0, x, y, scale: 1, opacity: 0.12 + depth * 0.2, ease: LINEAR },
          { at: dur, x: x + sgn * drift * speed, y, scale: 1, opacity: 0.12 + depth * 0.2, ease: LINEAR },
        ]),
      }));
    }
    const caption = String(params["caption"] ?? "");
    if (caption) {
      elements.push(makeSceneTextElement({ id: ctx.idGen("el"),
        name: "Caption", content: caption, start: sec(0.3), end: dur,
        style: { fontFamily: "sans-serif", fontSize: Math.round(H / 9), color: "#ffffff", align: "center" },
        transform: staticTransform(0, 0),
        animators: [{ selector: "chars", range: [0, 0.3], animate: { y: 60, opacity: 0 } }],
      }));
    }
    return { durationTicks: dur, elements };
  },
};

// ---------------------------------------------------------------------------
// camera-drift — Ken-Burns-style push: a group scales+pans slowly
// ---------------------------------------------------------------------------
export const cameraDrift: MotionSkill = {
  id: "camera-drift",
  name: "Camera drift",
  capabilities: ["slow push-in/out", "lateral pan", "group-level transform"],
  requiredElements: ["group", "shape"],
  params: {
    push: { type: "string", enum: ["in", "out"], default: "in" },
    panX: { type: "number", min: -300, max: 300, default: 60, description: "px lateral drift" },
    scale: { type: "number", min: 1.02, max: 1.4, default: 1.12, description: "end scale for push-in" },
    durationSec: { type: "number", min: 2, max: 30, default: 6 },
    caption: { type: "string", default: "" },
  },
  timingConstraints: { minTicks: sec(2), maxTicks: sec(30) },
  effectsUsed: [],
  perfCost: "low",
  renderCompat: "scene-renderer + frame-export",
  knowledge: ["camera-parallax", "easing-curves"],
  example: "whole frame pushes 1.12× while panning right — everything inside moves together",
  build(params, ctx): SceneRecipe {
    const dur = sec(Math.min(30, Math.max(2, Number(params["durationSec"]) || 6)));
    const { width: W, height: H } = ctx;
    const pushIn = params["push"] !== "out";
    const endScale = Math.min(1.4, Math.max(1.02, Number(params["scale"]) || 1.12));
    const s0 = pushIn ? 1 : endScale, s1 = pushIn ? endScale : 1;
    const panX = Math.min(300, Math.max(-300, Number(params["panX"]) || 60));
    const caption = String(params["caption"] ?? "");
    const inner: SceneElement[] = [
      makeShapeElement({ id: ctx.idGen("el"), name: "Drift field", shape: "rect", fill: ctx.palette.base, w: W * 1.4, h: H * 1.4, start: 0, end: dur }),
      makeShapeElement({ id: ctx.idGen("el"),
        name: "Drift orb", shape: "ellipse", fill: ctx.palette.accent,
        w: H * 0.5, h: H * 0.5, start: 0, end: dur,
        transform: staticTransform(W * 0.22, -H * 0.1, 0.3),
      }),
    ];
    if (caption) {
      inner.push(makeSceneTextElement({ id: ctx.idGen("el"),
        name: "Drift caption", content: caption, start: 0, end: dur,
        style: { fontFamily: "sans-serif", fontSize: Math.round(H / 8), color: "#ffffff", align: "center" },
        transform: staticTransform(0, H * 0.1),
      }));
    }
    const group: SceneElement = {
      kind: "group", id: ctx.idGen("el"), name: "Camera",
      start: 0, end: dur, enabled: true,
      transform: keysTransform([
        { at: 0, x: 0, y: 0, scale: s0, rotation: 0, opacity: 1, ease: EASE_IN_OUT },
        { at: dur, x: panX, y: 0, scale: s1, rotation: 0, opacity: 1, ease: LINEAR },
      ]),
      elements: inner,
    };
    return { durationTicks: dur, elements: [group] };
  },
};

// ---------------------------------------------------------------------------
// data-bars — labeled bars growing from a baseline (data visualization)
// ---------------------------------------------------------------------------
export const dataBars: MotionSkill = {
  id: "data-bars",
  name: "Data bars",
  capabilities: ["labeled bar growth", "staggered values", "baseline rule"],
  requiredElements: ["shape", "text"],
  params: {
    values: { type: "array", required: true, description: "numbers, e.g. [32, 58, 87]" },
    labels: { type: "array", default: [], description: "per-bar labels" },
    durationSec: { type: "number", min: 2, max: 15, default: 4 },
    staggerSec: { type: "number", min: 0, max: 1, default: 0.18 },
  },
  timingConstraints: { minTicks: sec(1.5), maxTicks: sec(15) },
  effectsUsed: [],
  perfCost: "low",
  renderCompat: "scene-renderer + frame-export",
  knowledge: ["timing-spacing", "composition-hierarchy", "easing-curves"],
  example: "3 bars spring from a baseline, staggered 0.18s, labels under each",
  build(params, ctx): SceneRecipe {
    const dur = sec(Math.min(15, Math.max(1.5, Number(params["durationSec"]) || 4)));
    const { width: W, height: H } = ctx;
    const values = (Array.isArray(params["values"]) ? params["values"] : [])
      .map((v) => Number(v)).filter((v) => Number.isFinite(v) && v > 0);
    const labels = Array.isArray(params["labels"]) ? params["labels"].map(String) : [];
    const stagger = sec(Math.min(1, Math.max(0, Number(params["staggerSec"]) || 0.18)));
    const maxV = Math.max(...values, 1);
    const elements: SceneElement[] = [
      makeShapeElement({ id: ctx.idGen("el"), name: "Backdrop", shape: "rect", fill: ctx.palette.base, w: W, h: H, end: dur }),
      // baseline rule
      makeShapeElement({ id: ctx.idGen("el"),
        name: "Baseline", shape: "rect", fill: ctx.palette.muted,
        w: W * 0.7, h: Math.max(3, H * 0.006), cornerRadius: 2,
        start: 0, end: dur,
        transform: staticTransform(0, H * 0.28),
      }),
    ];
    const n = values.length;
    const span = W * 0.6;
    const barW = Math.min(W * 0.12, span / Math.max(1, n) * 0.55);
    const barMaxH = H * 0.5;
    values.forEach((v, i) => {
      const h = Math.max(H * 0.04, (v / maxV) * barMaxH);
      const x = n > 1 ? -span / 2 + (i * span) / (n - 1) : 0;
      const t0 = sec(0.3) + i * stagger;
      // scaleY grows from the baseline: transform origin is center, so the
      // bar's y tracks the growing half-height.
      elements.push(makeShapeElement({ id: ctx.idGen("el"),
        name: `Bar ${labels[i] ?? i + 1}`, shape: "rect", fill: ctx.palette.accent,
        w: barW, h, cornerRadius: 6, start: t0, end: dur,
        transform: keysTransform([
          { at: 0, x, y: H * 0.28, scaleY: 0.02, opacity: 1, ease: SPRING },
          { at: sec(0.5), x, y: H * 0.28 - h / 2, scaleY: 1, opacity: 1, ease: LINEAR },
        ]),
      }));
      if (labels[i]) {
        elements.push(makeSceneTextElement({ id: ctx.idGen("el"),
          name: `Label ${i + 1}`, content: labels[i]!,
          start: t0 + sec(0.2), end: dur,
          style: { fontFamily: "sans-serif", fontSize: Math.round(H / 26), color: ctx.palette.muted, align: "center" },
          transform: keysTransform([
            { at: 0, x, y: H * 0.34, opacity: 0, ease: EASE_OUT },
            { at: sec(0.35), x, y: H * 0.34, opacity: 1, ease: LINEAR },
          ]),
        }));
      }
    });
    return { durationTicks: dur, elements };
  },
};

export const BUILTIN_SKILLS: MotionSkill[] = [
  kineticType, logoReveal, titleCard, particleBurst, lowerThird,
  parallax, cameraDrift, dataBars,
];
