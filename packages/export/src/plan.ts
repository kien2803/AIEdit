import type { Clip, Project, VideoClip, AudioClip } from "@aiedit/core";
import { clipEnd, ticks, type TimeTicks } from "@aiedit/core";

/**
 * Export plan: maps a Project to an ffmpeg invocation.
 * Pure & serializable — unit-testable, and the same plan can feed a wasm
 * runner (browser) or a native runner (Tauri/Node).
 */
export interface ExportPlanInput {
  /** File name inside the runner's filesystem. */
  file: string;
  /** Media asset input — resolved to bytes by the caller. */
  assetId?: string;
  /** Text clip rendered to a PNG by the caller. */
  textClipId?: string;
}

export interface ExportPlan {
  inputs: ExportPlanInput[];
  filterComplex: string;
  argv: string[];
  durationSec: number;
  outFile: string;
  width: number;
  height: number;
  fps: number;
}

interface MediaClipJob {
  clip: VideoClip | AudioClip;
  inputIndex: number;
}

const sec = (t: TimeTicks) => (t / 90000).toFixed(6).replace(/0+$/, "").replace(/\.$/, "") || "0";

export interface ExportOptions {
  /** Video encoder + its args. Default libx264 (bundled in @ffmpeg/core). */
  videoCodecArgs?: string[];
}

export function buildExportPlan(
  project: Project,
  textDims: Record<string, { w: number; h: number }> = {},
  options: ExportOptions = {},
): ExportPlan {
  const vCodec = options.videoCodecArgs ?? ["libx264", "-preset", "veryfast", "-crf", "20"];
  const { width: W, height: H } = project.settings;
  const fpsF = project.settings.fps.num / project.settings.fps.den;
  const end = project.tracks
    .flatMap((t) => t.clips)
    .reduce((m, c) => Math.max(m, clipEnd(c)), 0 as TimeTicks);
  const durationSec = ticks.toSeconds(end);
  if (durationSec <= 0) throw new Error("nothing to export");

  const inputs: ExportPlanInput[] = [];
  const inputIndexOf = new Map<string, number>();
  const assetFile = (assetId: string): number => {
    const existing = inputIndexOf.get(assetId);
    if (existing !== undefined) return existing;
    const idx = inputs.length;
    const asset = project.assets[assetId];
    inputs.push(asset?.kind === "image"
      ? { file: `in${idx}.img`, assetId }
      : { file: `in${idx}.mp4`, assetId });
    inputIndexOf.set(assetId, idx);
    return idx;
  };
  const textFile = (clipId: string): number => {
    const idx = inputs.length;
    inputs.push({ file: `text${idx}.png`, textClipId: clipId });
    return idx;
  };

  const filters: string[] = [];
  const audioLabels: string[] = [];

  // --- base canvas ---
  filters.push(`color=c=black:s=${W}x${H}:r=${fpsF}:d=${durationSec}[base0]`);

  // --- visual clips: tracks[0] is topmost → overlay last, so iterate reversed ---
  let baseLabel = "base0";
  let overlayCount = 0;

  const visualTracks = project.tracks.filter((t) => t.kind === "video" || t.kind === "text");
  for (let ti = visualTracks.length - 1; ti >= 0; ti--) {
    for (const clip of visualTracks[ti]!.clips) {
      if (!clip.enabled) continue;
      if (clip.kind === "audio" || clip.kind === "adjustment") continue;
      if (clip.kind === "scene") {
        throw new Error(
          "export: SceneClip requires the frame-render path — call needsFrameRender() first and use buildFramePlan()",
        );
      }

      overlayCount++;
      const out = `v${overlayCount}`;
      const t0 = sec(clip.start);
      const t1 = sec(clipEnd(clip));

      if (clip.kind === "text") {
        const idx = textFile(clip.id);
        const dims = textDims[clip.id] ?? { w: W / 4, h: clip.style.fontSize * 1.6 };
        const { x, y } = overlayXY(clip, W, H, dims.w, dims.h);
        let src = `${idx}:v`;
        const flips = [clip.flipH ? "hflip" : "", clip.flipV ? "vflip" : ""].filter(Boolean);
        if (flips.length) {
          src = `tx${overlayCount}`;
          filters.push(`[${idx}:v]${flips.join(",")}[${src}]`);
        }
        filters.push(
          `[${baseLabel}][${src}]overlay=${x.toFixed(1)}:${y.toFixed(1)}:enable='between(t,${t0},${t1})'[${out}]`,
        );
      } else {
        const idx = assetFile(clip.assetId);
        const chain = videoChain(project, clip, idx);
        const dims = clipSrcDims(project, clip);
        const { x, y } = overlayXY(clip, W, H, dims.w, dims.h);
        filters.push(chain);
        filters.push(
          `[${baseLabel}][c${idx}v${clipSuffix(clip.id)}]overlay=${x.toFixed(1)}:${y.toFixed(1)}:enable='between(t,${t0},${t1})'[${out}]`,
        );
      }
      baseLabel = out;
    }
  }

  // --- audio section (shared with frame-render path) ---
  const audio = buildAudioSection(project, assetFile);
  filters.push(...audio.filters);
  audioLabels.push(...audio.labels);

  const argv: string[] = [];
  // inputs: media files then text PNGs / still images (looped)
  for (const inp of inputs) {
    if (inp.textClipId) {
      argv.push("-loop", "1", "-i", inp.file);
    } else if (inp.file.endsWith(".img")) {
      argv.push("-f", "image2", "-loop", "1", "-framerate", String(fpsF), "-i", inp.file);
    } else {
      argv.push("-i", inp.file);
    }
  }

  let audioMap: string[] = [];
  if (audioLabels.length === 1) {
    filters.push(`${audioLabels[0]}aresample=48000[aout]`);
    audioMap = ["-map", "[aout]"];
  } else if (audioLabels.length > 1) {
    filters.push(`${audioLabels.join("")}amix=inputs=${audioLabels.length}:normalize=0,aresample=48000[aout]`);
    audioMap = ["-map", "[aout]"];
  }

  // adjustment clips apply their effects to the whole composited frame
  const adjustment = project.tracks
    .flatMap((t) => t.clips)
    .find((c) => c.kind === "adjustment" && c.enabled && c.effects.length > 0);
  let finalLabel = baseLabel;
  if (adjustment) {
    const eq = eqParams(adjustment.effects);
    if (eq) {
      filters.push(`[${baseLabel}]${eq}[vadj]`);
      finalLabel = "vadj";
    }
  }

  const outFile = "out.mp4";
  argv.push(
    "-filter_complex", filters.join(";"),
    "-map", `[${finalLabel}]`,
    ...(audioMap.length ? audioMap : []),
    "-c:v", ...vCodec,
    "-pix_fmt", "yuv420p", "-r", String(fpsF),
    ...(audioMap.length ? ["-c:a", "aac", "-b:a", "192k"] : []),
    "-t", String(durationSec),
    "-movflags", "+faststart",
    "-y", outFile,
  );

  return { inputs, filterComplex: filters.join(";"), argv, durationSec, outFile, width: W, height: H, fps: fpsF };
}

function clipSuffix(id: string): string {
  return id.replace(/[^a-zA-Z0-9]/g, "").slice(-8);
}

function clipSrcW(p: Project, clip: VideoClip | AudioClip): number {
  return p.assets[clip.assetId]?.width ?? p.settings.width;
}
function clipSrcH(p: Project, clip: VideoClip | AudioClip): number {
  return p.assets[clip.assetId]?.height ?? p.settings.height;
}

/** Source dims after applying the clip's crop — fits/overlays use these. */
function clipSrcDims(p: Project, clip: VideoClip): { w: number; h: number } {
  const cr = clip.crop;
  return {
    w: clipSrcW(p, clip) * (cr ? Math.max(0.01, 1 - cr.left - cr.right) : 1),
    h: clipSrcH(p, clip) * (cr ? Math.max(0.01, 1 - cr.top - cr.bottom) : 1),
  };
}

/** fit factor — mirrors compositor: "cover" crops overflow, "contain" letterboxes. */
function fitFactor(clip: Clip, W: number, H: number, srcW: number, srcH: number): number {
  const cover = "fit" in clip && clip.fit === "cover";
  return cover ? Math.max(W / srcW, H / srcH) : Math.min(W / srcW, H / srcH);
}

/** Center position of a clip inside the project frame → ffmpeg overlay x:y. */
function overlayXY(clip: Clip, W: number, H: number, srcW: number, srcH: number): { x: number; y: number } {
  const tr = "static" in clip.transform ? clip.transform.static : clip.transform.keys[0]?.value;
  const sx = tr?.scaleX ?? 1, sy = tr?.scaleY ?? 1;
  const fit = fitFactor(clip, W, H, srcW, srcH);
  const w = srcW * fit * sx;
  const h = srcH * fit * sy;
  const cx = W / 2 + (tr?.x ?? 0);
  const cy = H / 2 + (tr?.y ?? 0);
  return { x: cx - w / 2, y: cy - h / 2 };
}

/** Filter chain producing a clip's video stream, scaled contain-fit to project size. */
function videoChain(project: Project, clip: VideoClip, inputIdx: number): string {
  const { width: W, height: H } = project.settings;
  const fpsF = project.settings.fps.num / project.settings.fps.den;
  const tr = "static" in clip.transform ? clip.transform.static : clip.transform.keys[0]?.value;
  const sx = tr?.scaleX ?? 1, sy = tr?.scaleY ?? 1;
  const src = clipSrcDims(project, clip);
  const fit = fitFactor(clip, W, H, src.w, src.h);
  const w = Math.max(2, Math.round(src.w * fit * sx));
  const h = Math.max(2, Math.round(src.h * fit * sy));

  const f: string[] = [];
  f.push(`trim=start=${sec(clip.sourceIn)}:end=${sec(clip.sourceOut)}`);
  f.push("setpts=PTS-STARTPTS");
  if (clip.speed !== 1) {
    f.push(`setpts=PTS/${Math.abs(clip.speed)}`);
    if (clip.speed < 0) f.push("reverse");
  }
  f.push(`fps=${fpsF}`);
  const cr = clip.crop;
  if (cr) {
    f.push(`crop=iw*${(1 - cr.left - cr.right).toFixed(4)}:ih*${(1 - cr.top - cr.bottom).toFixed(4)}:iw*${cr.left.toFixed(4)}:ih*${cr.top.toFixed(4)}`);
  }
  f.push(`scale=${w}:${h}`);
  f.push("setsar=1");
  if (clip.flipH) f.push("hflip");
  if (clip.flipV) f.push("vflip");
  if (tr?.rotation) f.push(`rotate=${tr.rotation}:c=none:ow=${w}:oh=${h}`);
  if (tr && tr.opacity < 1) f.push(`format=rgba,colorchannelmixer=aa=${tr.opacity.toFixed(3)}`);
  // effect mapping (mirrors the compositor's uniforms, approximate)
  const eq = eqParams(clip.effects);
  if (eq) f.push(eq);
  return `[${inputIdx}:v]${f.join(",")}[c${inputIdx}v${clipSuffix(clip.id)}]`;
}

function eqParams(effects: { enabled: boolean; type: string; params: Record<string, number> }[]): string | null {
  let brightness = 0, contrast = 1, saturation = 1;
  let rr = 1, bb = 1;
  let vignette = 0;
  const parts: string[] = [];
  for (const e of effects) {
    if (!e.enabled) continue;
    if (e.type === "color.basic") {
      brightness += (e.params["exposure"] ?? 0) * 0.15; // EV → eq brightness approx
      contrast *= e.params["contrast"] ?? 1;
      saturation *= e.params["saturation"] ?? 1;
      const temp = e.params["temperature"] ?? 0;
      rr *= 1 + temp * 0.1;
      bb *= 1 - temp * 0.1;
    } else if (e.type === "style.grayscale") {
      saturation *= 1 - Math.max(0, Math.min(1, e.params["amount"] ?? 1));
    } else if (e.type === "style.vignette") {
      vignette = Math.max(vignette, e.params["amount"] ?? 0.5);
    } else if (e.type === "color.wheels") {
      // luma-band offsets → colorbalance (shadow/mid/high gains, rgb equal)
      const s = e.params["shadows"] ?? 0, m = e.params["midtones"] ?? 0, h = e.params["highlights"] ?? 0;
      if (s || m || h) {
        const f = (v: number) => (v * 0.5).toFixed(3);
        parts.push(`colorbalance=rs=${f(s)}:gs=${f(s)}:bs=${f(s)}:rm=${f(m)}:gm=${f(m)}:bm=${f(m)}:rh=${f(h)}:gh=${f(h)}:bh=${f(h)}`);
      }
      const tintAmt = e.params["tintAmt"] ?? 0;
      if (tintAmt) parts.push(`hue=h=${(((e.params["tint"] ?? 0) * 90) * tintAmt).toFixed(1)}`);
    } else if (e.type === "color.hsl") {
      const hue = e.params["hue"] ?? 0, sat = e.params["saturation"] ?? 0;
      if (hue || sat) parts.push(`hue=h=${hue.toFixed(1)}:s=${(1 + sat).toFixed(3)}`);
      brightness += (e.params["lightness"] ?? 0) * 0.4;
    } else if (e.type === "color.curves") {
      const pts = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => e.params[`p${i}`] ?? i / 7);
      const linear = pts.every((v, i) => Math.abs(v - i / 7) < 1e-4);
      if (!linear) {
        parts.push(`curves=master='${pts.map((v, i) => `${(i / 7).toFixed(4)}/${v.toFixed(4)}`).join(" ")}'`);
      }
    } else if (e.type === "fx.sharpen") {
      const amt = e.params["amount"] ?? 0;
      if (amt > 0) parts.push(`unsharp=5:5:${(amt * 2).toFixed(2)}`);
    } else if (e.type === "fx.chroma") {
      // full-saturation key color at the chosen hue → chromakey filter
      const hue = ((e.params["hue"] ?? 120) % 360) / 60;
      const x = 1 - Math.abs((hue % 2) - 1);
      const [r, g, b] = hue < 1 ? [1, x, 0] : hue < 2 ? [x, 1, 0] : hue < 3 ? [0, 1, x]
        : hue < 4 ? [0, x, 1] : hue < 5 ? [x, 0, 1] : [1, 0, x];
      const hex = [r, g, b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
      parts.push(`chromakey=0x${hex}:${(e.params["similarity"] ?? 0.4).toFixed(3)}:${(e.params["softness"] ?? 0.1).toFixed(3)}`);
    }
    // frameRenderOnly types (color.lut) — see needsFrameRender
  }
  if (brightness !== 0 || contrast !== 1 || saturation !== 1) {
    parts.unshift(`eq=brightness=${brightness.toFixed(3)}:contrast=${contrast.toFixed(3)}:saturation=${saturation.toFixed(3)}`);
  }
  if (rr !== 1 || bb !== 1) {
    parts.push(`colorchannelmixer=rr=${rr.toFixed(3)}:bb=${bb.toFixed(3)}`);
  }
  if (vignette > 0) {
    parts.push(`vignette=angle=${(vignette * Math.PI / 4).toFixed(4)}`);
  }
  return parts.length ? parts.join(",") : null;
}

/**
 * Nested if-expression evaluating a Keyframed<number> piecewise-linearly in
 * chain-local seconds ('t'). Non-hold eases are approximated by linear ramps.
 */
function keyExpr(k: { static?: number; keys?: { at: number; value: number; ease: { kind: string } }[] }, fallback: number): string {
  if ("static" in k && k.static !== undefined) return k.static.toFixed(4);
  const keys = [...(k.keys ?? [])].sort((a, b) => a.at - b.at);
  if (!keys.length) return fallback.toFixed(4);
  let expr = keys[keys.length - 1]!.value.toFixed(4);
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i]!, b = keys[i + 1]!;
    const t0 = sec(a.at), t1 = sec(b.at);
    const dtSec = Math.max(1e-6, (b.at - a.at) / 90000);
    const slope = ((b.value - a.value) / dtSec).toFixed(6);
    const seg = a.ease.kind === "hold" ? a.value.toFixed(4) : `(${a.value.toFixed(4)}+${slope}*(t-${t0}))`;
    expr = `if(lt(t,${t1}),${seg},${expr})`;
  }
  return expr;
}

/** Filter chain producing a clip's audio, or null. `x` = A/B transition roles (M5). */
function audioChain(
  clip: VideoClip | AudioClip, inputIdx: number, outLbl: string,
  x?: { tail?: TimeTicks; inDur?: TimeTicks },
): string | null {
  const f: string[] = [];
  const tailSrc = x?.tail ? Math.round(x.tail * Math.abs(clip.speed)) : 0;
  f.push(`atrim=start=${sec(clip.sourceIn)}:end=${sec(clip.sourceOut + tailSrc)}`);
  f.push("asetpts=PTS-STARTPTS");
  let sp = Math.abs(clip.speed);
  if (clip.speed < 0) f.push("areverse");
  while (sp > 2) { f.push("atempo=2.0"); sp /= 2; }
  while (sp < 0.5) { f.push("atempo=0.5"); sp /= 0.5; }
  if (sp !== 1) f.push(`atempo=${sp.toFixed(4)}`);
  // audio fades (mirror player.applyAudioState's linear gain ramp)
  if (clip.fadeIn && clip.fadeIn > 0) f.push(`afade=t=in:st=0:d=${sec(clip.fadeIn)}`);
  if (!x?.tail && clip.fadeOut && clip.fadeOut > 0) {
    f.push(`afade=t=out:st=${sec(Math.max(0, clip.duration - clip.fadeOut))}:d=${sec(clip.fadeOut)}`);
  }
  // A/B crossfade: incoming fades in, outgoing tail fades out past the cut
  if (x?.inDur) f.push(`afade=t=in:st=0:d=${sec(x.inDur)}`);
  if (x?.tail) f.push(`afade=t=out:st=${sec(clip.duration)}:d=${sec(x.tail)}`);
  // per-clip audio processing (M5)
  const ax = clip.audioFx;
  if (ax?.eqLow) f.push(`equalizer=f=200:t=h:w=200:g=${ax.eqLow.toFixed(1)}`);
  if (ax?.eqMid) f.push(`equalizer=f=1000:t=h:w=800:g=${ax.eqMid.toFixed(1)}`);
  if (ax?.eqHigh) f.push(`equalizer=f=4000:t=h:w=1500:g=${ax.eqHigh.toFixed(1)}`);
  if (ax?.comp) {
    const thr = Math.pow(10, ax.comp.threshold / 20).toFixed(4); // dB -> amplitude
    f.push(`acompressor=threshold=${thr}:ratio=${ax.comp.ratio.toFixed(2)}:attack=${(ax.comp.attack * 1000).toFixed(1)}:release=${(ax.comp.release * 1000).toFixed(1)}`);
  }
  if (ax?.limiter) f.push("alimiter=limit=1:level=disabled");
  // gain: scalar or keyframed (per-frame volume expression)
  if (clip.gainTrack) {
    f.push(`volume=volume='${keyExpr(clip.gainTrack, clip.gain)}':eval=frame`);
  } else if (clip.gain !== 1) {
    f.push(`volume=${clip.gain.toFixed(3)}`);
  }
  const panBase = clip.pan ?? 0;
  // delay audio so it lands at the clip's timeline position
  const delayMs = Math.round(ticks.toSeconds(clip.start) * 1000);
  if (delayMs > 0) f.push(`adelay=${delayMs}|${delayMs}`);
  if (clip.panTrack) {
    // keyframed constant-power pan: split stereo, per-channel volume expr
    const pExpr = keyExpr(clip.panTrack, panBase);
    const L = `La${outLbl}`, R = `Ra${outLbl}`, L2 = `Lb${outLbl}`, R2 = `Rb${outLbl}`;
    return `[${inputIdx}:a]${f.join(",")},channelsplit=channel_layout=stereo[${L}][${R}];` +
      `[${L}]volume='cos((${pExpr}+1)*0.7854)':eval=frame[${L2}];` +
      `[${R}]volume='sin((${pExpr}+1)*0.7854)':eval=frame[${R2}];` +
      `[${L2}][${R2}]join=inputs=2:channel_layout=stereo[${outLbl}]`;
  }
  if (panBase !== 0) {
    const l = Math.cos(((panBase + 1) * Math.PI) / 4).toFixed(4);
    const r = Math.sin(((panBase + 1) * Math.PI) / 4).toFixed(4);
    f.push(`pan=stereo|c0=${l}*c0|c1=${r}*c1`);
  }
  return `[${inputIdx}:a]${f.join(",")}[${outLbl}]`;
}


// ---------------------------------------------------------------------------
// Frame-render path: compositor renders every frame → piped to ffmpeg.
// Used when the timeline contains things filter-graph can't express
// (SceneClip, adjustment layers, future per-pixel effects).
// ---------------------------------------------------------------------------

interface AudioSection {
  filters: string[];
  labels: string[];
}

function buildAudioSection(
  project: Project,
  assetFile: (assetId: string) => number,
): AudioSection {
  const filters: string[] = [];
  const labels: string[] = [];
  let jobs = 0;
  for (const track of project.tracks) {
    if (track.muted) continue;
    for (const clip of track.clips) {
      if (!clip.enabled || (clip.kind !== "video" && clip.kind !== "audio")) continue;
      const asset = project.assets[clip.assetId];
      if (!asset?.hasAudio) continue;
      const idx = assetFile(clip.assetId);
      jobs++;
      const lbl = `a${jobs}`;
      // A/B transition roles: outgoing borrows a source tail and fades out
      // through the window; incoming fades in over it.
      let x: { tail?: TimeTicks; inDur?: TimeTicks } | undefined;
      const out = track.transitions?.find((tr) => tr.aId === clip.id);
      if (out) {
        const b = track.clips.find((c) => c.id === out.bId);
        if (b) {
          const headroom = asset.durationTicks === undefined
            ? out.duration
            : Math.max(0, Math.floor((asset.durationTicks - clip.sourceOut) / Math.abs(clip.speed)));
          const tail = Math.min(out.duration, headroom);
          if (tail > 0) x = { tail };
        }
      }
      const inc = track.transitions?.find((tr) => tr.bId === clip.id);
      if (inc) x = { ...(x ?? {}), inDur: inc.duration };
      const chain = audioChain(clip, idx, lbl, x);
      if (chain) filters.push(chain);
      labels.push(`[${lbl}]`);
    }
  }
  return { filters, labels };
}

/**
 * True when the timeline contains features the filter-graph path can't express
 * (scene/adjustment clips, animated transforms, time remaps, transitions,
 * masks, frame-render-only effects) — the compositor must render frames for
 * preview-accurate output.
 */
/** Keep in sync with EFFECT_REGISTRY entries flagged frameRenderOnly. */
const FRAME_RENDER_ONLY_EFFECTS = new Set(["color.lut"]);

export function needsFrameRender(project: Project): boolean {
  for (const track of project.tracks) {
    if (track.transitions?.length) return true;
    for (const clip of track.clips) {
      if (!clip.enabled) continue;
      if (clip.kind === "scene" || clip.kind === "adjustment") return true;
      if ("keys" in clip.transform) return true;
      if (clip.transitions && (clip.transitions.in || clip.transitions.out)) return true;
      if ((clip.kind === "video" || clip.kind === "audio") && clip.timeRemap) return true;
      if (clip.masks?.length) return true;
      if (clip.blend && clip.blend !== "normal") return true;
      if ((clip.motionBlur ?? 0) > 0) return true;
      if (clip.effects.some((e) => e.enabled && FRAME_RENDER_ONLY_EFFECTS.has(e.type))) return true;
    }
  }
  const hasMaskedElement = (els: { mask?: unknown; kind?: string; elements?: unknown[] }[]): boolean =>
    els.some((e) => e.mask || (e.kind === "group" && hasMaskedElement((e.elements ?? []) as typeof els)));
  for (const scene of Object.values(project.scenes ?? {})) {
    if (hasMaskedElement(scene.elements)) return true;
  }
  return false;
}

export interface FrameRenderPlan {
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  frameCount: number;
  /**
   * Chunked mjpeg streaming (P8): frames are written to the runner FS as
   * chunk000.mjpeg, chunk001.mjpeg… and ffmpeg reads them via the `concat:`
   * protocol — bounds JS memory to one chunk instead of the whole film.
   * Empty array = single "frames.mjpeg" (legacy path).
   */
  chunkFiles: string[];
  /** frames per chunk (0 = unchunked). */
  chunkFrames: number;
  /** Media asset inputs needed by the audio pass (same naming as inputs). */
  inputs: ExportPlanInput[];
  /** phase A: mjpeg stream → silent video.mp4 */
  videoArgv: string[];
  /** phase B: media inputs + audio filter → audio.m4a (null = no audio) */
  audioArgv: string[] | null;
  /** phase C: mux */
  muxArgv: string[];
  outFile: string;
}

export function buildFramePlan(project: Project, options: ExportOptions & { chunkFrames?: number } = {}): FrameRenderPlan {
  const { width: W, height: H } = project.settings;
  const fpsF = project.settings.fps.num / project.settings.fps.den;
  const end = project.tracks
    .flatMap((t) => t.clips)
    .reduce((m, c) => Math.max(m, clipEnd(c)), 0 as TimeTicks);
  const durationSec = ticks.toSeconds(end);
  if (durationSec <= 0) throw new Error("nothing to export");
  const vCodec = options.videoCodecArgs ?? ["libx264", "-preset", "veryfast", "-crf", "20"];

  const inputs: ExportPlanInput[] = [];
  const inputIndexOf = new Map<string, number>();
  const assetFile = (assetId: string): number => {
    const e = inputIndexOf.get(assetId);
    if (e !== undefined) return e;
    const idx = inputs.length;
    inputs.push({ file: `in${idx}.mp4`, assetId });
    inputIndexOf.set(assetId, idx);
    return idx;
  };

  const audio = buildAudioSection(project, assetFile);
  const filters: string[] = [...audio.filters];

  const inputArgs: string[] = [];
  for (const inp of inputs) inputArgs.push("-i", inp.file);

  // phase A: concatenated JPEG frames (image2pipe mjpeg) → silent mp4
  const frameCount = Math.max(1, Math.ceil(durationSec * fpsF));
  const chunkFrames = options.chunkFrames ?? 0;
  const chunkFiles = chunkFrames > 0
    ? Array.from({ length: Math.ceil(frameCount / chunkFrames) }, (_, i) => `chunk${String(i).padStart(3, "0")}.mjpeg`)
    : [];
  const mjpegInput = chunkFiles.length ? `concat:${chunkFiles.join("|")}` : "frames.mjpeg";
  const videoArgv = [
    "-f", "image2pipe", "-c:v", "mjpeg", "-r", String(fpsF), "-i", mjpegInput,
    "-c:v", ...vCodec, "-pix_fmt", "yuv420p", "-r", String(fpsF),
    "-t", String(durationSec), "-y", "video.mp4",
  ];

  // phase B: audio-only → audio.m4a
  let audioArgv: string[] | null = null;
  if (audio.labels.length > 0) {
    if (audio.labels.length === 1) {
      filters.push(`${audio.labels[0]}aresample=48000[aout]`);
    } else {
      filters.push(`${audio.labels.join("")}amix=inputs=${audio.labels.length}:normalize=0,aresample=48000[aout]`);
    }
    audioArgv = [
      ...inputArgs,
      "-filter_complex", filters.join(";"),
      "-map", "[aout]", "-c:a", "aac", "-b:a", "192k",
      "-t", String(durationSec), "-y", "audio.m4a",
    ];
  }

  // phase C: mux
  const muxArgv = audioArgv
    ? ["-i", "video.mp4", "-i", "audio.m4a", "-c:v", "copy", "-c:a", "aac",
       "-t", String(durationSec), "-movflags", "+faststart", "-y", "out.mp4"]
    : ["-i", "video.mp4", "-c:v", "copy",
       "-t", String(durationSec), "-movflags", "+faststart", "-y", "out.mp4"];

  return {
    width: W, height: H, fps: fpsF, durationSec,
    frameCount, chunkFiles, chunkFrames,
    inputs, videoArgv, audioArgv, muxArgv,
    outFile: "out.mp4",
  };
}
