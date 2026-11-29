import { textMatchScore } from "@aiedit/media-analysis";
import { KNOWLEDGE_ENTRIES } from "./entries.js";
import type { KnowledgeEntry } from "./types.js";

export interface KnowledgeHit {
  entry: KnowledgeEntry;
  score: number;
}

/**
 * Provider interface for real embedding search. Optional — the default
 * retrieval is the token-coverage scorer shared with media-analysis moment
 * search (offline, deterministic). A host can inject an Embedder for true
 * semantic ranking; scores are blended 50/50.
 */
export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
}

function entryText(e: KnowledgeEntry): string {
  return [
    e.concept, e.definition, e.why, e.when, e.whenNot,
    e.implementation, e.category, e.examples.join(" "),
  ].join(" ");
}

function entryKeywords(e: KnowledgeEntry): string {
  return `${e.category.replace(/-/g, " ")} ${e.keywords.join(" ")}`;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]!; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export async function searchKnowledge(
  query: string,
  opts: { limit?: number; embedder?: Embedder; entries?: KnowledgeEntry[] } = {},
): Promise<KnowledgeHit[]> {
  const entries = opts.entries ?? KNOWLEDGE_ENTRIES;
  const limit = opts.limit ?? 5;
  if (!query.trim()) return [];

  const hits = new Map<string, number>();
  for (const e of entries) {
    // curated keywords carry most of the weight; body text corroborates —
    // a long entry should not win on token breadth alone
    const s = textMatchScore(query, entryKeywords(e)) * 0.6
      + textMatchScore(query, entryText(e)) * 0.4;
    hits.set(e.id, s);
  }

  if (opts.embedder) {
    try {
      const vectors = await opts.embedder.embed([query, ...entries.map(entryText)]);
      const qv = vectors[0]!;
      entries.forEach((e, i) => {
        const emb = Math.max(0, cosine(qv, vectors[i + 1]!));
        hits.set(e.id, hits.get(e.id)! * 0.5 + emb * 0.5);
      });
    } catch { /* embedding unavailable — token score stands */ }
  }

  return entries
    .map((entry) => ({ entry, score: hits.get(entry.id)! }))
    .filter((h) => h.score > 0.01)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
