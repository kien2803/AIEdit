import { describe, expect, it } from "vitest";
import {
  applyOps, createProject, createTrack, findClip, makeScene, makeSceneClip,
  makeVideoClip, sceneParamFor, sceneTimeAt, sec, transitionProgress,
  type MediaAsset, type Project, type SceneClip, type TrackTransition,
} from "../src/index.js";

function fixture(): { p: Project; trackId: string } {
  const p = createProject({ fps: { num: 30, den: 1 } });
  const asset: MediaAsset = {
    id: "asset1", name: "a.mp4", kind: "video", sourceUrl: "blob:x",
    durationTicks: sec(30), width: 1920, height: 1080, hasAudio: true,
  };
  p.assets[asset.id] = asset;
  p.tracks.push(createTrack("video", "V1", "t1"));
  return { p, trackId: "t1" };
}

function twoClips(p: Project, trackId: string): Project {
  const mk = (id: string, start: number, sIn: number) =>
    makeVideoClip({ id, assetId: "asset1", start: sec(start), sourceIn: sec(sIn), sourceOut: sec(sIn + 5) });
  return applyOps(p, [
    { type: "clip.add", trackId, clip: mk("a", 0, 0) },
    { type: "clip.add", trackId, clip: mk("b", 5, 5) },
  ]).next;
}

function sceneClipOf(p: Project, id: string): SceneClip {
  const c = findClip(p, id)!.clip;
  if (c.kind !== "scene") throw new Error("not scene");
  return c;
}

describe("sceneTimeAt — composition local time (P4)", () => {
  const clip = makeSceneClip({ id: "sc", sceneId: "s1", start: sec(10), duration: sec(8) });
  const sceneDur = sec(4);

  it("maps timeline time through speed", () => {
    expect(sceneTimeAt(clip, sec(10), sceneDur)).toBe(0);
    expect(sceneTimeAt({ ...clip, speed: 2 }, sec(11), sceneDur)).toBe(sec(2));
  });

  it("clamps to scene end without loop", () => {
    expect(sceneTimeAt(clip, sec(17), sceneDur)).toBe(sceneDur - 1);
  });

  it("loops scene content", () => {
    const looping = { ...clip, loop: true };
    expect(sceneTimeAt(looping, sec(14), sceneDur)).toBe(0); // exactly one cycle in
    expect(sceneTimeAt(looping, sec(15), sceneDur)).toBe(sec(1));
  });

  it("pingpong reverses odd cycles", () => {
    const pp = { ...clip, loop: true, pingpong: true };
    // t=15 -> local 5s -> cycle 1, pos 1s -> sceneDur-1-1s
    expect(sceneTimeAt(pp, sec(15), sceneDur)).toBe(sceneDur - 1 - sec(1));
  });

  it("freezeAt wins over everything", () => {
    const frozen = { ...clip, loop: true, freezeAt: sec(2) };
    expect(sceneTimeAt(frozen, sec(13), sceneDur)).toBe(sec(2));
    expect(sceneTimeAt(frozen, sec(17), sceneDur)).toBe(sec(2));
  });
});

describe("scene clip ops (P4)", () => {
  function withScene(p: Project, trackId: string): Project {
    const scene = makeScene({ id: "s1", duration: sec(4) });
    return applyOps(p, [
      { type: "scene.upsert", scene },
      { type: "clip.add", trackId, clip: makeSceneClip({ id: "sc", sceneId: "s1", start: 0, duration: sec(8) }) },
    ]).next;
  }

  it("clip.set patches speed/loop/freeze/params with undo", () => {
    const { p, trackId } = fixture();
    const base = withScene(p, trackId);
    const { next, inverse } = applyOps(base, [
      { type: "clip.set", clipId: "sc", patch: { speed: 2, loop: true, freezeAt: sec(1), params: { "el1.opacity": 0.5 } } },
    ]);
    const c = sceneClipOf(next, "sc");
    expect(c.speed).toBe(2);
    expect(c.loop).toBe(true);
    expect(c.freezeAt).toBe(sec(1));
    expect(sceneParamFor(c, "el1", "opacity")).toBe(0.5);
    const back = applyOps(next, inverse).next;
    expect(sceneClipOf(back, "sc").speed).toBeUndefined();
  });

  it("freezeAt null clears the freeze", () => {
    const { p, trackId } = fixture();
    const base = withScene(p, trackId);
    const frozen = applyOps(base, [{ type: "clip.set", clipId: "sc", patch: { freezeAt: sec(1) } }]).next;
    const cleared = applyOps(frozen, [{ type: "clip.set", clipId: "sc", patch: { freezeAt: null } }]).next;
    expect(sceneClipOf(cleared, "sc").freezeAt).toBeUndefined();
  });

  it("rejects non-positive scene speed", () => {
    const { p, trackId } = fixture();
    const base = withScene(p, trackId);
    expect(() => applyOps(base, [{ type: "clip.set", clipId: "sc", patch: { speed: 0 } }])).toThrow();
  });
});

describe("track transitions (P5)", () => {
  const tr = (over: Partial<TrackTransition> = {}): TrackTransition => ({
    id: "tr1", aId: "a", bId: "b", duration: sec(1), timing: "linear", presentation: "crossfade", ...over,
  });

  it("transition.add validates + applies + inverts", () => {
    const { p, trackId } = fixture();
    const base = twoClips(p, trackId);
    const { next, inverse } = applyOps(base, [{ type: "transition.add", trackId, transition: tr() }]);
    const track = next.tracks[0]!;
    expect(track.transitions).toHaveLength(1);
    expect(track.transitions![0]!.aId).toBe("a");
    const back = applyOps(next, inverse).next;
    expect(back.tracks[0]!.transitions).toHaveLength(0);
  });

  it("rejects reversed pairs, unknown clips and duplicates", () => {
    const { p, trackId } = fixture();
    const base = twoClips(p, trackId);
    expect(() => applyOps(base, [{ type: "transition.add", trackId, transition: tr({ aId: "b", bId: "a" }) }])).toThrow(/precede/);
    expect(() => applyOps(base, [{ type: "transition.add", trackId, transition: tr({ aId: "a", bId: "zz" }) }])).toThrow(/not on track/);
    const withTr = applyOps(base, [{ type: "transition.add", trackId, transition: tr() }]).next;
    expect(() => applyOps(withTr, [{ type: "transition.add", trackId, transition: tr({ id: "tr2" }) }])).toThrow(/duplicate/);
    expect(() => applyOps(base, [{ type: "transition.add", trackId, transition: tr({ timing: "bogus" as never }) }])).toThrow(/timing/);
    expect(() => applyOps(base, [{ type: "transition.add", trackId, transition: tr({ duration: sec(9) }) }])).toThrow(/duration/);
  });

  it("transition.set patches duration/timing/presentation with inverse", () => {
    const { p, trackId } = fixture();
    const base = applyOps(twoClips(p, trackId), [{ type: "transition.add", trackId, transition: tr() }]).next;
    const { next, inverse } = applyOps(base, [
      { type: "transition.set", trackId, transitionId: "tr1", patch: { duration: sec(2), presentation: "wipe-left" } },
    ]);
    const x = next.tracks[0]!.transitions![0]!;
    expect(x.duration).toBe(sec(2));
    expect(x.presentation).toBe("wipe-left");
    const back = applyOps(next, inverse).next.tracks[0]!.transitions![0]!;
    expect(back.presentation).toBe("crossfade");
  });
});

describe("transitionProgress — timing curves", () => {
  it("endpoints and shaping", () => {
    for (const timing of ["linear", "ease-in", "ease-out", "ease-in-out", "spring"] as const) {
      expect(transitionProgress(timing, 0)).toBe(0);
      expect(transitionProgress(timing, 1)).toBeCloseTo(1, 5);
    }
    expect(transitionProgress("ease-in", 0.5)).toBeLessThan(0.5);
    expect(transitionProgress("ease-out", 0.5)).toBeGreaterThan(0.5);
    expect(transitionProgress("spring", 0.3)).toBeGreaterThan(0.3); // overshoot-ish
  });
});
