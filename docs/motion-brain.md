# Motion Design Brain — implementation plan

Audit + file-level plan for turning AIEdit into an agentic motion-graphics
editor. Written against the tree at HEAD; each phase lists the files it adds
or touches.

## Audit — what already exists

The current pipeline is a **footage-EDL agent**, not a motion designer, but it
has the right seams:

| Spec asks for | Existing seam | Where |
|---|---|---|
| Validated intermediate rep. | `EditingPlan` → `validatePlan` → `planToOps` | `agent/src/planner.ts`, `compile.ts` |
| Orchestrated pipeline | `Orchestrator` FSM: analyze→plan→validate→execute→review→revise | `agent/src/orchestrator.ts` |
| Review w/ honesty | `reviewEdit` + `inspected` coverage, `planRevision` deterministic fixes | `agent/src/review.ts` |
| Roles inside one orchestrator | `MultiRolePlanner` (Analyst→Editor) | `agent/src/roles.ts` |
| Provider-agnostic media intel | `TranscriptionProvider`/`VisionProvider` interfaces | `media-analysis/src/providers.ts` |
| Retrieval primitive | `textMatchScore` | `media-analysis/src/...` |
| Reusable-motion precedent | template capture + elasticity | `packages/template` |
| Motion render vocabulary | `Scene`/`SceneElement` (shape/text/footage/group/emitter), `Keyframed<Transform>` + `EaseSpec`, `TextAnimator`, `EFFECT_REGISTRY` (3 fx) | `core/src/model.ts`, `engine/src/effects.ts`, `sceneRenderer.ts` |
| Learning signal | op log + proposal accept/reject | `core`, `ui/src/store.ts` |

**Gaps**: no knowledge base, no reference library, no reusable motion skills
(the demo scenes in `ui/src/store.ts` are hand-authored one-offs), no creative
IR, no artistic critic, no preference store, no eval harness. Effect registry
is thin (3 effects) — capability manifest must stay honest about that.

## Architecture decision

One new package **`@aiedit/motion`** — pure TS, zero DOM, like `template` and
`agent`. Knowledge, references, skills, blueprint, critic, memory and eval
live as separate modules inside it (spec: keep them separate). `agent` gains a
**motion run kind** beside the footage run kind; `EditingPlan` stays untouched.
The creative pipeline is linear — Director → Blueprint → Compile → Critic →
Revise — inside the existing orchestrator, not a new multi-agent system.

```
brief ──► Director ──► MotionDesignBlueprint ──► blueprintToOps ──► Op[]
            ▲                │ validateBlueprint        │
   knowledge+refs+skills+memory◄────────────────┘        ▼
                                          renderAt() ──► ArtisticCritic ──► blueprint patch ──┐
                                              ▲───────────────────────────────────────────────┘
```

`AgentRun` gets `kind: "edit" | "motion"`; assist mode still goes through
proposals. `schemaVersion` stays 2 — blueprints/references/memory are app
state, not project-model fields.

## Phase → files

### Phase 1 — Knowledge system (`motion/src/knowledge/`)
- `types.ts` — `KnowledgeEntry` {id, category, concept, why, when, whenNot,
  implementation, relatedSkills, examples, params}; `KnowledgeCategory` (15).
- `entries.ts` — the 15 curated entries as typed data (real content, not stubs).
- `search.ts` — `searchKnowledge(query, entries?, opts)`: token coverage score
  (reuse `textMatchScore` approach) + `Embedder` interface for a real
  embedding provider later. `KnowledgeHit {entry, score}`.
- Tests: `test/knowledge.test.ts` — retrieval finds the right entry for
  natural queries ("elegant slow text reveal" → kinetic typography / easing).

### Phase 2 — Reference library (`motion/src/references/`)
- `types.ts` — `MotionReference` {id, kind, sourceUrl, frames[], style,
  composition, typography, palette, motionLanguage, timing, transitions,
  effects, rationale, license, provenance}.
- `library.ts` — `ReferenceLibrary` interface + `InMemoryReferenceLibrary`;
  `extractProfile(ref, analyzer)` where `analyzer` is a provider interface
  (reuse `VisionProvider` shape from media-analysis).
- `search.ts` — `searchReferences(query)`.
- UI persistence adapter in `ui/src/motiondb.ts` (localStorage, separate
  from project doc — licenses/provenance fields are first-class).
- Tests: profile extraction with a fake analyzer; query ranking.

### Phase 3 — Motion skills (`motion/src/skills/`)
- `types.ts` — `MotionSkill` {id, name, capabilities, requiredElements,
  params: `ArgSchema` map (reuse agent's ArgSchema shape → move it to core),
  timing constraints, effects used (validated vs manifest), perfCost,
  renderCompat, `build(params, ctx): SceneRecipe`}; `SceneRecipe` =
  {durationTicks, elements: SceneElement[]}.
- `registry.ts` — `MOTION_SKILLS: Record<id, MotionSkill>`, `runSkill`.
- `builtin/` — start with 5 real ones mapped 1:1 to engine vocabulary:
  `kinetic-type` (per-char animators), `logo-reveal` (spring mark + wordmark),
  `title-card` (bars + staggered lines), `particle-burst` (emitter),
  `lower-third` (slide-in name plate). Remaining spec skills arrive as the
  engine vocabulary grows (mask reveal, morph need renderer support — flagged
  in the manifest, not faked).
- Tests: each skill emits a valid `Scene` (validate via existing scene
  element shape + all times within duration); param clamps.

### Phase 4 — Director (`motion/src/blueprint/` + `agent/src/director.ts`)
- `blueprint/types.ts` — `MotionDesignBlueprint` {brief, concept, style,
  mood, palette{colors[]}, typography{fontScale, faces}, scenes[]:
  {skill, params, durationTicks, role: hook/body/cta}, transitions, sound,
  rationale}.
- `blueprint/validate.ts` — `validateBlueprint(bp)`: every skill exists,
  params satisfy schemas, effects ⊆ capability manifest, durations sane.
- `agent/src/director.ts` — `MotionDirector` interface +
  `HeuristicDirector` (parse brief → pick skills + palette + timing from
  knowledge) and `LLMDirector` (model emits blueprint JSON; coerce+repair,
  same pattern as `LLMPlanner`).
- `agent/src/types.ts` — `AgentRun.kind`, `run.blueprint`.
- Tests: heuristic director emits a valid blueprint for the spec's example
  brief; LLM director repairs malformed JSON.

### Phase 5 — Generation (`motion/src/compile.ts`)
- `blueprintToOps(project, blueprint, registry, idGen)` → `{scenes, ops,
  warnings, clipIds}` — deterministic; mirrors `planToOps` structure:
  `scene.upsert` per blueprint scene + `clip.add` `SceneClip`s placed
  back-to-back on a dedicated AI track, edge transitions from blueprint.
  One op batch = one undo step.
- `agent/src/motionRun.ts` — orchestrator branch: direct → validate →
  compile → apply → critique → revise (patch blueprint, re-compile).
- `tools.ts` — new tools: `search_knowledge`, `list_motion_skills`,
  `get_reference`, `preview_skill_params`.
- Tests: compile produces ops that pass `validateOps`; determinism
  (same blueprint → same ops modulo ids).

### Phase 6 — Artistic critic (`motion/src/critic/`)
- `types.ts` — `ArtIssue` {category: composition|hierarchy|type|smoothness|
  timing|easing|transition|consistency|color|intent, at or range, severity,
  evidence, principle, suggestion, autoFixable}.
- `critic.ts` — `critiqueMotion(scene, samples, ctx)`: **temporal** checks —
  sample `sample()`/render over time, not single frames: element overlap
  vs composition spec, keyframe spacing vs easing rules, animator range vs
  readability time, palette discipline, transition boundary inspection
  (frames straddling each boundary).
- `agent/src/review.ts` — `critiqueMotion` runs alongside `reviewEdit` on
  motion runs; `inspected.motionFrames` added to the coverage record.
- `agent/src/revise.ts` — critic issues → blueprint patch (e.g. extend
  animator range, retime element start, swap ease) → re-compile.
- Tests: seeded flaws detected (overlapping texts, too-fast reveal).

### Phase 7 — Creative memory (`motion/src/memory/`)
- `types.ts` — `PreferenceStore` {accepted[], rejected[], paramDeltas[],
  refSelections[], updatedAt}; API: `recordDecision`, `recordParamDelta`,
  `profile()` → aggregate style prefs consumed by the Director.
- `localStorage` adapter in `ui/src/motiondb.ts`; panel section for
  review/reset (`ui/src/PreferencesPanel.tsx`).
- Hook points: proposal accept/reject in `store.ts` already exists — memory
  records those decisions.
- Tests: aggregation biases blueprint defaults.

### Phase 8 — Eval (`motion/src/eval/`)
- `types.ts` — `EvalCase` {brief, refs, blueprint, opsHash, critique,
  preference, acceptedRevisions}; `PairwiseResult`.
- `harness.ts` — run director→compile→critic offline vs a JSON dataset;
  metrics: brief alignment, validity rate, critic-clean rate, preference
  alignment, revision success. `splitDataset` guard for train/eval.
- `test/fixtures/*.json` — a few hand-built cases to start.

## Engine capability manifest (honesty layer)

`motion/src/capabilities.ts` — `ENGINE_CAPABILITIES` derived from the real
vocabulary: element kinds, animator selectors, ease kinds, `EFFECT_REGISTRY`
keys, transition types. Director/validator/skills all read it — nothing
unsupported can be emitted. Effect-vocabulary growth (blur, glow, masks,
morph) is a separate engine workstream; when an effect lands in
`EFFECT_REGISTRY` + compositor + export mapping, it enters the manifest
automatically.

## Milestones

- **M1** — package scaffold + capabilities + Phase 1 (knowledge) + tests. ✅
- **M2** — Phase 3 (5 skills) + Phase 4/5 (director + blueprint + compile) +
  `motion run` path in the agent → the spec's demo brief works end-to-end
  headless. ✅
- **M3** — Phase 6 (critic + revise loop) + UI surface (AgentPanel motion
  mode, blueprint/critique display). ✅
- **M4** — Phase 2 (references) + Phase 7 (memory) wired into the Director. ✅
  (`references/library.ts` w/ licensing gate + `aggregateHints`,
  `memory/store.ts` — ui records accepts + manual element.set overrides,
  director biases palette/mood/springs; localStorage `aiedit.creative-memory.v1`)
- **M5** — Phase 8 (eval dataset + metrics). ✅
  (`eval/dataset.ts` seed split, `eval/bench.ts` headless runner +
  pairwise `compareRuns`, scores: validity/alignment/quality/revision)

Status notes:
- Skills now 8: kinetic-type, logo-reveal, title-card, particle-burst,
  lower-third, parallax, camera-drift, data-bars. Spec skills needing
  renderer support (mask reveal, shape morph) stay flagged, not faked.
- Ease semantics: `key[i].ease` interpolates segment i→i+1 — landing eases
  go on the FIRST key of an entrance pair (fixed across skills + presets;
  the critic caught the bug).
- Critic is structural+temporal (samples transforms across time); rendered-
  frame vision critique is the remaining gap (`inspected.renderedFrames`
  honestly reports 0 until a renderer is wired into the run).
