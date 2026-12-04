import {
  createTrack, makeScene, makeSceneClip, newId,
  type Op, type Project, type TimeTicks,
} from "@aiedit/core";
import { runSkill } from "./skills/registry.js";
import { clampSceneDuration } from "./blueprint/validate.js";
import type { MotionDesignBlueprint } from "./blueprint/types.js";

/**
 * blueprintToOps — deterministic compilation of a MotionDesignBlueprint
 * into ops. Mirrors planToOps' contract: one op batch = one undo step,
 * dedicated AI track, never touches user content.
 */
export interface BlueprintCompileResult {
  ops: Op[];
  warnings: string[];
  sceneIds: string[];
  clipIds: string[];
  trackId: string;
}

export function blueprintToOps(
  project: Project,
  bp: MotionDesignBlueprint,
  idGen: (p: string) => string = newId,
): BlueprintCompileResult {
  const ops: Op[] = [];
  const warnings: string[] = [];
  const sceneIds: string[] = [];
  const clipIds: string[] = [];

  const track = createTrack("video", `AI-M${project.tracks.filter((t) => t.kind === "video").length + 1}`, idGen("track"));
  ops.push({ type: "track.add", track });
  const skillCtx = {
    width: project.settings.width,
    height: project.settings.height,
    palette: bp.palette,
    idGen,
  };

  let cursor = 0 as TimeTicks;
  for (const [i, sc] of bp.scenes.entries()) {
    const clamped = clampSceneDuration(sc.skillId, sc.durationTicks);
    if (clamped !== sc.durationTicks) {
      warnings.push(`scene ${i}: duration clamped to ${(clamped / 90_000).toFixed(1)}s by ${sc.skillId} constraints`);
    }
    const r = runSkill(sc.skillId, sc.params, skillCtx);
    if (!r.ok) { warnings.push(`scene ${i} (${sc.skillId}): ${r.error} — skipped`); continue; }
    const scene = makeScene({ id: idGen("scene"), name: `${bp.style} · ${sc.role}`, duration: r.recipe.durationTicks });
    scene.elements = r.recipe.elements;
    const clip = makeSceneClip({ id: idGen("clip"), sceneId: scene.id, start: cursor, duration: r.recipe.durationTicks });
    if (bp.transitions.durationTicks > 0) {
      clip.transitions = {
        in: { type: bp.transitions.type, duration: bp.transitions.durationTicks },
        out: { type: bp.transitions.type, duration: bp.transitions.durationTicks },
      };
    }
    sceneIds.push(scene.id);
    clipIds.push(clip.id);
    ops.push({ type: "scene.upsert", scene }, { type: "clip.add", trackId: track.id, clip });
    cursor += r.recipe.durationTicks;
  }

  // lift the AI motion track above user tracks (index 0 = topmost)
  ops.push({ type: "track.reorder", trackId: track.id, index: 0 });

  return { ops, warnings, sceneIds, clipIds, trackId: track.id };
}
