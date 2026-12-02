import React, { useMemo, useRef, useState } from "react";
import { applyOps, ticks, type TimeTicks } from "@aiedit/core";
import { CanvasSceneRenderer } from "@aiedit/engine";
import {
  findPreset, paramValues, type AssetCategory, type CreativeAsset,
  type MotionPreset,
} from "@aiedit/assets";
import { useEditor } from "./store.js";
import { Icon } from "./icons.jsx";

type Nav = "all" | "voice" | "music" | "sfx" | "motion" | "mine" | "favorites" | "recent";

const NAV: { id: Nav; label: string; categories?: AssetCategory[] }[] = [
  { id: "all", label: "All" },
  { id: "music", label: "Music", categories: ["music"] },
  { id: "sfx", label: "SFX", categories: ["sfx"] },
  { id: "motion", label: "Animations", categories: ["motion", "transition"] },
  { id: "voice", label: "Voice", categories: ["voice"] },
  { id: "favorites", label: "Favorites" },
  { id: "recent", label: "Recent" },
  { id: "mine", label: "My Assets" },
];

/** Mini waveform strip from stored peaks (or a flat placeholder). */
function Waveform({ peaks, active }: { peaks: number[] | null; active: boolean }): React.ReactElement {
  const bars = peaks ?? Array.from({ length: 24 }, () => 0.15);
  return (
    <span className={`ap-wave${active ? " playing" : ""}`} aria-hidden="true">
      {bars.slice(0, 48).map((p, i) => (
        <i key={i} style={{ height: `${Math.max(12, Math.min(100, p * 100))}%` }} />
      ))}
    </span>
  );
}

const posterCache = new Map<string, string>();

/**
 * Poster for a scene-targeted preset — rendered by the REAL engine path
 * (preset.build → ops → applied to a scratch project → CanvasSceneRenderer),
 * sampled at 60% of the scene duration so animation mid-state is visible.
 */
function presetPoster(preset: MotionPreset, params: Record<string, number | string>): string | null {
  const key = `${preset.id}:${JSON.stringify(params)}`;
  const cached = posterCache.get(key);
  if (cached) return cached;
  const project = useEditor.getState().project;
  const r = preset.build({ project, at: 0 as TimeTicks, params, newId: (p) => `pp_${p}` });
  if ("error" in r) return null;
  const next = applyOps(project, r.ops).next;
  const scene = Object.values(next.scenes)[0];
  if (!scene || !next.scenes[scene.id]) return null;
  const W = 180, H = Math.round(W * project.settings.height / project.settings.width);
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const c2d = canvas.getContext("2d");
  if (!c2d) return null;
  c2d.fillStyle = "#10141c";
  c2d.fillRect(0, 0, W, H);
  c2d.scale(W / project.settings.width, W / project.settings.width);
  new CanvasSceneRenderer().render(scene, Math.round(scene.duration * 0.6) as TimeTicks, c2d, {
    project: next, params: {},
    mediaFor: () => undefined, syncMedia: () => {},
  });
  const url = canvas.toDataURL("image/png");
  posterCache.set(key, url);
  return url;
}

/** Expandable param editor for a motion preset + live poster preview. */
function PresetDetail({ asset }: { asset: CreativeAsset }): React.ReactElement | null {
  const preset = asset.payload.kind === "procedure" ? findPreset(asset.payload.procedureId) : undefined;
  const [params, setParams] = useState<Record<string, number | string>>(() => preset ? paramValues(preset) : {});
  const runPreset = useEditor((s) => s.runPreset);
  const playhead = useEditor((s) => s.playhead);
  const selection = useEditor((s) => s.selection);
  if (!preset) return null;
  const poster = preset.target === "scene" ? presetPoster(preset, params) : null;
  const needsClip = preset.target !== "scene";
  const targetClip = selection[0];
  return (
    <div className="ap-detail">
      {poster && <img className="ap-poster" src={poster} alt={`${preset.name} preview`} />}
      {needsClip && (
        <div className="ap-note">
          {targetClip ? `target: clip ${targetClip}` : "select a clip on the timeline first"}
        </div>
      )}
      {preset.params.map((sp) => (
        <label key={sp.id} className="ap-param">
          <span>{sp.label}</span>
          {sp.type === "enum" ? (
            <select
              value={String(params[sp.id] ?? sp.default)}
              onChange={(e) => setParams({ ...params, [sp.id]: e.target.value })}
            >
              {sp.options?.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          ) : (
            <input
              type={sp.type === "color" ? "color" : sp.type === "number" ? "number" : "text"}
              value={params[sp.id] ?? sp.default}
              {...(sp.min !== undefined ? { min: sp.min } : {})}
              {...(sp.max !== undefined ? { max: sp.max } : {})}
              {...(sp.step !== undefined ? { step: sp.step } : {})}
              onChange={(e) => setParams({
                ...params,
                [sp.id]: sp.type === "number" ? parseFloat(e.target.value) || 0 : e.target.value,
              })}
            />
          )}
        </label>
      ))}
      <div className="ap-actions">
        <button
          className="ap-primary"
          disabled={needsClip && !targetClip}
          onClick={() => runPreset(preset.id, params, {
            at: playhead, ...(targetClip ? { targetClipId: targetClip } : {}),
          })}
        >{needsClip ? "Apply to clip" : "Insert at playhead"}</button>
      </div>
    </div>
  );
}

/** Voice tab — TTS provider adapter UI (BYOK), generation → voice asset. */
function VoiceStudio(): React.ReactElement {
  const voice = useEditor((s) => s.voice);
  const setVoice = useEditor((s) => s.setVoice);
  const voiceBusy = useEditor((s) => s.voiceBusy);
  const providers = useEditor((s) => s.voiceProviders)();
  const listProviderVoices = useEditor((s) => s.listProviderVoices);
  const testVoiceProvider = useEditor((s) => s.testVoiceProvider);
  const generateVoiceover = useEditor((s) => s.generateVoiceover);
  const playhead = useEditor((s) => s.playhead);
  const [text, setText] = useState("");
  const [voices, setVoices] = useState<{ id: string; name: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const provider = providers.find((p) => p.id === voice.provider);

  const run = (fn: () => Promise<string | null>) => {
    setBusy(true); setStatus(null);
    void fn().then((s) => setStatus(s)).finally(() => setBusy(false));
  };

  return (
    <div className="ap-voice">
      <label className="ap-param">
        <span>Provider</span>
        <select
          value={voice.provider}
          onChange={(e) => setVoice({ ...voice, provider: e.target.value, voiceId: "" })}
        >{providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </label>
      {provider && <div className="ap-note">{provider.disclosure}</div>}
      <label className="ap-param">
        <span>API key</span>
        <input
          type="password" value={voice.apiKey} autoComplete="off"
          placeholder={provider?.requiresKey ? "required" : "optional"}
          onChange={(e) => setVoice({ ...voice, apiKey: e.target.value })}
        />
      </label>
      <label className="ap-param">
        <span>Base URL</span>
        <input
          type="text" value={voice.baseURL} placeholder="default endpoint"
          onChange={(e) => setVoice({ ...voice, baseURL: e.target.value })}
        />
      </label>
      <label className="ap-param">
        <span>Voice</span>
        <span className="ap-row">
          <input
            type="text" value={voice.voiceId} placeholder="voice id"
            onChange={(e) => setVoice({ ...voice, voiceId: e.target.value })}
          />
          <button
            disabled={busy || !voice.apiKey.trim()}
            title="Fetch voice list from provider"
            onClick={() => run(async () => {
              const list = await listProviderVoices();
              setVoices(list.map((v) => ({ id: v.id, name: v.name })));
              return list.length ? `${list.length} voices` : "no voices (check key)";
            })}
          >Load</button>
        </span>
      </label>
      {voices && voices.length > 0 && (
        <label className="ap-param">
          <span>Pick</span>
          <select value={voice.voiceId} onChange={(e) => setVoice({ ...voice, voiceId: e.target.value })}>
            <option value="">—</option>
            {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </label>
      )}
      <label className="ap-param ap-param-area">
        <span>Script</span>
        <textarea
          rows={3} value={text} placeholder="Narration text…"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="ap-actions">
        <button
          disabled={busy || !text.trim()}
          title="Rough local preview only — actual voice uses the provider"
          onClick={() => {
            try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(text)); }
            catch { setStatus("browser speech preview unavailable"); }
          }}
        >Preview (browser)</button>
        <button
          disabled={busy || voiceBusy || !voice.apiKey.trim()}
          onClick={() => run(async () => {
            const t = await testVoiceProvider();
            return `${t.ok ? "OK" : "FAIL"}: ${t.detail}`;
          })}
        >Test</button>
        <button
          className="ap-primary"
          disabled={busy || voiceBusy || !text.trim() || !voice.voiceId.trim()}
          onClick={() => run(async () => {
            const r = await generateVoiceover(text, playhead);
            return r.ok ? `generated + inserted${r.clipId ? ` (${r.clipId})` : ""}` : (r.error ?? "failed");
          })}
        >{voiceBusy ? "Generating…" : "Generate + insert"}</button>
      </div>
      {status && <div className="ap-status">{status}</div>}
      <div className="ap-note">Keys stay in your browser (localStorage) — sent only to the provider endpoint.</div>
    </div>
  );
}

export function AssetsPanel(): React.ReactElement {
  const [nav, setNav] = useState<Nav>("all");
  const [text, setText] = useState("");
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const queryAssets = useEditor((s) => s.queryAssets);
  const creativeAssets = useEditor((s) => s.creativeAssets);
  const assetFavorites = useEditor((s) => s.assetFavorites);
  const assetRecents = useEditor((s) => s.assetRecents);
  const missingCreative = useEditor((s) => s.missingCreative);
  const addCreativeAsset = useEditor((s) => s.addCreativeAsset);
  const toggleAssetFavorite = useEditor((s) => s.toggleAssetFavorite);
  const importCreativeFiles = useEditor((s) => s.importCreativeFiles);
  const assetUrlFor = useEditor((s) => s.assetUrlFor);
  const playhead = useEditor((s) => s.playhead);
  const inputRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const items = useMemo(() => {
    const t = text.trim();
    if (nav === "recent") {
      const all = queryAssets(t ? { text: t } : {});
      const byId = new Map(all.map((a) => [a.id, a]));
      return assetRecents.map((id) => byId.get(id)).filter((a): a is CreativeAsset => !!a);
    }
    const entry = NAV.find((n) => n.id === nav)!;
    return queryAssets({
      ...(t ? { text: t } : {}),
      ...(entry.categories ? { category: entry.categories } : {}),
      ...(nav === "favorites" ? { favoritesOnly: true } : {}),
      ...(nav === "mine" ? { sourceType: "user" as const } : {}),
    });
    // creativeAssets/assetFavorites mirrors change on every library mutation → re-query
  }, [nav, text, creativeAssets, assetFavorites, assetRecents, queryAssets]);

  const preview = async (a: CreativeAsset): Promise<void> => {
    if (playingId === a.id) { audioRef.current?.pause(); setPlayingId(null); return; }
    if (a.payload.kind !== "file" || a.payload.mediaKind !== "audio") return;
    const url = await assetUrlFor(a);
    if (!url) return;
    const el = audioRef.current ?? new Audio();
    audioRef.current = el;
    el.src = url;
    el.onended = () => setPlayingId(null);
    setPlayingId(a.id);
    void el.play().catch(() => setPlayingId(null));
  };

  const missing = new Set(missingCreative);
  const isPreset = (a: CreativeAsset) =>
    a.payload.kind === "procedure" && !!findPreset(a.payload.procedureId);

  return (
    <div className="ap-root">
      <div className="mb-head">
        <span>Assets</span>
        <button onClick={() => inputRef.current?.click()} title="Import your own audio/video/images into the library">
          <Icon name="import" />Import
        </button>
        <input
          ref={inputRef} type="file" multiple hidden
          accept="audio/*,video/*,image/*"
          onChange={(e) => { if (e.target.files) void importCreativeFiles(e.target.files); e.target.value = ""; }}
        />
      </div>
      <div className="ap-nav" role="tablist">
        {NAV.map((n) => (
          <button
            key={n.id} role="tab" aria-selected={nav === n.id}
            className={`ap-chip${nav === n.id ? " active" : ""}`}
            onClick={() => setNav(n.id)}
          >{n.label}</button>
        ))}
      </div>
      <div className="ap-search">
        <input
          type="search" value={text} placeholder="Search mood, genre, type…"
          onChange={(e) => setText(e.target.value)} aria-label="Search assets"
        />
      </div>
      {nav === "voice" && <VoiceStudio />}
      <div className="mb-list ap-list">
        {items.length === 0 && nav !== "voice" && (
          <div className="mb-empty">
            {nav === "mine" ? "Import audio, video or images to build your library."
              : nav === "favorites" ? "Star assets to pin them here."
              : nav === "recent" ? "Assets you preview or insert land here."
              : "No assets match."}
          </div>
        )}
        {items.map((a) => {
          const isAudio = a.payload.kind === "file" && a.payload.mediaKind === "audio";
          const isMissing = missing.has(a.id);
          const peaks = (a.metadata["peaks"] as number[] | undefined) ?? null;
          const license = a.license;
          const presetRow = isPreset(a);
          return (
            <div key={a.id} className="ap-row-wrap">
              <div
                className={`mb-item ap-item${isMissing ? " missing" : ""}`}
                draggable={!isMissing && !presetRow}
                onDragStart={(e) => {
                  e.dataTransfer.setData("aiedit/creative-asset", a.id);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                onClick={() => presetRow && setExpandedId(expandedId === a.id ? null : a.id)}
                onDoubleClick={() => !presetRow && void addCreativeAsset(a.id, playhead)}
                title={license ? `License: ${license.name}${license.attributionRequired ? " (attribution required)" : ""}` : undefined}
              >
                <button
                  className={`ap-fav${assetFavorites.includes(a.id) ? " on" : ""}`}
                  onClick={(e) => { e.stopPropagation(); toggleAssetFavorite(a.id); }}
                  title={assetFavorites.includes(a.id) ? "Unfavorite" : "Favorite"}
                  aria-label="Favorite"
                >★</button>
                <span className="ap-body">
                  <span className="mb-name" title={a.description ?? a.name}>
                    {a.name}
                    {isMissing && <span className="mb-missing"><Icon name="warn" size={10} /> missing</span>}
                  </span>
                  <Waveform peaks={peaks} active={playingId === a.id} />
                </span>
                <span className="ap-type">{a.type}</span>
                <span className="mb-dur">
                  {a.durationTicks !== undefined ? `${ticks.toSeconds(a.durationTicks).toFixed(1)}s` : ""}
                </span>
                {isAudio && (
                  <button
                    onClick={(e) => { e.stopPropagation(); void preview(a); }}
                    title={playingId === a.id ? "Stop" : "Preview"}
                    aria-label="Preview"
                  >{playingId === a.id ? <Icon name="pause" /> : <Icon name="play" />}</button>
                )}
                {a.category === "music" && (
                  <button
                    onClick={(e) => { e.stopPropagation(); void addCreativeAsset(a.id, playhead, { loopToEnd: true }); }}
                    title="Insert + loop to timeline end"
                    disabled={isMissing}
                  >↻</button>
                )}
                {!presetRow && (
                  <button
                    onClick={() => void addCreativeAsset(a.id, playhead)}
                    title={a.payload.kind === "procedure" ? "Run on timeline" : "Add at playhead"}
                    disabled={isMissing}
                  >+</button>
                )}
                {presetRow && <span className="ap-caret">{expandedId === a.id ? "▾" : "▸"}</span>}
              </div>
              {presetRow && expandedId === a.id && <PresetDetail asset={a} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
