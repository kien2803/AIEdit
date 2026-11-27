import { ticks, type MediaAsset, type TimeTicks } from "@aiedit/core";
import { analyzeAudio } from "./audio.js";
import { sampleVideoFrames } from "./frames.js";
import type { AnalysisCache } from "./cache.js";
import type { TranscriptionProvider, VisionProvider } from "./providers.js";
import { boundariesToSegments, detectSceneBoundaries } from "./scenes.js";
import { emptyAnalysis, type AssetAnalysis, type AnalysisStatus, type StageError } from "./types.js";

/**
 * analyzeAsset — the media-intelligence pipeline. Each stage is independent:
 * a stage failure degrades status to partially_completed, never fabricates.
 *
 * Input media is supplied by the caller (blob → object URL) because this
 * package stays storage-agnostic.
 */

export interface AnalyzeDeps {
  cache: AnalysisCache;
  transcription?: TranscriptionProvider | null;
  vision?: VisionProvider | null;
  /** normalized peaks if the caller already computed them; else decode here. */
  peaks?: number[] | null;
  /** decode peaks via AudioContext when not provided (browser only). */
  decodePeaks?: (url: string) => Promise<number[] | null>;
  maxFrames?: number;
  /** vision is opt-in and batched — never send every frame. */
  visionMaxFrames?: number;
  signal?: AbortSignal;
}

export async function analyzeAsset(
  asset: MediaAsset,
  blob: Blob,
  deps: AnalyzeDeps,
): Promise<AssetAnalysis> {
  const a = emptyAnalysis(asset.id);
  a.status = "analyzing";
  a.analyzedAt = Date.now();
  const errors: StageError[] = [];
  const url = URL.createObjectURL(blob);
  const signal = deps.signal;
  const abort = () => { if (signal?.aborted) throw new DOMException("aborted", "AbortError"); };

  try {
    abort();

    // --- audio events (needs peaks) ---
    let peaks = deps.peaks ?? null;
    if (!peaks && deps.decodePeaks) {
      try { peaks = await deps.decodePeaks(url); } catch { /* keep null */ }
    }
    if (peaks && asset.durationTicks) {
      const { events } = analyzeAudio(peaks, asset.durationTicks);
      a.audioEvents = events;
      a.stages["audio"] = "ok";
    } else {
      a.stages["audio"] = asset.durationTicks ? "failed" : "ok";
    }
    abort();

    // --- frames + scenes (video/image only) ---
    if (asset.kind === "video" && asset.durationTicks) {
      try {
        const frames = await sampleVideoFrames(url, asset.durationTicks, { maxFrames: deps.maxFrames ?? 20 });
        a.keyframes = frames.map(({ at, dataUrl, luma }) => ({ at, dataUrl, luma }));
        a.stages["frames"] = frames.length ? "ok" : "failed";
        if (!frames.length) errors.push({ stage: "frames", message: "no frames decoded" });

        abort();
        const boundaries = detectSceneBoundaries(frames);
        a.scenes = boundariesToSegments(boundaries, frames, asset.durationTicks);
        a.stages["scenes"] = "ok";
      } catch (e) {
        a.stages["frames"] = "failed";
        a.stages["scenes"] = "failed";
        errors.push({ stage: "frames", message: errMsg(e) });
      }
      abort();

      // --- vision (optional, batched) ---
      if (deps.vision && a.keyframes.length) {
        try {
          const v = await deps.vision.describe(a.keyframes, { maxFrames: deps.visionMaxFrames ?? 8 });
          a.visualSummary = v.summary || null;
          // attach per-frame descriptions to the containing scene segment
          v.frameDescriptions.forEach((desc, i) => {
            const f = a.keyframes[i];
            if (!f || !desc) return;
            const seg = a.scenes.find((s) => f.at >= s.start && f.at < s.end);
            if (seg && !seg.description) { seg.description = desc; seg.source = "vision"; }
          });
          a.stages["vision"] = "ok";
        } catch (e) {
          a.stages["vision"] = "failed";
          errors.push({ stage: "vision", message: errMsg(e) });
        }
      }
    } else {
      a.stages["frames"] = "ok"; // nothing to do for audio assets
      a.stages["scenes"] = "ok";
    }
    abort();

    // --- transcription (optional provider; never fabricated) ---
    if (asset.hasAudio && deps.transcription) {
      try {
        a.transcript = await deps.transcription.transcribe(blob, blob.type || "video/mp4");
        // provider without segment bounds → clamp to asset duration
        const dur = asset.durationTicks ?? 0;
        a.transcript = a.transcript.map((s) => ({
          ...s,
          end: s.end > 0 ? s.end : dur,
        })).filter((s) => s.end > s.start || s.text);
        a.stages["transcription"] = "ok";
      } catch (e) {
        a.stages["transcription"] = "failed";
        errors.push({ stage: "transcription", message: errMsg(e) });
      }
    } else if (asset.hasAudio && !deps.transcription) {
      a.stages["transcription"] = "failed";
      errors.push({ stage: "transcription", message: "no transcription provider configured" });
    } else {
      a.stages["transcription"] = "ok"; // no audio → nothing to transcribe
    }

    a.errors = errors;
    a.status = statusOf(a.stages, errors);
  } catch (e) {
    if ((e as DOMException).name === "AbortError") {
      a.status = "pending"; // cancelled — caller may retry
      a.errors = [...errors, { stage: "frames", message: "cancelled" }];
    } else {
      a.status = "failed";
      a.errors = [...errors, { stage: "frames", message: errMsg(e) }];
    }
  } finally {
    URL.revokeObjectURL(url);
  }

  await deps.cache.put(a).catch(() => {});
  return a;
}

function statusOf(stages: AssetAnalysis["stages"], errors: StageError[]): AnalysisStatus {
  const vals = Object.values(stages);
  if (!vals.length) return "failed";
  if (vals.some((v) => v === "failed")) return errors.some((e) => e.stage === "frames" || e.stage === "scenes") ? "failed" : "partially_completed";
  return "completed";
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200);
}
