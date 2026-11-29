---
id: timing-and-easing
name: Timing & Easing
stage: planning
triggers: [timing, easing, ease, smooth, spring, bounce, snappy, slow, fast, pace]
---

# Timing & Easing

The difference between mechanical and designed motion is mostly this file.

## Principles

1. **Ease is intent.** `bezier` out = settles with confidence;
   `bezier` in-out = glides; `spring` = physical energy; `linear` =
   machines/scans only; `hold` = beat cuts.
2. **Duration sells weight.** Heavier objects take longer to start and
   longer to stop. 0.2s reads instant, 0.6s confident, 1.2s cinematic.
3. **Ease lives on the segment's first key** — `key[i].ease` interpolates
   into key i+1. A landing ease on the last key is dead code.
4. **Rhythm = pattern.** Alternate short/long beats; constant pacing is
   monotonous at any speed.

## When to use / avoid

- Use: every animation; consult before choosing any ease or duration.
- Avoid `linear` on visible entrances; avoid `spring` for slow >1.5s moves.

## Technical implementation (AIEdit)

- `EaseSpec`: `{kind:"linear"} | {kind:"hold"} | {kind:"bezier",cx1..cy2} |
  {kind:"spring",stiffness,damping}`
- Landings: bezier `(0.16,1,0.3,1)` (expo-out) or spring damping 90–140.
- Launches: bezier `(0.7,0,0.84,0)` (expo-in).
- Constant motion (loops, ticks): `linear` only where the seam is invisible.

## Supported capabilities

easeKinds: linear, hold, bezier, spring — all keyframable transform +
gain/pan fields.

## Parameters

- `snappy`: spring stiffness 300–500, damping 80–120
- `smooth`: bezier out (0.16,1,0.3,1)
- `cinematic`: 0.9–1.5s durations, gentler curves
- `rhythmRatio`: short:long ≈ 1:2.5

## Good / bad

- GOOD: scale springs in overshooting ~4%, settles; exit slides with expo-in.
- BAD: opacity fading while position still travels; linear title entrance.

## Validation

- Lint: `ease` kind ∈ easeKinds; bezier control points in [0,1] for cx.
- Critic: flags "mechanical entrances" — first-motion segments using
  `linear` on visible properties.
