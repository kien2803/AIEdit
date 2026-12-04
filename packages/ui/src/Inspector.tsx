import React from "react";
import type { AudioClip, AudioFx, Clip, ClipKeyField, CropRect, Mask, SceneClip, SceneElement, TrackTransition, Transform, VideoClip } from "@aiedit/core";
import { BLEND_MODES, clipEnd, findClip, freezeClipOps, sample, sec, staticOf, ticks, findElementIn, getPropSpec, propsForTarget, TRANSITION_PRESENTATIONS, TRANSITION_TIMINGS } from "@aiedit/core";
import { EFFECT_REGISTRY, makeEffect, parseCubeLut } from "@aiedit/engine";
import { newId } from "@aiedit/core";
import { useEditor } from "./store.js";
import { GraphEditor } from "./GraphEditor.jsx";

export function Inspector(): React.ReactElement {
  const project = useEditor((s) => s.project);
  const selection = useEditor((s) => s.selection);
  const dispatch = useEditor((s) => s.dispatch);

  const loc = selection.length === 1 ? findClip(project, selection[0]!) : undefined;
  const clip = loc?.clip;

  return (
    <div className="in-root">
      <div className="in-head">Inspector</div>
      {!clip && <div className="in-empty">Select a clip</div>}
      {clip && <ClipInspector clip={clip} />}
    </div>
  );
}

function Num({ label, value, onChange, step = 0.01, min, max }: {
  label: string; value: number; onChange: (v: number) => void;
  step?: number | undefined; min?: number | undefined; max?: number | undefined;
}) {
  return (
    <label className="in-num">
      <span>{label}</span>
      <input
        type="number" value={Number(value.toFixed(3))} step={step}
        {...(min !== undefined ? { min } : {})}
        {...(max !== undefined ? { max } : {})}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

function Slider({ label, value, onChange, min = 0, max = 1, step = 0.01 }: {
  label: string; value: number; onChange: (v: number) => void;
  min?: number | undefined; max?: number | undefined; step?: number | undefined;
}) {
  return (
    <label className="in-slider">
      <span>{label}</span>
      <input type="range" value={value} min={min} max={max} step={step}
        onChange={(e) => onChange(Number(e.target.value))} />
      <em>{value.toFixed(2)}</em>
    </label>
  );
}

function ClipInspector({ clip }: { clip: Clip }) {
  const dispatch = useEditor((s) => s.dispatch);
  const project = useEditor((s) => s.project);

  const isMedia = clip.kind === "video" || clip.kind === "audio";
  const playhead = useEditor((s) => s.playhead);
  const local = playhead - clip.start;
  const tr: Transform = sample(clip.transform, Math.max(0, Math.min(clip.duration - 1, local)));

  const setTransform = (patch: Partial<Transform>) =>
    dispatch([{ type: "clip.set", clipId: clip.id, patch: { transform: { static: { ...tr, ...patch } } } }], "transform");

  return (
    <div className="in-body">
      <div className="in-sec">
        <h4>{clip.kind} clip</h4>
        <div className="in-meta">
          <span>start {ticks.toSeconds(clip.start).toFixed(2)}s</span>
          <span>dur {ticks.toSeconds(clip.duration).toFixed(2)}s</span>
          {isMedia && "speed" in clip && <span>{clip.speed}×</span>}
        </div>
      </div>

      {isMedia && "speed" in clip && (
        <div className="in-sec">
          <h4>Timing</h4>
          <Num label={getPropSpec("clip", "speed")!.label} value={clip.speed} step={0.1}
            min={getPropSpec("clip", "speed")!.min} max={getPropSpec("clip", "speed")!.max}
            onChange={(v) => v !== 0 && dispatch([{ type: "clip.setSpeed", clipId: clip.id, speed: v }], "set speed")} />
          <Slider label={getPropSpec("clip", "gain")!.label} value={clip.gain}
            min={getPropSpec("clip", "gain")!.min} max={2}
            onChange={(v) => dispatch([{ type: "clip.set", clipId: clip.id, patch: { gain: v } }], "set gain")} />
          <Slider label="Fade in" value={ticks.toSeconds(clip.fadeIn ?? 0)} max={5} step={0.1}
            onChange={(v) => dispatch([{ type: "clip.set", clipId: clip.id, patch: { fadeIn: ticks.fromSeconds(v) } }], "fade in")} />
          <Slider label="Fade out" value={ticks.toSeconds(clip.fadeOut ?? 0)} max={5} step={0.1}
            onChange={(v) => dispatch([{ type: "clip.set", clipId: clip.id, patch: { fadeOut: ticks.fromSeconds(v) } }], "fade out")} />
          {clip.kind === "video" && <FreezeRow clip={clip} />}
        </div>
      )}

      {isMedia && <AudioSection clip={clip as VideoClip | AudioClip} />}

      {clip.kind === "video" && <CropFlipSection clip={clip} />}

      {clip.kind !== "audio" && <MaskSection clip={clip} />}

      {clip.kind !== "audio" && <LookSection clip={clip} />}

      <TransformSection clip={clip} tr={tr} setTransform={setTransform} />

      {"keys" in clip.transform && <GraphEditor clip={clip} />}

      {clip.kind === "text" && (
        <div className="in-sec">
          <h4>Text</h4>
          <textarea
            value={clip.content}
            onChange={(e) => dispatch([{ type: "clip.set", clipId: clip.id, patch: { content: e.target.value } }], "edit text")}
          />
          <Num label="Font size" value={clip.style.fontSize} step={4}
            min={getPropSpec("textStyle", "fontSize")!.min}
            onChange={(v) => dispatch([{ type: "clip.set", clipId: clip.id, patch: { textStyle: { fontSize: v } } }], "font size")} />
          <label className="in-num">
            <span>Color</span>
            <input type="color" value={clip.style.color}
              onChange={(e) => dispatch([{ type: "clip.set", clipId: clip.id, patch: { textStyle: { color: e.target.value } } }], "text color")} />
          </label>
        </div>
      )}

      {clip.kind === "scene" && (
        <>
          <SceneTimingSection clip={clip} />
          <SceneSection clip={clip} />
        </>
      )}

      {clip.kind !== "audio" && <ABTransitionSection clip={clip} />}

      <div className="in-sec">
        <h4>Transitions</h4>
        <TransitionRow clip={clip} edge="in" />
        <TransitionRow clip={clip} edge="out" />
      </div>

      <div className="in-sec">
        <h4>Effects</h4>
        {clip.effects.map((e) => {
          const spec = EFFECT_REGISTRY[e.type];
          const propSpecs = propsForTarget(`effect.${e.type}`);
          return (
            <div key={e.id} className="in-effect">
              <div className="in-effect-head">
                <span>{spec?.label ?? e.type}</span>
                <button onClick={() => dispatch([{ type: "effect.remove", clipId: clip.id, effectId: e.id }], "remove fx")} aria-label="Remove effect">×</button>
              </div>
              {spec && Object.keys(spec.defaults).map((k) => {
                const ps = propSpecs.find((p) => p.id === k);
                return (
                  <Slider
                    key={k} label={ps?.label ?? k} value={e.params[k] ?? spec.defaults[k]!}
                    min={ps?.min ?? 0} max={ps?.max ?? 2} step={ps?.step ?? 0.01}
                    onChange={(v) => dispatch([{ type: "effect.setParam", clipId: clip.id, effectId: e.id, key: k, value: v }], "fx param")}
                  />
                );
              })}
            </div>
          );
        })}
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          <button onClick={() => dispatch([{ type: "effect.add", clipId: clip.id, effect: makeEffect("color.basic", newId("fx")) }], "add color")}>+ Color</button>
          <button onClick={() => dispatch([{ type: "effect.add", clipId: clip.id, effect: makeEffect("color.wheels", newId("fx")) }], "add wheels")}>+ Wheels</button>
          <button onClick={() => dispatch([{ type: "effect.add", clipId: clip.id, effect: makeEffect("color.hsl", newId("fx")) }], "add hsl")}>+ HSL</button>
          <button onClick={() => dispatch([{ type: "effect.add", clipId: clip.id, effect: makeEffect("color.curves", newId("fx")) }], "add curves")}>+ Curves</button>
          <button onClick={() => dispatch([{ type: "effect.add", clipId: clip.id, effect: makeEffect("fx.sharpen", newId("fx")) }], "add sharpen")}>+ Sharpen</button>
          <button onClick={() => dispatch([{ type: "effect.add", clipId: clip.id, effect: makeEffect("style.grayscale", newId("fx")) }], "add bw")}>+ B&W</button>
          <button onClick={() => dispatch([{ type: "effect.add", clipId: clip.id, effect: makeEffect("style.vignette", newId("fx")) }], "add vignette")}>+ Vignette</button>
          <button
            title="Load a .cube LUT file (exports via frame-render path)"
            onClick={() => {
              const input = document.createElement("input");
              input.type = "file";
              input.accept = ".cube";
              input.onchange = async () => {
                const file = input.files?.[0];
                if (!file) return;
                const data = parseCubeLut(await file.text());
                const fx = makeEffect("color.lut", newId("fx"));
                fx.data = data;
                dispatch([{ type: "effect.add", clipId: clip.id, effect: fx }], "add lut");
              };
              input.click();
            }}
          >+ LUT</button>
        </div>
      </div>
    </div>
  );
}


/** Keyframed gain/pan + EQ/comp/limiter chain (M5). */
function AudioSection({ clip }: { clip: VideoClip | AudioClip }) {
  const dispatch = useEditor((s) => s.dispatch);
  const playhead = useEditor((s) => s.playhead);
  const local = Math.max(0, Math.min(clip.duration - 1, playhead - clip.start));
  const fx = clip.audioFx ?? {};
  const setFx = (patch: Partial<AudioFx>) =>
    dispatch([{ type: "clip.set", clipId: clip.id, patch: { audioFx: { ...fx, ...patch } } }], "audio fx");

  const keyRow = (field: ClipKeyField & ("gain" | "pan"), label: string, min: number, max: number) => {
    const track = field === "gain" ? clip.gainTrack : clip.panTrack;
    const keyframed = !!track;
    const scalar = field === "gain" ? clip.gain : (clip.pan ?? 0);
    const value = keyframed ? sample(track!, local) : scalar;
    return (
      <div key={field}>
        <Slider
          label={label} value={value} min={min} max={max}
          onChange={(v) => {
            if (keyframed) {
              dispatch([{ type: "key.set", clipId: clip.id, field, at: local, value: v }], `key ${field}`);
            } else {
              dispatch([{ type: "clip.set", clipId: clip.id, patch: field === "gain" ? { gain: v } : { pan: v } }], `set ${field}`);
            }
          }}
        />
        <div className="in-num">
          <span>{keyframed && "keys" in track! ? `${track.keys.length} keys` : "static"}</span>
          <button
            className={keyframed ? "active" : ""}
            title="Animate this value over the clip"
            onClick={() => dispatch([{ type: "key.toggle", clipId: clip.id, field, keyframed: !keyframed }], `toggle ${field} keys`)}
          >keys</button>
        </div>
      </div>
    );
  };

  return (
    <div className="in-sec">
      <h4>Audio</h4>
      {keyRow("gain", "Gain", 0, 2)}
      {keyRow("pan", "Pan", -1, 1)}
      <Slider label="EQ low" value={fx.eqLow ?? 0} min={-12} max={12} step={0.5}
        onChange={(v) => setFx({ eqLow: v })} />
      <Slider label="EQ mid" value={fx.eqMid ?? 0} min={-12} max={12} step={0.5}
        onChange={(v) => setFx({ eqMid: v })} />
      <Slider label="EQ high" value={fx.eqHigh ?? 0} min={-12} max={12} step={0.5}
        onChange={(v) => setFx({ eqHigh: v })} />
      <label className="in-num">
        <span>Compressor</span>
        <input
          type="checkbox" checked={!!fx.comp}
          onChange={(e) => setFx({ comp: e.target.checked ? { threshold: -20, ratio: 3, attack: 0.01, release: 0.25 } : undefined })}
        />
      </label>
      {fx.comp && (
        <>
          <Slider label="Threshold" value={fx.comp.threshold} min={-60} max={0} step={1}
            onChange={(v) => setFx({ comp: { ...fx.comp!, threshold: v } })} />
          <Slider label="Ratio" value={fx.comp.ratio} min={1} max={20} step={0.5}
            onChange={(v) => setFx({ comp: { ...fx.comp!, ratio: v } })} />
        </>
      )}
      <label className="in-num">
        <span>Limiter</span>
        <input type="checkbox" checked={!!fx.limiter} onChange={(e) => setFx({ limiter: e.target.checked })} />
      </label>
    </div>
  );
}

/** Blend mode + motion blur on visual clips (M7); export = frame-render. */
function LookSection({ clip }: { clip: Clip }) {
  const dispatch = useEditor((s) => s.dispatch);
  const set = (patch: import("@aiedit/core").ClipPatch) =>
    dispatch([{ type: "clip.set", clipId: clip.id, patch }], "look");
  return (
    <div className="in-sec">
      <h4>Look</h4>
      <div className="in-num">
        <span>Blend</span>
        <select
          value={clip.blend ?? "normal"}
          onChange={(e) => set({ blend: e.target.value === "normal" ? null : e.target.value as Clip["blend"] })}
        >
          {BLEND_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </div>
      <Slider label="Motion blur" value={clip.motionBlur ?? 0} min={0} max={1} step={0.05}
        onChange={(v) => set({ motionBlur: v })} />
    </div>
  );
}

/** Hold the current frame — splits at the playhead and timeRemaps a still. */
function FreezeRow({ clip }: { clip: VideoClip }) {
  const dispatch = useEditor((s) => s.dispatch);
  const playhead = useEditor((s) => s.playhead);
  const inside = playhead > clip.start && playhead < clipEnd(clip);
  return (
    <div className="in-num">
      <span>Freeze</span>
      <button
        disabled={!inside}
        title={inside ? "Hold this frame for 3s, then resume" : "Move the playhead inside the clip"}
        onClick={() => {
          const ops = freezeClipOps(useEditor.getState().project, clip.id, playhead);
          if (ops.length) dispatch(ops, "freeze frame");
        }}
      >Freeze at playhead</button>
    </div>
  );
}

/** Source crop (edge fractions) + mirror flips — M2 frame surface. */
function CropFlipSection({ clip }: { clip: VideoClip }) {
  const dispatch = useEditor((s) => s.dispatch);
  const cr = clip.crop;
  const setEdge = (edge: keyof CropRect, v: number) => {
    const next: CropRect = {
      left: cr?.left ?? 0, top: cr?.top ?? 0, right: cr?.right ?? 0, bottom: cr?.bottom ?? 0,
      [edge]: v,
    };
    const empty = next.left === 0 && next.top === 0 && next.right === 0 && next.bottom === 0;
    dispatch([{ type: "clip.set", clipId: clip.id, patch: { crop: empty ? null : next } }], "crop");
  };
  return (
    <div className="in-sec">
      <h4>Crop</h4>
      <Slider label="Left" value={cr?.left ?? 0} max={0.45} onChange={(v) => setEdge("left", v)} />
      <Slider label="Top" value={cr?.top ?? 0} max={0.45} onChange={(v) => setEdge("top", v)} />
      <Slider label="Right" value={cr?.right ?? 0} max={0.45} onChange={(v) => setEdge("right", v)} />
      <Slider label="Bottom" value={cr?.bottom ?? 0} max={0.45} onChange={(v) => setEdge("bottom", v)} />
      <div className="in-num">
        <span>Flip</span>
        <button className={clip.flipH ? "active" : ""} title="Mirror horizontally"
          onClick={() => dispatch([{ type: "clip.set", clipId: clip.id, patch: { flipH: !clip.flipH } }], "flip h")}>⇋ H</button>
        <button className={clip.flipV ? "active" : ""} title="Mirror vertically"
          onClick={() => dispatch([{ type: "clip.set", clipId: clip.id, patch: { flipV: !clip.flipV } }], "flip v")}>⇅ V</button>
      </div>
    </div>
  );
}

/** Alpha masks on a clip — union of keep-shapes minus inverted shapes (M3). */
function MaskSection({ clip }: { clip: Clip }) {
  const dispatch = useEditor((s) => s.dispatch);
  const masks = clip.masks ?? [];
  const setMasks = (next: Mask[]) =>
    dispatch([{ type: "clip.set", clipId: clip.id, patch: { masks: next } }], "masks");
  const patchMask = (id: string, patch: Partial<Mask>) =>
    setMasks(masks.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  const addMask = (shape: Mask["shape"]) => {
    const m: Mask = {
      id: newId("mask"), shape, x: 0.5, y: 0.5, w: 0.5, h: 0.5,
      feather: 0.05, expansion: 0,
      ...(shape === "poly" ? { points: [{ x: 0.5, y: 0.15 }, { x: 0.85, y: 0.85 }, { x: 0.15, y: 0.85 }] } : {}),
    };
    setMasks([...masks, m]);
  };
  return (
    <div className="in-sec">
      <h4>Masks</h4>
      {masks.map((m) => (
        <div key={m.id} className="in-effect">
          <div className="in-effect-head">
            <span>{m.shape}</span>
            <button onClick={() => setMasks(masks.filter((x) => x.id !== m.id))} aria-label="Remove mask">×</button>
          </div>
          <Slider label="X" value={m.x} min={0} max={1} onChange={(v) => patchMask(m.id, { x: v })} />
          <Slider label="Y" value={m.y} min={0} max={1} onChange={(v) => patchMask(m.id, { y: v })} />
          {m.shape !== "poly" && (
            <>
              <Slider label="W" value={m.w} min={0.05} max={1} onChange={(v) => patchMask(m.id, { w: v })} />
              <Slider label="H" value={m.h} min={0.05} max={1} onChange={(v) => patchMask(m.id, { h: v })} />
            </>
          )}
          <Slider label="Feather" value={m.feather} min={0} max={0.5} onChange={(v) => patchMask(m.id, { feather: v })} />
          <Slider label="Expand" value={m.expansion} min={-0.5} max={0.5} onChange={(v) => patchMask(m.id, { expansion: v })} />
          <label className="in-num">
            <span>Invert</span>
            <input type="checkbox" checked={m.invert ?? false}
              onChange={(e) => patchMask(m.id, { invert: e.target.checked })} />
          </label>
        </div>
      ))}
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
        <button onClick={() => addMask("rect")}>+ Rect</button>
        <button onClick={() => addMask("ellipse")}>+ Ellipse</button>
        <button onClick={() => addMask("poly")}>+ Poly</button>
      </div>
    </div>
  );
}

function TransformSection({ clip, tr, setTransform }: {
  clip: Clip; tr: Transform; setTransform: (p: Partial<Transform>) => void;
}) {
  const dispatch = useEditor((s) => s.dispatch);
  const playhead = useEditor((s) => s.playhead);
  const keyframed = "keys" in clip.transform;
  const local = Math.max(0, Math.min(clip.duration - 1, playhead - clip.start));
  const keys = "keys" in clip.transform ? clip.transform.keys : [];
  const nearKey = keys.find((k) => Math.abs(k.at - local) < 3000);

  const write = (patch: Partial<Transform>) => {
    if (keyframed) {
      dispatch([{
        type: "key.set", clipId: clip.id, field: "transform", at: local,
        value: { ...tr, ...patch },
      }], "keyframe");
    } else {
      setTransform(patch);
    }
  };

  return (
    <div className="in-sec">
      <h4>
        Transform{" "}
        <button
          className={keyframed ? "active" : ""}
          title={keyframed ? "Keyframes on" : "Enable keyframes"}
          onClick={() => dispatch([{ type: "key.toggle", clipId: clip.id, field: "transform", keyframed: !keyframed }], "toggle keyframes")}
        >keys</button>
      </h4>
      {keyframed && (
        <div className="in-meta" style={{ marginBottom: 6 }}>
          <span>{keys.length} keys</span>
          {nearKey && (
            <button onClick={() => dispatch([{ type: "key.remove", clipId: clip.id, field: "transform", at: nearKey.at }], "remove key")}>
              Remove key here
            </button>
          )}
        </div>
      )}
      <Num label={getPropSpec("transform", "x")!.label} value={tr.x} step={1} onChange={(v) => write({ x: v })} />
      <Num label={getPropSpec("transform", "y")!.label} value={tr.y} step={1} onChange={(v) => write({ y: v })} />
      <Num label="Scale" value={tr.scaleX} step={getPropSpec("transform", "scaleX")!.step} min={getPropSpec("transform", "scaleX")!.min}
        onChange={(v) => write({ scaleX: v, scaleY: v })} />
      <Num label="Rotation°" value={(tr.rotation * 180) / Math.PI} step={1}
        onChange={(v) => write({ rotation: (v * Math.PI) / 180 })} />
      <Slider label={getPropSpec("transform", "opacity")!.label} value={tr.opacity}
        min={getPropSpec("transform", "opacity")!.min} max={getPropSpec("transform", "opacity")!.max}
        onChange={(v) => write({ opacity: v })} />
    </div>
  );
}

function TransitionRow({ clip, edge }: { clip: Clip; edge: "in" | "out" }) {
  const dispatch = useEditor((s) => s.dispatch);
  const cur = clip.transitions?.[edge];
  const apply = (type: "fade" | "dip-black" | "none", durSec: number) => {
    const next = { ...(clip.transitions ?? {}) };
    if (type === "none" || durSec <= 0) delete next[edge];
    else next[edge] = { type, duration: ticks.fromSeconds(durSec) };
    dispatch([{ type: "clip.replace", clipId: clip.id, clip: { ...clip, transitions: next } }], "transition");
  };
  return (
    <div className="in-num">
      <span>{edge === "in" ? "In" : "Out"}</span>
      <select
        value={cur?.type ?? "none"}
        onChange={(e) => apply(e.target.value as "fade" | "dip-black", cur ? ticks.toSeconds(cur.duration) : 0.5)}
      >
        <option value="none">none</option>
        <option value="fade">fade</option>
        <option value="dip-black">dip-black</option>
      </select>
      {cur && (
        <input type="number" value={Number(ticks.toSeconds(cur.duration).toFixed(2))} step={0.1} min={0.1}
          style={{ width: 60 }}
          onChange={(e) => apply(cur.type, Number(e.target.value))} />
      )}
    </div>
  );
}

/** SceneClip composition-time controls: local rate, loop/pingpong, freeze (P4). */
function SceneTimingSection({ clip }: { clip: SceneClip }) {
  const dispatch = useEditor((s) => s.dispatch);
  const set = (patch: { speed?: number; loop?: boolean; pingpong?: boolean; freezeAt?: number | null }) =>
    dispatch([{ type: "clip.set", clipId: clip.id, patch }], "scene timing");
  return (
    <div className="in-sec">
      <h4>Composition</h4>
      <Num label="Speed" value={clip.speed ?? 1} step={0.1} min={0.1} max={8}
        onChange={(v) => set({ speed: v })} />
      <label className="in-num">
        <span>Loop</span>
        <input type="checkbox" checked={clip.loop ?? false} onChange={(e) => set({ loop: e.target.checked })} />
      </label>
      <label className="in-num">
        <span>Pingpong</span>
        <input type="checkbox" checked={clip.pingpong ?? false} disabled={!clip.loop}
          onChange={(e) => set({ pingpong: e.target.checked })} />
      </label>
      <label className="in-num">
        <span>Freeze</span>
        <input
          type="checkbox" checked={clip.freezeAt !== undefined}
          onChange={(e) => set({ freezeAt: e.target.checked ? 0 : null })} />
      </label>
      {clip.freezeAt !== undefined && (
        <Num label="Freeze at (s)" value={ticks.toSeconds(clip.freezeAt)} step={0.1} min={0}
          onChange={(v) => set({ freezeAt: ticks.fromSeconds(v) })} />
      )}
    </div>
  );
}

/**
 * First-class A/B transitions on the track (P5). Shown for the selected clip:
 * incoming (this clip = destination), outgoing (this clip = source), plus a
 * one-click create against the previous visual clip.
 */
function ABTransitionSection({ clip }: { clip: Clip }) {
  const project = useEditor((s) => s.project);
  const dispatch = useEditor((s) => s.dispatch);
  const loc = findClip(project, clip.id);
  if (!loc) return null;
  const { track } = loc;
  const incoming = track.transitions?.find((x) => x.bId === clip.id);
  const outgoing = track.transitions?.find((x) => x.aId === clip.id);
  const prev = [...track.clips]
    .filter((c) => c.kind !== "audio" && c.kind !== "adjustment" && c.start < clip.start)
    .sort((a, b) => b.start - a.start)[0];
  const canAdd = !incoming && prev !== undefined;

  const setTr = (tr: TrackTransition, patch: Partial<TrackTransition>) =>
    dispatch([{ type: "transition.set", trackId: track.id, transitionId: tr.id, patch }], "transition");

  const trEditor = (tr: TrackTransition, dir: "in" | "out") => (
    <div className="in-effect" key={tr.id}>
      <div className="in-effect-head">
        <span>{dir === "in" ? "From previous" : "To next"}</span>
        <button onClick={() => dispatch([{ type: "transition.remove", trackId: track.id, transitionId: tr.id }], "remove transition")} aria-label="Remove transition">×</button>
      </div>
      <div className="in-num">
        <span>Style</span>
        <select value={tr.presentation} onChange={(e) => setTr(tr, { presentation: e.target.value as TrackTransition["presentation"] })}>
          {TRANSITION_PRESENTATIONS.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </div>
      <div className="in-num">
        <span>Timing</span>
        <select value={tr.timing} onChange={(e) => setTr(tr, { timing: e.target.value as TrackTransition["timing"] })}>
          {TRANSITION_TIMINGS.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </div>
      <Num label="Duration (s)" value={ticks.toSeconds(tr.duration)} step={0.1} min={0.1} max={4}
        onChange={(v) => setTr(tr, { duration: ticks.fromSeconds(v) })} />
    </div>
  );

  return (
    <div className="in-sec">
      <h4>A/B transition</h4>
      {incoming && trEditor(incoming, "in")}
      {outgoing && trEditor(outgoing, "out")}
      {!incoming && !outgoing && !canAdd && <div className="in-meta"><span>No adjacent clip</span></div>}
      {canAdd && (
        <button onClick={() => dispatch([{
          type: "transition.add", trackId: track.id,
          transition: { id: newId("tr"), aId: prev!.id, bId: clip.id, duration: ticks.fromSeconds(0.5), timing: "ease-in-out", presentation: "crossfade" },
        }], "add transition")}>+ Transition from previous</button>
      )}
    </div>
  );
}

function SceneSection({ clip }: { clip: SceneClip }) {
  const project = useEditor((s) => s.project);
  const dispatch = useEditor((s) => s.dispatch);
  const { id: clipId, sceneId } = clip;
  const scene = project.scenes[sceneId];
  const [selEl, setSelEl] = React.useState<string | null>(null);
  if (!scene) return null;
  const flat = (els: SceneElement[], depth = 0): { el: SceneElement; depth: number }[] =>
    els.flatMap((el) => [{ el, depth }, ...(el.kind === "group" ? flat(el.elements, depth + 1) : [])]);
  const selected = selEl ? findElementIn(scene.elements, selEl) : undefined;
  return (
    <div className="in-sec">
      <h4>Scene elements</h4>
      <div className="in-el-list">
        {flat(scene.elements).map(({ el, depth }) => (
          <div
            key={el.id}
            className={`in-el ${selEl === el.id ? "sel" : ""}`}
            style={{ paddingLeft: 8 + depth * 12 }}
            onClick={() => setSelEl(el.id)}
          >
            <span className="in-el-kind">{el.kind}</span>
            <span>{el.name}</span>
            <button onClick={(e) => {
              e.stopPropagation();
              dispatch([{ type: "element.remove", sceneId, elementId: el.id }], "remove element");
            }}>×</button>
          </div>
        ))}
      </div>
      {selected && <ElementInspector sceneId={sceneId} el={selected} />}
      {!scene.elements.some((e) => e.kind === "camera") && (
        <button
          onClick={() => dispatch([{
            type: "element.add", sceneId,
            element: {
              id: newId("cam"), name: "Camera", kind: "camera",
              start: 0, end: scene.duration, enabled: true, zoom: 1,
              transform: { static: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
            } as SceneElement,
          }], "add camera")}
        >+ Camera</button>
      )}
      <SceneParams clip={clip} elements={flat(scene.elements).map(({ el }) => el)} />
    </div>
  );
}

/**
 * Per-instance param overrides ("elementId.propId" → value). The scene stays
 * shared; each SceneClip can restyle/retime individual elements (P4).
 */
function SceneParams({ clip, elements }: { clip: SceneClip; elements: SceneElement[] }) {
  const dispatch = useEditor((s) => s.dispatch);
  const [elId, setElId] = React.useState("");
  const [prop, setProp] = React.useState("opacity");
  const [val, setVal] = React.useState("");
  const params = clip.params ?? {};
  const keys = Object.keys(params);
  const setParams = (next: SceneClip["params"]) =>
    dispatch([{ type: "clip.set", clipId: clip.id, patch: { params: next } }], "scene params");
  const add = () => {
    if (!elId || !prop || val === "") return;
    const n = Number(val);
    setParams({ ...params, [`${elId}.${prop}`]: Number.isFinite(n) && val.trim() !== "" && !Number.isNaN(n) ? n : val });
    setVal("");
  };
  const editable = elements.filter((e) => e.kind !== "group");
  const PROPS = ["opacity", "x", "y", "scaleX", "scaleY", "rotation", "w", "h", "cornerRadius", "fontSize", "fill", "color", "content"];
  return (
    <div style={{ marginTop: 8 }}>
      <h4>Clip params</h4>
      {keys.length === 0 && <div className="in-meta"><span>No overrides</span></div>}
      {keys.map((k) => (
        <div key={k} className="in-el">
          <span className="in-el-kind">{k.split(".")[1]}</span>
          <span>{k.split(".")[0]} = {String(params[k])}</span>
          <button onClick={() => { const n = { ...params }; delete n[k]; setParams(n); }}>×</button>
        </div>
      ))}
      <div className="in-num" style={{ flexWrap: "wrap" }}>
        <select value={elId} onChange={(e) => setElId(e.target.value)}>
          <option value="">element…</option>
          {editable.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
        <select value={prop} onChange={(e) => setProp(e.target.value)}>
          {PROPS.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <input value={val} placeholder="value" style={{ width: 64 }} onChange={(e) => setVal(e.target.value)} />
        <button onClick={add} disabled={!elId || val === ""}>set</button>
      </div>
    </div>
  );
}

function ElementInspector({ sceneId, el }: { sceneId: string; el: SceneElement }) {
  const dispatch = useEditor((s) => s.dispatch);
  const tr = staticOf(el.transform);
  const set = (patch: import("@aiedit/core").ElementPatch) =>
    dispatch([{ type: "element.set", sceneId, elementId: el.id, patch }], "edit element");
  return (
    <div style={{ marginTop: 8 }}>
      <label className="in-num"><span>Name</span>
        <input type="text" value={el.name}
          onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label className="in-num"><span>Enabled</span>
        <input type="checkbox" checked={el.enabled}
          onChange={(e) => set({ enabled: e.target.checked })} />
      </label>
      <Num label="Start" value={ticks.toSeconds(el.start)} step={0.1} min={0}
        onChange={(v) => set({ start: sec(Math.max(0, Math.min(v, ticks.toSeconds(el.end) - 0.01))) })} />
      <Num label="End" value={ticks.toSeconds(el.end)} step={0.1} min={0.1}
        onChange={(v) => set({ end: sec(Math.max(v, ticks.toSeconds(el.start) + 0.01)) })} />
      <Num label="X" value={tr.x} step={1}
        onChange={(v) => set({ transform: { static: { ...tr, x: v } } })} />
      <Num label="Y" value={tr.y} step={1}
        onChange={(v) => set({ transform: { static: { ...tr, y: v } } })} />
      <label className="in-num"><span>Locked</span>
        <input type="checkbox" checked={el.locked ?? false}
          onChange={(e) => set({ locked: e.target.checked })} />
      </label>
      <button
        className="in-dup"
        title="Duplicate this element (nudged +24px)"
        onClick={() => {
          const clone = JSON.parse(JSON.stringify(el)) as SceneElement;
          clone.id = newId("el");
          clone.name = `${el.name} copy`;
          if ("static" in clone.transform) {
            clone.transform.static.x += 24;
            clone.transform.static.y += 24;
          }
          dispatch([{ type: "element.add", sceneId, element: clone }], "duplicate element");
        }}
      >Duplicate</button>
      {el.kind === "shape" && (
        <>
          <Num label="W" value={el.w} step={4} min={1}
            onChange={(v) => set({ w: v })} />
          <Num label="H" value={el.h} step={4} min={1}
            onChange={(v) => set({ h: v })} />
          {el.shape === "rect" && (
            <Num label="Radius" value={el.cornerRadius ?? 0} step={2} min={0}
              onChange={(v) => set({ cornerRadius: v })} />
          )}
          <label className="in-num"><span>Fill</span>
            <input type="color" value={el.fill} onChange={(e) => set({ fill: e.target.value })} />
          </label>
        </>
      )}
      {el.kind === "text" && (
        <>
          <textarea value={el.content} onChange={(e) => set({ content: e.target.value })} />
          <Num label="Font size" value={el.style.fontSize} step={4} min={8}
            onChange={(v) => set({ fontSize: v })} />
        </>
      )}
      {el.kind === "camera" && (
        <Num label="Zoom" value={el.zoom} step={0.1} min={0.1}
          onChange={(v) => set({ zoom: v })} />
      )}
      <div className="in-num">
        <span>Blend</span>
        <select
          value={el.blend ?? "normal"}
          onChange={(e) => set({ blend: e.target.value === "normal" ? null : e.target.value as SceneElement["blend"] })}
        >
          {BLEND_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </div>
      <div className="in-num">
        <span>Mask</span>
        <select
          value={el.mask?.shape ?? "none"}
          onChange={(e) => {
            const shape = e.target.value;
            if (shape === "none") set({ mask: null });
            else set({
              mask: {
                id: el.mask?.id ?? newId("mask"), shape: shape as Mask["shape"],
                x: el.mask?.x ?? 0.5, y: el.mask?.y ?? 0.5, w: el.mask?.w ?? 0.8, h: el.mask?.h ?? 0.8,
                feather: el.mask?.feather ?? 0.1, expansion: el.mask?.expansion ?? 0,
                ...(shape === "poly" ? { points: el.mask?.points ?? [{ x: 0.5, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }] } : {}),
              },
            });
          }}
        >
          <option value="none">none</option>
          <option value="rect">rect</option>
          <option value="ellipse">ellipse</option>
          <option value="poly">poly</option>
        </select>
      </div>
      {el.mask && (
        <>
          <Slider label="Feather" value={el.mask.feather} min={0} max={0.5}
            onChange={(v) => set({ mask: { ...el.mask!, feather: v } })} />
          <label className="in-num">
            <span>Invert</span>
            <input type="checkbox" checked={el.mask.invert ?? false}
              onChange={(e) => set({ mask: { ...el.mask!, invert: e.target.checked } })} />
          </label>
        </>
      )}
    </div>
  );
}
