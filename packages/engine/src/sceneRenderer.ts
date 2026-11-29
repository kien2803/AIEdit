import type { Project, Scene, SceneElement, TimeTicks } from "@aiedit/core";
import { sample, ticks, sourceTimeAt } from "@aiedit/core";
import type { FootageElement } from "@aiedit/core";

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
    ctx2d.save();
    ctx2d.translate(tr.x, tr.y);
    ctx2d.rotate(tr.rotation);
    ctx2d.scale(tr.scaleX, tr.scaleY);
    ctx2d.globalAlpha *= Math.max(0, Math.min(1, tr.opacity));

    switch (el.kind) {
      case "shape": {
        const w = num("w", el.w), h = num("h", el.h), r = num("cornerRadius", el.cornerRadius ?? 0);
        ctx2d.fillStyle = str("fill", el.fill);
        if (el.shape === "rect") {
          if (r > 0) {
            ctx2d.beginPath();
            ctx2d.roundRect(-w / 2, -h / 2, w, h, r);
            ctx2d.fill();
          } else {
            ctx2d.fillRect(-w / 2, -h / 2, w, h);
          }
        } else {
          ctx2d.beginPath();
          ctx2d.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
          ctx2d.fill();
        }
        break;
      }
      case "text": {
        const fontSize = num("fontSize", el.style.fontSize);
        const content = str("content", el.content);
        ctx2d.fillStyle = str("color", el.style.color);
        ctx2d.font = `${fontSize}px ${el.style.fontFamily}`;
        ctx2d.textBaseline = "middle";
        if (!el.animators?.length) {
          ctx2d.textAlign = el.style.align;
          ctx2d.fillText(content, 0, 0);
        } else {
          // per-char animators: chars fade/slide in over [range0, range1] of element duration
          const chars = [...content];
          const n = chars.length;
          ctx2d.textAlign = "center";
          const widths = chars.map((c) => ctx2d.measureText(c).width);
          const total = widths.reduce((a, b) => a + b, 0);
          let cx = el.style.align === "center" ? -total / 2 : el.style.align === "right" ? -total : 0;
          const dur = Math.max(1, el.end - el.start);
          const nt = local / dur;
          for (let i = 0; i < n; i++) {
            let alpha = 1, dx = 0, dy = 0, rot = 0, sc = 1;
            for (const an of el.animators) {
              const units = an.selector === "chars" ? n : content.split(/\s+/).length;
              const u = units <= 1 ? 0 : i / (units - 1);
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
            ctx2d.save();
            ctx2d.globalAlpha *= alpha;
            ctx2d.translate(cx + cw / 2 + dx, dy);
            ctx2d.rotate(rot);
            ctx2d.scale(sc, sc);
            ctx2d.fillText(chars[i]!, 0, 0);
            ctx2d.restore();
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
          ctx2d.drawImage(v, (-vw * fit) / 2, (-vh * fit) / 2, vw * fit, vh * fit);
        }
        break;
      }
      case "group": {
        for (const child of el.elements) this.renderElement(child, t, ctx2d, ctx);
        break;
      }
      case "emitter": {
        this.renderParticles(el, local, ctx2d);
        break;
      }
    }
    ctx2d.restore();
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
