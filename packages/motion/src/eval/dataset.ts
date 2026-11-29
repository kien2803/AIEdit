import type { EvalExample } from "./types.js";

/**
 * Benchmark dataset — briefs + expectations. The default seed covers the
 * spec's Definition-of-Done brief plus style/structure variations.
 * Train and eval splits never mix.
 */

export const SEED_EXAMPLES: EvalExample[] = [
  {
    id: "eval-dod-kinetic",
    split: "eval",
    brief: "Create a modern, premium kinetic typography intro with elegant motion, strong typography and smooth transitions.",
    referenceIds: [],
    expected: { mood: ["modern", "premium"], minScenes: 3, mustContainSkill: ["kinetic-type", "title-card"] },
  },
  {
    id: "eval-logo-punchy",
    split: "eval",
    brief: 'Design a punchy 8-second logo reveal for "ORCA" with orange accents and a particle burst.',
    referenceIds: [],
    expected: { mood: ["energetic"], mustContainSkill: ["logo-reveal"] },
  },
  {
    id: "eval-lower-third",
    split: "eval",
    brief: 'Add a clean lower third identifying "Kien Tran, Director" for an interview.',
    referenceIds: [],
    expected: { mustContainSkill: ["lower-third"] },
  },
  {
    id: "train-promo-vn",
    split: "train",
    brief: "Tạo đoạn intro giới thiệu app AIEdit, phong cách premium, chuyển cảnh mượt.",
    referenceIds: [],
    expected: { mood: ["premium"], minScenes: 2 },
  },
  {
    id: "train-minimal-title",
    split: "train",
    brief: "A minimal title card, calm pacing, sans-serif, muted palette.",
    referenceIds: [],
    expected: { mood: ["minimal", "calm"], mustContainSkill: ["title-card"] },
  },
];

export class EvalDataset {
  private examples = new Map<string, EvalExample>();

  constructor(seed: EvalExample[] = SEED_EXAMPLES) {
    for (const e of seed) this.examples.set(e.id, e);
  }

  add(e: EvalExample): void {
    if (!e.id) throw new Error("eval example needs an id");
    this.examples.set(e.id, e);
  }

  get(id: string): EvalExample | undefined { return this.examples.get(id); }
  list(split?: "train" | "eval"): EvalExample[] {
    const all = [...this.examples.values()];
    return split ? all.filter((e) => e.split === split) : all;
  }

  /** Record human preference on an example. */
  setPreference(id: string, pref: NonNullable<EvalExample["humanPreference"]>): void {
    const e = this.examples.get(id);
    if (!e) throw new Error(`unknown example ${id}`);
    e.humanPreference = pref;
  }

  serialize(): string {
    return JSON.stringify({ version: 1, examples: this.list() });
  }

  static deserialize(json: string): EvalDataset {
    const ds = new EvalDataset([]);
    try {
      const data = JSON.parse(json) as { examples?: EvalExample[] };
      for (const e of data.examples ?? []) ds.add(e);
    } catch { /* corrupt payload → empty dataset */ }
    return ds;
  }
}
