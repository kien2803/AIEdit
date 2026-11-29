---
id: composition-and-hierarchy
name: Composition & Visual Hierarchy
stage: planning
triggers: [layout, composition, hierarchy, balance, frame, poster, hero, product]
---

# Composition & Visual Hierarchy

How elements occupy the frame and where the eye goes first.

## Principles

1. **One focal point per beat.** Decide the read order: 1st, 2nd, 3rd.
   Hierarchy is created by size × contrast × isolation × motion.
2. **Rule of thirds / center lock.** Product + headline sit on third-lines
   or dead center — never slightly off without intent.
3. **Negative space is material.** ~30–50% of frame stays empty for premium
   looks; dense layouts read as utilitarian, not premium.
4. **Optical > mathematical center.** Vertically center type ~4% high;
   bottom-aligned text feels like it's falling off.

## When to use / avoid

- Use: any brief naming mood/layout/premium/modern; multi-element scenes.
- Avoid: single-element full-bleed moments (interstitial flashes, wipes).

## Technical implementation (AIEdit)

- Canvas coords: center = (0,0); x/y in project px. Place hero text at
  y≈-0.04·height, support at y≈+0.25·height.
- Scale hierarchy: hero element ≥1.6× the next element's visual weight.
- Group elements (`kind:"group"`) to move composited units as one.
- Keep ≥5% safe margin on all edges for social crops.

## Supported capabilities

elementKinds: shape, text, footage, group, emitter · transform: x,y,scale,opacity

## Parameters

- `safeMargin`: 5% of canvas min
- `heroScaleRatio`: ≥1.6 relative to support elements
- `emptyFraction`: 0.3–0.5 for premium moods

## Good / bad

- GOOD: product right-of-center on a third, headline left-aligned to it,
  footer quiet at bottom.
- BAD: three elements same size centered vertically stacked.

## Validation

- Lint: no element outside canvas bounds (respecting transform+scale).
- Critic: bounding-box overlap of two "hero-weight" elements = hierarchy
  violation; total ink coverage >70% flags density.
