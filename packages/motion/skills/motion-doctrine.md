---
id: motion-doctrine
name: Motion Doctrine
stage: any
triggers: [motion, animation, animate, intro, outro, title, always, brief, design]
---

# Motion Doctrine

Core doctrine for every animated piece AIEdit produces. Load for any
creative brief; it defines the floor, not the ceiling.

## Principles

1. **Everything on screen moves for a reason.** Motion guides attention;
   decoration motion reads as noise.
2. **One idea per beat.** A screen that says two things says neither.
3. **In > hold > out.** Every element has an entrance, a readable hold, and
   either an exit or a deliberate stay. Never pop.
4. **Follow-through is mandatory.** Nothing stops dead unless the stop is
   the effect (a hit, a snap, a freeze).
5. **Contrast creates hierarchy** — big/small, fast/slow, still/moving.
   If everything animates, nothing does.

## When to use / avoid

- Use: every motion brief; this is the baseline review standard.
- Avoid overriding with per-skill doctrine — skill files specialize this.

## Technical implementation (AIEdit)

- Entrances/exits = transform keyframes (`x,y,scaleX,scaleY,rotation,opacity`)
  with `bezier` or `spring` ease — never `linear` on a landing key.
- Holds = static value + `hold` ease to the next beat.
- Stagger = offset element `start`/`end` windows or animator `range`
  fractions; 40–80ms per unit for type.
- Every scene needs ≥1 still element (background, guide, footer) so the
  moving elements read as motion.

## Supported capabilities

elementKinds: all · easeKinds: linear, hold, bezier, spring ·
transformFields: x, y, scaleX, scaleY, rotation, opacity ·
textAnimatorSelectors: chars, words

## Parameters

- `staggerMs`: 40–80 per unit (type), 100–200 (cards)
- `entranceSec`: 0.4–0.9 hero, 0.25–0.5 support
- `overshoot`: spring damping < 60 visible bounce; 80–120 settled

## Good / bad

- GOOD: headline springs in at 0.5s, holds, support copy eases up 200ms later.
- BAD: all elements tween linearly from edge to center simultaneously.

## Validation

- Lint: every element's first key must not be `linear`-into-motion without
  an intent flag; every `end > start`; durations within skill constraints.
- Critic: no element enters and exits inside <0.5s (unreadable pop).
