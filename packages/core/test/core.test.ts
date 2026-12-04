import { describe, expect, it } from "vitest";
import {
  applyOps, clipEnd, createProject, createTrack, Dispatcher, findClip,
  formatTimecode, makeVideoClip, sec, ticks, timelineDuration,
  type MediaAsset, type Op, type Project,
} from "../src/index.js";

function fixtureProject(): { p: Project; trackId: string; assetId: string } {
  const p = createProject({ fps: { num: 30, den: 1 } });
  const asset: MediaAsset = {
    id: "asset1", name: "a.mp4", kind: "video", sourceUrl: "blob:x",
    durationTicks: sec(10), width: 1920, height: 1080, hasAudio: true,
  };
  p.assets[asset.id] = asset;
  const track = createTrack("video", "V1", "t1");
  p.tracks.push(track);
  return { p, trackId: track.id, assetId: asset.id };
}

function addClip(p: Project, trackId: string, start = 0): Project {
  const clip = makeVideoClip({
    id: "c1", assetId: "asset1", start, sourceIn: 0, sourceOut: sec(5),
  });
  return applyOps(p, [{ type: "clip.add", trackId, clip }]).next;
}

describe("time", () => {
  it("converts seconds <-> ticks losslessly", () => {
    expect(ticks.toSeconds(ticks.fromSeconds(1.5))).toBeCloseTo(1.5);
    expect(sec(1)).toBe(90_000);
  });
  it("formats timecode", () => {
    expect(formatTimecode(sec(61.5), { num: 30, den: 1 })).toBe("00:01:01:15");
  });
});

describe("ops", () => {
  it("track.reorder moves a track to the target index", () => {
    const p = createProject();
    p.tracks.push(createTrack("video", "A", "tA"), createTrack("video", "B", "tB"), createTrack("text", "C", "tC"));
    const next = applyOps(p, [{ type: "track.reorder", trackId: "tC", index: 0 }]).next;
    expect(next.tracks.map((t) => t.id)).toEqual(["tC", "tA", "tB"]);
    // clamps out-of-range indices instead of corrupting order
    const clamped = applyOps(next, [{ type: "track.reorder", trackId: "tC", index: 99 }]).next;
    expect(clamped.tracks.map((t) => t.id)).toEqual(["tA", "tB", "tC"]);
    // inverse restores the previous index
    const inv = applyOps(next, [{ type: "track.reorder", trackId: "tC", index: 2 }]).inverse;
    expect(applyOps(clamped, inv).next.tracks.map((t) => t.id)).toEqual(["tC", "tA", "tB"]);
  });

  it("add + remove roundtrip", () => {
    const { p, trackId } = fixtureProject();
    const next = addClip(p, trackId);
    expect(findClip(next, "c1")).toBeDefined();
    const after = applyOps(next, [{ type: "clip.remove", clipId: "c1" }]).next;
    expect(findClip(after, "c1")).toBeUndefined();
  });

  it("rejects clip beyond asset duration", () => {
    const { p, trackId } = fixtureProject();
    const clip = makeVideoClip({ assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(20) });
    expect(() => applyOps(p, [{ type: "clip.add", trackId, clip }])).toThrow();
  });

  it("split produces two clips covering the same source range", () => {
    const { p, trackId } = fixtureProject();
    const withClip = addClip(p, trackId);
    const op: Op = { type: "clip.split", clipId: "c1", at: sec(2), newClipId: "c2" };
    const { next } = applyOps(withClip, [op]);
    const left = findClip(next, "c1")!.clip;
    const right = findClip(next, "c2")!.clip;
    expect(left.duration).toBe(sec(2));
    expect(right.start).toBe(sec(2));
    expect(right.duration).toBe(sec(3));
    if (left.kind === "video" && right.kind === "video") {
      expect(left.sourceOut).toBe(sec(2));
      expect(right.sourceIn).toBe(sec(2));
    }
    expect(clipEnd(left)).toBe(right.start);
  });

  it("split respects speed", () => {
    const { p, trackId } = fixtureProject();
    const clip = makeVideoClip({
      id: "c1", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(10), speed: 2,
    });
    expect(clip.duration).toBe(sec(5)); // 10s source at 2x = 5s timeline
    const { next } = applyOps(p, [{ type: "clip.add", trackId, clip }]);
    const { next: split } = applyOps(next, [
      { type: "clip.split", clipId: "c1", at: sec(2), newClipId: "c2" },
    ]);
    const left = findClip(split, "c1")!.clip;
    if (left.kind === "video") expect(left.sourceOut).toBe(sec(4)); // 2s timeline * 2x
  });

  it("trim adjusts sourceIn by speed-scaled delta", () => {
    const { p, trackId } = fixtureProject();
    const clip = makeVideoClip({
      id: "c1", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(10), speed: 2,
    });
    let cur = applyOps(p, [{ type: "clip.add", trackId, clip }]).next;
    cur = applyOps(cur, [{ type: "clip.trim", clipId: "c1", edge: "in", delta: sec(1) }]).next;
    const c = findClip(cur, "c1")!.clip;
    if (c.kind === "video") {
      expect(c.start).toBe(sec(1));
      expect(c.sourceIn).toBe(sec(2)); // 1s timeline at 2x = 2s source
    }
  });

  it("setSpeed keeps timeline duration, changes sourceOut", () => {
    const { p, trackId } = fixtureProject();
    let cur = addClip(p, trackId);
    cur = applyOps(cur, [{ type: "clip.setSpeed", clipId: "c1", speed: 2 }]).next;
    const c = findClip(cur, "c1")!.clip;
    if (c.kind === "video") {
      expect(c.duration).toBe(sec(5));
      expect(c.sourceOut).toBe(sec(10)); // 5s timeline * 2x
    }
  });
});

describe("dispatcher undo/redo", () => {
  it("roundtrips add/split/trim/move", () => {
    const { p, trackId } = fixtureProject();
    const d = new Dispatcher(p);
    const clip = makeVideoClip({ id: "c1", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(5) });
    d.dispatch([{ type: "clip.add", trackId, clip }], "add clip");
    d.dispatch([{ type: "clip.split", clipId: "c1", at: sec(2), newClipId: "c2" }], "split");
    d.dispatch([{ type: "clip.move", clipId: "c2", start: sec(6) }], "move");
    d.dispatch([{ type: "clip.trim", clipId: "c1", edge: "out", delta: sec(1) }], "trim");

    expect(findClip(d.project, "c1")!.clip.duration).toBe(sec(3));
    expect(findClip(d.project, "c2")!.clip.start).toBe(sec(6));

    d.undo(); // untrim
    expect(findClip(d.project, "c1")!.clip.duration).toBe(sec(2));
    d.undo(); // unmove
    expect(findClip(d.project, "c2")!.clip.start).toBe(sec(2));
    d.undo(); // unsplit
    expect(findClip(d.project, "c2")).toBeUndefined();
    expect(findClip(d.project, "c1")!.clip.duration).toBe(sec(5));
    d.undo(); // unadd
    expect(findClip(d.project, "c1")).toBeUndefined();
    expect(d.canUndo).toBe(false);

    d.redo();
    d.redo();
    d.redo();
    d.redo();
    expect(findClip(d.project, "c1")!.clip.duration).toBe(sec(3));
    expect(findClip(d.project, "c2")!.clip.start).toBe(sec(6));
  });

  it("records ops with context into the log", () => {
    const { p, trackId } = fixtureProject();
    const d = new Dispatcher(p);
    const clip = makeVideoClip({ id: "c1", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(5) });
    d.dispatch([{ type: "clip.add", trackId, clip }], "add", {
      playheadAt: sec(3), selection: ["c1"], activeTool: "select",
    });
    expect(d.log).toHaveLength(1);
    expect(d.log[0]!.context.playheadAt).toBe(sec(3));
    expect(d.log[0]!.ops[0]!.type).toBe("clip.add");
    expect(d.log[0]!.inverse[0]!.type).toBe("clip.remove");
  });

  it("redo stack clears on new dispatch", () => {
    const { p, trackId } = fixtureProject();
    const d = new Dispatcher(p);
    d.dispatch(
      [{ type: "clip.add", trackId, clip: makeVideoClip({ assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(5) }) }],
      "add",
    );
    d.undo();
    d.dispatch([{ type: "track.add", track: createTrack("audio", "A1", "a1") }], "new track");
    expect(d.canRedo).toBe(false);
  });
});

describe("placement", () => {
  it("resolvePlacement finds nearest free gap", async () => {
    const { resolvePlacement, applyOps, createTrack, makeVideoClip } = await import("../src/index.js");
    const { p } = fixtureProject();
    const t2 = createTrack("video", "V2", "t2");
    const c1 = makeVideoClip({ id: "c1", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(4) });
    const c2 = makeVideoClip({ id: "c2", assetId: "asset1", start: sec(8), sourceIn: 0, sourceOut: sec(4) });
    let cur = applyOps(p, [
      { type: "track.add", track: t2 },
      { type: "clip.add", trackId: "t2", clip: c1 },
      { type: "clip.add", trackId: "t2", clip: c2 },
    ]).next;
    const track = cur.tracks.find((t) => t.id === "t2")!;
    // dropping a 4s clip at t=1 (overlaps c1) -> nearest gap is [4,8] -> start 4
    expect(resolvePlacement(track, undefined, sec(1), sec(4))).toBe(sec(4));
    // no overlap -> keep
    expect(resolvePlacement(track, undefined, sec(5), sec(1))).toBe(sec(5));
    // a 6s clip doesn't fit in the 4s gap; nearest fit is after c2 -> start 12
    expect(resolvePlacement(track, undefined, sec(5), sec(6))).toBe(sec(12));
  });

  it("clampTrimDelta blocks extending into a neighbor", async () => {
    const { clampTrimDelta, applyOps, createTrack, makeVideoClip } = await import("../src/index.js");
    const { p } = fixtureProject();
    const t2 = createTrack("video", "V2", "t2");
    const c1 = makeVideoClip({ id: "c1", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(4) });
    const c2 = makeVideoClip({ id: "c2", assetId: "asset1", start: sec(4), sourceIn: sec(2), sourceOut: sec(6) });
    let cur = applyOps(p, [
      { type: "track.add", track: t2 },
      { type: "clip.add", trackId: "t2", clip: c1 },
      { type: "clip.add", trackId: "t2", clip: c2 },
    ]).next;
    const track = cur.tracks.find((t) => t.id === "t2")!;
    const clip = track.clips.find((c) => c.id === "c2")!;
    // trimming 'in' left by 2s would overlap c1 — clamp to 0
    expect(clampTrimDelta(track, clip, "in", -sec(2))).toBe(0);
    expect(clampTrimDelta(track, clip, "in", sec(1))).toBe(sec(1));
  });

  it("rippleDeleteOps removes and shifts later clips", async () => {
    const { rippleDeleteOps, applyOps, createTrack, makeVideoClip, findClip } = await import("../src/index.js");
    const { p } = fixtureProject();
    const t2 = createTrack("video", "V2", "t2");
    const mk = (id: string, start: number) =>
      makeVideoClip({ id, assetId: "asset1", start, sourceIn: 0, sourceOut: sec(2) });
    let cur = applyOps(p, [
      { type: "track.add", track: t2 },
      { type: "clip.add", trackId: "t2", clip: mk("c1", 0) },
      { type: "clip.add", trackId: "t2", clip: mk("c2", sec(4)) },
      { type: "clip.add", trackId: "t2", clip: mk("c3", sec(8)) },
    ]).next;
    const ops = rippleDeleteOps(cur.tracks, ["c1"]);
    const next = applyOps(cur, ops).next;
    expect(findClip(next, "c1")).toBeUndefined();
    expect(findClip(next, "c2")!.clip.start).toBe(sec(2));
    expect(findClip(next, "c3")!.clip.start).toBe(sec(6));
  });

  it("locked tracks reject placement, trim and ripple ops", async () => {
    const { resolvePlacement, clampTrimDelta, rippleDeleteOps, applyOps, createTrack, makeVideoClip } = await import("../src/index.js");
    const { p } = fixtureProject();
    const t2 = { ...createTrack("video", "V2", "t2"), locked: true };
    const c1 = makeVideoClip({ id: "c1", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(4) });
    const cur = applyOps(p, [
      { type: "track.add", track: t2 },
      { type: "clip.add", trackId: "t2", clip: c1 },
    ]).next;
    const track = cur.tracks.find((t) => t.id === "t2")!;
    expect(track.locked).toBe(true);
    // no placement on a locked track — even into free space
    expect(resolvePlacement(track, undefined, sec(6), sec(2))).toBeNull();
    // trims are clamped to zero on locked tracks
    expect(clampTrimDelta(track, track.clips[0]!, "out", sec(2))).toBe(0);
    // ripple delete skips locked tracks entirely
    expect(rippleDeleteOps(cur.tracks, ["c1"])).toHaveLength(0);
  });
});

describe("text animator units", () => {
  it("wordUnitIndex maps each char to its word — spaces ride the prior word", async () => {
    const { wordUnitIndex } = await import("../src/index.js");
    const { unitOf, count } = wordUnitIndex([..."hello world"]);
    expect(count).toBe(2);
    // "hello" -> word 0, " " -> word 0, "world" -> word 1
    expect(unitOf).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
    // a words-selector u must stay within [0,1] for every char
    for (const idx of unitOf) {
      const u = count <= 1 ? 0 : idx / (count - 1);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThanOrEqual(1);
    }
    const multi = wordUnitIndex([..."a  b   c"]);
    expect(multi.count).toBe(3);
    expect(multi.unitOf).toEqual([0, 0, 0, 1, 1, 1, 1, 2]);
  });
});

describe("lint: scene element effects", () => {
  it("flags compositor-only effects on elements as unsupported", async () => {
    const { lintProject, createProject, makeScene, makeShapeElement } = await import("../src/index.js");
    const p = createProject();
    const scene = makeScene({ id: "sc1", duration: sec(4) });
    const el = makeShapeElement({ id: "sh1" });
    el.effects = [
      { id: "fx1", type: "style.vignette", enabled: true, params: { amount: 0.5 } },
      { id: "fx2", type: "color.basic", enabled: true, params: { contrast: 1.2 } },
      { id: "fx3", type: "ghost.effect", enabled: true, params: {} },
    ];
    scene.elements.push(el);
    p.scenes["sc1"] = scene;
    const issues = lintProject(p, { knownEffects: ["style.vignette", "color.basic"] });
    const els = issues.filter((i) => i.elementId === "sh1");
    expect(els.some((i) => i.severity === "warn" && /vignette/.test(i.message))).toBe(true);
    expect(els.some((i) => i.severity === "error" && /ghost\.effect/.test(i.message))).toBe(true);
    expect(els.some((i) => /color\.basic/.test(i.message))).toBe(false); // CSS-expressible — silent
  });
});

describe("model v2: keyframes, scenes, timeRemap", () => {
  it("key.toggle converts static <-> keyframed, key.set adds keys", async () => {
    const { makeTextClip, sample, ticks } = await import("../src/index.js");
    const { p, trackId } = fixtureProject();
    const clip = makeTextClip({ id: "tc1", start: 0, duration: sec(4), content: "k" });
    let cur = applyOps(p, [{ type: "clip.add", trackId, clip }]).next;
    cur = applyOps(cur, [{ type: "key.toggle", clipId: "tc1", field: "transform", keyframed: true }]).next;
    cur = applyOps(cur, [
      { type: "key.set", clipId: "tc1", field: "transform", at: sec(2),
        value: { x: 100, y: 0, scaleX: 2, scaleY: 2, rotation: 0, opacity: 1 } },
    ]).next;
    const c = findClip(cur, "tc1")!.clip;
    const t = sample(c.transform, sec(1));
    expect(t.x).toBeCloseTo(50);
    expect(t.scaleX).toBeCloseTo(1.5);
  });

  it("bezier ease differs from linear", async () => {
    const { cubicBezierY } = await import("../src/index.js");
    // ease-out cubic (0.25,1) shape: early progress > linear
    expect(cubicBezierY(0.25, 1, 0.25, 1, 0.5)).toBeGreaterThan(0.8);
    expect(cubicBezierY(0, 0, 1, 1, 0.5)).toBeCloseTo(0.5);
  });

  it("spring overshoots then settles to 1", async () => {
    const { springOut } = await import("../src/index.js");
    expect(springOut(0.4, 100, 8)).toBeGreaterThan(1.0);
    expect(springOut(1, 100, 8)).toBeCloseTo(1, 2);
  });

  it("split slices keyframes between the two clips", async () => {
    const { makeTextClip } = await import("../src/index.js");
    const { p, trackId } = fixtureProject();
    const clip = makeTextClip({ id: "tc1", start: 0, duration: sec(4), content: "k" });
    clip.transform = { keys: [
      { at: 0, value: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
      { at: sec(3), value: { x: 300, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 }, ease: { kind: "linear" } },
    ] };
    let cur = applyOps(p, [{ type: "clip.add", trackId, clip }]).next;
    cur = applyOps(cur, [{ type: "clip.split", clipId: "tc1", at: sec(2), newClipId: "tc2" }]).next;
    const l = findClip(cur, "tc1")!.clip;
    const r = findClip(cur, "tc2")!.clip;
    expect("keys" in l.transform && l.transform.keys).toHaveLength(1);
    expect("keys" in r.transform && r.transform.keys[0]!.at).toBe(sec(1));
  });

  it("timeRemap overrides speed in sourceTimeAt", async () => {
    const { sourceTimeAt } = await import("../src/index.js");
    const clip = makeVideoClip({ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(4) });
    clip.timeRemap = { keys: [
      { at: 0, value: 0, ease: { kind: "linear" } },
      { at: sec(4), value: sec(2), ease: { kind: "linear" } }, // ramp to half speed
    ] };
    expect(sourceTimeAt(clip, sec(2))).toBe(sec(1));
    delete clip.timeRemap;
    expect(sourceTimeAt(clip, sec(2))).toBe(sec(2));
  });

  it("scene ops: upsert + element ops + undo", async () => {
    const { makeScene, makeSceneClip, makeShapeElement, makeSceneTextElement, findElementIn } = await import("../src/index.js");
    const { p, trackId } = fixtureProject();
    const d = new Dispatcher(p);
    const scene = makeScene({ id: "sc1", duration: sec(4) });
    scene.elements.push(
      makeShapeElement({ id: "sh1", fill: "#ff0000" }),
      makeSceneTextElement({ id: "te1", content: "hello" }),
    );
    d.dispatch([
      { type: "scene.upsert", scene },
      { type: "clip.add", trackId, clip: makeSceneClip({ sceneId: "sc1", start: 0, duration: sec(4) }) },
    ], "add scene");
    expect(d.project.scenes["sc1"]).toBeDefined();
    d.dispatch([{ type: "element.set", sceneId: "sc1", elementId: "sh1", patch: { fill: "#00ff00" } }], "recolor");
    expect((findElementIn(d.project.scenes["sc1"]!.elements, "sh1") as { fill: string }).fill).toBe("#00ff00");
    d.undo();
    expect((findElementIn(d.project.scenes["sc1"]!.elements, "sh1") as { fill: string }).fill).toBe("#ff0000");
    // clip.add requires existing scene
    expect(() => applyOps(d.project, [
      { type: "clip.add", trackId, clip: makeSceneClip({ sceneId: "nope", start: 0, duration: sec(1) }) },
    ])).toThrow();
  });
});

describe("redo stability", () => {
  it("redo of a split reuses the same generated clip id", async () => {
    const { makeVideoClip } = await import("../src/index.js");
    const { p, trackId } = fixtureProject();
    const d = new Dispatcher(p);
    d.dispatch([{ type: "clip.add", trackId, clip: makeVideoClip({ id: "c1", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(5) }) }], "add");
    d.dispatch([{ type: "clip.split", clipId: "c1", at: sec(2) }], "split");
    const rightId = d.project.tracks[0]!.clips[1]!.id;
    d.undo();
    expect(d.project.tracks[0]!.clips).toHaveLength(1);
    d.redo();
    expect(d.project.tracks[0]!.clips).toHaveLength(2);
    expect(d.project.tracks[0]!.clips[1]!.id).toBe(rightId); // stable, not regenerated
  });
});

describe("locked op guard", () => {
  // tL is locked (clip cL + scene clip for scL); tU is free (clip cU + scene
  // clip for scU, which contains locked element eL and free element eU).
  async function lockFixture() {
    const {
      applyOps, createProject, createTrack, makeScene, makeSceneClip,
      makeShapeElement, makeVideoClip,
    } = await import("../src/index.js");
    const p = createProject();
    p.assets["asset1"] = {
      id: "asset1", name: "a.mp4", kind: "video", sourceUrl: "blob:x",
      durationTicks: sec(10), width: 1920, height: 1080, hasAudio: true,
    };
    const scL = makeScene({ id: "scL", duration: sec(4) });
    scL.elements.push(makeShapeElement({ id: "shL" }));
    const scU = makeScene({ id: "scU", duration: sec(4) });
    scU.elements.push(
      { ...makeShapeElement({ id: "eL" }), locked: true },
      makeShapeElement({ id: "eU" }),
    );
    const cur = applyOps(p, [
      { type: "track.add", track: { ...createTrack("video", "L", "tL"), locked: true } },
      { type: "track.add", track: createTrack("video", "U", "tU") },
      { type: "clip.add", trackId: "tL", clip: makeVideoClip({ id: "cL", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(4) }) },
      { type: "clip.add", trackId: "tU", clip: makeVideoClip({ id: "cU", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(4) }) },
      { type: "scene.upsert", scene: scL },
      { type: "scene.upsert", scene: scU },
      { type: "clip.add", trackId: "tL", clip: makeSceneClip({ id: "scLclip", sceneId: "scL", start: sec(6), duration: sec(4) }) },
      { type: "clip.add", trackId: "tU", clip: makeSceneClip({ id: "scUclip", sceneId: "scU", start: sec(6), duration: sec(4) }) },
    ]).next;
    return cur;
  }

  it("flags every op family that touches locked content", async () => {
    const { lockedOpViolations, makeShapeElement, makeVideoClip } = await import("../src/index.js");
    const p = await lockFixture();
    const bad: Op[] = [
      { type: "clip.remove", clipId: "cL" },
      { type: "clip.set", clipId: "cL", patch: { gain: 0.5 } },
      { type: "clip.trim", clipId: "cL", edge: "out", delta: sec(1) },
      { type: "clip.move", clipId: "cL", start: sec(2) },
      { type: "clip.split", clipId: "cL", at: sec(1) },
      { type: "key.set", clipId: "cL", field: "gain", at: 0, value: 1 },
      { type: "clip.add", trackId: "tL", clip: makeVideoClip({ id: "new", assetId: "asset1", start: sec(20), sourceIn: 0, sourceOut: sec(2) }) },
      { type: "clip.move", clipId: "cU", start: sec(20), trackId: "tL" },
      { type: "clip.link", clipIds: ["cU", "cL"], linkId: "x" },
      { type: "track.remove", trackId: "tL" },
      { type: "track.set", trackId: "tL", patch: { locked: false } },
      { type: "transition.add", trackId: "tL", transition: { id: "tr", aId: "cL", bId: "cL", duration: sec(1), timing: "linear", presentation: "crossfade" } },
      { type: "scene.upsert", scene: p.scenes["scL"]! },
      { type: "scene.remove", sceneId: "scL" },
      { type: "element.add", sceneId: "scL", element: makeShapeElement({ id: "x" }) },
      { type: "element.set", sceneId: "scL", elementId: "shL", patch: { fill: "#000" } },
      { type: "element.set", sceneId: "scU", elementId: "eL", patch: { fill: "#000" } },
      { type: "element.remove", sceneId: "scU", elementId: "eL" },
    ];
    for (const op of bad) {
      expect(lockedOpViolations(p, [op]), op.type).toHaveLength(1);
    }
  });

  it("passes ops that leave locked content alone", async () => {
    const { lockedOpViolations, makeShapeElement } = await import("../src/index.js");
    const p = await lockFixture();
    const ok: Op[] = [
      { type: "clip.set", clipId: "cU", patch: { gain: 0.5 } },
      { type: "clip.move", clipId: "cU", start: sec(10) },
      { type: "clip.split", clipId: "cU", at: sec(1) },
      { type: "clip.remove", clipId: "scUclip" },
      { type: "track.set", trackId: "tU", patch: { name: "renamed" } },
      { type: "element.set", sceneId: "scU", elementId: "eU", patch: { fill: "#fff" } },
      { type: "element.set", sceneId: "scU", elementId: "eU", patch: { locked: true } },
      { type: "element.add", sceneId: "scU", element: makeShapeElement({ id: "new" }) },
      { type: "project.set", patch: { width: 1280 } },
      { type: "marker.add", marker: { id: "m1", at: 0, label: "x", color: "#fff" } },
    ];
    expect(lockedOpViolations(p, ok)).toEqual([]);
  });
});

describe("shape gradient fill", () => {
  it("element.set applies/clears gradient and undo restores flat fill", async () => {
    const { makeScene, makeShapeElement, serializeProject, deserializeProject, findElementIn } = await import("../src/index.js");
    const p = createProject();
    const scene = makeScene({ id: "sc1", duration: sec(2) });
    scene.elements.push(makeShapeElement({ id: "sh1", fill: "#111111" }));
    const d = new Dispatcher(applyOps(p, [{ type: "scene.upsert", scene }]).next);

    const grad = { angle: Math.PI / 4, stops: [{ at: 0, color: "#ff0000" }, { at: 1, color: "#0000ff" }] };
    d.dispatch([{ type: "element.set", sceneId: "sc1", elementId: "sh1", patch: { gradient: grad } }], "grad");
    let el = findElementIn(d.project.scenes["sc1"]!.elements, "sh1")!;
    expect(el.kind === "shape" && el.gradient).toEqual(grad);

    // serialization roundtrip keeps the gradient (and element lock)
    d.dispatch([{ type: "element.set", sceneId: "sc1", elementId: "sh1", patch: { locked: true } }], "lock");
    const back = deserializeProject(serializeProject(d.project));
    el = findElementIn(back.scenes["sc1"]!.elements, "sh1")!;
    expect(el.locked).toBe(true);
    expect(el.kind === "shape" && el.gradient).toEqual(grad);

    // undo chain: unlock → ungradient → original flat fill
    d.undo(); d.undo();
    el = findElementIn(d.project.scenes["sc1"]!.elements, "sh1")!;
    expect(el.kind === "shape" && el.gradient).toBeUndefined();
  });
});

describe("perf smoke (large projects)", () => {
  it("200 clip ops apply + serialize stays well within budget", async () => {
    const { makeVideoClip, serializeProject, deserializeProject } = await import("../src/index.js");
    const { p, trackId } = fixtureProject();
    const ops: Op[] = [];
    for (let i = 0; i < 200; i++) {
      ops.push({
        type: "clip.add", trackId,
        clip: makeVideoClip({ id: `c${i}`, assetId: "asset1", start: sec(i * 6), sourceIn: 0, sourceOut: sec(5) }),
      });
    }
    const t0 = performance.now();
    const cur = applyOps(p, ops).next;
    expect(cur.tracks[0]!.clips).toHaveLength(200);
    const json = serializeProject(cur);
    const back = deserializeProject(json);
    expect(back.tracks[0]!.clips).toHaveLength(200);
    expect(performance.now() - t0).toBeLessThan(10_000);
  });
});
