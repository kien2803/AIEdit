import { ticks, type TimeTicks } from "@aiedit/core";
import type { TranscriptSegment } from "./types.js";

/**
 * Transcript utilities — caption alignment and semantic text matching.
 * Pure functions; every output keeps source timestamps.
 */

export interface CaptionChunk {
  text: string;
  start: TimeTicks;
  end: TimeTicks;
  /** transcript segment indices this chunk was built from (provenance). */
  sources: number[];
}

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "is", "are",
  "was", "were", "be", "it", "its", "that", "this", "with", "at", "by", "as",
  "am", "i", "we", "you", "he", "she", "they", "my", "me", "our", "your",
  "và", "của", "là", "một", "các", "những", "để", "trong", "với", "cho", "tôi",
]);

export function tokenize(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

/**
 * Chunk transcript into readable captions: merge short segments (gap < 0.5s)
 * until ~42 chars or a sentence boundary; split oversized segments on
 * punctuation, then evenly by word-timestamps when present.
 */
export function alignCaptions(
  transcript: TranscriptSegment[],
  opts: { maxChars?: number; maxDurSec?: number; minDurSec?: number; mergeGapSec?: number } = {},
): CaptionChunk[] {
  const maxChars = opts.maxChars ?? 42;
  const maxDur = ticks.fromSeconds(opts.maxDurSec ?? 4.5);
  const minDur = ticks.fromSeconds(opts.minDurSec ?? 0.8);
  const mergeGap = ticks.fromSeconds(opts.mergeGapSec ?? 0.5);

  // split oversized segments first (punctuation, then word timestamps)
  const pieces: { text: string; start: TimeTicks; end: TimeTicks; src: number }[] = [];
  for (let i = 0; i < transcript.length; i++) {
    const t = transcript[i]!;
    const sentences = t.text.match(/[^.!?,;:]+[.!?,;:]*/g) ?? [t.text];
    const clean = sentences.map((s) => s.trim()).filter(Boolean);
    if (t.end - t.start <= maxDur && t.text.length <= maxChars && clean.length <= 1) {
      pieces.push({ text: t.text.trim(), start: t.start, end: t.end, src: i });
      continue;
    }
    if (clean.length > 1 && t.words?.length) {
      // distribute time across sentence pieces by word timestamps
      for (const s of clean) {
        const firstW = s.split(/\s+/)[0]?.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
        const idx = t.words.findIndex((w) => w.word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") === firstW);
        const ws = idx >= 0 ? ticks.fromSeconds(t.words[idx]!.start) : t.start;
        pieces.push({ text: s, start: Math.max(t.start, ws) as TimeTicks, end: t.end, src: i });
      }
      // fix up ends: each piece ends where the next starts
      const chunkStart = pieces.length - clean.length;
      for (let k = chunkStart; k < pieces.length - 1; k++) pieces[k]!.end = pieces[k + 1]!.start;
    } else {
      // no word timing → split text evenly over the segment's duration
      const words = t.text.split(/\s+/).filter(Boolean);
      let buf: string[] = [];
      const flush = () => {
        if (!buf.length) return;
        pieces.push({ text: buf.join(" "), start: t.start, end: t.end, src: i });
        buf = [];
      };
      for (const w of words) {
        if ((buf.join(" ") + " " + w).trim().length > maxChars) flush();
        buf.push(w);
      }
      flush();
      // distribute time proportionally to word count
      const total = pieces.filter((p) => p.src === i).reduce((a, p) => a + p.text.split(/\s+/).length, 0) || 1;
      let cur = t.start;
      for (const p of pieces.filter((x) => x.src === i)) {
        const share = Math.round(((p.text.split(/\s+/).length / total) * (t.end - t.start)));
        p.start = cur;
        p.end = cur + share;
        cur = p.end;
      }
    }
  }

  // merge pieces into chunks bounded by maxChars / maxDur
  const out: CaptionChunk[] = [];
  let cur: CaptionChunk | null = null;
  const flushCur = () => { if (cur) { out.push(cur); cur = null; } };
  for (const p of pieces) {
    if (!cur) { cur = { text: p.text, start: p.start, end: p.end, sources: [p.src] }; continue; }
    const gap = p.start - cur.end;
    const mergedLen = `${cur.text} ${p.text}`.length;
    const endsSentence = /[.!?]$/.test(cur.text);
    if (gap <= mergeGap && mergedLen <= maxChars && p.end - cur.start <= maxDur && !endsSentence) {
      cur.text += " " + p.text;
      cur.end = p.end;
      if (!cur.sources.includes(p.src)) cur.sources.push(p.src);
    } else {
      flushCur();
      cur = { text: p.text, start: p.start, end: p.end, sources: [p.src] };
    }
  }
  flushCur();
  // enforce min duration (extend into following gap, never past next chunk)
  for (let i = 0; i < out.length; i++) {
    const c = out[i]!;
    if (c.end - c.start < minDur) {
      const limit = i + 1 < out.length ? out[i + 1]!.start : c.end + minDur;
      c.end = Math.min(c.start + minDur, limit);
    }
  }
  return out.filter((c) => c.text && c.end - c.start > 0);
}

/**
 * Semantic match score 0..1 between a query and a text — content-token
 * coverage weighted by rarity-ish length. Used by moment search.
 */
export function textMatchScore(query: string, text: string): number {
  const q = tokenize(query);
  if (!q.length) return 0;
  const t = new Set(tokenize(text));
  if (!t.size) return 0;
  let hits = 0;
  for (const w of q) if (t.has(w)) hits++;
  return hits / q.length;
}
