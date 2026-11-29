---
id: motion-blur
name: Motion Blur & Streaking
stage: execution
triggers: [blur, streak, speed, fast, smear, velocity, shutter]
---

# Motion Blur & Streaking

Selling speed in an engine without temporal blur — honest approximations.

## Principles

1. **Blur is velocity made visible.** Fast objects smear along their
   motion vector; the streak length ∝ speed × "shutter".
2. **Directional, not uniform.** A uniform gaussian blur reads as
   out-of-focus, not fast. Streak along the velocity axis.
3. **Lead in, resolve out.** Blur peaks mid-move, sharp at the endpoints —
   the settle frame must be crisp.
4. **Cheaper fakes first.** Scale-stretch along the motion axis
   (scaleX>1 while moving horizontally) reads as streaking at 60% cost.

## When to use / avoid

- Use: fast entrances/exits, whip-style transitions, speed accents.
- Avoid: slow moves, text at its read point, small-size elements
  (sub-40px streaks read as dirt).

## Technical implementation (AIEdit)

- Engine has `style` effects incl. gaussian `blurPx` uniform via
  `color.basic`-adjacent params — true directional blur is NOT available.
- Honest fakes, in order of cost:
  1. `scale` stretch along motion axis during transit (keyframe scaleX/Y).
  2. Duplicate element, offset behind, low opacity (ghost/echo trail).
  3. `effect` blur on a mid-segment only (keyframe effect param if
     supported; else split the element's window around the move).
- Always restore scaleX=scaleY=1 at the landing key.

## Supported capabilities

transformFields: scaleX, scaleY · elements: any (duplicate for echo) ·
effects: blur via uniform where exposed

## Parameters

- `stretchAmount`: 1.1–1.4 along motion axis at peak speed
- `echoCount`: 1–2 trailing copies, opacity 0.15–0.3, offset 20–60px
- `blurPeak`: mid-segment only, ≤8px uniform

## Good / bad

- GOOD: card stretches 1.25× horizontally mid-slide, resolves to 1.0 on
  landing; one echo behind it.
- BAD: element blurred during its hold; vertical stretch on horizontal
  motion.

## Validation

- Lint: stretch keys must be paired with a resolving key (returns to 1.0).
- Critic: blur/stretch present during a read window = readability flag.
