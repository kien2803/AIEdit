import type { Mask } from "@aiedit/core";

/**
 * Mask rasterization shared by the clip path (compositor mask texture) and
 * scene elements (Canvas2D compositing). Mask geometry is normalized 0..1 in
 * the target space — for clips that's the drawn quad, for elements the scene
 * frame.
 */

/** Trace one mask shape into the current path in a w×h px space. */
export function maskPath(ctx: CanvasRenderingContext2D, m: Mask, w: number, h: number): void {
  if (m.shape === "poly" && m.points && m.points.length >= 3) {
    // expansion scales points around the centroid
    let cx = 0, cy = 0;
    for (const p of m.points) { cx += p.x; cy += p.y; }
    cx /= m.points.length; cy /= m.points.length;
    const s = Math.max(0.01, 1 + m.expansion * 2);
    ctx.beginPath();
    m.points.forEach((p, i) => {
      const x = (cx + (p.x - cx) * s) * w;
      const y = (cy + (p.y - cy) * s) * h;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.closePath();
    return;
  }
  const cx = m.x * w, cy = m.y * h;
  const hw = Math.max(0.5, (m.w / 2 + m.expansion) * w);
  const hh = Math.max(0.5, (m.h / 2 + m.expansion) * h);
  ctx.beginPath();
  if (m.shape === "rect") ctx.rect(cx - hw, cy - hh, hw * 2, hh * 2);
  else ctx.ellipse(cx, cy, hw, hh, 0, 0, Math.PI * 2);
}

function fillMask(ctx: CanvasRenderingContext2D, m: Mask, w: number, h: number): void {
  const featherPx = m.feather * Math.max(w, h);
  ctx.save();
  ctx.filter = featherPx > 0.5 ? `blur(${featherPx.toFixed(1)}px)` : "none";
  maskPath(ctx, m, w, h);
  ctx.fill();
  ctx.restore();
}

/**
 * Rasterize a set of masks into `canvas` (w×h px). White = kept.
 * Semantics: union of keep-shapes minus union of inverted shapes.
 */
export function rasterizeMasks(masks: Mask[], w: number, h: number, canvas: HTMLCanvasElement): HTMLCanvasElement {
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#fff";
  for (const m of masks) if (!m.invert) fillMask(ctx, m, w, h);
  if (masks.some((m) => m.invert)) {
    ctx.globalCompositeOperation = "destination-out";
    for (const m of masks) if (m.invert) fillMask(ctx, m, w, h);
    ctx.globalCompositeOperation = "source-over";
  }
  return canvas;
}

/** Single-mask convenience (scene elements carry one mask). */
export function rasterizeMask(mask: Mask, w: number, h: number, canvas: HTMLCanvasElement): HTMLCanvasElement {
  return rasterizeMasks([mask], w, h, canvas);
}
