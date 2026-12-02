import { fetchBytes, fetchJson } from "./http.js";

/**
 * Voice provider adapters — text-to-speech / narration generation.
 *
 * Provider adapters are pluggable: the app never hardcodes one vendor. A
 * provider returns raw audio bytes; the host owns storing the blob, minting
 * the CreativeAsset (category "voice") and inserting it on the timeline.
 *
 * API keys live in the host's BYOK settings and are passed per call — never
 * logged, never serialized into projects or session exports.
 */

export interface VoiceProviderConfig {
  apiKey?: string;
  /** Override endpoint for self-hosted/compatible APIs. */
  baseURL?: string;
}

export interface VoiceInfo {
  id: string;
  name: string;
  /** BCP-47-ish language hint when the provider exposes it. */
  lang?: string;
  labels?: Record<string, string>;
  previewUrl?: string;
}

export interface SynthesizeRequest {
  text: string;
  voiceId: string;
  /** provider-specific model id, when selectable. */
  model?: string;
}

export interface SynthesizeResult {
  /** raw encoded audio (mp3/wav bytes) — NOT decoded samples. */
  bytes: Uint8Array;
  mime: string;
}

export interface VoiceProvider {
  id: string;
  name: string;
  /** Shown to the user before first generation: what leaves the machine. */
  disclosure: string;
  requiresKey: boolean;
  listVoices?(cfg: VoiceProviderConfig, signal?: AbortSignal): Promise<VoiceInfo[]>;
  synthesize(cfg: VoiceProviderConfig, req: SynthesizeRequest, signal?: AbortSignal): Promise<SynthesizeResult>;
  testConnection?(cfg: VoiceProviderConfig, signal?: AbortSignal): Promise<{ ok: boolean; detail: string }>;
}

// ---------------------------------------------------------------------------
// registry
// ---------------------------------------------------------------------------

const providers = new Map<string, VoiceProvider>();

export function registerVoiceProvider(p: VoiceProvider): void {
  providers.set(p.id, p);
}

export function getVoiceProvider(id: string): VoiceProvider | undefined {
  return providers.get(id);
}

export function listVoiceProviders(): VoiceProvider[] {
  return [...providers.values()];
}

function requireKey(cfg: VoiceProviderConfig, name: string): string {
  const key = cfg.apiKey?.trim();
  if (!key) throw new Error(`${name}: API key required (set it in voice settings)`);
  return key;
}

// ---------------------------------------------------------------------------
// ElevenLabs — https://elevenlabs.io/docs/api-reference
// ---------------------------------------------------------------------------

const ELEVENLABS_BASE = "https://api.elevenlabs.io";

interface ElevenLabsVoice {
  voice_id: string;
  name: string;
  labels?: Record<string, string>;
  preview_url?: string;
}

export const elevenLabsProvider: VoiceProvider = {
  id: "elevenlabs",
  name: "ElevenLabs",
  disclosure:
    "Your script text is sent to ElevenLabs (elevenlabs.io) to synthesize speech. " +
    "Generated audio is stored locally in your project — nothing else is uploaded.",
  requiresKey: true,

  async listVoices(cfg, signal) {
    const key = requireKey(cfg, "ElevenLabs");
    const base = (cfg.baseURL?.replace(/\/$/, "") || ELEVENLABS_BASE);
    const data = await fetchJson(`${base}/v1/voices`, {
      headers: { "xi-api-key": key },
    }, 15_000, signal) as { voices?: ElevenLabsVoice[] };
    return (data.voices ?? []).map((v) => ({
      id: v.voice_id,
      name: v.name,
      ...(v.labels ? { labels: v.labels } : {}),
      ...(v.preview_url ? { previewUrl: v.preview_url } : {}),
    }));
  },

  async synthesize(cfg, req, signal) {
    const key = requireKey(cfg, "ElevenLabs");
    const base = (cfg.baseURL?.replace(/\/$/, "") || ELEVENLABS_BASE);
    const voiceId = encodeURIComponent(req.voiceId);
    const bytes = await fetchBytes(`${base}/v1/text-to-speech/${voiceId}`, {
      method: "POST",
      headers: {
        "xi-api-key": key,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text: req.text,
        model_id: req.model ?? "eleven_multilingual_v2",
      }),
    }, 60_000, signal);
    return { bytes, mime: "audio/mpeg" };
  },

  async testConnection(cfg, signal) {
    try {
      const key = requireKey(cfg, "ElevenLabs");
      const base = (cfg.baseURL?.replace(/\/$/, "") || ELEVENLABS_BASE);
      const res = await fetchJson(`${base}/v1/user`, {
        headers: { "xi-api-key": key },
      }, 10_000, signal) as { subscription?: { tier?: string } };
      return { ok: true, detail: `connected (${res.subscription?.tier ?? "ok"})` };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  },
};

registerVoiceProvider(elevenLabsProvider);
