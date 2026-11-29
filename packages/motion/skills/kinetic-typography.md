---
id: kinetic-typography
name: Kinetic Typography
stage: planning
triggers: [type, typography, kinetic, title, text, words, lettering, lyric]
---

# Kinetic Typography

Type as the performing element — words that move like they mean it.

## Principles

1. **Read first, move second.** A word must be legible at its hold point.
   Motion happens *into* and *between* reads, never during the read.
2. **Per-unit energy.** Animating per char is aggressive; per word is
   conversational; per line is restrained. Match the brief's register.
3. **Meaning maps to motion.** "Drop" falls, "grow" scales, "whisper"
   fades. Literal motion is a feature, not a cliché, at small doses.
4. **Weight contrast does the work.** Set the hierarchy in type first
   (size/weight); motion only amplifies it.

## When to use / avoid

- Use: intros, lyric-driven edits, call-to-action beats, logo+wordmark.
- Avoid: long-form captions, dense UI, accessibility-critical copy —
  keep those static or minimal.

## Technical implementation (AIEdit)

- `TextAnimator` with `selector: "chars" | "words"` + `range` fraction and
  `animate` transform deltas — the engine's native per-unit tool.
- Chain: word-level y+opacity entrance, then a settle (bezier out).
- Skill builders: `kinetic-title`, `text-reveal`, `logo-in` — prefer them
  over hand-rolling keyframes for standard patterns.
- Line breaks: split copy into separate text elements per line for
  independent timing; don't rely on wrapping.

## Supported capabilities

textAnimatorSelectors: chars, words · skills: kinetic-title, text-reveal,
logo-in, bullet-list · ease: bezier/spring preferred

## Parameters

- `staggerMs`: 30–60 per char, 80–150 per word
- `yDrop`: 0.5–1.5 em at entrance
- `settleDamping`: spring damping 80–140 (words read crisp)

## Good / bad

- GOOD: "INTRO" per-char rise with spring settle, tagline fades beneath.
- BAD: every letter rotating randomly; motion on the hold frame.

## Validation

- Lint: animator range within [0,1]; animate fields ⊆ transformFields.
- Critic: text moving >10px during its read window = readability issue.
