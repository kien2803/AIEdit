import { describe, expect, it } from "vitest";
import { analyzeAudio, loudnessStats } from "../src/audio.js";
import { boundariesToSegments, detectSceneBoundaries, histDistance, type FrameStat } from "../src/scenes.js";
import { pickEven } from "../src/providers.js";
import { MemoryAnalysisCache } from "../src/cache.js";
import { emptyAnalysis } from "../src/types.js";
import { sec } from "@aiedit/core";

describe("analyzeAudio", () => {
  it("detects silence runs above min duration", () => {
    // 100 buckets over 10s → 1 bucket = 0.1s; silent stretch = 8 buckets (0.8s)
    const peaks = Array.from({ length: 100 }, (_, i) => (i >= 40 && i < 48 ? 0.01 : 0.5));
    const { events, silence } = analyzeAudio(peaks, sec(10));
    expect(silence).toHaveLength(1);
    expect(silence[0]!.start).toBe(sec(4));
    expect(silence[0]!.end).toBe(sec(4.8));
    expect(events.some((e) => e.kind === "silence")).toBe(true);
  });

  it("ignores sub-threshold blips", () => {
    const peaks = Array.from({ length: 100 }, (_, i) => (i === 50 ? 0.01 : 0.5));
    const { silence } = analyzeAudio(peaks, sec(10));
    expect(silence).toHaveLength(0);
  });

  it("detects onsets after quiet floor", () => {
    const peaks = [...Array(50).fill(0.02), ...Array(50).fill(0.6)];
    const { events } = analyzeAudio(peaks, sec(10));
    expect(events.some((e) => e.kind === "onset" && e.start === sec(5))).toBe(true);
  });

  it("loudnessStats flags speech-like curves", () => {
    const speech = Array.from({ length: 100 }, (_, i) => (i % 3 ? 0.2 : 0.6));
    expect(loudnessStats(speech).speechLike).toBe(true);
    const silence = new Array(100).fill(0);
    expect(loudnessStats(silence).speechLike).toBe(false);
  });
});

describe("detectSceneBoundaries", () => {
  const stat = (at: number, luma: number, bin: number): FrameStat => ({
    at,
    luma,
    hist: Array.from({ length: 16 }, (_, i) => (i === bin ? 1 : 0)),
  });

  it("finds hard cuts via histogram distance", () => {
    const stats = [
      stat(0, 0.5, 4), stat(sec(2), 0.5, 4),
      stat(sec(4), 0.5, 12), stat(sec(6), 0.5, 12), // different histogram → cut
      stat(sec(8), 0.5, 12),
    ];
    const b = detectSceneBoundaries(stats);
    expect(b).toHaveLength(1);
    expect(b[0]!.at).toBe(sec(4));
  });

  it("detects luma flashes as cuts", () => {
    const stats = [stat(0, 0.1, 1), stat(sec(2), 0.9, 1)];
    const b = detectSceneBoundaries(stats, { minSceneTicks: 0 });
    expect(b).toHaveLength(1);
  });

  it("debounces adjacent cuts within minSceneTicks", () => {
    const stats = [
      stat(0, 0.5, 1), stat(10_000, 0.5, 8), stat(20_000, 0.5, 15),
    ];
    const b = detectSceneBoundaries(stats, { minSceneTicks: 90_000 });
    expect(b).toHaveLength(1);
  });

  it("histDistance is 0 for identical, ~1 for disjoint", () => {
    const a = [1, 0, 0, 0];
    const b = [1, 0, 0, 0];
    const c = [0, 0, 0, 1];
    expect(histDistance(a, b)).toBe(0);
    expect(histDistance(a, c)).toBeCloseTo(1);
  });

  it("boundariesToSegments covers full duration with keyframe refs", () => {
    const stats = [stat(0, 0.5, 1), stat(sec(5), 0.5, 1), stat(sec(10), 0.5, 8), stat(sec(15), 0.5, 8)];
    const bounds = detectSceneBoundaries(stats, { minSceneTicks: 0 });
    const segs = boundariesToSegments(bounds, stats, sec(20));
    expect(segs.length).toBeGreaterThanOrEqual(2);
    expect(segs[0]!.start).toBe(0);
    expect(segs[segs.length - 1]!.end).toBe(sec(20));
    expect(segs.every((s) => s.keyframeIndex !== undefined)).toBe(true);
    expect(segs.every((s) => s.source === "histogram")).toBe(true);
  });
});

describe("cache + pickEven", () => {
  it("MemoryAnalysisCache round-trips", async () => {
    const c = new MemoryAnalysisCache();
    const a = emptyAnalysis("a1");
    await c.put(a);
    expect((await c.get("a1"))?.assetId).toBe("a1");
    await c.delete("a1");
    expect(await c.get("a1")).toBeNull();
  });

  it("pickEven samples evenly", () => {
    const arr = Array.from({ length: 20 }, (_, i) => i);
    const p = pickEven(arr, 5);
    expect(p).toHaveLength(5);
    expect(p[0]).toBe(0);
    expect(p[4]).toBe(19);
  });
});
