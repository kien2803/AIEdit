import { ticks, type TimeTicks } from "@aiedit/core";
import { fetchWithTimeout } from "./http.js";
import type { SampledFrame, TranscriptSegment } from "./types.js";

/**
 * Provider abstractions — speech-to-text and vision. Implementations talk to
 * OpenAI-compatible HTTP endpoints; nothing is fabricated when unconfigured.
 */

export interface TranscriptionProvider {
  id: string;
  transcribe(blob: Blob, mimeType: string, opts?: { language?: string }): Promise<TranscriptSegment[]>;
}

export interface VisionProvider {
  id: string;
  /** Describe sampled frames; return per-frame descriptions + overall summary. */
  describe(frames: SampledFrame[], opts?: { prompt?: string; maxFrames?: number }): Promise<{ summary: string; frameDescriptions: string[] }>;
}

// ---------------------------------------------------------------------------
// OpenAI-compatible Whisper transcription (POST /v1/audio/transcriptions)
// ---------------------------------------------------------------------------

export interface ProviderConfig {
  baseURL: string;
  apiKey: string;
  model: string;
  /** Hard request cap (ms). Defaults: transcription 120s, vision 60s. */
  timeoutMs?: number;
  /** Optional caller abort (e.g. agent cancel). */
  signal?: AbortSignal;
}

export class OpenAITranscription implements TranscriptionProvider {
  id = "openai-whisper";
  constructor(private cfg: ProviderConfig) {}

  async transcribe(blob: Blob, mimeType: string): Promise<TranscriptSegment[]> {
    const fd = new FormData();
    fd.append("file", new File([blob], `audio.${extFor(mimeType)}`, { type: mimeType }));
    fd.append("model", this.cfg.model || "whisper-1");
    fd.append("response_format", "verbose_json");
    fd.append("timestamp_granularities[]", "segment");

    const res = await fetchWithTimeout(`${this.cfg.baseURL.replace(/\/$/, "")}/v1/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.cfg.apiKey}` },
      body: fd,
    }, this.cfg.timeoutMs ?? 120_000, this.cfg.signal);
    if (!res.ok) throw new Error(`transcription ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json() as {
      segments?: { start: number; end: number; text: string }[];
      text?: string;
    };
    if (Array.isArray(data.segments) && data.segments.length) {
      return data.segments.map((s) => ({
        start: ticks.fromSeconds(s.start),
        end: ticks.fromSeconds(s.end),
        text: (s.text ?? "").trim(),
      }));
    }
    // no segments → single block, duration unknown to provider → caller bounds it
    if (typeof data.text === "string" && data.text.trim()) {
      return [{ start: 0 as TimeTicks, end: 0 as TimeTicks, text: data.text.trim() }];
    }
    return [];
  }
}

// ---------------------------------------------------------------------------
// whisper.cpp server (POST /inference, JSON {response_format:"json"})
// ---------------------------------------------------------------------------

export class WhisperCppProvider implements TranscriptionProvider {
  id = "whisper.cpp";
  constructor(private baseURL = "http://localhost:8080") {}

  async transcribe(blob: Blob, mimeType: string): Promise<TranscriptSegment[]> {
    const fd = new FormData();
    fd.append("file", new File([blob], `audio.${extFor(mimeType)}`, { type: mimeType }));
    fd.append("response_format", "json");
    const res = await fetchWithTimeout(`${this.baseURL.replace(/\/$/, "")}/inference`, { method: "POST", body: fd }, 120_000);
    if (!res.ok) throw new Error(`whisper.cpp ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json() as { transcription?: { offsets?: { from: number; to: number }; text: string }[] };
    const segs = data.transcription ?? [];
    return segs
      .map((s) => ({
        start: Math.round(((s.offsets?.from ?? 0) / 1000) * 90_000) as TimeTicks,
        end: Math.round(((s.offsets?.to ?? 0) / 1000) * 90_000) as TimeTicks,
        text: (s.text ?? "").trim(),
      }))
      .filter((s) => s.text.length > 0);
  }
}

// ---------------------------------------------------------------------------
// OpenAI-compatible multimodal vision (chat completions with image parts)
// ---------------------------------------------------------------------------

export class OpenAIVision implements VisionProvider {
  id = "openai-vision";
  constructor(private cfg: ProviderConfig) {}

  async describe(frames: SampledFrame[], opts: { prompt?: string; maxFrames?: number } = {}): Promise<{ summary: string; frameDescriptions: string[] }> {
    const max = opts.maxFrames ?? 8;
    const picked = pickEven(frames, max);
    const content: unknown[] = [
      {
        type: "text",
        text:
          (opts.prompt ??
            "These are evenly-sampled frames from one video. Reply with JSON only: " +
            `{"summary":"<one sentence factual description>","frames":["<per-frame: main subject/action, max 12 words>", ... ${picked.length} items]}`) +
          " Do not speculate beyond what is visible.",
      },
      ...picked.map((f) => ({ type: "image_url", image_url: { url: f.dataUrl, detail: "low" } })),
    ];
    const res = await fetchWithTimeout(`${this.cfg.baseURL.replace(/\/$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.cfg.apiKey}` },
      body: JSON.stringify({
        model: this.cfg.model,
        messages: [{ role: "user", content }],
        temperature: 0.2,
        max_tokens: 600,
      }),
    }, this.cfg.timeoutMs ?? 60_000, this.cfg.signal);
    if (!res.ok) throw new Error(`vision ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    const raw: string = data.choices?.[0]?.message?.content ?? "{}";
    const json = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? raw) as { summary?: string; frames?: string[] };
    return {
      summary: typeof json.summary === "string" ? json.summary : "",
      frameDescriptions: Array.isArray(json.frames) ? json.frames.map(String) : [],
    };
  }
}

export function pickEven<T>(arr: T[], n: number): T[] {
  if (arr.length <= n) return arr;
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(arr[Math.round((i / (n - 1)) * (arr.length - 1))]!);
  return out;
}

function extFor(mime: string): string {
  if (mime.includes("webm")) return "webm";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("wav")) return "wav";
  if (mime.includes("mp3") || mime.includes("mpeg")) return "mp3";
  return "mp4";
}
