---
id: camera-and-parallax
name: Camera & Parallax
stage: planning
triggers: [camera, parallax, depth, zoom, pan, drift, ken-burns, dolly]
---

# Camera & Parallax

Depth from a 2D engine — layered drift, pushes, and virtual camera moves.

## Principles

1. **Depth = differential motion.** Foreground moves more than background.
   A 3-layer scene at 1.0× / 0.5× / 0.2× drift reads as 3D.
2. **Slow push = premium.** A constant 2–5% scale drift over a shot reads
   as a dolly; it keeps stills alive without being "an effect".
3. **One camera move per shot.** Zoom AND pan AND rotate = seasick.
4. **Parallax needs a foreground.** Drift without a near layer is just a
   pan; include at least one element closer than the subject.

## When to use / avoid

- Use: footage stills, product reveals, atmospheric backgrounds, premium
  slow sections.
- Avoid: during kinetic type reads (competes with the text's own motion),
  or fast-cut sections.

## Technical implementation (AIEdit)

- `parallax` skill: N layers with depth-scaled x/y drift via `group`
  elements and per-layer transform keys.
- `camera-drift` skill: group-level slow scale (Ken Burns) — wrap the
  scene in a group, ease scaleX/Y 1.0→1.05 over the shot.
- Footage elements accept `speed` — slowed footage + push = compound depth.

## Supported capabilities

skills: parallax, camera-drift · elements: group, footage ·
transformFields: x, y, scaleX, scaleY

## Parameters

- `pushAmount`: 1.02–1.08 scale over a shot
- `depthRatio`: layer speeds as powers of ~0.5 from foreground
- `driftEase`: linear only (constant-rate drift reads physical)

## Good / bad

- GOOD: BG drifts 12px/s, subject still, foreground shape passes at 40px/s.
- BAD: camera drift while three elements also have their own entrances.

## Validation

- Lint: drift segments use `linear` ease (rate-constant) or flagged intent.
- Critic: ≥2 depth layers required to call something "parallax";
  camera move overlapping type read window = attention conflict.
