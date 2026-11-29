# AIEdit — HyperFrames + Remotion Architecture Research

Scope of this document: the four deliverables required before implementing
Phase 1 (capability schema) and the minimum foundation for Phase 2 (skill
system). Later phases are mapped but not yet implemented.

## 1. Comparative architecture report

### HyperFrames (heygen-com/hyperframes)

**What it is.** "Write HTML, render MP4." Compositions are HTML documents:
elements carry `data-start` / `data-duration` / `data-track-index`, animations
are authored with GSAP (or Anime.js, WAAPI, Lottie, Three.js) as **paused
timelines** registered on `window.__timelines`. The renderer seeks each frame
deterministically (Puppeteer-driven seek + capture), then ffmpeg encodes.

**Package anatomy (what each piece owns):**

| Package | Role |
|---|---|
| `core` | Composition model, timing |
| `engine` | Seekable animation runtime (frame adapters) |
| `player` | Interactive preview |
| `producer` | Browser capture → frame pumping → ffmpeg |
| `lint` | `hyperframes check` — timeline/validation gate before render |
| `sdk` | Typed editing surface for the Studio agent: targeted edits, forward/inverse patches |
| `parsers` | Importers (Remotion, other formats) |
| `inspector` | Element/property inspection |
| `studio` + `studio-server` | The product + its agent backend |
| `shader-transitions` | GL transition presentations |

**Skill architecture.** Two namespaces on purpose:
- `.agents/skills/` — repo-internal, doctrine-heavy (motion-doctrine,
  cut-the-curve, seam-craft, captions-overlay, oversized-cursor).
- `skills/` — distributable, installed via `npx skills add`. A router skill
  (`/hyperframes`) holds the production-loop contract and points at
  on-demand references (film, captions, motion, look). ~450 registry blocks
  ship as editable source, used before hand-building.

**Ideas worth taking:**
- **Lint as a hard gate** — `hyperframes check` must pass with 0 errors before
  render; critique and lint are separate stages, not one.
- **Seekable animation contract** — any animation technique is legal as long
  as it is deterministic per frame index. We already satisfy this with
  sampled keyframes; the contract idea generalizes.
- **Skill router + on-demand doctrine** — skills are retrievable doctrine,
  loaded per task, not one giant system prompt.
- **SDK = typed edits over stable element ids**, forward/inverse patches —
  matches our Op system almost exactly.

**Ideas not to take:**
- HTML/GSAP authoring. Our model is a declarative EDL + WebGL2 compositor;
  porting to DOM would sacrifice preview/export parity and the op log.
- Puppeteer capture for preview (it's a render path, not an editor).

### Remotion (remotion-dev/remotion)

**What it is.** React components as compositions; `useCurrentFrame()` is the
only clock — every value derives from a frame number, making evaluation
deterministic and seekable.

**Ideas worth taking:**

- **Composition / Sequence split** — `Sequence` is a *reusable time-windowed
  subtree* with `from`, `durationInFrames`, `playbackRate`, `loop`, `freeze`,
  `trimBefore`. Our `Scene`/`SceneClip` is the direct analogue; the property
  list tells us exactly which knobs a scene instance needs (Phase 4).
- **TransitionSeries** — transitions are *first-class siblings* between
  sequences with a clean split:
  - `timing` = `{ getDurationInFrames, getProgress }` — pure schedule+curve
  - `presentation` = visual recipe (fade/wipe/slide) consuming progress
  - transitions overlap adjacent sequences (shorten total), `Overlay` variant
    doesn't. Our current edge-fade `transitions` field is a degenerate case.
- **Interactive property schemas** — Remotion derives Studio controls and
  AI-skill tool parameters from declared zod schemas. This is exactly what
  Phase 1 asks for, engine-agnostically.
- **Agent skills** (`@remotion/skills`) — curated capability knowledge shipped
  for coding agents; validates the skill-file format.
- **Render concurrency / GPU pooling** — frame rendering is chunked and
  parallelized; relevant to Phase 8, not now.

**Ideas not to take:** React/JSX composition runtime — our SceneElement tree
is already deterministic without a component lifecycle.

### Where AIEdit already stands vs the spec

| Spec phase | Status today |
|---|---|
| P1 capability schema | **Missing.** Property metadata is scattered: transform fields are literals in `model.ts` call sites, effect params are unlabelled `Record<string, number>` in `EFFECT_REGISTRY`, skill params are a second mini-schema (`SkillParam`), tool arg schemas are a third (`ArgSchema`). Three parallel schema vocabularies → the deduplication target. |
| P2 motion skills | **Partial.** `motion/skills/` has 8 parametric *builders* (kinetic-title, text-reveal, logo-in, parallax, camera-drift, data-bars, bullet-list, particle-burst) + a 15-entry knowledge base. Missing: doctrine as retrievable skill docs + resolver + agent integration. |
| P3 blueprint + director | **Done.** `MotionDesignBlueprint` IR, `validateBlueprint`, `HeuristicDirector`/`LLMDirector`, orchestrator `startMotion` (plan→validate→execute→critique→revise). |
| P4 composition runtime | **Done.** `SceneClip` gained `speed`/`loop`/`pingpong`/`freezeAt`/`params`; `sceneTimeAt` maps local→scene time (freeze>rate>loop>clamp); `renderElement` applies `"elementId.propId"` param overrides; Inspector `SceneTimingSection`+`SceneParams`. Nesting beyond one level still deferred. |
| P5 transition runtime | **Done.** `Track.transitions: TrackTransition[]` — first-class objects `{aId,bId,duration,timing,presentation}`; `transitionProgress` (5 timings incl. spring), 6 presentations; window anchored at `[b.start, b.start+dur)`; compositor `drawFx` (opacity/offsetX/scissor); ops `transition.add/remove/set`; Inspector `ABTransitionSection`. |
| P6 editing SDK | **Done.** `agent/src/sdk.ts` — `inspectComposition`/`inspectElement`/`getCapabilities`/`canApply`/`setProperty`/`setKeyframe`/`applyTransition`/`batchOperations`/`previewChanges`/`commitChanges`/`rollbackChanges`, all validated + undoable + structured results, on the existing op system. |
| P7 linter + critic | **Done.** `core/src/lint.ts` — `lintProject` (keyframes/elements/clips categories, severity, clipId scope) exposed as `lint` tool; critique stage merges artistic + lint + frame evidence (`renderFrame` probes clip boundaries + transition midpoints: abrupt_cut/black_frame detection). |
| P8 rendering | **Done.** `buildFramePlan(chunkFiles)` — mjpeg chunked via ffmpeg `concat:`; `runStreamingPhases` consumes `AsyncIterable<[file,bytes]>`; `ExportSignal`/`ExportCancelledError` cooperative cancel; `ExportStats` instrumentation (render ms/frame, ffmpeg ms, chunks); cancel button in app header. |

## 2. Integration map

**Single source of truth — `core/src/schema.ts` (new).** One `PropSpec`
vocabulary; every property of every editable target is declared once:

```
PropSpec { id, type, label, default, min/max/step/unit, options,
           keyframable, easable, preview, export, perf, validate }
PROP_TARGETS: Record<TargetId, PropSpec[]>
  "transform"            → x, y, scaleX, scaleY, rotation, opacity
  "text"                 → fontSize, fontFamily, fill, align, weight…
  "shape"                → fill, radius…
  "clip"                 → speed, volume, sourceIn/Out
  "transition"           → type, duration, easing
  "effect.<type>"        → per-effect params (mirrors EFFECT_REGISTRY params)
```

Consumers:
- **UI** — `Inspector` reads `propsForTarget()` for labels/min/max/step
  instead of hardcoding per-field literals.
- **Core** — `validatePropValue()` used by `element.set`/`key.set` validation.
- **Agent** — `get_capabilities` tool returns it; `setProperty`-style tools
  validate against it; LLM tool schemas derive `min/max/enum` from it.
- **Motion** — `SkillParam` keeps its shape but gains `toPropSpec()` mapping;
  blueprint validator checks prop ids against schema.

**Skill docs — `packages/motion/skills/*.md` + `SkillResolver`.**
Markdown files (HyperFrames convention) holding doctrine; a `SkillResolver`
selects them per task and the agent/director actually consumes them — via
`?raw` imports bundled in `skills/bundled.ts` (works in vite/vitest; declared
for tsc). Director prompt injection + a `get_skill` tool + critic-stage
doctrine lookup. The existing 8 *builders* stay — they are executable
recipes; the 10 new docs are *doctrine*. Different artifacts, one registry.

## 3. File-by-file implementation plan (this pass)

| File | Change |
|---|---|
| `core/src/schema.ts` **new** | `PropSpec`, `PropTargetSpec`, `PROP_TARGETS`, `propsForTarget`, `getPropSpec`, `validatePropValue`, `capabilitySummary()` |
| `core/src/index.ts` | export schema module |
| `core/test/schema.test.ts` **new** | coverage of every target, validation rules, keyframable flags |
| `motion/src/schema-sync.test.ts` **new** (in `test/`) | every EFFECT_REGISTRY type+param has a PropSpec; defaults match; every `transform` PropSpec ⊆ `ENGINE_CAPABILITIES.transformFields` |
| `agent/src/tools.ts` | new `get_capabilities` tool (ENGINE_CAPABILITIES + prop schema) + `get_skill`/`resolve_skills` tool |
| `ui/src/Inspector.tsx` | transform fields + effect param inputs read PropSpec (label/min/max/step) — minimal, no behavior change |
| `motion/skills/*.md` **×10 new** | doctrine files: motion-doctrine, composition-and-hierarchy, kinetic-typography, timing-and-easing, scene-continuity, transition-design, camera-and-parallax, shape-animation, motion-blur, motion-critique — frontmatter `id/when/stage/triggers` |
| `motion/src/skills-docs/resolver.ts` **new** | `SkillDoc` type, `SKILL_DOCS` bundled index, `resolveSkills(task)` scoring, `getSkillDoc(id)` |
| `motion/src/skills-docs/bundled.ts` **new** | `?raw` imports of the 10 files |
| `motion/src/skills-docs/raw.d.ts` **new** | `declare module "*.md?raw"` |
| `motion/src/index.ts` | export resolver |
| `agent/src/director.ts` | `LLMDirector` injects resolved doctrine into prompt; `HeuristicDirector` cites resolved skill ids in rationale |
| `agent/src/orchestrator.ts` | critique stage resolves `motion-critique` + `scene-continuity` docs for issue framing |
| `motion/test/skills-docs.test.ts` **new** | resolver scoring, stage filtering, all 10 files parse, no empty sections |

**Status update (P4–P8 pass):** all eight phases now implemented — see the
table above. Still deferred: SceneClip nesting beyond one level (Scene
elements referencing sub-scenes), `TransitionSeries`-style N-clip chains
(transitions are pairwise on tracks today), and the vertical-slice
benchmark run against a real LLM (HeuristicDirector path works headlessly).

## 4. Dependencies and risks

**Dependencies:** none new. `?raw` imports are vite/vitest built-ins; the
agent runs in the browser bundle so docs travel as strings, not fs reads.

**Risks:**
- **Schema drift** — schema in core vs EFFECT_REGISTRY params in engine can
  diverge. Mitigation: the sync test fails the build on drift; long-term fix
  is making `EffectSpec.props` derive *from* schema (deferred refactor).
- **`?raw` outside vite** — node-side consumers (scripts) can't resolve it.
  Mitigation: `bundled.ts` is the only importer; if a node path is needed,
  read the `.md` files from disk instead (tests can assert parity).
- **Doctrine bloat in prompts** — injecting all 10 docs ≈ too many tokens.
  Mitigation: resolver returns top-k (default 3) + stage filter; critic stage
  gets only critique doctrine.
- **Duplicated param vocabulary** — `SkillParam`/`ArgSchema`/`PropSpec`
  coexist this pass. Acceptable interim: `PropSpec` is the superset; later
  phases collapse the other two onto it.
