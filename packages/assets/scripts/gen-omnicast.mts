/**
 * gen-omnicast.mts — bespoke director script for the OmniCast promo video.
 *
 * Real research baked in (from the live site):
 *   tagline  "One upload. Every channel, on schedule"
 *   product  uploads ONE video → relay publishes to YouTube/TikTok/Instagram/
 *            Facebook on schedule; retries, quotas, history "handled by the
 *            station, not by you"
 *   features Upload once · Set the airtime · Self-healing send ·
 *            Quota governor · Broadcast log · Encrypted channel auth
 *   brand    broadcast metaphor (TX-FEED, ON AIR, CH-01..04, broadcast day),
 *            dark #17130f/#211d18 bg, orange #e04e14 accent, #f4f1ec text,
 *            #a8a29e muted, monospace station labels
 *   shots    real Chrome-headless screenshots at /gen/omni-*.png
 *
 * Usage (from packages/assets):
 *   ../../node_modules/.pnpm/node_modules/.bin/vite-node scripts/gen-omnicast.mts [out.aiedit.json]
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
    applyOps, createTrack, createProject, deserializeProject, findClip, lintProject,
    makeScene, makeSceneClip, makeSceneTextElement, makeShapeElement, newId,
    serializeProject, ticks, DEFAULT_TRANSFORM,
    type EaseSpec, type Keyframed, type MediaAsset, type Op, type Project,
    type Scene, type TimeTicks, type TrackTransition, type Transform,
} from "@aiedit/core";
import { builtinPack } from "../src/pack.js";
import { insertOpsFor, mediaAssetIdFor, type CreativeAsset } from "../src/index.js";
import { loopFillOps } from "../src/audioops.js";
import { findPreset, paramValues } from "../src/presets.js";

const S = 90_000;
const sec = (n: number): TimeTicks => Math.round(n * S) as TimeTicks;

const ORANGE = "#e04e14";
const BG = "#17130f";
const INK = "#f4f1ec";
const MUTED = "#a8a29e";
const CARD = "#211d18";
const MONO = "monospace";

const EASES: Record<string, () => EaseSpec> = {
    linear: () => ({ kind: "linear" }),
    hold: () => ({ kind: "hold" }),
    spring: () => ({ kind: "spring", stiffness: 180, damping: 14 }),
    out: () => ({ kind: "bezier", cx1: 0.16, cy1: 1, cx2: 0.3, cy2: 1 }),
    io: () => ({ kind: "bezier", cx1: 0.65, cy1: 0, cx2: 0.35, cy2: 1 }),
    back: () => ({ kind: "bezier", cx1: 0.34, cy1: 1.56, cx2: 0.64, cy2: 1 }),
};
const ease = (n: string): EaseSpec => (EASES[n] ?? EASES["out"]!)();
const kf = (keys: Array<[TimeTicks, Partial<Transform>, string]>): Keyframed<Transform> => ({
    keys: keys.map(([at, patch, e]) => ({ at, ease: ease(e), value: { ...DEFAULT_TRANSFORM, ...patch } })),
});
const tr = (patch: Partial<Transform>): Keyframed<Transform> => ({ static: { ...DEFAULT_TRANSFORM, ...patch } });

// ---------------------------------------------------------------------------

let project: Project = createProject({ width: 1920, height: 1080, fps: 30 });
const W = 1920, H = 1080;
const vTrack = createTrack("video", "Program", newId("track"));
const aMusic = createTrack("audio", "Music", newId("track"));
const aSfx = createTrack("audio", "SFX", newId("track"));

const log: string[] = [];
const apply = (ops: Op[]): void => { project = applyOps(project, ops).next; };
apply([{ type: "track.add", track: vTrack }, { type: "track.add", track: aMusic }, { type: "track.add", track: aSfx }]);

let cursor = 0 as TimeTicks;

/** emit a scene clip on the main track at cursor; returns clip id. */
function emit(scene: Scene): string {
    const clip = makeSceneClip({ id: newId("clip"), sceneId: scene.id, start: cursor, duration: scene.duration });
    apply([{ type: "scene.upsert", scene }, { type: "clip.add", trackId: vTrack.id, clip }]);
    cursor = (clip.start + clip.duration) as TimeTicks;
    return clip.id;
}

/** A/B transition pairing `clipId` with the previous clip on the track. */
function transition(clipId: string, presentation = "crossfade", duration = 0.5): void {
    const p = findPreset("ab-transition")!;
    const r = p.build({ project, at: cursor, targetClipId: clipId,
        params: paramValues(p, { presentation, timing: "ease-in-out", duration }), newId });
    if ("error" in r) log.push(`     ! ${presentation} skipped: ${r.error}`);
    else apply(r.ops);
}

/** pack sfx at an absolute time on the SFX track. */
const packById = new Map(builtinPack().map((a) => [a.id, a]));
function sfx(id: string, at: TimeTicks, gain = 1): void {
    const a = packById.get(id);
    if (!a) { log.push(`     ! no sfx ${id}`); return; }
    const ins = insertOpsFor(project, a, { at, trackId: aSfx.id });
    if (!ins.ok) { log.push(`     ! sfx ${id}: ${ins.error}`); return; }
    apply(ins.ops);
    if (gain !== 1) apply([{ type: "clip.set", clipId: ins.clipId, patch: { gain } }]);
    log.push(`     + ${id} @${ticks.toSeconds(at).toFixed(1)}s`);
}

const imageAsset = (id: string, name: string, url: string): MediaAsset => ({
    id, name, kind: "image", sourceUrl: url,
});

const bg = (dur: TimeTicks) => makeShapeElement({
    name: "bg", shape: "rect", fill: BG, w: W + 200, h: H + 200, start: 0 as TimeTicks, end: dur,
});

// ============================ ACT 1 — HOOK (0–4.5s) ============================

function sceneSignalHook(): Scene {
    const dur = sec(4.5);
    const scene = makeScene({ id: newId("scene"), name: "Signal hook", duration: dur });
    scene.elements.push(bg(dur));

    // broadcast pulses — expanding discs reading as a transmission
    for (let r = 0; r < 3; r++) {
        const d = (r * sec(0.22)) as TimeTicks, win = dur - d;
        scene.elements.push(makeShapeElement({
            name: `pulse${r}`, shape: "ellipse", fill: ORANGE, w: 1500, h: 1500, start: d, end: dur,
            transform: kf([[0, { scaleX: 0.06, scaleY: 0.06, opacity: 0.55 }, "out"],
                [win - 1, { scaleX: 1.35, scaleY: 1.35, opacity: 0 }, "linear"]]),
        }));
    }

    // scanline sweep
    const scanWin = dur;
    scene.elements.push(makeShapeElement({
        name: "scan", shape: "rect", fill: ORANGE, w: 5, h: H, start: 0 as TimeTicks, end: dur,
        transform: kf([[0, { x: -W / 2, opacity: 0.7 }, "io"], [sec(1.5), { x: W / 2, opacity: 0 }, "linear"],
            [scanWin - 1, { x: W / 2, opacity: 0 }, "linear"]]),
    }));

    // station chrome
    scene.elements.push(makeSceneTextElement({
        name: "tx", content: "TX-FEED · CAM-01", start: sec(0.4) as TimeTicks, end: dur,
        style: { fontFamily: MONO, fontSize: 30, color: MUTED, align: "left" },
        transform: kf([[0, { x: -W * 0.38, y: -H * 0.4, opacity: 0 }, "out"], [sec(0.5), { x: -W * 0.38, y: -H * 0.4, opacity: 1 }, "linear"]]),
    }));
    scene.elements.push(makeSceneTextElement({
        name: "rec", content: "● REC", start: sec(0.6) as TimeTicks, end: dur,
        style: { fontFamily: MONO, fontSize: 30, color: ORANGE, align: "right" },
        transform: kf([[0, { x: W * 0.38, y: -H * 0.4, opacity: 0 }, "out"], [sec(0.5), { x: W * 0.38, y: -H * 0.4, opacity: 1 }, "linear"]]),
    }));

    // headline slam
    const hit = sec(1.9), hitWin = dur - hit;
    scene.elements.push(makeSceneTextElement({
        name: "hit", content: "ONE UPLOAD", start: hit, end: dur,
        style: { fontFamily: "sans-serif", fontSize: 190, color: INK, align: "center" },
        transform: kf([[0, { scaleX: 2.4, scaleY: 2.4, opacity: 0 }, "out"], [sec(0.28), { scaleX: 1, scaleY: 1, opacity: 1 }, "hold"],
            [sec(0.34), { x: -12 }, "linear"], [sec(0.42), { x: 12 }, "linear"], [sec(0.52), { x: 0 }, "linear"],
            [hitWin - sec(0.4), { opacity: 1 }, "out"], [hitWin - 1, { opacity: 0 }, "linear"]]),
    }));

    // tagline drift up
    const tag = sec(2.7), tagWin = dur - tag;
    scene.elements.push(makeSceneTextElement({
        name: "tag", content: "EVERY CHANNEL · ON SCHEDULE", start: tag, end: dur,
        style: { fontFamily: MONO, fontSize: 42, color: ORANGE, align: "center" },
        transform: kf([[0, { y: 120, opacity: 0 }, "out"], [sec(0.6), { y: 70, opacity: 1 }, "linear"],
            [tagWin - 1, { y: 70, opacity: 1 }, "linear"]]),
    }));
    return scene;
}

// ============================ ACT 3 — SCREENSHOT SHOTS ============================

interface ShotOpts {
    assetId: string; name: string; dur: number;
    zoomFrom: number; zoomTo: number; panX: number;
    caption: string; capMono: string;
}
function sceneShot(o: ShotOpts): Scene {
    const dur = sec(o.dur);
    const scene = makeScene({ id: newId("scene"), name: o.name, duration: dur });
    scene.elements.push(bg(dur));

    // the real screenshot — camera drifts/punches via element transform
    scene.elements.push({
        kind: "footage", id: newId("el"), name: "shot",
        assetId: o.assetId, sourceIn: 0 as TimeTicks, sourceOut: dur, speed: 1,
        start: 0 as TimeTicks, end: dur, enabled: true,
        transform: kf([[0, { scaleX: o.zoomFrom, scaleY: o.zoomFrom, x: o.panX < 0 ? -o.panX : 0, opacity: 0 }, "io"],
            [sec(0.5), { scaleX: o.zoomFrom, scaleY: o.zoomFrom, x: o.panX < 0 ? -o.panX : 0, opacity: 1 }, "io"],
            [dur - 1, { scaleX: o.zoomTo, scaleY: o.zoomTo, x: o.panX, opacity: 1 }, "linear"]]),
    });

    // on-air bug
    const bug = sec(0.4), bugWin = dur - bug;
    scene.elements.push(makeSceneTextElement({
        name: "bug", content: "● ON AIR", start: bug, end: dur,
        style: { fontFamily: MONO, fontSize: 30, color: ORANGE, align: "right" },
        transform: kf([[0, { x: W * 0.38, y: -H * 0.4, opacity: 0 }, "out"], [sec(0.4), { x: W * 0.38, y: -H * 0.4, opacity: 1 }, "linear"],
            [bugWin - sec(0.4), { x: W * 0.38, y: -H * 0.4, opacity: 1 }, "out"], [bugWin - 1, { x: W * 0.38, y: -H * 0.4, opacity: 0 }, "linear"]]),
    }));

    // accent bar + VN caption lower-left
    const cap = sec(0.55), capWin = dur - cap;
    scene.elements.push(makeShapeElement({
        name: "capbar", shape: "rect", fill: ORANGE, w: 10, h: 110, start: cap, end: dur,
        transform: kf([[0, { x: -W * 0.36, y: H * 0.32, scaleY: 0, opacity: 0 }, "out"],
            [sec(0.35), { x: -W * 0.36, y: H * 0.32, scaleY: 1, opacity: 1 }, "linear"],
            [capWin - sec(0.35), { opacity: 1 }, "out"], [capWin - 1, { opacity: 0 }, "linear"]]),
    }));
    scene.elements.push(makeSceneTextElement({
        name: "cap", content: o.caption, start: cap, end: dur,
        style: { fontFamily: "sans-serif", fontSize: 54, color: INK, align: "left" },
        transform: kf([[0, { x: -W * 0.335, y: H * 0.30, opacity: 0 }, "out"],
            [sec(0.4), { x: -W * 0.335, y: H * 0.30, opacity: 1 }, "linear"],
            [capWin - sec(0.35), { x: -W * 0.335, y: H * 0.30, opacity: 1 }, "out"], [capWin - 1, { x: -W * 0.335, y: H * 0.30, opacity: 0 }, "linear"]]),
    }));
    const capMonoWin = dur - cap - sec(0.15);
    scene.elements.push(makeSceneTextElement({
        name: "capmono", content: o.capMono, start: (cap + sec(0.15)) as TimeTicks, end: dur,
        style: { fontFamily: MONO, fontSize: 30, color: MUTED, align: "left" },
        transform: kf([[0, { x: -W * 0.335, y: H * 0.37, opacity: 0 }, "out"],
            [sec(0.4), { x: -W * 0.335, y: H * 0.37, opacity: 1 }, "linear"],
            [capMonoWin - sec(0.5), { x: -W * 0.335, y: H * 0.37, opacity: 1 }, "out"], [capMonoWin - 1, { x: -W * 0.335, y: H * 0.37, opacity: 0 }, "linear"]]),
    }));
    return scene;
}

// ============================ ACT 5 — FINALE (8s) ============================

function sceneFinale(): Scene {
    const dur = sec(8);
    const scene = makeScene({ id: newId("scene"), name: "Finale", duration: dur });
    scene.elements.push(bg(dur));

    // logo mark — orange rounded square
    const logo = sec(0.25), logoWin = dur - logo;
    scene.elements.push(makeShapeElement({
        name: "logo", shape: "rect", fill: ORANGE, w: 190, h: 190, cornerRadius: 44, start: logo, end: dur,
        transform: kf([[0, { y: -190, scaleX: 0, scaleY: 0, opacity: 0 }, "back"],
            [sec(0.6), { y: -190, scaleX: 1, scaleY: 1, opacity: 1 }, "linear"],
            [logoWin - 1, { y: -190, opacity: 1 }, "linear"]]),
    }));

    // wordmark with per-char rise
    const wm = sec(0.7);
    const wordmark = makeSceneTextElement({
        name: "wordmark", content: "OMNICAST", start: wm, end: dur,
        style: { fontFamily: "sans-serif", fontSize: 150, color: INK, align: "center" },
        transform: tr({ y: 20 }),
    });
    wordmark.animators = [{ selector: "chars", range: [0, 0.5], animate: { y: 110, opacity: 0 } }];
    scene.elements.push(wordmark);

    scene.elements.push(makeSceneTextElement({
        name: "url", content: "omnicast.trunkynw2803.workers.dev", start: sec(1.6) as TimeTicks, end: dur,
        style: { fontFamily: MONO, fontSize: 44, color: MUTED, align: "center" },
        transform: kf([[0, { y: 165, opacity: 0 }, "out"], [sec(0.5), { y: 165, opacity: 1 }, "linear"]]),
    }));

    // CTA pill
    const cta = sec(2.3), ctaWin = dur - cta;
    scene.elements.push(makeShapeElement({
        name: "cta", shape: "rect", fill: ORANGE, w: 560, h: 118, cornerRadius: 59, start: cta, end: dur,
        transform: kf([[0, { y: 310, scaleX: 0.6, scaleY: 0.6, opacity: 0 }, "back"],
            [sec(0.55), { y: 310, scaleX: 1, scaleY: 1, opacity: 1 }, "linear"],
            [ctaWin - 1, { y: 310, opacity: 1 }, "linear"]]),
    }));
    const ctaTxtWin = dur - cta - sec(0.12);
    scene.elements.push(makeSceneTextElement({
        name: "ctatxt", content: "Start broadcasting", start: (cta + sec(0.12)) as TimeTicks, end: dur,
        style: { fontFamily: "sans-serif", fontSize: 54, color: "#ffffff", align: "center" },
        transform: kf([[0, { y: 302, opacity: 0 }, "out"], [sec(0.4), { y: 302, opacity: 1 }, "linear"],
            [ctaTxtWin - 1, { y: 302, opacity: 1 }, "linear"]]),
    }));

    // confetti burst behind the CTA
    scene.elements.push({
        kind: "emitter", id: newId("el"), name: "confetti",
        start: sec(2.3) as TimeTicks, end: dur, enabled: true,
        transform: tr({ y: -H * 0.3 }),
        particle: { rate: 90, lifetime: 2.4, speed: 480, spread: Math.PI, direction: Math.PI / 2, size: 8, color: ORANGE, gravity: 820 },
    });
    return scene;
}

// ---------------------------------------------------------------------------
// assemble
// ---------------------------------------------------------------------------

const c1 = emit(sceneSignalHook());
log.push(`1. signal-hook 4.5s`);
sfx("pk_riser", 0 as TimeTicks);
sfx("pk_impact", sec(1.9), 0.9);

const pk2 = findPreset("kinetic-chars")!;
const r2 = pk2.build({ project, at: cursor, params: paramValues(pk2, { text: "OMNICAST", fontSize: 210, color: INK, from: "rise" }), newId });
if ("error" in r2) throw new Error(r2.error);
apply(r2.ops);
const c2 = r2.clipIds[0]!;
cursor = (findClip(project, c2)!.clip.start + findClip(project, c2)!.clip.duration) as TimeTicks;
transition(c2, "dip-black", 0.6);
log.push(`2. kinetic-chars OMNICAST → ${c2}`);

const pk3 = findPreset("word-rise")!;
const r3 = pk3.build({ project, at: cursor, params: paramValues(pk3, { text: "One upload. Every channel, on schedule", fontSize: 86, color: INK, stagger: 120 }), newId });
if ("error" in r3) throw new Error(r3.error);
apply(r3.ops);
const c3 = r3.clipIds[0]!;
cursor = (findClip(project, c3)!.clip.start + findClip(project, c3)!.clip.duration) as TimeTicks;
transition(c3, "crossfade", 0.6);
sfx("pk_whoosh", sec(8));
log.push(`3. word-rise tagline → ${c3}`);

const shots: Array<{ file: string; id: string; dur: number; z0: number; z1: number; pan: number; cap: string; mono: string }> = [
    { file: "/gen/omni-hero.png", id: "omni_hero", dur: 5.5, z0: 1.0, z1: 1.09, pan: 0,
      cap: "Đăng một lần — phát sóng mọi kênh", mono: "YouTube · TikTok · Instagram · Facebook" },
    { file: "/gen/omni-compare.png", id: "omni_compare", dur: 5.5, z0: 1.12, z1: 1.12, pan: 60,
      cap: "Bốn lần upload thủ công — hay một cú click", mono: "1 upload · parallel relay" },
    { file: "/gen/omni-console.png", id: "omni_console", dur: 5, z0: 1.05, z1: 1.15, pan: 0,
      cap: "Trung tâm điều khiển — retry tự động", mono: "broadcast log · quota governor" },
];
for (const [i, s] of shots.entries()) {
    apply([{ type: "asset.add", asset: imageAsset(s.id, s.file, s.file) }]);
    const cid = emit(sceneShot({ assetId: s.id, name: s.file, dur: s.dur, zoomFrom: s.z0, zoomTo: s.z1, panX: s.pan, caption: s.cap, capMono: s.mono }));
    transition(cid, "crossfade", 0.5);
    log.push(`4${"abc"[i]}. shot ${s.file} ${s.dur}s → ${cid}`);
}
sfx("pk_whoosh", sec(12));
sfx("pk_click", sec(17.8), 0.8);
sfx("pk_whoosh", sec(23));

const pk7 = findPreset("stagger-cards")!;
const r7 = pk7.build({ project, at: cursor, params: paramValues(pk7, {
    t1: "Set the airtime", t2: "Self-healing send", t3: "Quota governor",
    card: CARD, textColor: INK }), newId });
if ("error" in r7) throw new Error(r7.error);
apply(r7.ops);
const c7 = r7.clipIds[0]!;
cursor = (findClip(project, c7)!.clip.start + findClip(project, c7)!.clip.duration) as TimeTicks;
transition(c7, "crossfade", 0.6);
sfx("pk_pop", sec(28.3), 0.8);
sfx("pk_pop", sec(28.55), 0.7);
sfx("pk_pop", sec(28.8), 0.8);
log.push(`5. stagger-cards features → ${c7}`);

const c8 = emit(sceneFinale());
transition(c8, "dip-black", 0.7);
// close to black at the very end
apply([{ type: "clip.set", clipId: c8, patch: { transitions: { out: { type: "dip-black", duration: sec(0.5) } } } }]);
sfx("pk_shimmer", sec(35.2), 0.9);
sfx("pk_impact", sec(37.4), 0.6);
log.push(`6. finale 8s → ${c8}`);

// music bed — loop to timeline end
const music = packById.get("pk_corporate")!;
const mins = insertOpsFor(project, music, { at: 0 as TimeTicks, trackId: aMusic.id });
if (mins.ok) {
    apply(mins.ops);
    const end = ticks.fromSeconds(43) as TimeTicks;
    apply([
        { type: "clip.set", clipId: mins.clipId, patch: { gain: 0.32, fadeIn: sec(0.8), fadeOut: sec(1.5) } },
        ...loopFillOps(project, mins.clipId, end, newId),
    ]);
    log.push(`music pk_corporate looped → ${ticks.toSeconds(timelineEndSafe()).toFixed(1)}s`);
}
function timelineEndSafe(): TimeTicks {
    let end = 0 as TimeTicks;
    for (const t of project.tracks) for (const c of t.clips) if (c.start + c.duration > end) end = (c.start + c.duration) as TimeTicks;
    return end;
}

const json = serializeProject(project);
const back = deserializeProject(json);
const issues = lintProject(back);
const outPath = resolve(process.argv[2] ?? "../../../omnicast.aiedit.json");
writeFileSync(outPath, json, "utf8");

console.log(`\nOmniCast promo → ${ticks.toSeconds(timelineEndSafe()).toFixed(1)}s @ ${project.settings.width}x${project.settings.height}`);
console.log(log.join("\n"));
console.log(`lint: ${issues.length ? issues.map((i) => `${i.severity}:${i.message}`).join("; ") : "clean"}`);
console.log(`\nwrote ${outPath}`);
