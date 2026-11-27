import type { AssetId, TimeTicks } from "@aiedit/core";

/** Versioned analysis document — bump schemaVersion on shape changes. */
export const ANALYSIS_SCHEMA_VERSION = 1;

export type AnalysisStatus =
  | "pending"
  | "analyzing"
  | "completed"
  | "partially_completed" // some stages failed (e.g. no transcription provider)
  | "failed";

export interface SceneBoundary {
  /** Timeline position in SOURCE ticks where a cut was detected. */
  at: TimeTicks;
  /** 0..1 confidence — histogram distance above detection threshold. */
  score: number;
  kind: "cut";
}

export interface SceneSegment {
  start: TimeTicks;
  end: TimeTicks;
  /** Representative frame index into keyframes[]. */
  keyframeIndex?: number;
  /** AI-generated description (only when a vision provider produced it). */
  description?: string;
  /** How this segment was derived — honest provenance. */
  source: "histogram" | "vision";
}

export interface SampledFrame {
  /** Source-time of the frame in ticks. */
  at: TimeTicks;
  /** Small JPEG dataURL (~320px) for vision providers and UI. */
  dataUrl: string;
  /** Mean luminance 0..1. */
  luma: number;
}

export interface WordTimestamp {
  word: string;
  start: number; // seconds
  end: number;
}

export interface TranscriptSegment {
  start: TimeTicks;
  end: TimeTicks;
  text: string;
  speaker?: string;
  words?: WordTimestamp[];
}

export interface AudioEvent {
  kind: "silence" | "onset" | "loud";
  start: TimeTicks;
  end: TimeTicks;
  /** normalized level 0..1 (peak amplitude in window). */
  level: number;
}

export interface StageError {
  stage: "frames" | "scenes" | "audio" | "transcription" | "vision";
  message: string;
}

export interface AssetAnalysis {
  schemaVersion: number;
  assetId: AssetId;
  status: AnalysisStatus;
  /** stage completion flags for partial results. */
  stages: Partial<Record<"frames" | "scenes" | "audio" | "transcription" | "vision", "ok" | "failed">>;
  scenes: SceneSegment[];
  keyframes: SampledFrame[];
  transcript: TranscriptSegment[];
  audioEvents: AudioEvent[];
  /** Short factual description — ONLY from a vision provider; null otherwise. */
  visualSummary: string | null;
  errors: StageError[];
  /** ms epoch when analysis last ran. */
  analyzedAt: number;
}

export function emptyAnalysis(assetId: AssetId): AssetAnalysis {
  return {
    schemaVersion: ANALYSIS_SCHEMA_VERSION,
    assetId,
    status: "pending",
    stages: {},
    scenes: [],
    keyframes: [],
    transcript: [],
    audioEvents: [],
    visualSummary: null,
    errors: [],
    analyzedAt: 0,
  };
}
