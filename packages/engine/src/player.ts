import type { AdjustmentClip, AudioClip, Clip, FootageElement, MediaAsset, Project, Scene, SceneClip, SceneElement, Track, VideoClip } from "@aiedit/core";
import { clipEnd, sample, sceneTimeAt, sourceTimeAt, ticks, timelineEnd, transitionProgress, findElementIn } from "@aiedit/core";
import type { TimeTicks } from "@aiedit/core";
import { PlaybackClock } from "./clock.js";
import { Compositor } from "./compositor.js";
import { MediaPool } from "./mediaPool.js";
import { activeClipsAt, transitionAt } from "./resolve.js";
import { CanvasSceneRenderer, type SceneRenderContext } from "./sceneRenderer.js";
import { uniformsFor, NEUTRAL_UNIFORMS } from "./effects.js";
import { rasterizeMasks } from "./mask.js";
import { AudioGraph } from "./audioGraph.js";

const DRIFT_TOLERANCE_S = 0.08;

/**
 * PreviewPlayer binds a Project to a canvas: it owns the clock, media pool
 * and compositor, syncs media elements to the clock, and renders each frame.
 * Headless-compatible design: renderAt() needs no DOM except media elements.
 */
export class PreviewPlayer {
  clock = new PlaybackClock();
  private compositor: Compositor;
  private pool = new MediaPool();
  private project: Project;
  private raf = 0;
  private listeners = new Set<(t: TimeTicks) => void>();
  private textRenderers = new Map<string, { canvas: HTMLCanvasElement; dirtyFor: string }>();
  private maskCanvases = new Map<string, { canvas: HTMLCanvasElement; dirtyFor: string }>();
  private sceneRenderer = new CanvasSceneRenderer();
  private audio = new AudioGraph();
  /** Project mutation counter — frame cache keys are (version, t). */
  private version = 0;
  private frameCache = new Map<string, ImageBitmap>();
  private static FRAME_CACHE_MAX = 32;

  constructor(private canvas: HTMLCanvasElement, project: Project) {
    this.project = project;
    this.compositor = new Compositor(canvas, project);
    for (const a of Object.values(project.assets)) this.pool.registerAsset(a);
  }

  setProject(p: Project): void {
    // register new assets + drop handles whose effective source changed
    // (proxyUrl swap)
    this.pool.syncAssets(p.assets);
    // canvas format can change via project.set (agent reframe, template) —
    // the compositor's fit math keys off W/H, keep it in sync
    this.compositor.setFormat(p.settings.width, p.settings.height, p);
    this.project = p;
    this.version++;
    this.clearFrameCache();
  }

  /** Preview render scale — 1 = full res, lower = faster preview (M6). */
  setQuality(q: number): void {
    this.compositor.quality = Math.max(0.1, Math.min(1, q));
    this.compositor.resizeCanvas();
    this.clearFrameCache();
    if (!this.clock.playing) this.renderFrame();
  }

  private clearFrameCache(): void {
    for (const bmp of this.frameCache.values()) bmp.close();
    this.frameCache.clear();
  }

  onTick(fn: (t: TimeTicks) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get time(): TimeTicks {
    return this.clock.now();
  }
  get playing(): boolean {
    return this.clock.playing;
  }

  play(): void {
    if (this.clock.now() >= timelineEnd(this.project)) this.clock.seek(0);
    this.audio.resume(); // autoplay policy — called on a user gesture path
    this.clock.play();
    this.startLoop();
  }

  pause(): void {
    this.clock.pause();
  }

  toggle(): void {
    if (this.clock.playing) this.pause();
    else this.play();
  }

  seek(t: TimeTicks): void {
    this.clock.seek(Math.max(0, t));
    if (!this.clock.playing) this.renderFrame();
  }

  private startLoop(): void {
    if (this.raf) return;
    const loop = () => {
      const t = this.clock.now();
      if (t >= timelineEnd(this.project) && timelineEnd(this.project) > 0) {
        this.clock.pause();
        this.clock.seek(timelineEnd(this.project));
      }
      this.renderFrame();
      for (const fn of this.listeners) fn(this.clock.now());
      this.raf = this.clock.playing ? requestAnimationFrame(loop) : 0;
    };
    this.raf = requestAnimationFrame(loop);
  }

  /** Render the current clock time: sync elements + composite. */
  renderFrame(): void {
    const t = this.clock.now();
    const key = `${this.version}:${t}`;
    const hit = this.frameCache.get(key);
    if (hit) {
      // LRU touch + blit the cached frame instead of re-rendering (M6)
      this.frameCache.delete(key);
      this.frameCache.set(key, hit);
      this.compositor.blit(hit);
    } else {
      this.renderAt(t);
      // cache only settled paused frames — avoid persisting black/pre-decode
      if (!this.clock.playing && this.mediaSettled()) this.cacheFrame(key);
    }
    for (const fn of this.listeners) fn(t);
  }

  /** Readback the just-rendered frame into the (version, t) cache. */
  private cacheFrame(key: string): void {
    const src = this.compositor.element;
    if (!src.width || !src.height) return;
    // synchronous copy — the WebGL back buffer is only valid within this task
    const cnv = document.createElement("canvas");
    cnv.width = src.width;
    cnv.height = src.height;
    cnv.getContext("2d")!.drawImage(src, 0, 0);
    void createImageBitmap(cnv)
      .then((bmp) => {
        if (this.frameCache.size >= PreviewPlayer.FRAME_CACHE_MAX) {
          const oldest = this.frameCache.keys().next().value!;
          this.frameCache.get(oldest)?.close();
          this.frameCache.delete(oldest);
        }
        this.frameCache.set(key, bmp);
      })
      .catch(() => {});
  }

  /**
   * Render t, wait for media to settle, then measure the composited frame.
   * Used by the agent review loop — pauses playback and seeks the preview.
   */
  async sampleFrame(t: TimeTicks): Promise<{ luma: number; dataUrl?: string } | null> {
    this.pause();
    this.clock.seek(t);
    this.renderAt(t);
    await this.waitForMediaReady(1500);
    // A still-seeking video decodes to a black texture — that is not an
    // inspected frame. Wait once more, then report it as uninspected.
    if (!this.mediaSettled()) {
      await this.waitForMediaReady(2500);
      if (!this.mediaSettled()) return null;
    }
    this.renderAt(t);
    let dataUrl: string | undefined;
    try { dataUrl = this.compositor.element.toDataURL("image/jpeg", 0.7); } catch { /* headless/tainted */ }
    return { luma: this.compositor.sampleLuma(), ...(dataUrl ? { dataUrl } : {}) };
  }

  /** Every live video element has finished seeking and holds a decoded frame. */
  private mediaSettled(): boolean {
    return this.pool.allHandles().every((h) => {
      const el = h.el;
      if (!el || el instanceof HTMLImageElement) return true;
      return !el.seeking && el.readyState >= 2;
    });
  }

  /** Render an arbitrary time — the API a headless AI harness would use. */
  renderAt(t: TimeTicks): void {
    const p = this.project;
    const active = activeClipsAt(p, t);
    const activeIds = new Set<string>();

    this.compositor.resizeCanvas();
    this.compositor.beginScene();

    // Draw order: tracks[0] is topmost -> draw last. Visual kinds only.
    const visual = active.filter(({ clip }) => clip.kind !== "audio" && clip.kind !== "adjustment");
    for (let i = visual.length - 1; i >= 0; i--) {
      const { clip, track } = visual[i]!;
      activeIds.add(clip.id);
      const handle = this.pool.ensure(clip);
      if (!handle) continue;
      const td = this.transitionDraw(track, clip, t);
      const fade = this.transitionFade(clip, t) * td.opacity;
      const mask = this.maskCanvasFor(clip);

      if (clip.kind === "text") {
        const cnv = this.renderText(clip);
        this.compositor.drawClip(clip, handle, cnv, cnv.width, cnv.height, t, fade, td.fx, mask);
      } else if (clip.kind === "scene") {
        const scene = p.scenes[clip.sceneId];
        if (!scene || !handle.canvas) continue;
        // Composition time: freeze > rate > loop/pingpong > clamp (P4).
        const sceneT = sceneTimeAt(clip, t, scene.duration);
        this.syncSceneFootage(scene, sceneT, clip.id, activeIds);
        this.renderSceneCanvas(handle.canvas, scene, sceneT, clip.params);
        this.compositor.drawClip(clip, handle, handle.canvas, p.settings.width, p.settings.height, t, fade, td.fx, mask);
      } else if (clip.kind === "video") {
        const el = handle.el;
        if (!el) continue;
        if (el instanceof HTMLImageElement) {
          if (el.complete && el.naturalWidth) {
            this.compositor.drawClip(clip, handle, el, el.naturalWidth, el.naturalHeight, t, fade, td.fx, mask);
          }
        } else {
          this.syncElement(el, clip, t);
          if (el.readyState >= 2) {
            this.compositor.drawClip(clip, handle, el, el.videoWidth || 16, el.videoHeight || 9, t, fade, td.fx, mask);
          }
        }
      }
    }

    // audio clips + audio of video clips
    for (const { track, clip } of active) {
      activeIds.add(clip.id);
      if (clip.kind === "audio") {
        const handle = this.pool.ensure(clip);
        if (handle?.el instanceof HTMLVideoElement) {
          this.syncElement(handle.el, clip, t);
          this.applyAudioState(handle.el, clip, track.muted, t, this.xfadeMul(track, clip, t));
        }
      } else if (clip.kind === "video") {
        const el = this.pool.get(clip.id)?.el;
        if (el instanceof HTMLVideoElement) this.applyAudioState(el, clip, track.muted, t, this.xfadeMul(track, clip, t));
      }
    }

    // A/B audio tails (M5): the outgoing clip keeps sounding through the
    // transition window on its borrowed source tail, fading out as the
    // incoming clip fades in.
    for (const track of p.tracks) {
      if (track.muted) continue;
      for (const tr of track.transitions ?? []) {
        const b = track.clips.find((c) => c.id === tr.bId);
        if (!b || t < b.start || t >= b.start + tr.duration) continue;
        const a = track.clips.find((c) => c.id === tr.aId);
        if (!a || (a.kind !== "video" && a.kind !== "audio") || !a.enabled) continue;
        if (activeIds.has(a.id)) continue; // still on the timeline — handled above
        const asset = p.assets[a.assetId];
        if (!asset?.hasAudio) continue;
        // borrowed-tail source position (linear continuation past sourceOut;
        // timeRemap tails approximate linearly)
        const src = a.sourceIn + Math.round((t - a.start) * Math.abs(a.speed));
        if (asset.durationTicks !== undefined && src >= asset.durationTicks) continue;
        const handle = this.pool.ensure(a);
        if (!(handle?.el instanceof HTMLVideoElement)) continue;
        activeIds.add(a.id);
        this.syncRaw(handle.el, src, this.clock.playing ? Math.abs(a.speed) * this.clock.rate : 0);
        const prog = transitionProgress(tr.timing, (t - b.start) / tr.duration);
        this.applyAudioState(handle.el, a, track.muted, t, 1 - prog);
      }
    }

    // adjustment layer: first active adjustment clip's effects = post uniforms
    const adj = active.find(({ clip }) => clip.kind === "adjustment" && clip.enabled)?.clip;
    const post = adj ? uniformsFor(adj.effects) : NEUTRAL_UNIFORMS;
    this.compositor.finishScene(post);

    this.pool.retain(activeIds);
  }

  /**
   * Per-clip transition draw modifiers (P5 first-class TrackTransition).
   * Incoming clip (bId side): fades in / slides / wipes across the window.
   * Outgoing tail-held clip (aId side): dip-black fades it out during the
   * first half of the window; other presentations draw it underneath.
   */
  private transitionDraw(track: Track, clip: Clip, t: TimeTicks): {
    opacity: number;
    fx?: { offsetX?: number; scissor?: { x: number; y: number; w: number; h: number } };
  } {
    let opacity = 1;
    const fx: { offsetX?: number; scissor?: { x: number; y: number; w: number; h: number } } = {};
    const { width: W, height: H } = this.project.settings;

    const inc = transitionAt(track, clip, t);
    if (inc) {
      const p = transitionProgress(inc.tr.timing, inc.p);
      switch (inc.tr.presentation) {
        case "crossfade": opacity *= p; break;
        case "dip-black": opacity *= Math.max(0, p * 2 - 1); break;
        case "slide-left": fx.offsetX = (1 - p) * W; break;
        case "slide-right": fx.offsetX = -(1 - p) * W; break;
        case "wipe-left": fx.scissor = { x: 0, y: 0, w: p * W, h: H }; break;
        case "wipe-right": fx.scissor = { x: (1 - p) * W, y: 0, w: p * W, h: H }; break;
      }
    }

    const out = track.transitions?.find((x) => x.aId === clip.id);
    if (out && out.presentation === "dip-black") {
      const b = track.clips.find((c) => c.id === out.bId);
      if (b && t >= b.start && t < b.start + out.duration) {
        const p = transitionProgress(out.timing, (t - b.start) / out.duration);
        opacity *= Math.max(0, 1 - 2 * p);
      }
    }
    return { opacity, fx };
  }

  /** Fade multiplier from edge transitions (fade / dip-black ≈ opacity ramp). */
  private transitionFade(clip: Clip, t: TimeTicks): number {
    const trs = clip.transitions;
    if (!trs) return 1;
    const local = t - clip.start;
    let f = 1;
    if (trs.in && trs.in.duration > 0) f = Math.min(f, local / trs.in.duration);
    if (trs.out && trs.out.duration > 0) f = Math.min(f, (clip.duration - local) / trs.out.duration);
    return Math.max(0, f);
  }

  /** Ensure footage elements inside the scene have synced media elements. */
  private syncSceneFootage(scene: Scene, sceneT: TimeTicks, clipId: string, activeIds: Set<string>): void {
    const walk = (els: SceneElement[]) => {
      for (const el of els) {
        if (el.kind === "group") { walk(el.elements); continue; }
        if (el.kind !== "footage" || !el.enabled) continue;
        if (sceneT < el.start || sceneT >= el.end) continue;
        const key = `${clipId}:${el.id}`;
        activeIds.add(key);
        const h = this.pool.ensureKey(key, el.assetId);
        if (!(h?.el instanceof HTMLVideoElement)) continue;
        const src = el.sourceIn + Math.round((sceneT - el.start) * Math.abs(el.speed));
        this.syncRaw(h.el, src, this.clock.playing ? Math.abs(el.speed) * this.clock.rate : 0);
      }
    };
    walk(scene.elements);
  }

  private renderSceneCanvas(cnv: HTMLCanvasElement, scene: Scene, sceneT: TimeTicks, params?: SceneClip["params"]): void {
    const { width: W, height: H } = this.project.settings;
    if (cnv.width !== W || cnv.height !== H) { cnv.width = W; cnv.height = H; }
    const ctx = cnv.getContext("2d")!;
    ctx.clearRect(0, 0, W, H);
    const sctx: SceneRenderContext = {
      project: this.project,
      params,
      mediaFor: (key, assetId) => this.pool.ensureKey(`${scene.id}:${key}`, assetId),
      syncMedia: (el, src) => { if (el instanceof HTMLVideoElement) this.syncRaw(el, src, 0); },
    };
    this.sceneRenderer.render(scene, sceneT, ctx, sctx);
  }

  private syncElement(el: HTMLVideoElement, clip: VideoClip | AudioClip, t: TimeTicks): void {
    const expected = sourceTimeAt(clip, t);
    const playing = this.clock.playing;
    const rate = (clip.speed >= 0 ? clip.speed : -clip.speed) * this.clock.rate;
    const playingForward = playing && clip.speed >= 0;
    this.syncRawCommon(el, expected, playingForward, rate);
  }

  /** Low-level sync: keep element at `srcTicks` (paused stepping or rate playback). */
  private syncRaw(el: HTMLVideoElement, srcTicks: TimeTicks, rate: number): void {
    this.syncRawCommon(el, srcTicks, rate > 0, rate);
  }

  private syncRawCommon(el: HTMLVideoElement, expectedTicks: TimeTicks, playingForward: boolean, rate: number): void {
    const expected = ticks.toSeconds(expectedTicks);
    if (playingForward) {
      // forward playback: let element run, correct drift
      el.playbackRate = Math.max(0.0625, Math.min(16, rate));
      if (Math.abs(el.currentTime - expected) > DRIFT_TOLERANCE_S) {
        el.currentTime = expected;
      }
      if (el.paused) void el.play().catch(() => {});
    } else {
      // paused or reverse: step frame-accurately (reverse isn't natively playable)
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - expected) > 1 / 60) {
        el.currentTime = Math.max(0, Math.min(el.duration || expected, expected));
      }
    }
  }

  /**
   * Fade multiplier for the INCOMING side of an A/B transition window
   * (the outgoing side is handled as a borrowed tail in renderAt).
   */
  private xfadeMul(track: Track, clip: Clip, t: TimeTicks): number {
    const tr = track.transitions?.find((x) => x.bId === clip.id);
    if (!tr || t < clip.start || t >= clip.start + tr.duration) return 1;
    return transitionProgress(tr.timing, (t - clip.start) / tr.duration);
  }

  private applyAudioState(el: HTMLVideoElement, clip: VideoClip | AudioClip, trackMuted: boolean, t: TimeTicks, fadeMul = 1): void {
    const local = t - clip.start;
    let fade = fadeMul;
    if (local >= 0 && local <= clip.duration) {
      if (clip.fadeIn && clip.fadeIn > 0) fade = Math.min(fade, local / clip.fadeIn);
      if (clip.fadeOut && clip.fadeOut > 0) fade = Math.min(fade, (clip.duration - local) / clip.fadeOut);
    }
    fade = Math.max(0, Math.min(1, fade));
    const at = Math.max(0, Math.min(clip.duration - 1, local));
    const gain = clip.gainTrack ? sample(clip.gainTrack, at) : clip.gain;
    const pan = clip.panTrack ? sample(clip.panTrack, at) : (clip.pan ?? 0);
    const silent = trackMuted || !clip.enabled || gain <= 0 || fade <= 0;
    if (!this.audio.apply(el, silent ? 0 : gain * fade, pan, clip.audioFx)) {
      el.muted = silent;
      el.volume = Math.max(0, Math.min(1, gain * fade));
    }
  }

  /** Rasterized union of clip.masks in drawn-quad space (rebuilt when masks change). */
  private maskCanvasFor(clip: Clip): HTMLCanvasElement | undefined {
    if (!clip.masks?.length) return undefined;
    const key = JSON.stringify(clip.masks);
    let entry = this.maskCanvases.get(clip.id);
    if (!entry) {
      entry = { canvas: document.createElement("canvas"), dirtyFor: "" };
      this.maskCanvases.set(clip.id, entry);
    }
    if (entry.dirtyFor !== key) {
      rasterizeMasks(clip.masks, 256, 256, entry.canvas);
      entry.dirtyFor = key;
    }
    return entry.canvas;
  }

  private textCanvasFor(clip: Clip & { kind: "text" }): HTMLCanvasElement {
    let entry = this.textRenderers.get(clip.id);
    const key = JSON.stringify([clip.content, clip.style, this.project.settings.width]);
    if (!entry || entry.dirtyFor !== key) {
      const cnv = entry?.canvas ?? document.createElement("canvas");
      const ctx = cnv.getContext("2d")!;
      ctx.font = `${clip.style.fontSize}px ${clip.style.fontFamily}`;
      const w = Math.min(this.project.settings.width, Math.ceil(ctx.measureText(clip.content).width) + 40);
      const h = Math.ceil(clip.style.fontSize * 1.5) + 20;
      cnv.width = Math.max(2, w);
      cnv.height = Math.max(2, h);
      entry = { canvas: cnv, dirtyFor: key };
      this.textRenderers.set(clip.id, entry);
    }
    return entry.canvas;
  }

  private renderText(clip: Clip & { kind: "text" }): HTMLCanvasElement {
    const cnv = this.textCanvasFor(clip);
    const ctx = cnv.getContext("2d")!;
    ctx.clearRect(0, 0, cnv.width, cnv.height);
    ctx.font = `${clip.style.fontSize}px ${clip.style.fontFamily}`;
    ctx.fillStyle = clip.style.color;
    ctx.textAlign = clip.style.align;
    ctx.textBaseline = "middle";
    const x = clip.style.align === "left" ? 20 : clip.style.align === "right" ? cnv.width - 20 : cnv.width / 2;
    ctx.fillText(clip.content, x, cnv.height / 2);
    return cnv;
  }

  /**
   * Wait until every live media element has finished seeking/has data —
   * required for frame-accurate export (render→capture loops).
   */
  async waitForMediaReady(timeoutMs = 4000): Promise<void> {
    const els = this.pool.allHandles().map((h) => h.el).filter((e): e is HTMLVideoElement | HTMLImageElement => !!e);
    await Promise.all(
      els.map(
        (el) =>
          new Promise<void>((res) => {
            const done = () => res();
            if (el instanceof HTMLImageElement) {
              if (el.complete && el.naturalWidth) return res();
              el.addEventListener("load", done, { once: true });
              el.addEventListener("error", done, { once: true });
            } else {
              if (!el.seeking && el.readyState >= 2) return res();
              el.addEventListener("seeked", done, { once: true });
              el.addEventListener("canplay", done, { once: true });
            }
            setTimeout(done, timeoutMs);
          }),
      ),
    );
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.clearFrameCache();
    this.pool.dispose();
  }
}
