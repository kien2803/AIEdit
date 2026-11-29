/**
 * SkillResolver — selects which doctrine docs the runtime agent loads for a
 * given task. Doctrine files are markdown (editable by humans); this module
 * is what makes them *runtime* — the Director prompt, the critique stage and
 * the `get_skill` tool all resolve through here rather than reading files.
 */
import { RAW_SKILL_DOCS } from "./bundled.js";

export type SkillStage = "planning" | "execution" | "critique" | "any";

export interface SkillDoc {
  id: string;
  name: string;
  /** pipeline stage the doc is written for. */
  stage: SkillStage;
  /** trigger keywords — matched against the task text, word-boundary. */
  triggers: string[];
  /** markdown body (frontmatter stripped). */
  body: string;
  /** `## Heading` names — used to verify files carry required sections. */
  sections: string[];
  /** source path for provenance/logging. */
  source: string;
}

export interface SkillQuery {
  /** free text — the brief, goal, or current task description. */
  text?: string;
  /** restrict by pipeline stage; docs with stage "any" always match. */
  stage?: Exclude<SkillStage, "any">;
  /** explicit ids win over scoring. */
  ids?: string[];
}

function parseFrontmatter(raw: string, source: string): Omit<SkillDoc, "id"> {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) throw new Error(`skill doc ${source}: missing frontmatter`);
  const fm: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^(\w[\w-]*)\s*:\s*(.*)$/);
    if (kv) fm[kv[1]!] = kv[2]!.trim();
  }
  const triggers = (fm["triggers"] ?? "")
    .replace(/^\[/, "").replace(/\]$/, "")
    .split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  const body = m[2]!.trim();
  const sections = [...body.matchAll(/^##\s+(.+)$/gm)].map((h) => h[1]!.trim());
  const stage = (fm["stage"] ?? "any") as SkillStage;
  if (!["planning", "execution", "critique", "any"].includes(stage)) {
    throw new Error(`skill doc ${source}: bad stage ${stage}`);
  }
  return { name: fm["name"] ?? source, stage, triggers, body, sections, source };
}

export const SKILL_DOCS: Record<string, SkillDoc> = Object.fromEntries(
  Object.entries(RAW_SKILL_DOCS).map(([id, raw]) => [
    id, { id, ...parseFrontmatter(raw, `skills/${id}.md`) },
  ]),
);

export function getSkillDoc(id: string): SkillDoc | undefined {
  return SKILL_DOCS[id];
}

export function listSkillDocs(): { id: string; name: string; stage: SkillStage; triggers: string[] }[] {
  return Object.values(SKILL_DOCS).map(({ id, name, stage, triggers }) => ({ id, name, stage, triggers }));
}

/**
 * Score a doc against a task: +3 per trigger hit (word-boundary),
 * +2 if the doc's stage matches the requested stage, +1 if doc stage is
 * "any" when a stage is requested. Score 0 = not selected.
 */
function score(doc: SkillDoc, q: SkillQuery): number {
  let s = 0;
  const text = ` ${(q.text ?? "").toLowerCase()} `;
  for (const t of doc.triggers) {
    const re = new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    if (re.test(text)) s += 3;
  }
  if (q.stage) {
    if (doc.stage === q.stage) s += 2;
    else if (doc.stage === "any") s += 1;
    else s -= 100; // wrong-stage docs don't load
  }
  return s;
}

export function resolveSkills(q: SkillQuery, opts: { limit?: number; minScore?: number } = {}): SkillDoc[] {
  if (q.ids?.length) {
    return q.ids.map((id) => SKILL_DOCS[id]).filter((d): d is SkillDoc => !!d);
  }
  const min = opts.minScore ?? 1;
  return Object.values(SKILL_DOCS)
    .map((doc) => ({ doc, s: score(doc, q) }))
    .filter((r) => r.s >= min)
    .sort((a, b) => b.s - a.s || a.doc.id.localeCompare(b.doc.id))
    .slice(0, opts.limit ?? 3)
    .map((r) => r.doc);
}

/** Prompt-ready injection text for the resolved docs. */
export function skillContext(docs: SkillDoc[], maxCharsPerDoc = 2400): string {
  return docs
    .map((d) => `--- skill: ${d.id} (${d.name}) ---\n${d.body.slice(0, maxCharsPerDoc)}`)
    .join("\n\n");
}
