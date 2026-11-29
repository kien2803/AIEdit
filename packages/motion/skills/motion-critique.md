---
id: motion-critique
name: Motion Critique
stage: critique
triggers: [review, critique, evaluate, check, quality, feedback, lint, fix]
---

# Motion Critique

The review doctrine — how to look at a generated piece and find what's
actually wrong. Loaded by the critic stage and for any self-review.

## Review order (check in this sequence)

1. **Intent** — does the piece match the brief's mood and structure?
   A technically perfect wrong-style piece fails here first.
2. **Hierarchy** — is there one focal point per beat? Does size/contrast/
   isolation agree with the intended read order?
3. **Timing** — entrances land on beats? Holds long enough to read?
   Any element "busy" while another should hold attention?
4. **Easing** — any `linear` landings on visible properties? Springs that
   overshoot into mush? Ease on the wrong key (dead ease)?
5. **Continuity** — across scene boundaries: direction logic, palette
   drift, hand-off elements.
6. **Craft** — alignment, safe margins, text never clipped, no elements
   at opacity ≈ 0.05 (invisible noise), consistent stroke/radius family.

## Issue categories (emit these)

- `composition` `typography` `timing` `easing` `transition` `continuity`
  `consistency` `intent` `technical` `readability`

## Evidence rules

- Always cite the window: `{startSec, endSec}` — never "somewhere".
- Prefer boundary windows (±0.5s around cuts) — most issues live there.
- A fix must name the property and the direction of change
  ("opacity ramp 0→1 too fast at 1.2–1.6s; stretch to 0.6s").

## Common real findings

- `dead_ease`: landing ease sits on the segment's last key → move it to
  the first key of that segment.
- `pop_in`: element visible <0.5s total → extend hold or merge windows.
- `mechanical_entrance`: `linear` on first-motion segment → `bezier` out.
- `hierarchy_collision`: two elements ≥60% hero scale overlap → demote one.
- `unread_type`: text moving >10px or below ~24px effective during read.

## When NOT to flag

- A deliberate hard cut, a deliberate asymmetry, `linear` on loops/drifts
  where constant rate is correct. Intent flags in the blueprint veto these.

## Output contract

Issues → `{category, window, severity, evidence, fix, autoFixable}`.
`autoFixable: true` only when the correction is a parameter change with
no creative choice (ease swap, duration stretch, boundary nudge).
