import { createProject, Dispatcher, newId, validateOps, type Project } from "@aiedit/core";
import { blueprintToOps } from "../compile.js";
import { validateBlueprint } from "../blueprint/validate.js";
import { critiqueMotion, planMotionRevision } from "../critic/critic.js";
import type { MotionDesignBlueprint } from "../blueprint/types.js";
import type { BenchmarkReport, EvalExample, PairwiseVerdict, RunResult, RunScores } from "./types.js";

/**
 * Benchmark harness — runs the real pipeline headlessly per example:
 * direct → validate → compile → dispatch → critique → auto-revise.
 * Scores are computed from actual artifacts, not vibes.
 */

export interface DirectorLike {
  id: string;
  direct(brief: string): Promise<MotionDesignBlueprint>;
}

function coverage(expected: string[] | undefined, got: string[]): number {
  if (!expected?.length) return 1;
  const gotSet = new Set(got.map((s) => s.toLowerCase()));
  const hit = expected.filter((e) => gotSet.has(e.toLowerCase())).length;
  return hit / expected.length;
}

export function scoreRun(ex: EvalExample, blueprint: MotionDesignBlueprint | null, issues: { severity: string; autoFixable: boolean }[], fixed: number, opsValid: boolean): RunScores {
  const technicalValidity = blueprint && opsValid ? 1 : 0;
  const moodScore = coverage(ex.expected?.mood, blueprint?.mood ?? []);
  const sceneScore = ex.expected?.minScenes
    ? Math.min(1, (blueprint?.scenes.length ?? 0) / ex.expected.minScenes)
    : 1;
  const skillScore = coverage(ex.expected?.mustContainSkill, blueprint?.scenes.map((s) => s.skillId) ?? []);
  const briefAlignment = (moodScore + sceneScore + skillScore) / 3;

  const errors = issues.filter((i) => i.severity === "error").length;
  const warns = issues.filter((i) => i.severity === "warn").length;
  const motionQuality = Math.max(0, 1 - errors - 0.25 * warns);

  const fixable = issues.filter((i) => i.autoFixable).length;
  const revisionSuccess = fixable === 0 ? 1 : fixed / fixable;

  return {
    technicalValidity,
    briefAlignment: +briefAlignment.toFixed(3),
    motionQuality: +motionQuality.toFixed(3),
    revisionSuccess: +revisionSuccess.toFixed(3),
  };
}

/** Run one example through the pipeline on a fresh project. */
export async function runExample(
  ex: EvalExample,
  director: DirectorLike,
  makeProject: () => Project = () => createProject(),
): Promise<RunResult> {
  const project = makeProject();
  const dispatcher = new Dispatcher(project);
  try {
    const blueprint = await director.direct(ex.brief);
    const bpErr = validateBlueprint(blueprint);
    if (bpErr) {
      return {
        exampleId: ex.id, ok: false, error: `invalid blueprint: ${bpErr}`,
        sceneCount: 0, issues: [], fixed: 0,
        scores: scoreRun(ex, blueprint, [], 0, false),
      };
    }
    const compiled = blueprintToOps(project, blueprint, newId);
    const check = validateOps(project, compiled.ops);
    if (!check.ok) {
      return {
        exampleId: ex.id, ok: false, error: `invalid ops: ${check.issues[0]?.message}`,
        blueprint, sceneCount: compiled.sceneIds.length, issues: [], fixed: 0,
        scores: scoreRun(ex, blueprint, [], 0, false),
      };
    }
    dispatcher.dispatch(compiled.ops, `bench:${ex.id}`);

    const scenes = dispatcher.project.scenes ?? {};
    const pairs = compiled.sceneIds
      .map((id) => ({ sceneId: id, scene: scenes[id] }))
      .filter((p): p is { sceneId: string; scene: NonNullable<typeof p.scene> } => Boolean(p.scene));
    const critique = critiqueMotion(pairs, {
      width: project.settings.width, height: project.settings.height,
      palette: blueprint.palette,
    });

    const fixable = critique.issues.filter((i) => i.autoFixable);
    const revision = planMotionRevision(dispatcher.project, fixable);
    const fixCheck = validateOps(dispatcher.project, revision.ops);
    let fixed = 0;
    if (fixCheck.ok) {
      dispatcher.dispatch(revision.ops, `bench:${ex.id}:rev`);
      fixed = revision.ops.length;
    }

    return {
      exampleId: ex.id, ok: true,
      blueprint, sceneCount: compiled.sceneIds.length,
      issues: critique.issues, fixed,
      scores: scoreRun(ex, blueprint, critique.issues, fixed, true),
    };
  } catch (e) {
    return {
      exampleId: ex.id, ok: false, error: e instanceof Error ? e.message : String(e),
      sceneCount: 0, issues: [], fixed: 0,
      scores: { technicalValidity: 0, briefAlignment: 0, motionQuality: 0, revisionSuccess: 0 },
    };
  }
}

/** Run a whole dataset (usually the eval split) and aggregate. */
export async function runBenchmark(
  examples: EvalExample[],
  director: DirectorLike,
  makeProject?: () => Project,
): Promise<BenchmarkReport> {
  const runs: RunResult[] = [];
  for (const ex of examples) runs.push(await runExample(ex, director, makeProject));
  const n = Math.max(1, runs.length);
  const avg = (k: keyof RunScores) => +(runs.reduce((a, r) => a + r.scores[k], 0) / n).toFixed(3);
  return {
    runs,
    aggregate: {
      count: runs.length,
      technicalValidity: avg("technicalValidity"),
      briefAlignment: avg("briefAlignment"),
      motionQuality: avg("motionQuality"),
      revisionSuccess: avg("revisionSuccess"),
    },
  };
}

/** Pairwise comparison between two run results — per-dimension verdict. */
export function compareRuns(a: RunResult, b: RunResult): PairwiseVerdict {
  const dims = {} as Record<keyof RunScores, 1 | 0 | -1>;
  let margin = 0;
  for (const k of Object.keys(a.scores) as (keyof RunScores)[]) {
    const d = Math.sign(a.scores[k] - b.scores[k]) as 1 | 0 | -1;
    dims[k] = d;
    margin += d;
  }
  return {
    winnerId: margin >= 0 ? a.exampleId : b.exampleId,
    loserId: margin >= 0 ? b.exampleId : a.exampleId,
    margin: Math.abs(margin),
    dimensions: dims,
  };
}
