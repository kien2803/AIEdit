# CapCut-class editing expansion — audit + roadmap

Audit of HEAD against the spec's 8 capability areas. Statuses:
**done** / **partial** / **missing**, and whether the live surface is
model+ops+preview+export or only some of those.

## 1. Audit

### Timeline editing (§2)
| Capability | Status | Notes |
|---|---|---|
| Split / trim / move / delete | done | ops + placement clamps + undo |
| Ripple delete | done | `rippleDeleteOps` |
| Ripple **insert** | missing | only delete ripples |
| Roll edit (joint of two clips) | missing | |
| Slip edit (retime in/out in place) | missing | |
| Slide edit (move between neighbors) | missing | |
| Linked clips (A/V move together) | missing | no link field |
| Group/ungroup clips | missing | scene groups ≠ clip groups |
| Nested sequences | partial | `SceneClip` nests a `Scene`, but scenes are element containers, not timeline clips — a true "sequence of clips inside a clip" doesn't exist |
| Track controls | partial | mute/lock/reorder ops exist; no enable/disable per-clip row UX? (`clip.enabled` exists) |
| Timeline markers | missing | |
| Keyboard shortcuts | partial | play/split/nudge/undo in `apps/web/src/App.tsx` |
| Batch clip ops | partial | ops batch natively; no multi-select edit actions (speed/gain set on N clips exists via selection ops) |

### Video processing (§3)
| Capability | Status | Notes |
|---|---|---|
| Reverse | partial | negative `speed` works in preview (`sourceTimeAt`); export maps it? verify |
| Variable speed | partial | constant `speed` only |
| Speed curve | done(model) | `timeRemap` keyframes override speed — preview honors; export? verify |
| Freeze frame | partial | `timeRemap` hold-key = freeze; no dedicated op/UI |
| Optical flow / frame interpolation | missing | engine gap — needs real interpolation; flag, don't fake |
| Stabilization | missing | engine gap — needs motion analysis + transform; feasible later via media-analysis |
| Custom crop | missing | no crop field; `fit` only |
| Flip/transform | partial | `transform` has x/y/scale/rotation/opacity — flip = negative scaleX works in compositor? verify; no dedicated op |

### Compositing (§4)
| Capability | Status | Notes |
|---|---|---|
| Rect/circle masks | missing | no mask field on clips/elements |
| Path masks / feather / expansion / keyframed masks | missing | |
| Chroma key | missing | effect registry has 3 entries only |
| Blend modes | missing | compositor uses single SRC_ALPHA blend |
| Alpha compositing | done | |
| Adjustment layers | done | `AdjustmentClip` folds into post pass |
| Nested compositions | done | `SceneClip` → `project.scenes` |

### Color (§5)
| Capability | Status | Notes |
|---|---|---|
| Exposure/contrast/saturation/temperature | done | `color.basic` effect → uniforms + ffmpeg `eq` |
| Highlights/shadows | missing | |
| Temperature+tint (separate) | partial | temperature only, no tint |
| HSL / RGB curves / color wheels | missing | |
| LUT loading | missing | |
| Vignette | done | `style.vignette` |
| Sharpen | missing | |
| Waveform/histogram/vectorscope | missing | scopes need pixel readback — preview-side feature |

### Audio (§6)
| Capability | Status | Notes |
|---|---|---|
| Volume (gain) + fades | done | `gain`, `fadeIn/Out` → WebAudio + ffmpeg |
| Volume automation / audio keyframes | missing | gain is a scalar, not keyframed |
| Crossfades | partial | edge fades only (same-clip), no A/B audio crossfade |
| Pitch control | missing | atempo preserves pitch already; no pitch shift |
| EQ / compressor / limiter / reverb / delay | missing | |
| Stereo panning | partial(model) | `pan` field exists on AudioClip; verify preview/export actually apply it |
| Track mixer / routing | missing | per-track gain/mute only |

### Text & motion graphics (§7)
| Capability | Status | Notes |
|---|---|---|
| Property keyframing | done | `Keyframed<Transform>` + key.set/remove/toggle ops |
| Graph editor | done | `GraphEditor.tsx` |
| Char/word animation | done | `TextAnimator` |
| Shape/path animation | partial | rect/ellipse transforms; no true paths |
| Parent-child | done | `GroupElement` |
| Motion blur | missing | renderer feature |
| Camera/parallax | partial | achievable via group transforms (camera-drift skill); no camera object |
| Particles | done | `EmitterElement` + `ParticleSpec` |
| Nested motion comps | done | scenes nest via SceneClip |

### Rendering & performance (§8)
| Capability | Status | Notes |
|---|---|---|
| Preview quality settings | missing | |
| Proxy media | missing | |
| Render cache | missing | compositor renders every frame |
| GPU acceleration | done | WebGL2 |
| Background rendering | missing | |
| Batch export | missing | single export only |
| Memory management | partial | MediaPool one element/clip, object-URL tracking |
| Preview/export parity | done | frame-render path (compositor→mjpeg) auto-selected |

## 2. Honest scope calls (engine gaps, not this milestone)

- **Optical flow / frame interpolation** — requires per-pixel motion estimation; a fake (frame-blend) is misleading. Deferred until a real implementation is scoped.
- **Stabilization** — needs motion estimation + smoothing + crop; feasible via media-analysis later.
- **Scopes (waveform/vectorscope)** — needs pixel readback from the compositor; preview-only feature, candidate for M-rendering.
- **True path masks** — same engine gap as shape morphing (no path primitive in the model).
- **Nested sequences** (clips-inside-clip) — the `Scene` system covers motion comps; a footage-sequence container would be new model surface, deferred.

## 3. Milestones (one cohesive engine each)

- **M1 — Precision edit tools (core)** ✅ — `core/src/edit.ts`:
  `rollEditOps` (joint trim pair), `slipEditOps` (handle-clamped
  `clip.slip` op), `slideEditOps` (neighbor-absorbing move),
  `rippleInsertOps`, `expandLinked`. New ops: `clip.slip`,
  `clip.link`/`unlink` (`linkId` on ClipBase), `marker.add/remove/set`
  (`Project.markers`) — all with apply + inverse + validation.
  UI: marker diamonds on ruler (M / Shift+M, click=seek, dblclick=remove),
  ⛓ link/unlink buttons + Ctrl+L / Ctrl+Shift+L, Alt+,. slip ·
  Ctrl+,. slide · Shift+,. roll; linked clips follow drag-move,
  nudge and delete. Tests: `core/test/edit.test.ts` (6).
- **M2 — Crop/flip/freeze + speed surface** ✅ — `crop` rect on VideoClip,
  dedicated freeze-frame op (timeRemap hold), flip ops, export parity
  (ffmpeg crop/hflip/vflip/fps+setpts), tests + e2e.
- **M3 — Masks engine** ✅ — `Mask` on clips/elements (rect/ellipse/poly,
  feather, expansion, keyframed), compositor stencil pass; masked clips
  route to the frame-render export path.
- **M4 — Color engine v2** ✅ — wheels (highlights/shadows), tint, HSL,
  curves (LUT-able), LUT loading (.cube → atlas texture), sharpen;
  `EffectUniforms` + eqParams mapping extended.
- **M5 — Audio engine** ✅ — keyframed gain/pan (Keyframed on clips),
  per-clip EQ/comp/limiter → WebAudio nodes + ffmpeg filter chain;
  A/B transition tails produce audio crossfades between adjacent clips.
- **M6 — Performance** ✅ — preview quality scale, frame cache keyed by
  (t, project version), export queue with job list, proxy media swap.
- **M7 — Text/MG depth** ✅ — motion blur (subframe sampling), per-element
  effects, camera element, chroma key + blend modes in compositor.

Every milestone: typed model → ops → UI → preview → export → validate → tests.
