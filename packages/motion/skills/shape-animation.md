---
id: shape-animation
name: Shape Animation
stage: planning
triggers: [shape, morph, reveal, mask, wipe, geometry, underline, accent]
---

# Shape Animation

Rects, ellipses and what they can honestly do in this engine.

## Principles

1. **Shapes are structural, not decorative.** Underline reveals, accent
   marks, containers, wipes — every shape should carry a role.
2. **Scale-with-anchor.** Grow from a meaningful edge (underline grows
   from left), not from center unless the intent is a bloom.
3. **Morphs are illusions.** rect→ellipse, w/h swap, rotation — engine
   has no path morphing; sell shape change via scale+fade cross-dissolve.
4. **One shape does one job.** If a rect wipes AND highlights AND frames,
   split it into role-named elements.

## When to use / avoid

- Use: underline reveals, background panels, accent marks, wipe bridges,
  focus rings, progress-style graphics.
- Avoid: pretending we have path morphing, bezier-vertex animation, or
  stroke dashes — not in the engine yet. Use opacity+scale staging.

## Technical implementation (AIEdit)

- `ShapeElement`: `rect` | `ellipse` + `fill`, `w`, `h`, `cornerRadius` —
  all keyframable through `element.set` + transform keys.
- Reveal pattern: scaleX 0→1 (keep scaleY=1) with x-offset so it grows
  from the left edge: x = -w/2 + (w/2)·scaleX at each key.
- Cross-dissolve morph: shape A fades out over 0.2s while shape B fades
  in — overlapping `end`/`start` windows.

## Supported capabilities

shapeKinds: rect, ellipse · keyframable: w, h, cornerRadius, transform

## Parameters

- `revealSec`: 0.3–0.5 for underlines/marks
- `dissolveOverlap`: 0.15–0.3s
- `cornerRadius`: 0–min(w,h)/2

## Good / bad

- GOOD: accent underline grows left→right under the headline as it lands.
- BAD: a rect "morphing" to a circle by corner-radius tweening alone at
  large size (reads as squircle drift, not morph).

## Validation

- Lint: shape kind ∈ shapeKinds; w/h positive.
- Critic: scale-driven reveals must pair with matching x anchor shift
  or they read as center-blooms.
