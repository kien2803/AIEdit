# Evidence-based audit — AIEdit internals

Scope: core (model/ops/dispatcher/anim/placement/lint/schema), engine
(clock/mediaPool/audioGraph/compositor/sceneRenderer/mask/lut/resolve/player),
agent (orchestrator/planner/compile/review/director/sdk/tools), motion
(blueprint/compile/skills/critic/capabilities), ui (store/AgentPanel/Timeline/
Inspector/SceneOverlay), export (plan/runner), assets (ops/presets/audioops/
voice/registry), media-analysis (pipeline), template. Findings cite file:line —
each was verified by reading code, not inferred.

## Architecture map (one pass)

- `core` — declarative EDL (`model.ts`), op vocabulary + dispatcher
  (`ops.ts`: apply + inverses), keyframe sampling (`anim.ts`), placement rules
  (`placement.ts`), schema/validators (`schema.ts`), technical linter
  (`lint.ts`), migrations (`migrate.ts`). Pure, zero DOM.
- `engine` — `player.renderAt(t)` is the headless frame API: resolves active
  clips (`resolve.ts`, incl. transition tail-holding), syncs media
  (`mediaPool`), applies per-clip audio state (`audioGraph`, gain/pan/fades/
  EQ/comp/limiter), renders scene clips via Canvas2D (`sceneRenderer`),
  composites via WebGL2 (`compositor`: blend modes, motion blur subframes,
  masks, effects registry, virtual camera = inverse transform of first
  active camera element).
- `agent` — `Orchestrator.start` (footage): analyze → plan → validate →
  execute → review → revise. `startMotion` (blueprint): direct → validate →
  compile → critique → revise. SDK verbs (`sdk.ts`) are schema-validated
  single-purpose writes; every mutating call goes through `ctx.applyOps`
  (dispatch in autopilot, proposal in assist).
- `motion` — capabilities manifest (`capabilities.ts`, the honesty layer),
  blueprint validation/compile, 8 skills, deterministic critic
  (time-sampled, not single-frame).
- `export` — two paths auto-selected by `needsFrameRender`: ffmpeg
  filter-graph (pure footage; approximate effect mapping) and frame-render
  (compositor → chunked mjpeg → ffmpeg, for scenes/adjustment/keys/
  transitions/masks/blend/motionBlur/LUT). Audio section shared.
- `assets` — pack/ops/presets/audioops emit real ops; TTS via pluggable BYOK
  providers (fails honestly without keys).
- `media-analysis` — staged pipeline; each stage degrades to
  `partially_completed` with recorded errors, never fabricates.

## Verified defects

### D1 — critical: footage pipeline duplicates the whole program per revision
`agent/src/orchestrator.ts:167-221` — `planToOps` + `ctx.applyOps` sit INSIDE
the `for(;;)` revision loop. `planToOps` mints fresh ids (`idGen`) and new
AI tracks (`AI-V{n+1}` counting against a growing track list) on every call,
so revision iteration N re-adds the entire program on new tracks, then also
applies the fix ops. Result: any run that needs ≥1 revision ends with N
copies of the program. (`startMotion` compiles once but also returns after a
single revision — structurally misleading loop, no live bug.)

### D2 — critical(visual): `words` text animator renders nearly invisible
`engine/src/sceneRenderer.ts:152-153` — `u = i / (units - 1)` divides the
CHAR index `i` by the WORD count. For "hello world" (11 chars, 2 words)
u = i — every char past index 1 gets u ≥ 1 → `p` clamps to 0 →
`alpha *= p` → invisible. Word-selector animators produce essentially
blank text.

### D3 — `track.locked` is dead state
`model.ts:57` defines it, `track.set` patches it, `presets.ts:105` avoids
locked tracks — but nothing else enforces it: `resolvePlacement`,
`clampTrimDelta`, Timeline drag/trim, ops dispatcher, and all agent insert
tools ignore it. User expectation "lock = untouchable" is unmet.

### D4 — shape geometry unreachable via element.set
`ops.ts:75-93` — `ElementPatch` has no `w`/`h`/`cornerRadius`. SDK
`set_property` admits it (`sdk.ts:407` returns null → "cannot be written via
element.set"), Inspector exposes only fill for shapes. The schema advertises
these props as editable, so both agent and UI hit a wall.

### D5 — critic marks text-overlap autoFixable but no fixer exists
`critic/critic.ts:71` sets `autoFixable: true` on composition overlaps;
`planMotionRevision` (same file, :186+) has no composition case → always
lands in `skipped`. Either implement the fix or stop claiming it.

### D6 — capabilities manifest misses "camera"
`motion/src/capabilities.ts:29` — `elementKinds` omits `"camera"` though the
model, renderer, Inspector and ops all support camera elements (M7). The
manifest is supposed to mirror the real vocabulary.

### D7 — SceneOverlay ignores clip retiming
`ui/src/SceneOverlay.tsx:37` — `sceneT = playhead - clip.start` skips
`sceneTimeAt` (speed/loop/freezeAt). Selection boxes desync from the render
whenever the SceneClip is retimed.

### D8 — lint blind spot: scene-element effects
`sceneRenderer.ts:18-33` — `cssFilterFor` only maps CSS-expressible params;
wheels/curves/LUT/chroma/sharpen/vignette on elements are silently ignored.
`lint.ts` never inspects `element.effects` → no warning surfaces.

### D9 — stale export error message
`export/src/plan.ts:90-93` — throws "not implemented yet" for SceneClip on
the filter-graph path, but the frame-render path exists and is auto-selected.
Callers never see this (needsFrameRender gates it), message is just wrong.

## Verified non-issues (checked, honest)

- `Blueprint.sound.notes` — produced by both directors, consumed by nothing.
  Dead field on the type; harmless but flagged.
- `reviewEdit`/`critiqueMotion` — `inspected` blocks report real coverage
  (renderedFrames counts only measured frames; audioEvents/vision/outputAudio
  false when not run). No fabricated evidence.
- `needsFrameRender` — covers scenes, adjustment, keyframed transforms,
  edge + track transitions, timeRemap, masks (incl. nested scene elements),
  blend, motionBlur, LUT. No silent preview/export divergence found.
- `store.renderAudio` — offline mix ignores gainTrack/panTrack/audioFx and
  mishandles negative speed offsets. Review-only path, reported honestly;
  noted as a limitation, not a defect.
- `planMotionRevision` ease fix puts the ease on the FIRST key of each pair —
  correct per this codebase's ease semantics.
- `applyOps` computes inverses against evolving batch state; validateOps
  whitelists + dry-runs agent ops. Safety rails hold.

## Fix plan (Phase 1) — all applied

1. ✅ orchestrator: compile+apply hoisted out of the revision loop (both
   `start` and `startMotion`). Regression test: `agent.test.ts` "revision
   fixes in place" — forces an overrun revision and asserts the program
   exists exactly once with the trim applied.
2. ✅ words selector: `wordUnitIndex` helper in `core/anim.ts` (shared
   vocabulary, unit-testable — engine has no vitest setup); sceneRenderer
   consumes it. Spaces ride the preceding word.
3. ✅ `track.locked` enforced at the placement layer (`resolvePlacement` →
   null, `clampTrimDelta` → 0, `rippleDeleteOps` skips) + UI entry points
   (Timeline blade/drag guards, store `splitAtPlayhead`/`deleteSelected`).
   Ops remain semantics-only per AGENTS.md.
4. ✅ `ElementPatch` gained `w`/`h`/`cornerRadius`; apply + inverse capture
   them; `sdk.elementPatchFor` maps them; Inspector exposes shape size
   inputs.
5. ✅ critic: `planMotionRevision` now fixes composition overlaps — shifts
   the flagged text vertically past the conflict (whole-track shift, so
   keyframed entrances keep their motion).
6. ✅ `ENGINE_CAPABILITIES.elementKinds` includes `"camera"`.
7. ✅ `SceneOverlay` uses `sceneTimeAt` — boxes track retimed/looping/frozen
   scene clips.
8. ✅ `lintProject` warns (`unsupported`) on element effects the Canvas2D
   renderer can't express (registry keeps `color.basic`/`style.grayscale`/
   `color.hsl` expressible; others flagged), errors on unknown types.
9. ✅ `buildExportPlan` SceneClip error points at `buildFramePlan`.

Verification: `pnpm -r typecheck` 10/10, `pnpm -r test` 257 pass
(core 77, agent 59, motion 39 — +7 new regression tests), web build clean.

## Phase 2 — shared editing contract: lock enforcement (applied)

The audit (D3) enforced `track.locked` for manual placement edits, but AI-issued
op batches could still mutate locked content — `ctx.applyOps` only ran
`validateOps`. Phase 2 closes that conflict-handling gap:

- `lockedOpViolations(project, ops)` in `core/placement.ts` — pure guard that
  lists every op touching locked content: clip/key/effect ops on clips of a
  locked track, `clip.add`/`clip.move` into one, `track.*`/`transition.*` on
  one, and `scene.*`/`element.*` ops on a scene referenced from a locked
  track (a shared-scene edit would silently change what the locked clip
  renders). Ops stay semantics-only; the guard runs at tool/agent entry.
- Element-level lock: `ElementBase.locked?: boolean` + `ElementPatch.locked`
  (apply/inverse, persists via JSON serialization — optional field, no
  migration needed) + Inspector "Locked" checkbox. Lets the user protect a
  single title/shape inside a scene, matching the brief's "user moves and
  locks a title" scenario.
- Wired at the agent choke point: `makeAgentCtx.applyOps` throws
  `blocked: N op(s) touch locked content (...)` — covers orchestrator
  revisions, SDK `set_property`/`commit_changes`, catalog insertion,
  preset runs. `acceptProposal` re-checks locks at apply time (content may
  have been locked after the proposal was created) and rejects with a
  `locked:` reason in the session log. AI cannot self-unlock — `track.set
  {locked:false}` on a locked track and `element.set {locked:false}` on a
  locked element are themselves flagged.

Regression tests: `core.test.ts` "locked op guard" — 18 violating ops across
all op families each flagged once; 10 clean ops pass empty.

Verification: `pnpm -r typecheck` 10/10, `pnpm -r test` 259 pass
(core 79), web build clean.

## Phases 3-7 — increments applied

**Phase 3 — creative vertical slice (gate test).** `motion/test/skillpack.test.ts`
"vertical slice gate" compiles a multi-skill blueprint (kinetic-type,
title-card, lower-third, logo-reveal) through the real `blueprintToOps` →
`Dispatcher` path and asserts: scenes/clips/elements all exist, edge
transitions land on scene clips, a human edit by stable element id applies
and undoes cleanly, `lintProject` reports zero errors, and a serialize →
deserialize → re-lint roundtrip stays clean. The OmniCast demo
(`assets/scripts/gen-omnicast.mts` → `apps/web/public/gen/omnicast.aiedit.json`)
already exercises the same slice end-to-end in the UI (7 scenes, footage
elements, A/B transitions, looping music + SFX).

**Phase 4 — creative engine increment: gradient shape fills.**
`ShapeElement.gradient?: LinearGradient` (+ `ElementPatch.gradient` with
apply/inverse; persists via JSON). `sceneRenderer` builds an element-space
Canvas2D linear gradient covering the shape's diagonal at any angle.
`title-card` skill gained a `bgGradient` param so the Director can emit it.

**Phase 5 — manual editing increment.** ElementInspector: Name, Enabled,
Start/End (seconds, clamped ≥1 frame), Duplicate (clone + new id + 24px
offset). SceneOverlay: shows a lock badge and refuses to drag
`el.locked` elements.

**Phase 6 — Skill Pack format.** `packages/motion/src/skillpack/pack.ts` —
`validateSkillPack` / `parseSkillPack` / `serializeSkillPack` /
`applySkillPack` / `EXAMPLE_SKILL_PACK` (`format: "aiedit.skillpack",
version: 1`). A pack carries palette, typography, transitions, pacing bounds,
`paramDefaults` per skill, a skill whitelist, and free-text principles.
`applySkillPack` is deterministic: scene params always win over defaults;
a scene on a non-whitelisted skill is remapped to the first allowed skill
whose required params can be satisfied (scene params + pack defaults) —
otherwise dropped (an invalid scene never reaches the compiler). Both
directors enforce it at a single point (`enforceSkillPack` in
`agent/director.ts`): HeuristicDirector applies palette/transition/pacing/
whitelist; LLMDirector additionally receives the filtered skill catalog +
principles in its prompt, then the same deterministic enforcement on the
coerced blueprint. Store keeps `skillPacks`/`activeSkillPackId`; AgentPanel
exposes a pack selector; `startMotion` forwards it via `deps.skillPack`.

**Phase 7 — reliability tests (first tranche).** Compiler determinism:
`blueprintToOps` with a seeded `idGen` produces byte-identical op batches
across runs. Perf smoke: 200-clip apply+serialize under 10 s
(`core.test.ts`). Existing export-parity e2e (ffmpeg) continues to pass.

### New defects found by the new tests — fixed

- **D10 (critical, creative):** `makeSceneTextElement` silently dropped the
  `animators` array — every kinetic-type/title-card/lower-third/data-bars
  skill emitted text that rendered **static**. `makeShapeElement` also
  dropped `gradient`, `locked`, `mask`, `blend` and `effects`. Fixed in
  `core/ops.ts` — all optional element fields now pass through the
  factories. (This is exactly the "make sure animations actually play"
  acceptance item; without it the whole motion skills library was
  decorative.)
- **D11 (determinism):** the compile path was non-deterministic — builtin
  skills and `compile.ts` factories called the global `newId` instead of
  the injected `ctx.idGen`, so two runs with the same seed produced
  different element ids. Fixed: all ~26 factory call sites in
  `builtin.ts` plus `makeScene`/`makeSceneClip` in `compile.ts` now take
  `id: ctx.idGen("el")` / `idGen(...)`.

### Bugs fixed inside the new code

- `applySkillPack` `maxS` default was a bound variable instead of
  `Infinity`, so a pack with only `minSceneSec` clamped every scene to
  that minimum. Remap now consults `resolveSkillParams` so scenes are
  dropped rather than emitted with unsatisfiable params.

Verification: `pnpm -r typecheck` 10/10, `pnpm -r test` 276 pass
(core 81, agent 62, motion 51), web build clean.
