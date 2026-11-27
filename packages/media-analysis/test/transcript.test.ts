import { describe, expect, it } from "vitest";
import { sec, ticks, type TimeTicks } from "@aiedit/core";
import { alignCaptions, textMatchScore, tokenize } from "../src/transcript.js";
import { adaptiveThreshold, boundariesToSegments, type FrameStat } from "../src/scenes.js";
import type { TranscriptSegment } from "../src/types.js";

const T = (startS: number, endS: number, text: string, words?: TranscriptSegment["words"]): TranscriptSegment => ({
  start: sec(startS), end: sec(endS), text, ...(words ? { words } : {}),
});

describe("alignCaptions", () => {
  it("merges short adjacent segments into readable chunks", () => {
    const chunks = alignCaptions([
      T(0, 0.4, "hey"),
      T(0.5, 0.9, "everyone"),
      T(1.0, 1.5, "welcome back"),
      T(5, 6, "new topic"),
    ]);
    expect(chunks.length).toBe(2);
    expect(chunks[0]!.text).toBe("hey everyone welcome back");
    expect(chunks[0]!.start).toBe(0);
    expect(chunks[0]!.end).toBe(sec(1.5));
    expect(chunks[0]!.sources).toEqual([0, 1, 2]); // provenance kept
  });

  it("splits oversized segments on punctuation and keeps timestamps", () => {
    const chunks = alignCaptions([
      T(0, 8, "First part of the sentence. Second part is also fairly long here. Third one too.", undefined),
    ], { maxChars: 40 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(42);
      expect(c.end).toBeGreaterThan(c.start);
      expect(c.start).toBeLessThan(sec(8));
    }
    // continuous coverage — no text lost
    expect(chunks.map((c) => c.text).join(" ")).toContain("Third one too");
  });

  it("enforces minimum display duration without overlapping the next chunk", () => {
    const chunks = alignCaptions([T(0, 0.1, "hi"), T(0.2, 0.3, "yo"), T(10, 11, "later")]);
    for (let i = 0; i + 1 < chunks.length; i++) {
      expect(chunks[i]!.end).toBeLessThanOrEqual(chunks[i + 1]!.start);
    }
  });

  it("never emits empty or zero-length chunks", () => {
    const chunks = alignCaptions([T(0, 0.2, "   ")]);
    expect(chunks.length).toBe(0);
  });
});

describe("textMatchScore / tokenize", () => {
  it("scores multi-token coverage, ignores stopwords", () => {
    expect(textMatchScore("surfing wave", "the best surfing wave of my life")).toBe(1);
    expect(textMatchScore("surfing wave", "totally unrelated sentence")).toBe(0);
    expect(textMatchScore("the and or", "anything")).toBe(0); // all stopwords → 0 query tokens
    expect(textMatchScore("mountain", "climbing a tall mountain peak")).toBe(1);
  });
  it("tokenize drops short words + stopwords", () => {
    expect(tokenize("I am a big cat")).toEqual(["big", "cat"]);
  });
});

describe("adaptiveThreshold", () => {
  const stat = (at: TimeTicks, h: number[], luma = 0.5): FrameStat => ({ at, hist: h, luma });
  const flat = () => Array(16).fill(1 / 16);
  const shifted = (k: number) => Array.from({ length: 16 }, (_, i) => (i === k ? 0.9 : 0.1 / 15));

  it("static footage → low threshold; wild footage → high", () => {
    const still = Array.from({ length: 10 }, (_, i) => stat(i * sec(1), flat()));
    const wild = Array.from({ length: 10 }, (_, i) => stat(i * sec(1), shifted(i % 16)));
    expect(adaptiveThreshold(still)).toBeLessThan(adaptiveThreshold(wild));
    expect(adaptiveThreshold(still)).toBeGreaterThanOrEqual(0.12);
    expect(adaptiveThreshold(wild)).toBeLessThanOrEqual(0.5);
  });

  it("keyframeIndex picks the most-representative non-black frame", () => {
    const h = flat();
    const h2 = shifted(0);
    // frames: [flat, flat, BLACK, shifted] with a cut at 3s
    const stats = [
      stat(0, h), stat(sec(1), h), stat(sec(2), h, 0.005), stat(sec(3), h2), stat(sec(4), h2),
    ];
    const segs = boundariesToSegments([{ at: sec(3), score: 1, kind: "cut" }], stats, sec(5));
    expect(segs.length).toBe(2);
    // segment 1 representative = frame 0 or 1 (flat) — NOT the black frame 2
    expect([0, 1]).toContain(segs[0]!.keyframeIndex);
    expect([3, 4]).toContain(segs[1]!.keyframeIndex);
    expect(segs[0]!.source).toBe("histogram");
  });
});
