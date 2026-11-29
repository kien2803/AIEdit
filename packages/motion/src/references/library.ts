import type { MotionReference, ReferenceAnalysis } from "./types.js";
import type { KnowledgeEntry } from "../knowledge/types.js";

/**
 * ReferenceLibrary — the Phase-2 store. References are structured design
 * knowledge + temporal frames + licensing, searchable by semantic tokens.
 * In-memory; `serialize`/`deserialize` make persistence the host's job.
 */

function tokens(s: string): string[] {
  return s.toLowerCase().split(/[^a-z0-9à-ỹ#]+/i).filter((t) => t.length > 1);
}

function haystack(r: MotionReference): string {
  return [
    r.title,
    ...r.tags,
    r.kind,
    ...r.analysis.style,
    r.analysis.composition,
    r.analysis.typography,
    ...r.analysis.motionLanguage,
    ...r.analysis.transitions,
    ...r.analysis.effects,
    r.analysis.rationale,
    ...r.frames.map((f) => f.note ?? ""),
  ].join(" ").toLowerCase();
}

export interface ReferenceHit {
  reference: MotionReference;
  score: number;
}

export class ReferenceLibrary {
  private refs = new Map<string, MotionReference>();

  add(ref: MotionReference): void {
    if (!ref.id) throw new Error("reference needs an id");
    if (!ref.license?.type) throw new Error(`reference "${ref.id}" missing license.type`);
    this.refs.set(ref.id, ref);
  }

  get(id: string): MotionReference | undefined { return this.refs.get(id); }
  remove(id: string): boolean { return this.refs.delete(id); }
  list(): MotionReference[] { return [...this.refs.values()]; }
  get size(): number { return this.refs.size; }

  /** Token-coverage search over style/motion/tags/notes. */
  search(query: string, limit = 5): ReferenceHit[] {
    const q = new Set(tokens(query));
    if (!q.size) return [];
    const hits: ReferenceHit[] = [];
    for (const ref of this.refs.values()) {
      const h = haystack(ref);
      let score = 0;
      for (const t of q) if (h.includes(t)) score++;
      // style/tag exactness beats incidental body mentions
      for (const t of q) {
        if (ref.analysis.style.some((s) => s.toLowerCase() === t)) score += 0.5;
        if (ref.tags.some((s) => s.toLowerCase() === t)) score += 0.5;
      }
      if (score > 0) hits.push({ reference: ref, score });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /**
   * extractKnowledge — spec: "extract structured motion design knowledge
   * from each reference". Produces a KnowledgeEntry-shaped summary so a
   * reference can sit beside curated entries in Director prompts.
   */
  extractKnowledge(ref: MotionReference): KnowledgeEntry {
    const a = ref.analysis;
    return {
      id: `ref-${ref.id}`,
      category: "storytelling",
      concept: `reference: ${ref.title}`,
      definition: `${ref.kind} reference — ${a.composition || a.rationale}`,
      why: a.rationale,
      when: `when the brief asks for ${a.style.join("/") || "this"} style at a ${a.timing.pace} pace`,
      whenNot: "when the brief wants a different visual language than the reference",
      implementation: `motion language: ${a.motionLanguage.join(", ") || "n/a"}; transitions: ${a.transitions.join(", ") || "n/a"}; palette: ${a.palette.join(" ") || "n/a"}`,
      keywords: [...new Set([...a.style, ...a.motionLanguage, ...a.transitions, ...ref.tags, a.timing.pace])],
      relatedSkills: [],
      examples: [ref.title],
      params: [
        ...(a.palette.length ? [{ name: "palette", range: a.palette.join("/"), unit: "hex" }] : []),
        ...(a.timing.avgShotSec !== undefined
          ? [{ name: "avgShotSec", range: String(a.timing.avgShotSec), unit: "s" }]
          : []),
      ],
    };
  }

  /**
   * Design hints a Director can blend into a blueprint — palette, motion
   * vocabulary and pacing extracted from a set of pinned references.
   */
  aggregateHints(ids: string[]): {
    palette: string[];
    motionLanguage: string[];
    transitions: string[];
    pace: ReferenceAnalysis["timing"]["pace"] | null;
    styles: string[];
  } {
    const palette = new Map<string, number>();
    const motion = new Map<string, number>();
    const trans = new Map<string, number>();
    const styles = new Map<string, number>();
    const paces = new Map<string, number>();
    for (const id of ids) {
      const a = this.refs.get(id)?.analysis;
      if (!a) continue;
      for (const c of a.palette) palette.set(c, (palette.get(c) ?? 0) + 1);
      for (const m of a.motionLanguage) motion.set(m, (motion.get(m) ?? 0) + 1);
      for (const t of a.transitions) trans.set(t, (trans.get(t) ?? 0) + 1);
      for (const s of a.style) styles.set(s, (styles.get(s) ?? 0) + 1);
      paces.set(a.timing.pace, (paces.get(a.timing.pace) ?? 0) + 1);
    }
    const top = (m: Map<string, number>, n = 4) =>
      [...m.entries()].sort((x, y) => y[1] - x[1]).slice(0, n).map(([k]) => k);
    const topPace = [...paces.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
    return {
      palette: top(palette),
      motionLanguage: top(motion, 6),
      transitions: top(trans),
      styles: top(styles, 4),
      pace: (topPace as ReferenceAnalysis["timing"]["pace"] | undefined) ?? null,
    };
  }

  serialize(): string {
    return JSON.stringify({ version: 1, refs: this.list() });
  }

  static deserialize(json: string): ReferenceLibrary {
    const lib = new ReferenceLibrary();
    try {
      const data = JSON.parse(json) as { refs?: MotionReference[] };
      for (const r of data.refs ?? []) lib.add(r);
    } catch { /* corrupt payload → empty library */ }
    return lib;
  }
}
