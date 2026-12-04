import { ticks, type TimeTicks } from "@aiedit/core";
import {
  searchKnowledge, MOTION_SKILLS, validateBlueprint,
  resolveSkills, skillContext, applySkillPack,
  type KnowledgeHit, type MotionDesignBlueprint, type BlueprintScene, type SceneRole,
  type PreferenceProfile, type SkillDoc, type SkillPack,
} from "@aiedit/motion";
import type { AgentContext } from "./types.js";
import type { ModelClient } from "./planner.js";

/**
 * Motion Design Director — turns a creative brief into a validated
 * MotionDesignBlueprint (Phase 4). Two implementations:
 *   HeuristicDirector — offline, knowledge-guided, deterministic.
 *   LLMDirector — model emits blueprint JSON; coerced + repaired.
 * The blueprint is the ONLY creative artifact: ops come from the compiler,
 * never from model text.
 */

export interface DirectorDeps {
  /** pre-retrieved knowledge hits; when absent the director searches itself. */
  knowledge?: KnowledgeHit[];
  /** user's taste profile from creative memory — biases palette/mood/eases. */
  memory?: PreferenceProfile;
  /** design hints aggregated from pinned references (ReferenceLibrary.aggregateHints). */
  hints?: {
    palette: string[]; motionLanguage: string[]; transitions: string[];
    pace: "slow" | "medium" | "fast" | null; styles: string[];
  };
  /** pre-resolved doctrine docs; when absent each director resolves via SkillResolver. */
  doctrine?: SkillDoc[];
  /** selected portable SkillPack — palette/type/transition overrides +
   *  skill whitelist + param defaults applied deterministically to the
   *  blueprint; principles are injected into the Director's context. */
  skillPack?: SkillPack;
}

/**
 * The single enforcement point: every blueprint — heuristic or LLM — is
 * passed through the selected pack so its constraints reach the compiled
 * ops even when the planner ignores them. Returns bp + applied notes.
 */
export function enforceSkillPack(
  bp: MotionDesignBlueprint, pack: SkillPack | undefined,
): { bp: MotionDesignBlueprint; notes: string[] } {
  if (!pack) return { bp, notes: [] };
  return applySkillPack(bp, pack);
}

export interface MotionDirector {
  id: string;
  direct(ctx: AgentContext, brief: string, deps?: DirectorDeps): Promise<MotionDesignBlueprint>;
}

// ---------------------------------------------------------------------------
// shared brief parsing
// ---------------------------------------------------------------------------

export interface ParsedBrief {
  durationTicks: TimeTicks;
  mood: string[];
  wantsSmooth: boolean;
  wantsParticles: boolean;
  headline: string;
  kicker: string;
  subline: string;
  structure: SceneRole[];
  accent: string;
}

const MOOD_WORDS = ["elegant", "premium", "modern", "bold", "calm", "playful", "cinematic", "minimal", "energetic", "luxury", "technical", "editorial"];
const ACCENTS: [RegExp, string][] = [
  [/orange|amber|warm/, "#ff9f43"], [/green|mint|fresh/, "#34c98e"],
  [/red|crimson/, "#ff5c5c"], [/pink|rose/, "#ff7ac8"],
  [/purple|violet/, "#9d7bff"], [/cyan|teal/, "#3fd4d4"],
  [/gold|yellow/, "#ffd24d"], [/blue|electric|tech/, "#4f8cff"],
];

export function parseBrief(brief: string): ParsedBrief {
  const b = brief.toLowerCase();
  const durM = b.match(/(\d+)[\s-]*(?:seconds?|secs?|giây|s\b)/);
  const durationTicks = ticks.fromSeconds(durM ? Math.min(60, Math.max(3, Number(durM[1]))) : 12) as TimeTicks;

  const mood = MOOD_WORDS.filter((w) => b.includes(w));
  const wantsSmooth = /smooth|elegant|premium|calm|mượt|nhẹ/.test(b);
  const wantsParticles = /particle|confetti|burst|spark/.test(b);

  // quoted text wins; else the app name; else a generic placeholder
  const quoted = brief.match(/["'“”]([^"'“”]{2,60})["'“”]/);
  const headline = quoted?.[1] ?? (/aiedit/i.test(b) ? "AIEdit" : "MOTION");
  const kicker = /aiedit/i.test(b) ? "A I E D I T" : "";
  const subline = /aiedit/i.test(b) ? "trình dựng video AI-native" : "";

  const structure: SceneRole[] = /intro|opening|title/.test(b) || durM === null
    ? ["hook", "body", "cta"]
    : ["hook", "cta"];

  let accent = "#4f8cff";
  for (const [re, hex] of ACCENTS) { if (re.test(b)) { accent = hex; break; } }

  return { durationTicks, mood, wantsSmooth, wantsParticles, headline, kicker, subline, structure, accent };
}

// ---------------------------------------------------------------------------
// HeuristicDirector — deterministic, offline, knowledge-guided
// ---------------------------------------------------------------------------

export class HeuristicDirector implements MotionDirector {
  id = "heuristic-director";

  async direct(_ctx: AgentContext, brief: string, deps: DirectorDeps = {}): Promise<MotionDesignBlueprint> {
    const p = parseBrief(brief);
    const hits = deps.knowledge ?? await searchKnowledge(brief, { limit: 5 });
    const doctrine = deps.doctrine ?? resolveSkills({ text: brief, stage: "planning" }, { limit: 3 });

    // creative memory + pinned references bias the brief — only when the
    // brief itself doesn't already say so (explicit asks beat learned taste)
    if (deps.memory) {
      const briefNamedColor = ACCENTS.some(([re]) => re.test(brief.toLowerCase()));
      if (!briefNamedColor && deps.memory.accentBias[0]) p.accent = deps.memory.accentBias[0];
      const topMoods = Object.entries(deps.memory.moodBias).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([m]) => m);
      for (const m of topMoods) if (!p.mood.includes(m)) p.mood.push(m);
      if (deps.memory.prefersSprings === false) p.wantsSmooth = true;
    }
    if (deps.hints) {
      if (!deps.memory?.accentBias[0] && deps.hints.palette[0] && !ACCENTS.some(([re]) => re.test(brief.toLowerCase()))) {
        p.accent = deps.hints.palette[0]!;
      }
      for (const s of deps.hints.styles) if (!p.mood.includes(s) && p.mood.length < 4) p.mood.push(s);
    }

    // scene split of the requested duration: hook 30% / body 40% / cta 30%
    const share = p.structure.length === 3 ? [0.3, 0.4, 0.3] : [0.5, 0.5];
    const scenes: BlueprintScene[] = [];
    const texts = [p.headline, p.headline, p.headline];
    const skillFor = (role: SceneRole, i: number): string => {
      if (role === "hook") return "title-card";
      if (role === "cta") return "logo-reveal";
      return "kinetic-type";
    };
    p.structure.forEach((role, i) => {
      const skillId = skillFor(role, i);
      const durationTicks = Math.round(p.durationTicks * share[i]!) as TimeTicks;
      const params: Record<string, unknown> = {};
      if (skillId === "title-card") {
        params["headline"] = texts[i]!;
        if (p.kicker) params["kicker"] = p.kicker;
      } else if (skillId === "kinetic-type") {
        params["text"] = texts[i]!;
        params["selector"] = "chars";
        params["rotation"] = p.wantsSmooth ? 0.1 : 0.2;
      } else if (skillId === "logo-reveal") {
        params["wordmark"] = texts[i]!;
        params["particles"] = true;
      }
      if (skillId === "title-card" && p.subline) params["subline"] = p.subline;
      scenes.push({ role, skillId, params, durationTicks });
    });
    if (p.wantsParticles) {
      scenes.splice(1, 0, {
        role: "body", skillId: "particle-burst",
        params: { direction: "radial", durationSec: 2.5 },
        durationTicks: ticks.fromSeconds(2.5) as TimeTicks,
      });
    }

    const topKnowledge = hits.slice(0, 3).map((h) => h.entry.concept);
    const raw: MotionDesignBlueprint = {
      brief,
      concept: `${p.mood.join(" ") || "clean"} ${p.structure.join("→")} piece led by "${p.headline}"`,
      style: p.wantsSmooth ? "premium kinetic type on dark" : "dynamic kinetic type",
      mood: p.mood.length ? p.mood : ["modern"],
      palette: { base: "#0e1116", accent: p.accent, muted: "#9db8e8" },
      typography: { face: "sans-serif", headlineScale: 0.12 },
      scenes,
      transitions: { type: "fade", durationTicks: ticks.fromSeconds(p.wantsSmooth ? 0.4 : 0.25) as TimeTicks },
      sound: { notes: p.wantsSmooth ? "soft riser into each reveal" : "accented hits on landings" },
      rationale: `doctrine: ${doctrine.map((d) => d.id).join("+") || "none"} · knowledge: ${topKnowledge.join(" · ") || "baseline"} — structure ${p.structure.join("→")}, ${scenes.length} scenes`,
    };
    const applied = enforceSkillPack(raw, deps.skillPack);
    applied.bp.rationale += applied.notes.length
      ? ` · skill-pack "${deps.skillPack!.name}": ${applied.notes.slice(0, 6).join("; ")}`
      : "";
    return applied.bp;
  }
}

// ---------------------------------------------------------------------------
// LLMDirector — model emits blueprint JSON, coerced + repaired
// ---------------------------------------------------------------------------

export const BLUEPRINT_SCHEMA = `Reply with JSON only:
{"concept":"<one sentence>","style":"<style language>","mood":["<word>"],"palette":{"base":"#hex","accent":"#hex","muted":"#hex"},"typography":{"face":"sans-serif","headlineScale":0.12},"scenes":[{"role":"hook"|"body"|"cta","skillId":"<skill id>","params":{...},"durationTicks":<int>}],"transitions":{"type":"fade"|"dip-black","durationTicks":<int>},"sound":{"notes":"<sound design direction>"},"rationale":"<why, ≤300 chars>"}
Rules: 90000 ticks = 1s. Only use skillIds from the provided catalog with their documented params. palette colors must be hex.`;

export class LLMDirector implements MotionDirector {
  id = "llm-director";
  constructor(private model: ModelClient, private maxRepairs = 2) {}

  async direct(ctx: AgentContext, brief: string, deps: DirectorDeps = {}): Promise<MotionDesignBlueprint> {
    const hits = deps.knowledge ?? await searchKnowledge(brief, { limit: 6 });
    const doctrine = deps.doctrine ?? resolveSkills({ text: brief, stage: "planning" }, { limit: 3 });
    const catalog = Object.values(MOTION_SKILLS).map((s) => ({
      id: s.id, name: s.name, capabilities: s.capabilities,
      params: Object.fromEntries(Object.entries(s.params).map(([k, p]) => [k, { type: p.type, default: p.default, enum: p.enum, min: p.min, max: p.max }])),
      timing: s.timingConstraints, example: s.example,
    }));
    const knowledge = hits.map((h) => ({ concept: h.entry.concept, when: h.entry.when, whenNot: h.entry.whenNot, params: h.entry.params }));
    const pack = deps.skillPack;
    const allowedCatalog = pack?.skills?.length
      ? catalog.filter((s) => pack.skills!.includes(s.id))
      : catalog;
    const packCtx = pack
      ? `\n\nActive SkillPack "${pack.name}":\n${JSON.stringify({
          palette: pack.palette, typography: pack.typography,
          transitions: pack.transitions, pacing: pack.pacing,
          paramDefaults: pack.paramDefaults,
        })}\nCreative principles:\n${(pack.principles ?? []).map((pr) => `- ${pr}`).join("\n")}\nUse ONLY the filtered skill catalog; the pack's tokens are enforced after your reply regardless — align your choices with it.`
      : "";
    const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
      { role: "system", content: "You are a motion design director. Output only the JSON blueprint described." },
      { role: "user", content: `Brief: ${brief}\n\nSkill catalog:\n${JSON.stringify(allowedCatalog)}\n\nRelevant knowledge:\n${JSON.stringify(knowledge)}\n\nMotion doctrine to apply:\n${skillContext(doctrine)}\n\n${deps.memory ? `User taste profile (biases, brief wins on conflict): ${JSON.stringify(deps.memory)}\n\n` : ""}${deps.hints ? `Pinned reference hints: ${JSON.stringify(deps.hints)}\n\n` : ""}${packCtx}${BLUEPRINT_SCHEMA}` },
    ];

    let lastErr = "";
    for (let attempt = 0; attempt <= this.maxRepairs; attempt++) {
      const raw = await this.model.chat(messages);
      const jsonText = raw.match(/\{[\s\S]*\}/)?.[0] ?? raw;
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(jsonText); } catch { lastErr = "not JSON"; messages.push({ role: "user", content: "Reply was not valid JSON — output the schema only." }); continue; }
      const coerced = coerceBlueprint(parsed, brief);
      const applied = enforceSkillPack(coerced, pack);
      applied.bp.rationale += applied.notes.length
        ? ` · skill-pack "${pack!.name}": ${applied.notes.slice(0, 6).join("; ")}`
        : "";
      const err = validateBlueprint(applied.bp);
      if (!err) return applied.bp;
      lastErr = err;
      messages.push({ role: "user", content: `Invalid blueprint: ${lastErr}. Fix it.` });
    }
    throw new Error(`LLM director exhausted repairs: ${lastErr}`);
  }
}

export function coerceBlueprint(raw: Record<string, unknown>, brief: string): MotionDesignBlueprint {
  const p = parseBrief(brief);
  const pal = (raw["palette"] ?? {}) as Record<string, unknown>;
  const tr = (raw["transitions"] ?? {}) as Record<string, unknown>;
  const ty = (raw["typography"] ?? {}) as Record<string, unknown>;
  const so = (raw["sound"] ?? {}) as Record<string, unknown>;
  const scenes = (Array.isArray(raw["scenes"]) ? raw["scenes"] : []).map((s): BlueprintScene => {
    const o = (s ?? {}) as Record<string, unknown>;
    return {
      role: (["hook", "body", "cta"].includes(String(o["role"])) ? o["role"] : "body") as SceneRole,
      skillId: String(o["skillId"] ?? ""),
      params: (typeof o["params"] === "object" && o["params"] ? o["params"] : {}) as Record<string, unknown>,
      durationTicks: Math.max(1, Math.round(Number(o["durationTicks"]) || 0)) as TimeTicks,
    };
  });
  return {
    brief,
    concept: String(raw["concept"] ?? p.headline).slice(0, 200),
    style: String(raw["style"] ?? "").slice(0, 120) || "kinetic type on dark",
    mood: Array.isArray(raw["mood"]) ? (raw["mood"] as unknown[]).map(String).slice(0, 8) : p.mood,
    palette: {
      base: String(pal["base"] ?? "#0e1116"),
      accent: String(pal["accent"] ?? p.accent),
      muted: String(pal["muted"] ?? "#9db8e8"),
    },
    typography: {
      face: String(ty["face"] ?? "sans-serif"),
      headlineScale: Math.min(0.3, Math.max(0.05, Number(ty["headlineScale"]) || 0.12)),
    },
    scenes,
    transitions: {
      type: String(tr["type"]) === "dip-black" ? "dip-black" : "fade",
      durationTicks: Math.max(0, Math.round(Number(tr["durationTicks"]) || 0)) as TimeTicks,
    },
    sound: { notes: String(so["notes"] ?? "").slice(0, 200) },
    rationale: String(raw["rationale"] ?? "").slice(0, 400),
  };
}
