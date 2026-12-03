/**
 * gen-video.mts — build a real .aiedit.json project from a spec JSON.
 *
 * Usage (from packages/assets):
 *   ../../node_modules/.pnpm/node_modules/.bin/vite-node scripts/gen-video.mts <spec.json> [out.aiedit.json]
 *
 * The spec is a small JSON describing scenes (motion presets), SFX hits,
 * A/B transitions and a music bed. Everything is materialized through the
 * same ops/presets the app uses — nothing is faked.
 *
 * Spec shape:
 * {
 *   "width": 1920, "height": 1080, "fps": 30,
 *   "music": "pk_pad_ambient",      // builtin pack audio id (optional)
 *   "musicGain": 0.45,              // music clip gain 0..1 (optional)
 *   "scenes": [
 *     { "preset": "title-slam",     // motion preset id (see presets.ts)
 *       "params": { "text": "HELLO" },
 *       "transition": { "presentation": "crossfade", "duration": 0.5 },  // optional A/B from prev clip
 *       "sfx": "pk_impact" },       // optional builtin sfx at scene start
 *     ...
 *   ]
 * }
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
    applyOps, createProject, deserializeProject, findClip, lintProject,
    newId, serializeProject, timelineEnd, ticks,
    type Op, type Project, type TimeTicks,
} from "@aiedit/core";
import { builtinPack } from "../src/pack.js";
import { insertOpsFor } from "../src/ops.js";
import { loopFillOps } from "../src/audioops.js";
import { findPreset, paramValues } from "../src/presets.js";

interface SpecScene {
    preset: string;
    params?: Record<string, number | string>;
    transition?: { presentation?: string; timing?: string; duration?: number };
    sfx?: string;
}
interface Spec {
    width?: number; height?: number; fps?: number;
    music?: string; musicGain?: number;
    scenes: SpecScene[];
}

const specPath = process.argv[2];
if (!specPath) {
    console.error("usage: vite-node scripts/gen-video.mts <spec.json> [out.aiedit.json]");
    process.exit(1);
}
const spec = JSON.parse(readFileSync(specPath, "utf8")) as Spec;
const outPath = process.argv[3]
    ?? resolve(process.cwd(), basename(specPath).replace(/\.[^.]+$/, "") + ".aiedit.json");

const pack = new Map(builtinPack().map((a) => [a.id, a]));
let project: Project = createProject({
    width: spec.width ?? 1920, height: spec.height ?? 1080, fps: spec.fps ?? 30,
});

const apply = (ops: Op[]): void => {
    project = applyOps(project, ops).next;
};

const log: string[] = [];
let cursor = 0 as TimeTicks;

for (const [idx, s] of spec.scenes.entries()) {
    const preset = findPreset(s.preset);
    if (!preset) { console.error(`scene ${idx}: unknown preset "${s.preset}"`); process.exit(1); }
    if (preset.target !== "scene") { console.error(`scene ${idx}: preset "${s.preset}" targets ${preset.target} — only scene presets compose a timeline`); process.exit(1); }

    const res = preset.build({ project, at: cursor, params: paramValues(preset, s.params ?? {}), newId });
    if ("error" in res) { console.error(`scene ${idx} (${s.preset}): ${res.error}`); process.exit(1); }
    apply(res.ops);
    const clipId = res.clipIds[0]!;
    const loc = findClip(project, clipId)!;
    cursor = (loc.clip.start + loc.clip.duration) as TimeTicks;
    log.push(`  ${idx + 1}. ${res.summary}  →  clip ${clipId}`);

    if (s.transition) {
        const tr = findPreset("ab-transition")!;
        const tres = tr.build({
            project, at: cursor, targetClipId: clipId,
            params: paramValues(tr, {
                presentation: s.transition.presentation ?? "crossfade",
                timing: s.transition.timing ?? "ease-in-out",
                duration: s.transition.duration ?? 0.5,
            }),
            newId,
        });
        if ("error" in tres) log.push(`     ! transition skipped: ${tres.error}`);
        else { apply(tres.ops); log.push(`     + ${tres.summary}`); }
    }

    if (s.sfx) {
        const a = pack.get(s.sfx);
        if (!a) { console.error(`scene ${idx}: unknown sfx "${s.sfx}"`); process.exit(1); }
        const ins = insertOpsFor(project, a, { at: loc.clip.start });
        if (ins.ok) { apply(ins.ops); log.push(`     + sfx ${s.sfx}`); }
        else log.push(`     ! sfx skipped: ${ins.error}`);
    }
}

// music bed: insert at 0, set gain, loop to timeline end
if (spec.music) {
    const a = pack.get(spec.music);
    if (!a) { console.error(`unknown music "${spec.music}"`); process.exit(1); }
    const ins = insertOpsFor(project, a, { at: 0 as TimeTicks });
    if (ins.ok) {
        apply(ins.ops);
        const end = timelineEnd(project);
        apply([
            { type: "clip.set", clipId: ins.clipId, patch: { gain: spec.musicGain ?? 0.45 } },
            ...loopFillOps(project, ins.clipId, end, newId),
        ]);
        log.push(`  music ${spec.music} looped → ${ticks.toSeconds(end).toFixed(1)}s @gain ${spec.musicGain ?? 0.45}`);
    } else log.push(`  ! music skipped: ${ins.error}`);
}

const json = serializeProject(project);

// self-check: file must round-trip through the app's own deserializer + lint
const back = deserializeProject(json);
const issues = lintProject(back);
writeFileSync(outPath, json, "utf8");

console.log(`\nvideo spec: ${spec.scenes.length} scenes → ${ticks.toSeconds(timelineEnd(project)).toFixed(1)}s @ ${project.settings.width}x${project.settings.height}`);
console.log(log.join("\n"));
console.log(`lint: ${issues.length ? issues.map((i) => `${i.severity}:${i.message}`).join("; ") : "clean"}`);
console.log(`\nwrote ${outPath}`);
