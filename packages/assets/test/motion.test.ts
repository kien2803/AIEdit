import { describe, expect, it } from "vitest";
import {
  AI_ALLOWED_OPS, applyOps, createProject, createTrack, makeAudioClip, makeSceneClip,
  makeVideoClip, newId, ticks, validateOps,
  type MediaAsset, type TimeTicks,
} from "@aiedit/core";
import { duckUnderOps, loopFillOps, speechWindows } from "../src/audioops.js";
import { findPreset, listPresets, paramValues } from "../src/presets.js";
import {
  elevenLabsProvider, getVoiceProvider, listVoiceProviders, registerVoiceProvider,
  type VoiceProvider,
} from "../src/voice.js";
import { proceduralAssets } from "../src/pack.js";

const S = 90_000;
const sec = (n: number) => n * S as TimeTicks;

function projectWithAudio(): ReturnType<typeof createProject> {
  const p = createProject();
  p.assets["a1"] = {
    id: "a1", name: "music.wav", kind: "audio",
    durationTicks: sec(30), sourceUrl: "/pack/x.wav", hasAudio: true,
  } as MediaAsset;
  p.tracks.push(createTrack("audio", "A1", "t1"));
  p.tracks[0]!.clips.push(makeAudioClip({ id: "m1", assetId: "a1", start: sec(0), sourceIn: sec(0), sourceOut: sec(30) }));
  return p;
}

describe("motion presets", () => {
  it("catalog is non-trivial and spans all six families", () => {
    const fams = new Set(listPresets().map((p) => p.family));
    for (const f of ["typography", "shape", "camera", "transition", "composition", "vfx"]) {
      expect(fams.has(f as never), `family ${f}`).toBe(true);
    }
    expect(listPresets().length).toBeGreaterThanOrEqual(12);
  });

  it("every scene preset builds ops that validate + apply + produce a scene clip", () => {
    const presets = listPresets().filter((p) => p.target === "scene");
    for (const preset of presets) {
      const project = createProject();
      project.tracks.push(createTrack("video", "V1", "v1"));
      const r = preset.build({
        project, at: sec(2), params: paramValues(preset), newId,
      });
      expect("error" in r, `${preset.id} should build`).toBe(false);
      if ("error" in r) continue;
      const check = validateOps(project, r.ops);
      expect(check.ok, `${preset.id} ops invalid: ${check.issues[0]?.message}`).toBe(true);
      const next = applyOps(project, r.ops).next;
      const sceneClips = next.tracks.flatMap((t) => t.clips).filter((c) => c.kind === "scene");
      expect(sceneClips.length, `${preset.id} should add a scene clip`).toBeGreaterThan(0);
      const sc = sceneClips[0]!;
      expect(sc.kind === "scene" && next.scenes[sc.sceneId]).toBeTruthy();
      expect(next.scenes[(sc as { sceneId: string }).sceneId]!.elements.length).toBeGreaterThan(0);
    }
  });

  it("scene presets create a video track when none exists", () => {
    const project = createProject();
    const preset = findPreset("kinetic-chars")!;
    const r = preset.build({ project, at: sec(0), params: paramValues(preset), newId });
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    const next = applyOps(project, r.ops).next;
    expect(next.tracks.some((t) => t.kind === "video")).toBe(true);
  });

  it("clip presets emit key.set / clip.set ops on the target clip", () => {
    const p = projectWithAudio();
    p.assets["v1"] = { id: "v1", name: "v.mp4", kind: "video", durationTicks: sec(10), sourceUrl: "x", hasAudio: true } as MediaAsset;
    p.tracks.push(createTrack("video", "V1", "v1t"));
    p.tracks[1]!.clips.push(makeVideoClip({ id: "vc", assetId: "v1", start: sec(0), sourceIn: sec(0), sourceOut: sec(10) }));

    const kb = findPreset("ken-burns")!;
    const r = kb.build({
      project: p, at: sec(0), targetClipId: "vc",
      params: paramValues(kb), newId,
    });
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.ops.every((o) => o.type === "key.set")).toBe(true);
    const next = applyOps(p, r.ops).next;
    const clip = next.tracks[1]!.clips[0]!;
    expect("keys" in clip.transform).toBe(true);
  });

  it("clip presets fail honestly without a target", () => {
    const p = createProject();
    const kb = findPreset("ken-burns")!;
    const r = kb.build({ project: p, at: sec(0), params: paramValues(kb), newId });
    expect("error" in r).toBe(true);
  });

  it("paramValues clamps numbers, whitelists enums, sanitizes colors", () => {
    const kb = findPreset("ken-burns")!;
    const v = paramValues(kb, { zoomTo: 999, pan: "nonsense" });
    expect(v["zoomTo"]).toBe(2.0); // clamped to max
    expect(v["pan"]).toBe("none"); // enum fallback to default
    const wr = findPreset("word-rise")!;
    const v2 = paramValues(wr, { color: "javascript:bad" });
    expect(v2["color"]).toBe("#ffffff"); // color regex rejects → default
  });

  it("procedural assets expose every preset with its param spec", () => {
    const procs = proceduralAssets().filter((a) => a.payload.kind === "procedure" && findPreset(a.payload.procedureId));
    expect(procs.length).toBe(listPresets().length);
    for (const a of procs) {
      expect(Array.isArray(a.metadata["params"])).toBe(true);
      expect(typeof a.metadata["target"]).toBe("string");
    }
  });
});

describe("loopFillOps", () => {
  it("loops a 30s clip to cover a 75s timeline — last copy clamped", () => {
    const p = projectWithAudio();
    // shrink clip to 30s source window starting at 5
    const ops = loopFillOps(p, "m1", sec(75), newId);
    expect(ops.length).toBe(2); // 30 → 60 → 75 (15s tail)
    const next = applyOps(p, ops).next;
    const clips = next.tracks[0]!.clips;
    expect(clips.length).toBe(3);
    expect(clips[2]!.start + clips[2]!.duration).toBe(sec(75));
    expect((clips[1] as { sourceIn: number }).sourceIn).toBe(sec(0));
    expect((clips[1] as { sourceOut: number }).sourceOut).toBe(sec(30));
    expect(clips[2]!.duration).toBe(sec(15));
  });

  it("no-ops when the clip already covers the target", () => {
    const p = projectWithAudio();
    expect(loopFillOps(p, "m1", sec(20), newId)).toEqual([]);
  });
});

describe("duckUnderOps", () => {
  it("splits a lower-gain middle segment with fades under one window", () => {
    const p = projectWithAudio();
    const r = duckUnderOps(p, {
      clipId: "m1",
      windows: [{ start: sec(10), end: sec(20) }],
      duckGain: 0.25, fadeTicks: sec(0.3),
    }, newId);
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    const next = applyOps(p, r).next;
    const clips = [...next.tracks[0]!.clips].sort((a, b) => a.start - b.start);
    expect(clips.length).toBe(3);
    const mid = clips[1]!;
    expect(mid.start).toBe(sec(10));
    expect(mid.start + mid.duration).toBe(sec(20));
    expect((mid as { gain: number }).gain).toBe(0.25);
    expect((mid as { fadeIn: number }).fadeIn).toBe(sec(0.3));
    expect(clips[0]!.start).toBe(sec(0));
    expect(clips[2]!.start + clips[2]!.duration).toBe(sec(30));
  });

  it("handles a window covering the clip start without a leading split", () => {
    const p = projectWithAudio();
    const r = duckUnderOps(p, {
      clipId: "m1", windows: [{ start: sec(0), end: sec(12) }], duckGain: 0.3, fadeTicks: sec(0.2),
    }, newId);
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    const next = applyOps(p, r).next;
    const clips = [...next.tracks[0]!.clips].sort((a, b) => a.start - b.start);
    expect(clips.length).toBe(2);
    expect((clips[0] as { gain: number }).gain).toBe(0.3);
    expect(clips[0]!.start).toBe(sec(0));
  });

  it("merges overlapping windows into one duck region", () => {
    const p = projectWithAudio();
    const r = duckUnderOps(p, {
      clipId: "m1",
      windows: [{ start: sec(5), end: sec(10) }, { start: sec(8), end: sec(15) }],
      duckGain: 0.2, fadeTicks: sec(0.2),
    }, newId);
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    const next = applyOps(p, r).next;
    const clips = next.tracks[0]!.clips;
    expect(clips.length).toBe(3);
    const mid = clips[1]!;
    expect(mid.start).toBe(sec(5));
    expect(mid.start + mid.duration).toBe(sec(15));
  });

  it("returns empty when no window overlaps", () => {
    const p = projectWithAudio();
    const r = duckUnderOps(p, {
      clipId: "m1", windows: [{ start: sec(60), end: sec(70) }], duckGain: 0.2,
    }, newId);
    expect("error" in r).toBe(false);
    if (!("error" in r)) expect(r).toEqual([]);
  });
});

describe("speechWindows", () => {
  it("collects other audio clips + audio-bearing video, excluding the ducked clip", () => {
    const p = projectWithAudio();
    p.assets["v9"] = { id: "v9", name: "talk.mp4", kind: "video", durationTicks: sec(8), sourceUrl: "x", hasAudio: true } as MediaAsset;
    p.tracks.push(createTrack("video", "V1", "vt"));
    p.tracks[1]!.clips.push(makeVideoClip({ id: "vc9", assetId: "v9", start: sec(5), sourceIn: sec(0), sourceOut: sec(8) }));
    p.tracks[0]!.clips.push(makeAudioClip({ id: "vo", assetId: "a1", start: sec(12), sourceIn: sec(0), sourceOut: sec(4) }));
    const wins = speechWindows(p, "m1");
    expect(wins.length).toBe(2); // vc9 + vo, m1 excluded
    expect(wins.some((w) => w.start === sec(5) && w.end === sec(13))).toBe(true);
    expect(wins.some((w) => w.start === sec(12) && w.end === sec(16))).toBe(true);
  });
});

describe("voice provider adapters", () => {
  it("registry exposes registered providers; elevenlabs ships by default", () => {
    expect(getVoiceProvider("elevenlabs")).toBe(elevenLabsProvider);
    expect(listVoiceProviders().some((p) => p.id === "elevenlabs")).toBe(true);
    expect(elevenLabsProvider.disclosure.length).toBeGreaterThan(20);
  });

  it("rejects synthesis without an API key before hitting the network", async () => {
    await expect(elevenLabsProvider.synthesize({ apiKey: "" }, { text: "x", voiceId: "v" }))
      .rejects.toThrow(/API key/i);
  });

  it("custom providers plug in via the same registry", async () => {
    const fake: VoiceProvider = {
      id: "test-fake", name: "Fake", disclosure: "test only", requiresKey: false,
      synthesize: async () => ({ bytes: new Uint8Array([1, 2, 3]), mime: "audio/wav" }),
    };
    registerVoiceProvider(fake);
    expect(getVoiceProvider("test-fake")).toBe(fake);
    const r = await fake.synthesize({}, { text: "hi", voiceId: "v1" });
    expect(r.mime).toBe("audio/wav");
  });
});
