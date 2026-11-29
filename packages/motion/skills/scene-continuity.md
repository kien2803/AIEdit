---
id: scene-continuity
name: Scene Continuity
stage: critique
triggers: [continuity, scene, sequence, flow, cut, boundary, multi-scene, story]
---

# Scene Continuity

Multi-scene pieces must read as one object, not N animations stitched.

## Principles

1. **Directional logic.** If scene A exits left, scene B should enter from
   a related direction — not arbitrary. Motion vectors form a sentence.
2. **Hand-off objects.** A shape/element that survives the cut (growing,
   shrinking, changing role) is the strongest continuity device.
3. **Hierarchy reset.** Each new scene may hold at most one new focal
   element at entry; the rest trails in.
4. **Palette and type continuity.** Gradual shifts are intentional; abrupt
   full palette swaps need a transitional beat (dip, flash, wipe).

## When to use / avoid

- Use: any brief with 2+ scenes; the critic's boundary pass always loads it.
- Avoid: one-scene pieces; jump-cut style where discontinuity is the effect.

## Technical implementation (AIEdit)

- Scenes are separate `SceneClip`s; continuity = element-level
  correspondence across the boundary (same palette token, similar role).
- Hand-off: last elements of scene A's palette/role mirrored in scene B's
  opening elements (e.g., A's accent shape becomes B's underline).
- Boundary review happens on a frame window ±0.5s around the cut.

## Supported capabilities

sceneClip transitions: fade, dip-black · group elements for hand-offs

## Parameters

- `handOffWindow`: 0.3–0.6s before/after boundary
- `maxNewHeroElements`: 1 per scene entry
- `paletteDrift`: accent hue may shift ≤30° per scene without a wipe

## Good / bad

- GOOD: scene A's title shrinks into scene B's logo; same accent, new role.
- BAD: A exits right, B pops in centered with a different accent, no overlap.

## Validation

- Lint: scene boundary has a declared transition or explicit hard-cut.
- Critic: no shared element/palette token across a boundary +
  no transition = continuity flag.
