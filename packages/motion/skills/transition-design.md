---
id: transition-design
name: Transition Design
stage: planning
triggers: [transition, wipe, fade, dissolve, dip, cut, between-scenes]
---

# Transition Design

Choosing and timing what happens at the seam between scenes/clips.

## Principles

1. **The transition is a statement.** Hard cut = confidence; fade =
   softness; dip-black = chapter break. Pick deliberately, default to cut.
2. **Timing splits from presentation.** Duration+curve (timing) and the
   visual recipe (presentation) are chosen separately — a 0.3s spring wipe
   and a 0.3s eased wipe share schedule, differ in feel.
3. **Transitions belong to the slower element.** Match transition energy
   to the calmer scene, not the busier one.
4. **Never transition into a moving focal element.** The incoming scene's
   hero should be near-still at the moment it becomes readable.

## When to use / avoid

- Use: scene seams, montage pacing, mood shifts (dip-black for chapters).
- Avoid: decorative transition variety (a different wipe every cut reads
  as a slideshow demo).

## Technical implementation (AIEdit)

- Current: `transitions.{in,out}` on clips — `fade` | `dip-black` with
  duration ticks. These are edge fades (self-contained).
- Duration: 0.2–0.35s fades (polish), 0.4–0.8s dips (chapter breaks).
- Plan longer seam effects as hand-authored elements bridging the
  boundary (shape wipe) until Phase 5 lands full transition objects.

## Supported capabilities

transitionTypes: fade, dip-black · element bridge: any scene element

## Parameters

- `fadeSec`: 0.2–0.35 · `dipSec`: 0.4–0.8
- `edgeBoth`: set `in`+`out` symmetric only when scene floats on black

## Good / bad

- GOOD: dip-black between chapters; hard cuts inside a chapter; a shape
  from scene A expands to wipe into B.
- BAD: random mix of fades/wipes per cut; fade into an element mid-flight.

## Validation

- Lint: duration within bounds; transition type ∈ transitionTypes.
- Critic: transition duration > incoming hero's first-motion delay =
  the transition hides the entrance.
