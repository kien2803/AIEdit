import { create } from "zustand";
import type { AnalysisTrack, AssetId, ClipId, MediaAsset, Op, Project, TimeTicks } from "@aiedit/core";
import {
  createProject, createTrack, deserializeProject, Dispatcher,
  exportSessionLog, makeAudioClip, makeVideoClip, makeTextClip,
  findClip, makeScene, makeSceneClip, makeShapeElement, makeSceneTextElement,
  makeAdjustmentClip, newId, resolvePlacement, rippleDeleteOps, sec, serializeProject,
  timelineEnd, ticks, validateOps,
  expandLinked, rollEditOps, slideEditOps, slipEditOps,
} from "@aiedit/core";
import { PreviewPlayer } from "@aiedit/engine";
import { buildExportPlan, buildFramePlan, needsFrameRender, WasmRunner, ExportCancelledError, type ExportSignal } from "@aiedit/export";
import { captureTemplate, deserializeTemplate, instantiateTemplate, serializeTemplate, type ParamValues, type Template } from "@aiedit/template";
import {
  deleteMedia, getMedia, getPeaks, getThumb, listMediaIds, putMedia, putPeaks, putThumb,
  putSnapshot, listSnapshots, deleteSnapshot as dbDeleteSnapshot, type SnapshotRecord,
} from "./mediadb.js";
import {
  analyzeAsset as runAnalysisPipeline, fetchWithTimeout, IdbAnalysisCache,
  OpenAITranscription, OpenAIVision,
  ANALYSIS_SCHEMA_VERSION,
  type AssetAnalysis, type AnalysisCache,
} from "@aiedit/media-analysis";
import {
  HeuristicDirector, HeuristicPlanner, LLMDirector, MultiRolePlanner, Orchestrator,
  type AgentContext, type AgentMode, type AgentRun, type ModelClient,
} from "@aiedit/agent";
import { CreativeMemory, type PreferenceProfile } from "@aiedit/motion";

export type Tool = "select" | "blade";

interface EditorState {
  dispatcher: Dispatcher;
  project: Project;
  player: PreviewPlayer | null;
  playhead: TimeTicks;
  selection: ClipId[];
  tool: Tool;
  pxPerSec: number;
  /** Audio peaks per asset (0..1 normalized), computed async on import. */
  peaks: Record<string, number[]>;
  /** Poster thumbnails per asset (dataURL), generated on import / restored from storage. */
  thumbs: Record<string, string>;
  /** Assets whose media blob is not in local storage (e.g. project from another machine). */
  missingAssets: AssetId[];
  /** Media-intelligence results per asset (analysis lifecycle included). */
  analysis: Record<AssetId, AssetAnalysis>;
  /** 0..1 while exporting, null when idle. */
  exportProgress: number | null;
  /** set true to abort a running export cooperatively (P8). */
  exportCancel: boolean;
  /** last export's instrumentation — honest perf numbers, not guesses. */
  exportStats: ExportStats | null;
  /** Pending AI/rule-based proposals awaiting review. */
  proposals: Proposal[];
  /** Agent workspace: current mode + live run (snapshot updated per event). */
  agentMode: AgentMode | "manual";
  agentRun: AgentRun | null;
  agentBusy: boolean;
  /** Project snapshots — auto before agent runs + manual saves. Restore points. */
  snapshots: { id: string; label: string; at: number; project: Project }[];
  /** Session-level events (proposal shown/accepted/rejected) → corpus. */
  sessionEvents: SessionEvent[];
  templates: Template[];
  /** LLM settings (localStorage). Empty apiKey = rule-based parser. */
  llm: { baseURL: string; model: string; apiKey: string };
  setLLM(v: { baseURL: string; model: string; apiKey: string }): void;

  setPlayer(p: PreviewPlayer | null): void;
  dispatch(ops: Op[], label: string): void;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;

  select(ids: ClipId[]): void;
  setTool(t: Tool): void;
  setZoom(pxPerSec: number): void;
  zoomFit(): void;
  setAspect(w: number, h: number): void;
  copySelection(): void;
  paste(): void;
  duplicateSelection(): void;
  nudgeSelection(frameTicks: TimeTicks): void;
  seek(t: TimeTicks): void;
  togglePlay(): void;

  importFiles(files: FileList | File[]): Promise<void>;
  removeAsset(assetId: AssetId): void;
  /** (Re)run media intelligence on an asset. */
  runAnalysis(assetId: AssetId, blob?: Blob): Promise<void>;
  addToTimeline(assetId: string): void;
  dropOnTimeline(assetId: string, at: TimeTicks, trackIndex: number): void;
  addTextClip(): void;
  addSceneClip(): void;
  addAdjustmentClip(): void;
  addIntroScene(): void;
  addMotionGraphicScene(): void;
  addPromoVideo(): void;
  splitAtPlayhead(): void;
  deleteSelected(ripple?: boolean): void;
  /** Markers on the timeline ruler. */
  addMarker(): void;
  removeNearestMarker(): void;
  /** Link/unlink selected clips so they move/trim/delete together (A/V). */
  linkSelection(): void;
  unlinkSelection(): void;
  /** Precision edits: media-window slip / neighbor-absorbing slide / joint roll. */
  slipSelection(dt: TimeTicks): void;
  slideSelection(dt: TimeTicks): void;
  rollSelection(dt: TimeTicks): void;
  cutSilences(clipId: ClipId): void;
  newProject(): void;
  saveTemplate(name: string): void;
  applyTemplate(id: string, values: ParamValues): void;
  proposeOps(ops: Op[], rationale: string, label: string): string;
  acceptProposal(id: string): void;
  rejectProposal(id: string): void;
  setAgentMode(mode: AgentMode | "manual"): void;
  runAgent(goal: string): Promise<void>;
  /** Creative pipeline: brief → MotionDesignBlueprint → scenes → critique → revise. */
  runMotionBrief(brief: string): Promise<void>;
  /** Learned taste profile (creative memory) — derived from recorded events. */
  memoryProfile: PreferenceProfile;
  /** Forget all learned preferences. */
  resetCreativeMemory(): void;
  pauseAgent(): void;
  resumeAgent(): void;
  cancelAgent(): void;
  /** Manually save a named restore point. */
  saveSnapshot(label: string): void;
  /** Roll the project back to a snapshot (pre-run or manual). */
  restoreSnapshot(id: string): void;
  deleteSnapshot(id: string): void;
  proposeSilenceCuts(clipId: ClipId): void;
  deleteTemplate(id: string): void;
  saveProject(): void;
  loadProject(file: File): Promise<void>;
  /** Re-open the autosaved project (media re-resolved from IndexedDB). */
  restoreSession(): Promise<void>;
  exportSession(): void;
  exportVideo(): Promise<void>;
  cancelExport(): void;
}

let clipboard: import("@aiedit/core").Clip[] = [];

/** Measured export instrumentation (P8). */
export interface ExportStats {
  framesRendered: number;
  /** mean compositor+capture ms per frame */
  avgRenderMs: number;
  chunkCount: number;
  ffmpegMs: number;
  totalMs: number;
  cancelled: boolean;
}

const AUTOSAVE_KEY = "aiedit.autosave.v1";
const MEMORY_KEY = "aiedit.creative-memory.v1";

/** Creative memory — learned taste, persisted separately from the project. */
const creativeMemory = (() => {
  try { return CreativeMemory.deserialize(localStorage.getItem(MEMORY_KEY) ?? "{}"); }
  catch { return new CreativeMemory(); }
})();
function persistMemory(): void {
  try { localStorage.setItem(MEMORY_KEY, creativeMemory.serialize()); } catch { /* */ }
}

/** Live orchestrator — one run at a time (single writer on the timeline). */
let agentOrch: Orchestrator | null = null;

/** OpenAI-compatible chat client for the LLM planner. */
function modelClientFor(cfg: { baseURL: string; model: string; apiKey: string }): ModelClient {
  return {
    chat: async (messages) => {
      const res = await fetchWithTimeout(`${cfg.baseURL.replace(/\/$/, "")}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({ model: cfg.model, messages, temperature: 0.3, response_format: { type: "json_object" } }),
      }, 60_000);
      if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = await res.json();
      return String(data.choices?.[0]?.message?.content ?? "{}");
    },
  };
}
const IMAGE_DEFAULT_DURATION = sec(5);
const analysisCache: AnalysisCache = new IdbAnalysisCache();
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
let sessionRestored = false;
/** object URLs handed to the engine — revoked when the project is swapped out. */
const liveUrls = new Set<string>();
function trackUrl(url: string): string {
  liveUrls.add(url);
  return url;
}

export const useEditor = create<EditorState>((set, get) => {
  const dispatcher = new Dispatcher(createProject());
  dispatcher.subscribe((p) => {
    set({ project: p });
    get().player?.setProject(p);
  });

  const scheduleAutosave = () => {
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
      try { localStorage.setItem(AUTOSAVE_KEY, serializeProject(get().project)); } catch { /* quota */ }
    }, 800);
  };

  /** Re-resolve every asset's sourceUrl from the IndexedDB media store. */
  const hydrateMedia = async (p: Project, setFn: typeof set): Promise<AssetId[]> => {
    const missing: AssetId[] = [];
    const peaks: Record<string, number[]> = {};
    const thumbs: Record<string, string> = {};
    for (const asset of Object.values(p.assets)) {
      const blob = await getMedia(asset.id);
      if (blob) {
        asset.sourceUrl = trackUrl(URL.createObjectURL(blob));
        const pk = await getPeaks(asset.id);
        if (pk) peaks[asset.id] = pk;
        const th = await getThumb(asset.id);
        if (th) thumbs[asset.id] = th;
      } else {
        missing.push(asset.id);
      }
    }
    setFn({ peaks, thumbs });
    // restore cached analyses alongside media — skip stale-schema entries
    void Promise.all(Object.keys(p.assets).map(async (id) => {
      const a = await analysisCache.get(id);
      if (!a) return;
      if (a.schemaVersion !== ANALYSIS_SCHEMA_VERSION) {
        void analysisCache.delete(id).catch(() => {});
        return;
      }
      setFn({ analysis: { ...get().analysis, [id]: a } });
    }));
    return missing;
  };

  /** Swap the whole project: fresh dispatcher, release old object URLs. */
  const swapProject = (p: Project, missing: AssetId[]) => {
    // revoke urls no longer referenced (hydrateMedia already made the new ones)
    const keep = new Set(Object.values(p.assets).map((a) => a.sourceUrl));
    for (const url of liveUrls) {
      if (!keep.has(url)) { URL.revokeObjectURL(url); liveUrls.delete(url); }
    }
    const d = new Dispatcher(p);
    d.subscribe((np) => {
      set({ project: np });
      get().player?.setProject(np);
      scheduleAutosave();
    });
    set({ dispatcher: d, project: d.project, selection: [], playhead: 0, missingAssets: missing });
    get().player?.setProject(d.project);
    scheduleAutosave();
  };

  /**
   * AgentContext shared by both agent pipelines (edit + motion):
   * validated applyOps, on-demand analysis, preview-frame + audio sampling.
   * `label` seeds the proposal title in assist mode.
   */
  const makeAgentCtx = (label: string): AgentContext => ({
    getProject: () => get().project,
    getAnalysis: (assetId) => get().analysis[assetId] ?? null,
    analyze: async (assetId) => {
      await get().runAnalysis(assetId);
      return get().analysis[assetId] ?? null;
    },
    applyOps: (ops, opLabel, mode) => {
      const check = validateOps(get().project, ops);
      if (!check.ok) throw new Error(check.issues[0]?.message ?? "invalid ops");
      if (mode === "assist") {
        return { applied: ops.length, proposalId: get().proposeOps(ops, `Agent plan: ${label.slice(0, 60)}`, opLabel) };
      }
      get().dispatch(ops, opLabel);
      return { applied: ops.length };
    },
    renderFrame: (t) => {
      const p = get().player;
      return p ? p.sampleFrame(t) : Promise.resolve(null);
    },
    newId,
  });

  return {
    dispatcher,
    project: dispatcher.project,
    player: null,
    playhead: 0,
    selection: [],
    tool: "select",
    pxPerSec: 80,
    peaks: {},
    thumbs: {},
    missingAssets: [],
    analysis: {},
    exportProgress: null,
    exportCancel: false,
    exportStats: null,
    templates: loadTemplates(),
    proposals: [],
    agentMode: "manual" as const,
    agentRun: null,
    snapshots: [],
    agentBusy: false,
    sessionEvents: [],
    llm: loadLLM(),
    setLLM: (v) => {
      set({ llm: v });
      try { localStorage.setItem("aiedit.llm.v1", JSON.stringify(v)); } catch { /* */ }
    },

    setPlayer: (player) => set({ player }),

    dispatch: (ops, label) => {
      const s = get();
      s.dispatcher.dispatch(ops, label, {
        playheadAt: s.playhead,
        selection: s.selection,
        activeTool: s.tool,
      });
      // creative memory: manual element.set tweaks on scene elements are
      // taste signals (not while an agent run is applying its own fixes)
      if (!get().agentBusy) {
        let learned = false;
        for (const op of ops) {
          if (op.type === "element.set" && op.patch && typeof op.patch === "object") {
            const keys = Object.keys(op.patch).filter((k) => ["fontSize", "color", "fill", "transform", "start", "end"].includes(k));
            if (keys.length) {
              creativeMemory.record({ type: "param-override", at: Date.now(), sceneId: op.sceneId, elementId: op.elementId, patch: op.patch as Record<string, unknown> });
              learned = true;
            }
          }
        }
        if (learned) { persistMemory(); set({ memoryProfile: creativeMemory.profile() }); }
      }
      get().player?.renderFrame();
      scheduleAutosave();
    },

    undo: () => { get().dispatcher.undo(); get().player?.renderFrame(); scheduleAutosave(); },
    redo: () => { get().dispatcher.redo(); get().player?.renderFrame(); scheduleAutosave(); },
    canUndo: () => get().dispatcher.canUndo,
    canRedo: () => get().dispatcher.canRedo,

    select: (ids) => set({ selection: ids }),
    setTool: (tool) => set({ tool }),
    setZoom: (pxPerSec) => set({ pxPerSec: Math.max(4, Math.min(400, pxPerSec)) }),

    zoomFit: () => {
      const end = timelineEnd(get().project);
      const lane = document.querySelector(".tl-lanes");
      const w = lane?.clientWidth ?? 800;
      set({ pxPerSec: Math.max(4, Math.min(400, (w - 120) / Math.max(1, ticks.toSeconds(end)))) });
    },

    setAspect: (w, h) => {
      get().dispatch([{ type: "project.set", patch: { width: w, height: h } }], "aspect ratio");
    },

    copySelection: () => {
      clipboard = get().selection
        .map((id) => findClip(get().project, id)?.clip)
        .filter((c): c is NonNullable<typeof c> => !!c)
        .map((c) => JSON.parse(JSON.stringify(c)));
    },

    paste: () => {
      const s = get();
      if (!clipboard.length) return;
      const t0 = Math.min(...clipboard.map((c) => c.start));
      const ops: Op[] = [];
      const newSel: string[] = [];
      for (const src of clipboard) {
        const clip = JSON.parse(JSON.stringify(src)) as typeof src;
        clip.id = newId("clip");
        clip.start = clip.start - t0 + s.playhead;
        newSel.push(clip.id);
        let track = s.project.tracks.find((t) => t.kind === (src.kind === "audio" ? "audio" : src.kind === "text" ? "text" : "video"));
        if (!track) {
          const kind = src.kind === "audio" ? "audio" : src.kind === "text" ? "text" : "video";
          track = createTrack(kind, `${kind[0]!.toUpperCase()}1`, newId("track"));
          ops.push({ type: "track.add", track });
        }
        ops.push({ type: "clip.add", trackId: track.id, clip });
      }
      s.dispatch(ops, "paste");
      set({ selection: newSel });
    },

    duplicateSelection: () => {
      get().copySelection();
      get().paste();
    },

    nudgeSelection: (dt) => {
      const s = get();
      const ops: Op[] = expandLinked(s.project, s.selection).flatMap((id) => {
        const loc = findClip(s.project, id);
        return loc && loc.clip.start + dt >= 0
          ? [{ type: "clip.move", clipId: id, start: loc.clip.start + dt } as Op]
          : [];
      });
      if (ops.length) s.dispatch(ops, "nudge");
    },

    addMarker: () => {
      const s = get();
      const n = (s.project.markers?.length ?? 0) + 1;
      s.dispatch(
        [{ type: "marker.add", marker: { id: newId("mk"), at: s.playhead, label: `M${n}` } }],
        "add marker",
      );
    },
    removeNearestMarker: () => {
      const s = get();
      const ms = s.project.markers ?? [];
      if (!ms.length) return;
      const nearest = ms.reduce((a, b) =>
        Math.abs(b.at - s.playhead) < Math.abs(a.at - s.playhead) ? b : a);
      s.dispatch([{ type: "marker.remove", markerId: nearest.id }], "remove marker");
    },
    linkSelection: () => {
      const s = get();
      if (s.selection.length < 2) return;
      s.dispatch(
        [{ type: "clip.link", clipIds: s.selection, linkId: newId("link") }],
        "link clips",
      );
    },
    unlinkSelection: () => {
      const s = get();
      if (!s.selection.length) return;
      s.dispatch(
        [{ type: "clip.unlink", clipIds: expandLinked(s.project, s.selection) }],
        "unlink clips",
      );
    },
    slipSelection: (dt) => {
      const s = get();
      const ops = expandLinked(s.project, s.selection).flatMap(
        (id) => slipEditOps(s.project, id, dt),
      );
      if (ops.length) s.dispatch(ops, "slip");
    },
    slideSelection: (dt) => {
      const s = get();
      const ops = s.selection.flatMap((id) => slideEditOps(s.project, id, dt));
      if (ops.length) s.dispatch(ops, "slide");
    },
    rollSelection: (dt) => {
      const s = get();
      const ops = s.selection.flatMap((id) => rollEditOps(s.project, id, dt));
      if (ops.length) s.dispatch(ops, "roll");
    },

    seek: (t) => {
      set({ playhead: t });
      get().player?.seek(t);
    },
    togglePlay: () => get().player?.toggle(),

    importFiles: async (files) => {
      for (const file of Array.from(files)) {
        const url = trackUrl(URL.createObjectURL(file));
        const meta = await probeMedia(url, file);
        const asset: MediaAsset = {
          id: newId("asset"),
          name: file.name,
          kind: meta.kind,
          sourceUrl: url,
          hasAudio: meta.hasAudio,
          ...(meta.durationTicks !== undefined ? { durationTicks: meta.durationTicks } : {}),
          ...(meta.width !== undefined ? { width: meta.width } : {}),
          ...(meta.height !== undefined ? { height: meta.height } : {}),
        };
        get().dispatch([{ type: "asset.add", asset }], `import ${file.name}`);
        // persist the media blob so projects survive reload (blob: URLs don't)
        void putMedia(asset.id, file).catch(() => {});
        // poster thumbnail for the media bin (persisted too)
        void makeThumb(url, meta).then((thumb) => {
          if (!thumb) return;
          set({ thumbs: { ...get().thumbs, [asset.id]: thumb } });
          void putThumb(asset.id, thumb).catch(() => {});
        }).catch(() => {});
        // decode audio peaks in background — feeds waveform + silence analysis
        void computePeaks(url).then((pk) => {
          if (!pk) return;
          set({ peaks: { ...get().peaks, [asset.id]: pk } });
          void putPeaks(asset.id, pk).catch(() => {});
          const silence = detectSilence(pk, asset.durationTicks);
          if (silence.length) {
            get().dispatch([{
              type: "asset.set", assetId: asset.id,
              patch: { analysis: [{ kind: "silence", segments: silence }] },
            }], "detect silence");
          }
          // full media intelligence (frames/scenes/onsets + optional remote
          // transcription/vision) — runs after peaks so silence lands once
          void get().runAnalysis(asset.id, file);
        }).catch(() => {});
      }
    },

    removeAsset: (assetId) => {
      const s = get();
      const users = s.project.tracks.flatMap((t) =>
        t.clips.filter((c) => "assetId" in c && c.assetId === assetId).map((c) => ({ trackId: t.id, clipId: c.id })));
      if (users.length) {
        alert(`"${s.project.assets[assetId]?.name}" is used by ${users.length} clip(s) on the timeline — remove them first.`);
        return;
      }
      s.dispatch([{ type: "asset.remove", assetId }], "remove asset");
      void deleteMedia(assetId).catch(() => {});
      void analysisCache.delete(assetId).catch(() => {});
      const peaks = { ...get().peaks };
      const thumbs = { ...get().thumbs };
      delete peaks[assetId];
      delete thumbs[assetId];
      set({ peaks, thumbs });
    },

    runAnalysis: async (assetId, blob) => {
      const s = get();
      const asset = s.project.assets[assetId];
      if (!asset) return;
      const b = blob ?? (await getMedia(assetId));
      if (!b) return;
      const cfg = s.llm;
      const hasRemote = cfg.apiKey && cfg.baseURL;
      const result = await runAnalysisPipeline(asset, b, {
        cache: analysisCache,
        peaks: s.peaks[assetId] ?? null,
        decodePeaks: computePeaks,
        transcription: hasRemote ? new OpenAITranscription({ baseURL: cfg.baseURL, apiKey: cfg.apiKey, model: "whisper-1" }) : null,
        vision: hasRemote ? new OpenAIVision({ baseURL: cfg.baseURL, apiKey: cfg.apiKey, model: cfg.model }) : null,
      });
      set({ analysis: { ...get().analysis, [assetId]: result } });
      // mirror compact results into the project model → serialized + op-logged
      const tracks: AnalysisTrack[] = [];
      const silence = result.audioEvents.filter((e) => e.kind === "silence");
      if (silence.length) tracks.push({ kind: "silence", segments: silence.map((e) => ({ start: e.start, end: e.end, score: 1 - e.level })) });
      const onsets = result.audioEvents.filter((e) => e.kind === "onset");
      if (onsets.length) tracks.push({ kind: "onsets", segments: onsets.map((e) => ({ start: e.start, end: e.end, score: e.level })) });
      if (result.scenes.length) tracks.push({ kind: "scenes", segments: result.scenes.map((sg) => ({ start: sg.start, end: sg.end, score: 1, ...(sg.description ? { data: { text: sg.description } } : {}) })) });
      if (result.transcript.length) tracks.push({ kind: "speech", segments: result.transcript.map((t) => ({ start: t.start, end: t.end, score: 1, data: { text: t.text, ...(t.speaker ? { speaker: t.speaker } : {}) } })) });
      if (tracks.length) {
        get().dispatch([{ type: "asset.set", assetId, patch: { analysis: tracks } }], "media analysis");
      }
    },

    addToTimeline: (assetId) => {
      const s = get();
      const asset = s.project.assets[assetId];
      if (!asset) return;
      // still images have no intrinsic duration — default to 5s, free to extend
      const dur = asset.kind === "image" ? IMAGE_DEFAULT_DURATION : asset.durationTicks;
      if (dur === undefined) return;
      // find or create a track of matching kind
      const wantKind = asset.kind === "audio" ? "audio" : "video";
      let track = s.project.tracks.find((t) => t.kind === wantKind);
      const ops: Op[] = [];
      if (!track) {
        track = createTrack(wantKind, wantKind === "video" ? "V1" : "A1", newId("track"));
        ops.push({ type: "track.add", track });
      }
      // append after last clip on that track (or at playhead if empty)
      const end = track.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
      const clip = asset.kind === "audio"
        ? makeAudioClip({ assetId, start: end, sourceIn: 0, sourceOut: dur })
        : makeVideoClip({ assetId, start: end, sourceIn: 0, sourceOut: dur });
      ops.push({ type: "clip.add", trackId: track.id, clip });
      s.dispatch(ops, "add to timeline");
      set({ selection: [clip.id] });
    },

    addTextClip: () => {
      const s = get();
      let track = s.project.tracks.find((t) => t.kind === "text");
      const ops: Op[] = [];
      if (!track) {
        track = createTrack("text", "T1", newId("track"));
        // text track goes on top
        ops.unshift({ type: "track.add", track });
      }
      const clip = makeTextClip({ start: s.playhead, duration: sec(4), content: "New text" });
      ops.push({ type: "clip.add", trackId: track.id, clip });
      s.dispatch(ops, "add text");
      set({ selection: [clip.id] });
    },

    addSceneClip: () => {
      const s = get();
      const ops: Op[] = [];
      let track = s.project.tracks.find((t) => t.kind === "video");
      if (!track) {
        track = createTrack("video", "V1", newId("track"));
        ops.push({ type: "track.add", track });
      }
      const dur = sec(4);
      const scene = makeScene({ duration: dur });
      scene.elements.push(
        makeShapeElement({ shape: "rect", fill: "#4f8cff", w: 600, h: 200, cornerRadius: 24 }),
        makeSceneTextElement({ content: "Scene text", style: { fontFamily: "sans-serif", fontSize: 64, color: "#ffffff", align: "center" } }),
      );
      const clip = makeSceneClip({ sceneId: scene.id, start: s.playhead, duration: dur });
      ops.push({ type: "scene.upsert", scene }, { type: "clip.add", trackId: track.id, clip });
      s.dispatch(ops, "add scene");
      set({ selection: [clip.id] });
    },

    /**
     * Built-in "AIedit" logo intro — demo scene exercising spring keyframes,
     * per-char text animators, and particle burst, all editable afterwards.
     */
    addIntroScene: () => {
      const s = get();
      const ops: Op[] = [];
      let track = s.project.tracks.find((t) => t.kind === "video");
      if (!track) {
        track = createTrack("video", "V1", newId("track"));
        ops.push({ type: "track.add", track });
      }
      const dur = sec(4.5);
      const scene = makeScene({ duration: dur, name: "AIedit intro" });
      const ACCENT = "#4f8cff";

      // logo mark: springs in
      scene.elements.push(makeShapeElement({
        name: "Mark", shape: "rect", fill: ACCENT, w: 220, h: 220, cornerRadius: 48,
        transform: { keys: [
          { at: 0, value: { x: 0, y: -60, scaleX: 0.2, scaleY: 0.2, rotation: -0.5, opacity: 0 }, ease: { kind: "spring", stiffness: 140, damping: 9 } },
          { at: sec(0.9), value: { x: 0, y: -60, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
        ] },
      }));

      // wordmark: per-char rise + fade
      scene.elements.push(makeSceneTextElement({
        name: "Wordmark", content: "AIedit",
        style: { fontFamily: "sans-serif", fontSize: 150, color: "#ffffff", align: "center" },
        transform: { static: { x: 0, y: 120, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
        animators: [{ selector: "chars", range: [0.15, 0.55], animate: { y: 60, opacity: 1 } }],
      }));

      // accent underline: wipes left→right via scaleX
      scene.elements.push(makeShapeElement({
        name: "Underline", shape: "rect", fill: ACCENT, w: 560, h: 10, cornerRadius: 5,
        transform: { keys: [
          { at: sec(1.1), value: { x: -280, y: 220, scaleX: 0, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "bezier", cx1: 0, cy1: 0, cx2: 0.58, cy2: 1 } },
          { at: sec(1.55), value: { x: 0, y: 220, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
        ] },
      }));

      // particle burst
      scene.elements.push({
        kind: "emitter",
        id: newId("el"), name: "Burst",
        start: sec(1.2), end: dur,
        transform: { static: { x: 0, y: -60, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
        enabled: true,
        particle: {
          rate: 90, lifetime: 1.4, speed: 380, spread: Math.PI * 2,
          direction: -Math.PI / 2, size: 4, color: ACCENT, gravity: 320,
        },
      });

      const clip = makeSceneClip({ sceneId: scene.id, start: s.playhead, duration: dur });
      ops.push({ type: "scene.upsert", scene }, { type: "clip.add", trackId: track.id, clip });
      s.dispatch(ops, "add intro scene");
      set({ selection: [clip.id] });
    },

    /**
     * Demo motion graphic — 5s kinetic title card: spring orbs, per-char
     * headline, underline wipe, particle burst, edge transitions.
     */
    addMotionGraphicScene: () => {
      const s = get();
      const ops: Op[] = [];
      let track = s.project.tracks.find((t) => t.kind === "video");
      if (!track) {
        track = createTrack("video", "V1", newId("track"));
        ops.push({ type: "track.add", track });
      }
      const dur = sec(5);
      const scene = makeScene({ duration: dur, name: "Title card" });
      const ACCENT = "#4f8cff";
      const SPRING = { kind: "spring", stiffness: 120, damping: 11 } as const;

      // backdrop
      scene.elements.push(makeShapeElement({
        name: "Backdrop", shape: "rect", fill: "#0e1116", w: 1920, h: 1080, end: dur,
      }));

      // accent orbs — off-corner, spring-scale in
      scene.elements.push(makeShapeElement({
        name: "Orb A", shape: "ellipse", fill: ACCENT, w: 340, h: 340,
        start: sec(0.15), end: dur,
        transform: { keys: [
          { at: 0, value: { x: 760, y: -330, scaleX: 0, scaleY: 0, rotation: 0, opacity: 0.28 }, ease: SPRING },
          { at: sec(0.7), value: { x: 760, y: -330, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0.28 }, ease: { kind: "linear" } },
        ] },
      }));
      scene.elements.push(makeShapeElement({
        name: "Orb B", shape: "ellipse", fill: ACCENT, w: 220, h: 220,
        start: sec(0.3), end: dur,
        transform: { keys: [
          { at: 0, value: { x: -800, y: 350, scaleX: 0, scaleY: 0, rotation: 0, opacity: 0.18 }, ease: SPRING },
          { at: sec(0.7), value: { x: -800, y: 350, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0.18 }, ease: { kind: "linear" } },
        ] },
      }));

      // particle burst behind the headline
      scene.elements.push({
        kind: "emitter",
        id: newId("el"), name: "Burst",
        start: sec(1.6), end: dur,
        transform: { static: { x: 0, y: -30, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
        enabled: true,
        particle: {
          rate: 110, lifetime: 1.3, speed: 420, spread: Math.PI * 2,
          direction: -Math.PI / 2, size: 4, color: ACCENT, gravity: 300,
        },
      });

      // kicker — letterspaced via spaced content, chars rise
      scene.elements.push(makeSceneTextElement({
        name: "Kicker", content: "A I E D I T",
        start: sec(0.3), end: dur,
        style: { fontFamily: "sans-serif", fontSize: 46, color: ACCENT, align: "center" },
        transform: { static: { x: 0, y: -200, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
        animators: [{ selector: "chars", range: [0, 0.25], animate: { y: 30, opacity: 0 } }],
      }));

      // headline — per-char rise + slight rotation settle
      scene.elements.push(makeSceneTextElement({
        name: "Headline", content: "MOTION GRAPHIC",
        start: sec(0.55), end: dur,
        style: { fontFamily: "sans-serif", fontSize: 150, color: "#ffffff", align: "center" },
        transform: { static: { x: 0, y: -30, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
        animators: [{ selector: "chars", range: [0, 0.3], animate: { y: 90, rotation: 0.2, opacity: 0 } }],
      }));

      // underline — left→right scaleX wipe
      scene.elements.push(makeShapeElement({
        name: "Underline", shape: "rect", fill: ACCENT, w: 640, h: 12, cornerRadius: 6,
        start: sec(1.9), end: dur,
        transform: { keys: [
          { at: 0, value: { x: -320, y: 90, scaleX: 0, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "bezier", cx1: 0, cy1: 0, cx2: 0.58, cy2: 1 } },
          { at: sec(0.45), value: { x: 0, y: 90, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
        ] },
      }));

      // subline — fade up
      scene.elements.push(makeSceneTextElement({
        name: "Sub", content: "một đoạn video ngắn",
        start: sec(2.2), end: dur,
        style: { fontFamily: "sans-serif", fontSize: 56, color: "#9db8e8", align: "center" },
        transform: { keys: [
          { at: 0, value: { x: 0, y: 200, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0 }, ease: { kind: "bezier", cx1: 0, cy1: 0, cx2: 0.58, cy2: 1 } },
          { at: sec(0.5), value: { x: 0, y: 190, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
        ] },
      }));

      const clip = makeSceneClip({ sceneId: scene.id, start: s.playhead, duration: dur });
      clip.transitions = {
        in: { type: "fade", duration: sec(0.3) },
        out: { type: "dip-black", duration: sec(0.6) },
      };
      ops.push({ type: "scene.upsert", scene }, { type: "clip.add", trackId: track.id, clip });
      s.dispatch(ops, "add motion graphic");
      set({ selection: [clip.id] });
    },

    /**
     * Demo app promo — three scenes (~11s) placed back-to-back:
     * hook (logo + tagline) → feature list → outro CTA. Edge fades between.
     */
    addPromoVideo: () => {
      const s = get();
      const ops: Op[] = [];
      let track = s.project.tracks.find((t) => t.kind === "video");
      if (!track) {
        track = createTrack("video", "V1", newId("track"));
        ops.push({ type: "track.add", track });
      }
      const ACCENT = "#4f8cff";
      const BG = "#0e1116";
      const MUTED = "#9db8e8";
      const SPRING = { kind: "spring", stiffness: 120, damping: 11 } as const;
      const OUT = { kind: "bezier", cx1: 0, cy1: 0, cx2: 0.58, cy2: 1 } as const;
      const D1 = sec(3), D2 = sec(4.5), D3 = sec(3.5);

      // ---- Scene 1: hook -------------------------------------------------
      const hook = makeScene({ duration: D1, name: "Promo · hook" });
      hook.elements.push(
        makeShapeElement({ name: "Backdrop", shape: "rect", fill: BG, w: 1920, h: 1080, end: D1 }),
        makeShapeElement({
          name: "Orb", shape: "ellipse", fill: ACCENT, w: 380, h: 380,
          start: sec(0.1), end: D1,
          transform: { keys: [
            { at: 0, value: { x: 720, y: -320, scaleX: 0, scaleY: 0, rotation: 0, opacity: 0.25 }, ease: SPRING },
            { at: sec(0.7), value: { x: 720, y: -320, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0.25 }, ease: { kind: "linear" } },
          ] },
        }),
        makeShapeElement({
          name: "Mark", shape: "rect", fill: ACCENT, w: 190, h: 190, cornerRadius: 44,
          transform: { keys: [
            { at: 0, value: { x: 0, y: -110, scaleX: 0.2, scaleY: 0.2, rotation: -0.5, opacity: 0 }, ease: { kind: "spring", stiffness: 140, damping: 9 } },
            { at: sec(0.8), value: { x: 0, y: -110, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
          ] },
        }),
        makeSceneTextElement({
          name: "Wordmark", content: "AIEdit",
          start: sec(0.4), end: D1,
          style: { fontFamily: "sans-serif", fontSize: 150, color: "#ffffff", align: "center" },
          transform: { static: { x: 0, y: 110, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
          animators: [{ selector: "chars", range: [0, 0.35], animate: { y: 70, opacity: 0 } }],
        }),
        makeSceneTextElement({
          name: "Tagline", content: "trình dựng video AI-native",
          start: sec(1.5), end: D1,
          style: { fontFamily: "sans-serif", fontSize: 52, color: MUTED, align: "center" },
          transform: { keys: [
            { at: 0, value: { x: 0, y: 240, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0 }, ease: OUT },
            { at: sec(0.5), value: { x: 0, y: 230, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
          ] },
        }),
      );

      // ---- Scene 2: features ---------------------------------------------
      const feats = makeScene({ duration: D2, name: "Promo · features" });
      feats.elements.push(
        makeShapeElement({ name: "Backdrop", shape: "rect", fill: BG, w: 1920, h: 1080, end: D2 }),
        makeSceneTextElement({
          name: "Header", content: "Tại sao AIEdit?",
          start: sec(0.1), end: D2,
          style: { fontFamily: "sans-serif", fontSize: 68, color: ACCENT, align: "left" },
          transform: { keys: [
            { at: 0, value: { x: -720, y: -340, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0 }, ease: OUT },
            { at: sec(0.45), value: { x: -680, y: -340, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
          ] },
        }),
      );
      const rows = [
        "Mọi thao tác là một operation được ghi lại",
        "Preview WebGL2 theo thời gian thực",
        "AI Director: phân tích → lên kế hoạch → dựng",
      ];
      rows.forEach((text, i) => {
        const y = -160 + i * 160;
        const t0 = sec(0.7 + i * 0.9);
        feats.elements.push(
          makeShapeElement({
            name: `Bullet ${i + 1}`, shape: "rect", fill: ACCENT, w: 44, h: 44, cornerRadius: 10,
            start: t0, end: D2,
            transform: { keys: [
              { at: 0, value: { x: -700, y, scaleX: 0, scaleY: 0, rotation: 0, opacity: 1 }, ease: SPRING },
              { at: sec(0.35), value: { x: -700, y, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
            ] },
          }),
          makeSceneTextElement({
            name: `Row ${i + 1}`, content: text,
            start: t0, end: D2,
            style: { fontFamily: "sans-serif", fontSize: 54, color: "#ffffff", align: "left" },
            transform: { keys: [
              { at: 0, value: { x: -700, y, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0 }, ease: OUT },
              { at: sec(0.4), value: { x: -640, y, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
            ] },
          }),
        );
      });

      // ---- Scene 3: outro -------------------------------------------------
      const outro = makeScene({ duration: D3, name: "Promo · outro" });
      outro.elements.push(
        makeShapeElement({ name: "Backdrop", shape: "rect", fill: BG, w: 1920, h: 1080, end: D3 }),
        {
          kind: "emitter",
          id: newId("el"), name: "Burst",
          start: sec(1.0), end: D3,
          transform: { static: { x: 0, y: -40, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
          enabled: true,
          particle: {
            rate: 120, lifetime: 1.4, speed: 400, spread: Math.PI * 2,
            direction: -Math.PI / 2, size: 4, color: ACCENT, gravity: 280,
          },
        },
        makeSceneTextElement({
          name: "Big", content: "AIEdit",
          start: sec(0.2), end: D3,
          style: { fontFamily: "sans-serif", fontSize: 180, color: "#ffffff", align: "center" },
          transform: { static: { x: 0, y: -40, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
          animators: [{ selector: "chars", range: [0, 0.4], animate: { y: 80, opacity: 0 } }],
        }),
        makeShapeElement({
          name: "Underline", shape: "rect", fill: ACCENT, w: 560, h: 12, cornerRadius: 6,
          start: sec(1.4), end: D3,
          transform: { keys: [
            { at: 0, value: { x: -280, y: 100, scaleX: 0, scaleY: 1, rotation: 0, opacity: 1 }, ease: OUT },
            { at: sec(0.45), value: { x: 0, y: 100, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
          ] },
        }),
        makeSceneTextElement({
          name: "CTA", content: "open source · ai-native",
          start: sec(1.9), end: D3,
          style: { fontFamily: "sans-serif", fontSize: 50, color: MUTED, align: "center" },
          transform: { keys: [
            { at: 0, value: { x: 0, y: 210, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0 }, ease: OUT },
            { at: sec(0.5), value: { x: 0, y: 200, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
          ] },
        }),
      );

      // ---- place the three scenes back-to-back ---------------------------
      const fade = { type: "fade", duration: sec(0.3) } as const;
      let at = s.playhead;
      const clipIds: string[] = [];
      for (const scene of [hook, feats, outro]) {
        const clip = makeSceneClip({ sceneId: scene.id, start: at, duration: scene.duration });
        clip.transitions = { in: fade, out: fade };
        clipIds.push(clip.id);
        ops.push({ type: "scene.upsert", scene }, { type: "clip.add", trackId: track.id, clip });
        at += scene.duration;
      }
      s.dispatch(ops, "add app promo");
      set({ selection: [clipIds[0]!] });
    },

    addAdjustmentClip: () => {
      const s = get();
      let track = s.project.tracks.find((t) => t.kind === "video");
      const ops: Op[] = [];
      if (!track) {
        track = createTrack("video", "V1", newId("track"));
        ops.push({ type: "track.add", track });
      }
      const clip = makeAdjustmentClip({ start: s.playhead, duration: sec(4) });
      ops.push({ type: "clip.add", trackId: track.id, clip });
      s.dispatch(ops, "add adjustment");
      set({ selection: [clip.id] });
    },

    splitAtPlayhead: () => {
      const s = get();
      const t = s.playhead;
      const ops: Op[] = [];
      const targets = s.selection.length
        ? s.project.tracks.flatMap((tr) => tr.clips.filter((c) => s.selection.includes(c.id)))
        : s.project.tracks.flatMap((tr) => tr.clips);
      for (const c of targets) {
        if (c.start < t && t < c.start + c.duration) {
          ops.push({ type: "clip.split", clipId: c.id, at: t });
        }
      }
      if (ops.length) s.dispatch(ops, "split");
    },

    dropOnTimeline: (assetId, at, trackIndex) => {
      const s = get();
      const asset = s.project.assets[assetId];
      if (!asset) return;
      const wantKind = asset.kind === "audio" ? "audio" : "video";
      const ops: Op[] = [];
      let track = s.project.tracks[trackIndex];
      if (!track || track.kind !== wantKind) {
        track = s.project.tracks.find((t) => t.kind === wantKind);
      }
      if (!track) {
        track = createTrack(wantKind, wantKind === "video" ? "V1" : "A1", newId("track"));
        ops.push({ type: "track.add", track });
      }
      const dur = asset.kind === "image" ? IMAGE_DEFAULT_DURATION : asset.durationTicks;
      if (dur === undefined) return;
      const start = resolvePlacement(track, undefined, at, dur);
      if (start === null) return;
      const clip = asset.kind === "audio"
        ? makeAudioClip({ assetId, start, sourceIn: 0, sourceOut: dur })
        : makeVideoClip({ assetId, start, sourceIn: 0, sourceOut: dur });
      ops.push({ type: "clip.add", trackId: track.id, clip });
      s.dispatch(ops, "drop media");
      set({ selection: [clip.id] });
    },

    proposeOps: (ops, rationale, label) => {
      const id = newId("prop");
      const proposals = [...get().proposals, { id, label, ops, rationale }];
      const sessionEvents = [...get().sessionEvents, { type: "proposal.shown" as const, id, label, at: Date.now() }];
      set({ proposals, sessionEvents });
      return id;
    },

    acceptProposal: (id) => {
      const s = get();
      const p = s.proposals.find((x) => x.id === id);
      if (!p) return;
      // re-validate at apply time — project may have drifted since proposal
      const check = validateOps(s.project, p.ops);
      if (!check.ok) {
        set({
          proposals: s.proposals.filter((x) => x.id !== id),
          sessionEvents: [...s.sessionEvents, { type: "proposal.rejected", id, label: p.label, reason: `invalid: ${check.issues[0]?.message ?? "unknown"}`, at: Date.now() }],
        });
        return;
      }
      s.dispatch(p.ops, `proposal:${p.label}`);
      set({
        proposals: s.proposals.filter((x) => x.id !== id),
        sessionEvents: [...s.sessionEvents, { type: "proposal.accepted", id, label: p.label, opCount: p.ops.length, at: Date.now() }],
      });
    },

    rejectProposal: (id) => {
      const s = get();
      const p = s.proposals.find((x) => x.id === id);
      if (!p) return;
      set({
        proposals: s.proposals.filter((x) => x.id !== id),
        sessionEvents: [...s.sessionEvents, { type: "proposal.rejected", id, label: p.label, at: Date.now() }],
      });
    },

    /** Legacy alias → now routes through the proposal review flow. */
    cutSilences: (clipId) => get().proposeSilenceCuts(clipId),

    setAgentMode: (agentMode) => set({ agentMode }),

    runAgent: async (goal) => {
      if (agentOrch || !goal.trim()) return;
      // snapshot before autonomous editing — user can roll back the whole run
      const preRun = {
        id: newId("snap"), label: `Before agent: ${goal.slice(0, 40)}`, at: Date.now(),
        project: JSON.parse(JSON.stringify(get().project)) as Project,
      };
      set({ agentBusy: true, snapshots: [preRun, ...get().snapshots].slice(0, 8) });
      void putSnapshot(preRun).catch(() => {});
      const agentCtx: AgentContext = makeAgentCtx(goal);
      if (get().llm.apiKey) {
        agentCtx.describeFrames = (frames, opts) =>
          new OpenAIVision({ baseURL: get().llm.baseURL, apiKey: get().llm.apiKey, model: get().llm.model })
            .describe(frames, opts);
      }
      // actual output audio: OfflineAudioContext mix of the timeline region —
      // mirrors applyAudioState (clip.gain × fade ramps, muted tracks skipped)
      agentCtx.renderAudio = async (start, end) => {
        const p = get().project;
        const span = ticks.toSeconds(end - start);
        if (span <= 0 || typeof OfflineAudioContext === "undefined") return null;
        const sr = 44100;
        const octx = new OfflineAudioContext(2, Math.ceil(span * sr), sr);
        let any = false;
        for (const track of p.tracks) {
          if (track.muted) continue;
          for (const clip of track.clips) {
            if (clip.kind !== "video" && clip.kind !== "audio") continue;
            if (clip.gain <= 0 || !clip.enabled) continue;
            const cEnd = clip.start + clip.duration;
            if (cEnd <= start || clip.start >= end) continue;
            const blob = await getMedia(clip.assetId).catch(() => null);
            if (!blob) continue;
            let buf: AudioBuffer;
            try { buf = await octx.decodeAudioData(await blob.arrayBuffer()); } catch { continue; }
            const src = octx.createBufferSource();
            src.buffer = buf;
            src.playbackRate.value = clip.speed;
            // where this render slice lands inside the clip's source
            const lead = Math.max(0, start - clip.start);
            const srcOffset = ticks.toSeconds(clip.sourceIn) + ticks.toSeconds(lead) * clip.speed;
            const t0 = Math.max(0, ticks.toSeconds(clip.start - start));
            const t1 = t0 + ticks.toSeconds(Math.min(cEnd, end) - Math.max(clip.start, start));
            if (t1 - t0 <= 0) continue;
            // fade envelope — same math as applyAudioState, sampled at 100Hz
            const g = octx.createGain();
            const n = Math.max(2, Math.ceil((t1 - t0) * 100));
            const curve = new Float32Array(n);
            const fadeIn = clip.fadeIn ?? 0, fadeOut = clip.fadeOut ?? 0;
            for (let i = 0; i < n; i++) {
              const local = lead + ticks.fromSeconds((i / (n - 1)) * (t1 - t0));
              let fade = 1;
              if (fadeIn > 0) fade = Math.min(fade, local / fadeIn);
              if (fadeOut > 0) fade = Math.min(fade, (clip.duration - local) / fadeOut);
              curve[i] = clip.gain * Math.max(0, Math.min(1, fade));
            }
            g.gain.setValueCurveAtTime(curve, t0, t1 - t0);
            src.connect(g).connect(octx.destination);
            src.start(t0, srcOffset, (t1 - t0) * clip.speed);
            any = true;
          }
        }
        if (!any) return { peak: 0, rms: 0 };
        const rendered = await octx.startRendering();
        let peak = 0, sumSq = 0, n = 0;
        for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
          const d = rendered.getChannelData(ch);
          const step = Math.max(1, Math.floor(d.length / 200_000));
          for (let i = 0; i < d.length; i += step) {
            const v = Math.abs(d[i]!);
            if (v > peak) peak = v;
            sumSq += v * v; n++;
          }
        }
        return { peak, rms: n ? Math.sqrt(sumSq / n) : 0 };
      };
      const cfg = get().llm;
      const planner = cfg.apiKey
        ? new MultiRolePlanner(modelClientFor(cfg))
        : new HeuristicPlanner();
      // Manual = suggest-only: if a run is ever triggered in manual mode it
      // must behave like assist (proposals), never autonomous mutation.
      const uiMode = get().agentMode;
      const mode: AgentMode = uiMode === "manual" ? "assist" : uiMode;
      agentOrch = new Orchestrator({
        ctx: agentCtx, planner,
        onEvent: (run) => set({ agentRun: { ...run, history: [...run.history], toolCalls: [...run.toolCalls] } }),
      });
      try {
        await agentOrch.start(goal, mode);
      } finally {
        agentOrch = null;
        set({ agentBusy: false });
      }
    },

    /**
     * Motion pipeline — brief → blueprint → compile → critique → revise.
     * Same run lifecycle and mode semantics as runAgent; no media analysis
     * (motion scenes are generated, not assembled from footage).
     */
    runMotionBrief: async (brief) => {
      if (agentOrch || !brief.trim()) return;
      const preRun = {
        id: newId("snap"), label: `Before motion: ${brief.slice(0, 40)}`, at: Date.now(),
        project: JSON.parse(JSON.stringify(get().project)) as Project,
      };
      set({ agentBusy: true, snapshots: [preRun, ...get().snapshots].slice(0, 8) });
      void putSnapshot(preRun).catch(() => {});
      const agentCtx: AgentContext = makeAgentCtx(brief);
      const cfg = get().llm;
      const director = cfg.apiKey ? new LLMDirector(modelClientFor(cfg)) : new HeuristicDirector();
      const uiMode = get().agentMode;
      const mode: AgentMode = uiMode === "manual" ? "assist" : uiMode;
      agentOrch = new Orchestrator({
        ctx: agentCtx, planner: new HeuristicPlanner(), director,
        onEvent: (run) => set({ agentRun: { ...run, history: [...run.history], toolCalls: [...run.toolCalls] } }),
      });
      try {
        const run = await agentOrch.startMotion(brief, mode, { memory: creativeMemory.profile() });
        // accepted output = taste signal — recorded, persisted, retrievable
        if (run.status === "completed" && run.blueprint) {
          creativeMemory.record({ type: "accept", at: Date.now(), brief, blueprint: run.blueprint });
          persistMemory();
          set({ memoryProfile: creativeMemory.profile() });
        }
      } finally {
        agentOrch = null;
        set({ agentBusy: false });
      }
    },

    memoryProfile: creativeMemory.profile(),
    resetCreativeMemory: () => {
      creativeMemory.reset();
      persistMemory();
      set({ memoryProfile: creativeMemory.profile() });
    },

    pauseAgent: () => agentOrch?.pause(),
    resumeAgent: () => agentOrch?.resume(),
    cancelAgent: () => agentOrch?.cancel(),

    saveSnapshot: (label) => {
      const rec: SnapshotRecord = {
        id: newId("snap"),
        label: label || `Snapshot ${new Date().toLocaleTimeString()}`,
        at: Date.now(),
        project: JSON.parse(JSON.stringify(get().project)) as Project,
      };
      set({ snapshots: [rec, ...get().snapshots].slice(0, 8) });
      void putSnapshot(rec).catch(() => {});
      // trim persisted store to the same cap
      for (const s of get().snapshots.slice(8)) void dbDeleteSnapshot(s.id).catch(() => {});
    },

    restoreSnapshot: (id) => {
      const snap = get().snapshots.find((s) => s.id === id);
      if (!snap || agentOrch) return; // never clobber a running agent
      // rehydrate media: snapshot sourceUrls may be revoked blob URLs —
      // hydrateMedia re-resolves them from IndexedDB into a fresh clone
      const revived = JSON.parse(JSON.stringify(snap.project)) as Project;
      void hydrateMedia(revived, set).then((missing) => {
        swapProject(revived, missing);
      });
    },

    deleteSnapshot: (id) => {
      set({ snapshots: get().snapshots.filter((s) => s.id !== id) });
      void dbDeleteSnapshot(id).catch(() => {});
    },

    /** Rule-based proposal: cut silent ranges + ripple, presented for review. */
    proposeSilenceCuts: (clipId) => {
      const s = get();
      const loc = findClip(s.project, clipId);
      if (!loc) return;
      const clip = loc.clip;
      if (clip.kind !== "video" && clip.kind !== "audio") return;
      const asset = s.project.assets[clip.assetId];
      const silence = asset?.analysis?.find((a) => a.kind === "silence");
      if (!silence || clip.speed <= 0) return;

      const sp = clip.speed;
      // silence ranges overlapping [sourceIn, sourceOut] → timeline coords
      const segs = silence.segments
        .filter((g) => g.end > clip.sourceIn && g.start < clip.sourceOut)
        .map((g) => ({
          tl0: clip.start + Math.max(0, Math.round((g.start - clip.sourceIn) / sp)),
          tl1: clip.start + Math.max(0, Math.round((g.end - clip.sourceIn) / sp)),
        }))
        .filter((g) => g.tl1 > clip.start && g.tl0 < clip.start + clip.duration)
        .sort((a, b) => a.tl0 - b.tl0);
      if (!segs.length) return;

      // kept parts = complement of silence within the clip
      const kept: { start: TimeTicks; end: TimeTicks }[] = [];
      let cur = clip.start;
      const clipEndT = clip.start + clip.duration;
      for (const g of segs) {
        if (g.tl0 > cur) kept.push({ start: cur, end: Math.min(g.tl0, clipEndT) });
        cur = Math.max(cur, g.tl1);
      }
      if (cur < clipEndT) kept.push({ start: cur, end: clipEndT });
      if (!kept.length || kept.length === 1 && kept[0]!.start === clip.start && kept[0]!.end === clipEndT) return;

      const removed = clip.duration - kept.reduce((n, k) => n + (k.end - k.start), 0);
      const ops: Op[] = [{ type: "clip.remove", clipId }];
      let place = clip.start;
      for (const k of kept) {
        const nc = JSON.parse(JSON.stringify(clip)) as typeof clip;
        nc.id = newId("clip");
        nc.start = place;
        nc.duration = k.end - k.start;
        nc.sourceIn = clip.sourceIn + Math.round((k.start - clip.start) * sp);
        nc.sourceOut = clip.sourceIn + Math.round((k.end - clip.start) * sp);
        ops.push({ type: "clip.add", trackId: loc.track.id, clip: nc });
        place += nc.duration;
      }
      // ripple: shift subsequent clips on the same track
      for (const c of loc.track.clips) {
        if (c.id !== clipId && c.start >= clip.start + clip.duration) {
          ops.push({ type: "clip.move", clipId: c.id, start: c.start - removed });
        }
      }
      s.proposeOps(
        ops,
        `Remove ${segs.length} silent range(s), ripple ${(removed / 90_000).toFixed(1)}s closed`,
        "cut silences",
      );
    },

    deleteSelected: (ripple = false) => {
      const s = get();
      const ids = expandLinked(s.project, s.selection);
      const ops = ripple
        ? rippleDeleteOps(s.project.tracks, ids)
        : (ids.map((id) => ({ type: "clip.remove", clipId: id })) as Op[]);
      if (ops.length) {
        s.dispatch(ops, ripple ? "ripple delete" : "delete");
        set({ selection: [] });
      }
    },

    saveTemplate: (name) => {
      const s = get();
      if (!s.selection.length) return;
      const tpl = captureTemplate(s.project, s.selection, { name });
      const templates = [...s.templates, tpl];
      set({ templates });
      persistTemplates(templates);
    },

    applyTemplate: (id, values) => {
      const s = get();
      const tpl = s.templates.find((t) => t.id === id);
      if (!tpl) return;
      const { ops, warnings } = instantiateTemplate(tpl, values, s.project, s.playhead);
      for (const w of warnings) console.warn("template:", w);
      s.dispatch(ops, `apply template "${tpl.name}"`);
    },

    deleteTemplate: (id) => {
      const templates = get().templates.filter((t) => t.id !== id);
      set({ templates });
      persistTemplates(templates);
    },

    saveProject: () => {
      const blob = new Blob([serializeProject(get().project)], { type: "application/json" });
      downloadBlob(blob, "project.aiedit.json");
    },

    loadProject: async (file) => {
      try {
        const p = deserializeProject(await file.text());
        const missing = await hydrateMedia(p, set);
        swapProject(p, missing);
      } catch (e) {
        alert(`Could not open project: ${e instanceof Error ? e.message : String(e)}`);
      }
    },

    restoreSession: async () => {
      if (sessionRestored) return;
      sessionRestored = true;
      // restore persisted version snapshots alongside the project
      void listSnapshots().then((s) => { if (s.length) set({ snapshots: s as { id: string; label: string; at: number; project: Project }[] }); }).catch(() => {});
      try {
        const raw = localStorage.getItem(AUTOSAVE_KEY);
        if (!raw) return;
        const p = deserializeProject(raw);
        if (!Object.keys(p.assets).length && !p.tracks.some((t) => t.clips.length)) return;
        const missing = await hydrateMedia(p, set);
        swapProject(p, missing);
      } catch { /* corrupt autosave — start empty */ }
    },

    exportSession: () => {
      const s = get();
      // corpus format: first line = session.start (initial project snapshot),
      // then one OpBatch per line, then session events (proposal accept/reject)
      const head = JSON.stringify({
        type: "session.start",
        sessionId: s.dispatcher.sessionId,
        at: Date.now(),
        project: s.project,
      });
      const body = exportSessionLog(s.dispatcher.log);
      const events = s.sessionEvents.map((e) => JSON.stringify({ ...e, type: `session.${e.type}` })).join("\n");
      const blob = new Blob([[head, body, events].filter(Boolean).join("\n")], { type: "application/jsonl" });
      downloadBlob(blob, `session-${Date.now()}.jsonl`);
    },

    cancelExport: () => set({ exportCancel: true }),

    exportVideo: async () => {
      const s = get();
      if (s.exportProgress !== null) return;
      // frame-render path for anything the filter graph can't express exactly
      // (scenes, adjustment layers, animated transforms, transitions, remaps)
      if (needsFrameRender(s.project)) return exportFrameRender(get, set);
      set({ exportProgress: 0, exportCancel: false });
      const signal: ExportSignal = { get cancelled() { return get().exportCancel; } };
      try {
        const project = s.project;
        // 1. measure text clips (same rasterizer as preview text path)
        const textDims: Record<string, { w: number; h: number }> = {};
        const files: Record<string, Uint8Array> = {};
        for (const track of project.tracks) {
          for (const clip of track.clips) {
            if (clip.kind !== "text") continue;
            const { w, h } = renderTextPng(clip, project.settings.width);
            textDims[clip.id] = { w, h };
          }
        }
        // 2. plan (needs textDims for overlay placement)
        const plan = buildExportPlan(project, textDims);
        // 3. resolve input files
        for (const inp of plan.inputs) {
          if (signal.cancelled) throw new ExportCancelledError();
          if (inp.assetId) {
            const url = project.assets[inp.assetId]!.sourceUrl;
            const buf = await (await fetch(url)).arrayBuffer();
            files[inp.file] = new Uint8Array(buf);
          } else if (inp.textClipId) {
            const clip = project.tracks.flatMap((t) => t.clips).find((c) => c.id === inp.textClipId);
            if (clip?.kind === "text") {
              const { png } = renderTextPng(clip, project.settings.width);
              files[inp.file] = png;
            }
          }
        }
        // 4. run
        const runner = new WasmRunner();
        const out = await runner.run(plan, files, (f) => set({ exportProgress: f }), signal);
        downloadBlob(new Blob([out as never], { type: "video/mp4" }), `aiedit-${Date.now()}.mp4`);
      } catch (e) {
        if (!(e instanceof ExportCancelledError)) {
          console.error("export failed", e);
          alert(`Export failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      } finally {
        set({ exportProgress: null, exportCancel: false });
      }
    },

    newProject: () => {
      swapProject(createProject(), []);
    },
  };
});

// Debug/e2e handle — lets headless tests and devtools inspect state.
(globalThis as Record<string, unknown>).__editor = useEditor;

async function probeMedia(url: string, file: File): Promise<{
  kind: MediaAsset["kind"];
  durationTicks?: TimeTicks;
  width?: number;
  height?: number;
  hasAudio: boolean;
}> {
  if (file.type.startsWith("image/")) {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error("bad image"));
      img.src = url;
    });
    return { kind: "image", width: img.naturalWidth, height: img.naturalHeight, hasAudio: false };
  }
  const el = document.createElement("video");
  el.preload = "metadata";
  el.src = url;
  await new Promise<void>((res, rej) => {
    el.onloadedmetadata = () => res();
    el.onerror = () => rej(new Error(`cannot read ${file.name}`));
  });
  const isAudio = file.type.startsWith("audio/") || el.videoWidth === 0;
  return {
    kind: isAudio ? "audio" : "video",
    durationTicks: ticks.fromSeconds(el.duration || 0),
    ...(el.videoWidth ? { width: el.videoWidth, height: el.videoHeight } : {}),
    hasAudio: true,
  };
}

/** Poster frame ~160px wide: image → downscale, video → frame at ~10%/1s. */
async function makeThumb(url: string, meta: { kind: MediaAsset["kind"]; durationTicks?: TimeTicks }): Promise<string | null> {
  const W = 160;
  const cnv = document.createElement("canvas");
  try {
    if (meta.kind === "image") {
      const img = new Image();
      await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error("img")); img.src = url; });
      const scale = W / img.naturalWidth;
      cnv.width = W;
      cnv.height = Math.max(1, Math.round(img.naturalHeight * scale));
      cnv.getContext("2d")!.drawImage(img, 0, 0, cnv.width, cnv.height);
      return cnv.toDataURL("image/jpeg", 0.7);
    }
    if (meta.kind !== "video") return null;
    const el = document.createElement("video");
    el.muted = true;
    el.preload = "auto";
    el.src = url;
    await new Promise<void>((res, rej) => {
      el.onloadedmetadata = () => {
        el.currentTime = Math.min(1, (el.duration || 2) * 0.1);
      };
      el.onseeked = () => res();
      el.onerror = () => rej(new Error("vid"));
      setTimeout(() => res(), 3000);
    });
    if (!el.videoWidth) return null;
    const scale = W / el.videoWidth;
    cnv.width = W;
    cnv.height = Math.max(1, Math.round(el.videoHeight * scale));
    cnv.getContext("2d")!.drawImage(el, 0, 0, cnv.width, cnv.height);
    el.removeAttribute("src");
    el.load();
    return cnv.toDataURL("image/jpeg", 0.7);
  } catch {
    return null;
  }
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function computePeaks(url: string): Promise<number[] | null> {
  const res = await fetch(url);
  const buf = await res.arrayBuffer();
  const ctx = new AudioContext();
  try {
    const audio = await ctx.decodeAudioData(buf);
    const n = audio.length;
    const buckets = 2048;
    const peaks = new Array<number>(buckets).fill(0);
    for (let ch = 0; ch < audio.numberOfChannels; ch++) {
      const data = audio.getChannelData(ch);
      const step = Math.max(1, Math.floor(n / buckets));
      for (let b = 0; b < buckets; b++) {
        let m = 0;
        const start = b * step;
        for (let i = start; i < Math.min(start + step, n); i += Math.max(1, Math.floor(step / 64))) {
          const v = Math.abs(data[i]!);
          if (v > m) m = v;
        }
        peaks[b] = Math.max(peaks[b]!, m);
      }
    }
    const max = Math.max(...peaks, 1e-6);
    return peaks.map((p) => p / max);
  } finally {
    void ctx.close();
  }
}

function renderTextPng(
  clip: { content: string; style: { fontFamily: string; fontSize: number; color: string; align: string } },
  projectWidth: number,
): { png: Uint8Array; w: number; h: number } {
  const cnv = document.createElement("canvas");
  const ctx = cnv.getContext("2d")!;
  ctx.font = `${clip.style.fontSize}px ${clip.style.fontFamily}`;
  const w = Math.min(projectWidth, Math.ceil(ctx.measureText(clip.content).width) + 40);
  const h = Math.ceil(clip.style.fontSize * 1.5) + 20;
  cnv.width = Math.max(2, w);
  cnv.height = Math.max(2, h);
  ctx.font = `${clip.style.fontSize}px ${clip.style.fontFamily}`;
  ctx.fillStyle = clip.style.color;
  ctx.textAlign = clip.style.align as CanvasTextAlign;
  ctx.textBaseline = "middle";
  const x = clip.style.align === "left" ? 20 : clip.style.align === "right" ? w - 20 : w / 2;
  ctx.fillText(clip.content, x, h / 2);
  const dataUrl = cnv.toDataURL("image/png");
  const b64 = dataUrl.split(",")[1]!;
  const bin = atob(b64);
  const png = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) png[i] = bin.charCodeAt(i);
  return { png, w, h };
}


/**
 * Frame-render export (P8): compositor renders frames in ~3s chunks → each
 * chunk streams straight into the ffmpeg FS (concat: protocol in the plan) →
 * encode/mux phases. Peak JS memory = one chunk, not the whole film.
 * Cooperative cancellation via state.exportCancel; instrumentation lands in
 * state.exportStats (measured, not guessed).
 */
async function exportFrameRender(
  get: () => EditorState,
  set: (partial: Partial<EditorState>) => void,
): Promise<void> {
  const project = get().project;
  set({ exportProgress: 0, exportCancel: false });
  const plan = buildFramePlan(project, { chunkFrames: 90 });
  const frameTicks = Math.round(90_000 / plan.fps);
  const signal: ExportSignal = { get cancelled() { return get().exportCancel; } };

  // offscreen player — DOM elements still work (media pool needs DOM)
  const cnv = document.createElement("canvas");
  const dpr = window.devicePixelRatio || 1;
  cnv.width = plan.width;
  cnv.height = plan.height;
  cnv.style.cssText = `position:fixed;left:-9999px;top:0;width:${plan.width / dpr}px;height:${plan.height / dpr}px`;
  document.body.appendChild(cnv);
  const player = new PreviewPlayer(cnv, project);
  const t0 = performance.now();
  let renderMs = 0;
  let framesRendered = 0;

  const stream = (async function* (): AsyncGenerator<readonly [string, Uint8Array]> {
    for (let ci = 0; ci < plan.chunkFiles.length; ci++) {
      const parts: Uint8Array[] = [];
      const from = ci * plan.chunkFrames;
      const to = Math.min(plan.frameCount, from + plan.chunkFrames);
      for (let f = from; f < to; f++) {
        if (get().exportCancel) throw new ExportCancelledError();
        const r0 = performance.now();
        player.renderAt(f * frameTicks);
        await player.waitForMediaReady(2500);
        const b64 = cnv.toDataURL("image/jpeg", 0.9).split(",")[1]!;
        renderMs += performance.now() - r0;
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        parts.push(bytes);
        framesRendered++;
        set({ exportProgress: (f / plan.frameCount) * 0.6 });
        if (f % 10 === 0) await new Promise((r) => setTimeout(r, 0)); // yield to UI
      }
      const total = parts.reduce((n, c) => n + c.length, 0);
      const bytes = new Uint8Array(total);
      let off = 0;
      for (const p of parts) { bytes.set(p, off); off += p.length; }
      yield [plan.chunkFiles[ci]!, bytes] as const;
    }
  })();

  try {
    const files: Record<string, Uint8Array> = {};
    for (const inp of plan.inputs) {
      if (inp.assetId) {
        const url = project.assets[inp.assetId]!.sourceUrl;
        files[inp.file] = new Uint8Array(await (await fetch(url)).arrayBuffer());
      }
    }
    const argvs = [plan.videoArgv, ...(plan.audioArgv ? [plan.audioArgv] : []), plan.muxArgv];
    const phases = argvs.map((_, i) => (f: number) =>
      set({ exportProgress: 0.6 + ((i + f) / argvs.length) * 0.4 }));
    const runner = new WasmRunner();
    const ffmpegStart = performance.now();
    const out = await runner.runStreamingPhases(argvs, files, stream, plan.outFile, phases, signal);
    const ffmpegMs = performance.now() - ffmpegStart;
    const stats: ExportStats = {
      framesRendered, avgRenderMs: framesRendered ? +(renderMs / framesRendered).toFixed(1) : 0,
      chunkCount: plan.chunkFiles.length, ffmpegMs: Math.round(ffmpegMs),
      totalMs: Math.round(performance.now() - t0), cancelled: false,
    };
    set({ exportStats: stats });
    console.info("[export]", stats);
    downloadBlob(new Blob([out as never], { type: "video/mp4" }), `aiedit-${Date.now()}.mp4`);
  } catch (e) {
    if (e instanceof ExportCancelledError) {
      set({ exportStats: { framesRendered, avgRenderMs: 0, chunkCount: plan.chunkFiles.length, ffmpegMs: 0, totalMs: Math.round(performance.now() - t0), cancelled: true } });
    } else {
      console.error("frame export failed", e);
      alert(`Export failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  } finally {
    player.dispose();
    cnv.remove();
    set({ exportProgress: null, exportCancel: false });
  }
}


const TPL_KEY = "aiedit.templates.v1";

function loadTemplates(): Template[] {
  try {
    const raw = localStorage.getItem(TPL_KEY);
    if (!raw) return [];
    return (JSON.parse(raw) as string[]).map((j) => deserializeTemplate(j));
  } catch {
    return [];
  }
}

function persistTemplates(templates: Template[]): void {
  try {
    localStorage.setItem(TPL_KEY, JSON.stringify(templates.map((t) => serializeTemplate(t))));
  } catch { /* quota */ }
}


/** peaks (0..1) → silence segments in source ticks. Threshold ~ -28dBFS. */
function detectSilence(peaks: number[], durationTicks: TimeTicks | undefined): AnalysisTrack["segments"] {
  if (!durationTicks) return [];
  const dur: TimeTicks = durationTicks;
  const THRESH = 0.035;
  const MIN_SEC = 0.4;
  const n = peaks.length;
  const out: AnalysisTrack["segments"] = [];
  let runStart = -1;
  for (let i = 0; i < n; i++) {
    if (peaks[i]! < THRESH) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      push(i);
      runStart = -1;
    }
  }
  if (runStart >= 0) push(n);
  function push(endIdx: number): void {
    const s = Math.round((runStart / n) * dur);
    const e = Math.round((endIdx / n) * dur);
    if ((e - s) / 90_000 >= MIN_SEC) out.push({ start: s, end: e, score: 1 });
  }
  return out;
}

function loadLLM(): { baseURL: string; model: string; apiKey: string } {
  try {
    return JSON.parse(localStorage.getItem("aiedit.llm.v1") ?? "") as never;
  } catch {
    return { baseURL: "https://api.openai.com", model: "gpt-4o-mini", apiKey: "" };
  }
}

export interface Proposal {
  id: string;
  label: string;
  ops: Op[];
  rationale: string;
}

export interface SessionEvent {
  type: "proposal.shown" | "proposal.accepted" | "proposal.rejected";
  id: string;
  label: string;
  opCount?: number;
  reason?: string;
  at: number;
}
