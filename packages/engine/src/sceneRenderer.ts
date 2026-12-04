import type { EffectInstance, LinearGradient, Project, Scene, SceneElement, TimeTicks } from "@aiedit/core";
import { sample, ticks, sourceTimeAt, wordUnitIndex } from "@aiedit/core";
import type { FootageElement } from "@aiedit/core";
import { rasterizeMask } from "./mask.js";
import { uniformsFor } from "./effects.js";

/** BlendMode → Canvas2D globalCompositeOperation (M7). */
const CANVAS_BLEND: Record<string, GlobalCompositeOperation> = {
  normal: "source-over",
  add: "lighter",
  screen: "screen",
  multiply: "multiply",
  lighten: "lighten",
  darken: "darken",
};

/**
 * Element effects → ctx.filter (M7). Only CSS-filter-expressible params map;
 * wheels/curves/LUT/chroma/sharpen/vignette are compositor-only and ignored.
 */
function cssFilterFor(effects: EffectInstance[]): string {
  const u = uniformsFor(effects);
  const parts: string[] = [];
  if (u.exposure !== 0) parts.push(`brightness(${Math.pow(2, u.exposure).toFixed(3)})`);
  if (u.contrast !== 1) parts.push(`contrast(${u.contrast.toFixed(3)})`);
  if (u.saturation !== 1) parts.push(`saturate(${u.saturation.toFixed(3)})`);
  if (u.grayscale) parts.push(`grayscale(${u.grayscale.toFixed(3)})`);
  if (u.blurPx) parts.push(`blur(${u.blurPx.toFixed(1)}px)`);
  if (u.hueShift) parts.push(`hue-rotate(${((u.hueShift * 180) / Math.PI).toFixed(1)}deg)`);
  if (u.satShift) parts.push(`saturate(${(1 + u.satShift).toFixed(3)})`);
  if (u.lightShift) parts.push(`brightness(${(1 + u.lightShift).toFixed(3)})`);
  return parts.join(" ") || "none";
}

/**
 * LinearGradient → CanvasGradient in element space — the axis runs through
 * the element centre at `angle` and is long enough to cover the diagonal,
 * so any angle spans the full w×h box.
 */
function gradientFill(ctx: CanvasRenderingContext2D, g: LinearGradient, w: number, h: number): CanvasGradient {
  const dx = Math.cos(g.angle), dy = Math.sin(g.angle);
  const half = (Math.abs(dx) * w + Math.abs(dy) * h) / 2;
  const grad = ctx.createLinearGradient(-dx * half, -dy * half, dx * half, dy * half);
  const stops = g.stops.length ? g.stops : [{ at: 0, color: "#000" }, { at: 1, color: "#000" }];
  for (const s of [...stops].sort((a, b) => a.at - b.at)) {
    grad.addColorStop(Math.max(0, Math.min(1, s.at)), s.color);
  }
  return grad;
}

/**
 * 2D scene renderer (Canvas2D → texture). The SceneRenderer interface is what
 * PixiJS/Three.js implementations will implement later; the engine only knows
 * "render scene at scene-local time into a source the compositor can draw".
 */
export interface SceneRenderer {
  render(scene: Scene, t: TimeTicks, target: CanvasRenderingContext2D, ctx: SceneRenderContext): void;
}

export interface SceneRenderContext {
  project: Project;
  /**
   * Per-instance element overrides from the owning SceneClip (`params`),
   * keyed "elementId.propId" — reusable scene instances with local values (P4).
   */
  params?: Record<string, number | string> | undefined;
  /** Resolve a media element for a footage element (keyed per element). */
  mediaFor(key: string, assetId: string): { el?: HTMLVideoElement | HTMLImageElement } | undefined;
  syncMedia(el: HTMLVideoElement | HTMLImageElement, sourceTicks: TimeTicks, playing: boolean, rate: number): void;
}

export class CanvasSceneRenderer implements SceneRenderer {
  render(scene: Scene, t: TimeTicks, ctx2d: CanvasRenderingContext2D, ctx: SceneRenderContext): void {
    const { project } = ctx;
    const W = project.settings.width, H = project.settings.height;
    ctx2d.save();
    ctx2d.translate(W / 2, H / 2); // element transforms are center-origin
    // Virtual camera (M7): first active camera frames the whole scene —
    // apply its inverse (un-zoom, un-rotate, un-translate) to scene space.
    const cam = scene.elements.find(
      (e) => e.kind === "camera" && e.enabled && t >= e.start && t < e.end,
    );
    if (cam && cam.kind === "camera") {
      const ct = sample(cam.transform, t - cam.start);
      const z = Math.max(0.01, cam.zoom * ct.scaleX);
      ctx2d.scale(1 / z, 1 / z);
      ctx2d.rotate(-ct.rotation);
      ctx2d.translate(-ct.x, -ct.y);
    }
    for (const el of scene.elements) {
      this.renderElement(el, t, ctx2d, ctx);
    }
    ctx2d.restore();
  }

  private renderElement(el: SceneElement, t: TimeTicks, ctx2d: CanvasRenderingContext2D, ctx: SceneRenderContext): void {
    if (!el.enabled || t < el.start || t >= el.end) return;
    const local = t - el.start;
    // Scene-clip param overrides ("elementId.propId") sit on top of keyframes.
    const pv = (prop: string): number | string | undefined => ctx.params?.[`${el.id}.${prop}`];
    const num = (prop: string, fallback: number): number => {
      const v = pv(prop);
      return typeof v === "number" ? v : fallback;
    };
    const str = (prop: string, fallback: string): string => {
      const v = pv(prop);
      return typeof v === "string" ? v : fallback;
    };
    const tr = { ...sample(el.transform, local) };
    for (const k of ["x", "y", "scaleX", "scaleY", "rotation", "opacity"] as const) {
      const v = pv(k);
      if (typeof v === "number") tr[k] = v;
    }
    // Masked elements render into a temp buffer, get the mask applied via
    // destination-in, then composite — the mask never touches siblings.
    const tmp = el.mask ? this.tempCtxFor(ctx2d.canvas.width, ctx2d.canvas.height) : null;
    const out = tmp ?? ctx2d;
    out.save();
    out.translate(tr.x, tr.y);
    out.rotate(tr.rotation);
    out.scale(tr.scaleX, tr.scaleY);
    out.globalAlpha *= Math.max(0, Math.min(1, tr.opacity));
    // per-element blend + effects (M7)
    if (el.blend) out.globalCompositeOperation = CANVAS_BLEND[el.blend] ?? "source-over";
    if (el.effects?.length) out.filter = cssFilterFor(el.effects);

    switch (el.kind) {
      case "shape": {
        const w = num("w", el.w), h = num("h", el.h), r = num("cornerRadius", el.cornerRadius ?? 0);
        out.fillStyle = el.gradient
          ? gradientFill(out, el.gradient, w, h)
          : str("fill", el.fill);
        if (el.shape === "rect") {
          if (r > 0) {
            out.beginPath();
            out.roundRect(-w / 2, -h / 2, w, h, r);
            out.fill();
          } else {
            out.fillRect(-w / 2, -h / 2, w, h);
          }
        } else {
          out.beginPath();
          out.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
          out.fill();
        }
        break;
      }
      case "text": {
        const fontSize = num("fontSize", el.style.fontSize);
        const content = str("content", el.content);
        out.fillStyle = str("color", el.style.color);
        out.font = `${fontSize}px ${el.style.fontFamily}`;
        out.textBaseline = "middle";
        if (!el.animators?.length) {
          out.textAlign = el.style.align;
          out.fillText(content, 0, 0);
        } else {
          // per-char animators: chars fade/slide in over [range0, range1] of element duration
          const chars = [...content];
          const n = chars.length;
          out.textAlign = "center";
          const widths = chars.map((c) => out.measureText(c).width);
          const total = widths.reduce((a, b) => a + b, 0);
          let cx = el.style.align === "center" ? -total / 2 : el.style.align === "right" ? -total : 0;
          const dur = Math.max(1, el.end - el.start);
          const nt = local / dur;
          // per-char unit index for the "words" selector (core helper —
          // words animate whole-word-at-a-time, spaces ride the prior word)
          const words = el.animators.some((a) => a.selector === "words")
            ? wordUnitIndex(chars)
            : null;
          for (let i = 0; i < n; i++) {
            let alpha = 1, dx = 0, dy = 0, rot = 0, sc = 1;
            for (const an of el.animators) {
              const units = an.selector === "chars" ? n : words!.count;
              const idx = an.selector === "chars" ? i : words!.unitOf[i]!;
              const u = units <= 1 ? 0 : idx / (units - 1);
              const span = (an.range[1] - an.range[0]) || 1e-6;
              const p = Math.max(0, Math.min(1, (nt - (an.range[0] + u * span * 0.75)) / (span * 0.25)));
              if (an.animate.opacity !== undefined) alpha *= Math.min(alpha, p + an.animate.opacity * (1 - p));
              else alpha *= p;
              if (an.animate.y !== undefined) dy += an.animate.y * (1 - p);
              if (an.animate.x !== undefined) dx += an.animate.x * (1 - p);
              if (an.animate.rotation !== undefined) rot += an.animate.rotation * (1 - p);
              if (an.animate.scaleX !== undefined) sc *= 1 + (an.animate.scaleX - 1) * (1 - p);
            }
            const cw = widths[i]!;
            out.save();
            out.globalAlpha *= alpha;
            out.translate(cx + cw / 2 + dx, dy);
            out.rotate(rot);
            out.scale(sc, sc);
            out.fillText(chars[i]!, 0, 0);
            out.restore();
            cx += cw;
          }
        }
        break;
      }
      case "footage": {
        const handle = ctx.mediaFor(el.id, el.assetId);
        const v = handle?.el;
        const ready = v instanceof HTMLImageElement ? v.complete && v.naturalWidth > 0 : v && v.readyState >= 2;
        if (v && ready) {
          const src = el.sourceIn + Math.round(local * Math.abs(el.speed));
          ctx.syncMedia(v, src, false, 0);
          const vw = v instanceof HTMLImageElement ? v.naturalWidth : v.videoWidth || 16;
          const vh = v instanceof HTMLImageElement ? v.naturalHeight : v.videoHeight || 9;
          const { project } = ctx;
          const fit = Math.min(project.settings.width / vw, project.settings.height / vh);
          out.drawImage(v, (-vw * fit) / 2, (-vh * fit) / 2, vw * fit, vh * fit);
        }
        break;
      }
      case "group": {
        for (const child of el.elements) this.renderElement(child, t, out, ctx);
        break;
      }
      case "emitter": {
        this.renderParticles(el, local, out);
        break;
      }
      case "camera": break; // frames the scene; draws nothing itself
    }
    out.restore();

    if (tmp && el.mask) {
      const w = ctx2d.canvas.width, h = ctx2d.canvas.height;
      tmp.globalCompositeOperation = "destination-in";
      tmp.drawImage(rasterizeMask(el.mask, w, h, this.maskCanvas ??= document.createElement("canvas")), 0, 0);
      tmp.globalCompositeOperation = "source-over";
      ctx2d.drawImage(tmp.canvas, 0, 0);
    }
  }

  private tmpCanvas: HTMLCanvasElement | null = null;
  private tmpCtx: CanvasRenderingContext2D | null = null;
  private maskCanvas: HTMLCanvasElement | null = null;

  private tempCtxFor(w: number, h: number): CanvasRenderingContext2D {
    if (!this.tmpCanvas) {
      this.tmpCanvas = document.createElement("canvas");
      this.tmpCtx = this.tmpCanvas.getContext("2d")!;
    }
    if (this.tmpCanvas.width !== w) this.tmpCanvas.width = w;
    if (this.tmpCanvas.height !== h) this.tmpCanvas.height = h;
    this.tmpCtx!.clearRect(0, 0, w, h);
    return this.tmpCtx!;
  }

  /** Deterministic particles: particle i born at i/rate, analytic position. */
  private renderParticles(el: Extract<SceneElement, { kind: "emitter" }>, local: TimeTicks, ctx2d: CanvasRenderingContext2D): void {
    const p = el.particle;
    const t = ticks.toSeconds(local);
    const first = Math.max(0, Math.ceil((t - p.lifetime) * p.rate));
    const last = Math.floor(t * p.rate);
    ctx2d.fillStyle = p.color;
    for (let i = first; i <= last; i++) {
      const age = t - i / p.rate;
      if (age < 0 || age > p.lifetime) continue;
      // deterministic per-particle direction jitter
      const jitter = ((i * 2654435761) % 1000) / 1000 - 0.5;
      const dir = p.direction + jitter * p.spread;
      const dist = p.speed * age;
      const x = Math.cos(dir) * dist;
      const y = Math.sin(dir) * dist + 0.5 * p.gravity * age * age;
      ctx2d.globalAlpha = Math.max(0, 1 - age / p.lifetime);
      ctx2d.beginPath();
      ctx2d.arc(x, y, p.size * (1 - (age / p.lifetime) * 0.5), 0, Math.PI * 2);
      ctx2d.fill();
    }
    ctx2d.globalAlpha = 1;
  }
}
