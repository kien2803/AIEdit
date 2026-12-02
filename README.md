# AIEdit

Timeline-based video editor foundation designed to become an AI-native editor:
every edit is an immutable operation logged with context — the op log doubles
as behavioral training data for future edit-assist models.

## Stack

- `packages/core` — project model, op vocabulary, dispatcher (undo/redo + op log)
- `packages/engine` — playback clock, media pool, WebGL2 compositor, player
- `packages/ui` — React + zustand: timeline, preview, inspector, media bin, agent/chat panels
- `packages/export` — project → ffmpeg filter graph → MP4 (wasm runner)
- `packages/template` — capture selected clips → reusable templates with params/bindings/elasticity
- `packages/media-analysis` — footage intelligence: audio peaks, frame sampling, scene detection, transcript/vision providers
- `packages/agent` — the AI Director: analyze → plan → execute → review → revise orchestrator, editing SDK (inspect/canApply/setProperty/setKeyframe/preview/commit/rollback)
- `packages/motion` — motion design brain: skill builders, doctrine docs + resolver, blueprint IR, creative memory, eval benchmark
- `apps/web` — Vite app

## Develop

```bash
pnpm install
pnpm dev          # http://localhost:5173
pnpm -r test      # unit + real-ffmpeg e2e tests
pnpm -r typecheck
```

See `AGENTS.md` for architecture conventions, `docs/arch-research.md` for
the HyperFrames/Remotion comparative study + phase map,
`docs/editing-roadmap.md` for the CapCut-capability milestone plan, and
`docs/motion-brain.md` for the motion-design pipeline plan.

## Where it stands

Verified against the tree at HEAD — 175 tests passing across 6 packages,
CI green (typecheck + test + web build on push/PR).

- **Timeline editing** — full op vocabulary with inverses: split/trim/move,
  ripple delete + ripple insert, slip/slide/roll edits, linked clips,
  markers, clipboard/duplicate, nudge, multi-track with mute/lock/reorder.
- **Compositing** — scenes (nested compositions: shape/text/footage/group/
  emitter elements), adjustment layers, `Keyframed<Transform>` with
  `EaseSpec` (linear/hold/bezier/spring) + graph editor, text animators,
  edge fades + first-class A/B track transitions (crossfade/slide/wipe,
  spring timing).
- **AI director** (`packages/agent`) — analyze → plan → execute → review →
  revise orchestrator with a multi-role planner (Media Analyst → Story
  Editor → Timeline Editor → Quality Reviewer); assist mode emits
  user-reviewed proposals, autonomous mode is gated by the orchestrator.
  Editing SDK (inspect/canApply/setProperty/setKeyframe/apply_transition/
  preview/commit/rollback) with per-batch transaction rollback; review
  renders real boundary frames; bad runs restore a pre-run snapshot.
- **Motion brain** (`packages/motion`) — brief → blueprint IR → ops:
  doctrine skill docs + resolver, heuristic + LLM directors, artistic
  critic, creative memory (accept/override → preference profile), headless
  eval harness.
- **Media intelligence** (`packages/media-analysis`) — audio peaks, frame
  sampling, scene detection, pluggable transcript/vision providers; each
  stage fails soft.
- **Export** — two auto-selected paths: ffmpeg filter graph (pure footage)
  and frame-render (compositor → mjpeg) for SceneClip/AdjustmentClip
  timelines; chunked, cancellable, real output audio, real-ffmpeg e2e.
- **Persistence** — IndexedDB media + autosave; session corpus export
  (op log + snapshots + proposal events) as future training data.

Not yet (see `docs/editing-roadmap.md` M2–M7): crop/masks, color v2
(curves/LUT), keyframed audio + mixer, render cache/proxies, motion blur,
chroma key/blend modes.

### Shortcuts

Space play/pause · V/B/T tools · S split · M/Shift+M marker ·
Del (Shift=ripple) delete · Ctrl+Z / Ctrl+Shift+Z undo/redo ·
Ctrl+C/V/D clipboard · Ctrl+L link, Ctrl+Shift+L unlink ·
Alt+,/. slip · Ctrl+,/. slide · Shift+,/. roll · ←/→ nudge (Shift=1s)

## Dev diary

### 2026-11-10 — foundation

First commit: the whole skeleton in one go. Declarative EDL model in `core`,
append-only op log with undo/redo, WebGL2 preview in `engine`, React timeline
UI, and `export` mapping projects to an ffmpeg filter graph.

Same day, model v2 landed: keyframes with `EaseSpec` (linear/hold/bezier/spring),
`SceneClip`/`AdjustmentClip`, edge-fade transitions, time remapping. Plus the
export pipeline, collision handling, and audio clips.

Then the template system — capture selected clips into reusable templates with
inferred params/bindings and elasticity rules (stretch/fixed/fit), a graph
editor, scene viewport editing, and frame-render export for timelines the
filter graph can't express.

Closed the day with silence analysis + `cut-silences`, text animators, and
freeze/loop elasticity. Fixed redo id stability for splits along the way.

### 2026-11-11 — the AI gets a seat in the room

Added the AI chat panel with LLM settings (API key, provider presets) — first
real step toward the AI-native goal. Also a built-in AIedit logo intro scene
as a motion-graphics demo.

Hardened the UI: error boundary so render crashes stop white-screening, and
uncaught errors surface on-page instead of vanishing.

CapCut-style basics went in: clipboard ops, nudge, zoom-fit, aspect presets,
audio fades, B&W/vignette effects.

Big one: the proposal review system — agent ops are proposed, the user
accepts/rejects, and every decision is logged. Session snapshots and proposal
events now flow into the exported corpus. The training-data flywheel starts
spinning.

### 2026-11-12 — a humbling blank page

The app prebundled workspace packages and missed new exports → blank page.
Dropped `optimizeDeps` for workspace pkgs. Note to self: stale prebundles
break silently.

### 2026-11-18 — it remembers now

IndexedDB media persistence + autosave — projects and footage survive reloads.
Image clips got thumbnails. Export/preview parity fixes so what you see is
what you ship. LLM op validation so the model can't emit malformed edits.

### 2026-11-27 — the director arrives

The big push. `packages/agent` and `packages/media-analysis` exist now:

- Agent runtime + autonomous editing loop: analyze → plan → execute → review →
  revise, bounded by an orchestrator state machine. Only the orchestrator may
  authorize ops; assist mode produces proposals instead of mutating.
- P0–P4 hardening: correctness fixes, a tool-using planner, deeper review.
- Media analysis pipeline: audio peaks, frame sampling, scene detection,
  pluggable transcript/vision providers — each stage fails soft, never
  fabricates.
- A/B-roll crossfades, honest frame review (review checks actual rendered
  frames), real-footage e2e verified.
- Vision-backed semantic review + pre-run snapshot restore (a bad run can be
  rolled back).
- M5 multi-role planner: Media Analyst → Story Editor → Timeline Editor →
  Quality Reviewer as sequential phases inside one orchestrator, plus version
  snapshots.
- AI-region review, real output audio in exports, persisted snapshots, CI.

The editor can now watch footage, propose a cut, and check its own work.
From here the loop tightens: better analysis, better plans, more review signal.

### 2026-11-29 — motion brain, precision tools, and a new coat of paint

Three work-streams landed:

- **CapCut-class editing (M1).** Slip/slide/roll edits, linked clips,
  timeline markers, ripple insert — all as real ops with inverses, not UI
  tricks. Slip got its own primitive (`clip.slip`); roll/slide decompose
  into existing trim/move ops so undo and export replay them for free.
- **HyperFrames/Remotion architecture pass (P1–P8).** Studied both
  reference repos (`docs/arch-research.md`), then built: a shared property
  schema in `core` (one PropSpec vocabulary feeding Inspector, validation,
  and agent tool schemas); 10 doctrine skill docs + a runtime resolver the
  director actually consults; SceneClip loop/freeze/pingpong/params;
  first-class A/B track transitions (timing/presentation split, spring
  easings, scissored slides/wipes in the compositor); the agent editing
  SDK with transaction verbs; a technical linter plus frame-evidence
  criticism (the critic now renders boundary frames and flags abrupt cuts
  and black frames); chunked, cancellable, instrumented export.
- **Vantage redesign.** The UI got a proper design pass — blue-black
  instrument look, Geologica, one lime accent, real SVG icons instead of
  emoji, focus-visible states, mobile layout fixes. 104 lint findings
  swept to zero; all interactions preserved.

Also: `packages/motion` — the motion design brain. Skill builders, a
blueprint IR with validation, heuristic + LLM directors, a structural
critic, creative memory (accept/override events → a preference profile),
and an eval harness that runs the whole pipeline headlessly and scores it.

Follow-up stabilization: pnpm 12 install fix, LLM fetch timeouts, agent
mode mapping, and export cancel wiring.

New tests everywhere: 175 passing across the workspace.
