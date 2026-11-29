import { describe, expect, it } from "vitest";
import {
  applyOps, clipEnd, createProject, createTrack, expandLinked, findClip,
  makeAudioClip, makeVideoClip, rippleInsertOps, rollEditOps, sec, slideEditOps, slipEditOps,
  type MediaAsset, type Project,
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

/** A=[0,5) B=[5,10) C=[10,15) on one track. */
function threeClips(p: Project, trackId: string): Project {
  const mk = (id: string, start: number, sIn: number) =>
    makeVideoClip({ id, assetId: "asset1", start: sec(start), sourceIn: sec(sIn), sourceOut: sec(sIn + 5) });
  return applyOps(p, [
    { type: "clip.add", trackId, clip: mk("a", 0, 0) },
    { type: "clip.add", trackId, clip: mk("b", 5, 5) },
    { type: "clip.add", trackId, clip: mk("c", 10, 10) },
  ]).next;
}

function media(id: string, p: Project) {
  const c = findClip(p, id)!.clip;
  if (c.kind !== "video") throw new Error("not video");
  return c;
}

describe("precision edit helpers", () => {
  it("roll moves the cut: A extends, B trims, total duration preserved", () => {
    const { p, trackId } = fixture();
    const base = threeClips(p, trackId);
    const { next, inverse } = applyOps(base, rollEditOps(base, "a", sec(1)));
    const a = media("a", next), b = media("b", next);
    expect(clipEnd(a)).toBe(sec(6));
    expect(a.sourceOut).toBe(sec(6));
    expect(b.start).toBe(sec(6));
    expect(b.sourceIn).toBe(sec(6));
    expect(b.duration).toBe(sec(4));
    // inverse restores the joint exactly
    const back = applyOps(next, inverse).next;
    expect(clipEnd(media("a", back))).toBe(sec(5));
    expect(media("b", back).start).toBe(sec(5));
  });

  it("slip shifts the source window, timeline untouched, clamps at sourceIn 0", () => {
    const { p, trackId } = fixture();
    const base = threeClips(p, trackId);
    const { next } = applyOps(base, slipEditOps(base, "b", sec(2)));
    const b = media("b", next);
    expect(b.start).toBe(sec(5));
    expect(b.duration).toBe(sec(5));
    expect(b.sourceIn).toBe(sec(7));
    expect(b.sourceOut).toBe(sec(12));
    // slipping B's sourceIn (5s) back by 6s clamps to -5s, never throws
    const clamped = slipEditOps(base, "b", -sec(6));
    expect(clamped).toEqual([{ type: "clip.slip", clipId: "b", delta: -sec(5) }]);
    applyOps(base, clamped); // must not throw
    // beyond handles entirely → no ops
    expect(slipEditOps(base, "b", -sec(5)).length).toBe(1);
    expect(slipEditOps(base, "b", -sec(5) - 1)).toEqual([{ type: "clip.slip", clipId: "b", delta: -sec(5) }]);
    // non-media clip yields no ops
    expect(slipEditOps(base, "missing", sec(1))).toEqual([]);
  });

  it("slide moves the clip while neighbors absorb; total coverage unchanged", () => {
    const { p, trackId } = fixture();
    const base = threeClips(p, trackId);
    const { next } = applyOps(base, slideEditOps(base, "b", sec(1)));
    expect(clipEnd(media("a", next))).toBe(sec(6));
    expect(media("b", next).start).toBe(sec(6));
    expect(media("c", next).start).toBe(sec(11));
    expect(media("c", next).sourceIn).toBe(sec(11));
    // edge clip has no left neighbor → no slide
    expect(slideEditOps(base, "a", sec(1))).toEqual([]);
  });

  it("ripple-insert shifts later clips and inserts", () => {
    const { p, trackId } = fixture();
    const base = threeClips(p, trackId);
    const ins = makeVideoClip({
      id: "ins", assetId: "asset1", start: sec(5), sourceIn: 0, sourceOut: sec(2),
    });
    const ops = rippleInsertOps(base, sec(5), sec(2), [{ type: "clip.add", trackId, clip: ins }]);
    const { next } = applyOps(base, ops);
    expect(media("a", next).start).toBe(0);
    expect(media("ins", next).start).toBe(sec(5));
    expect(media("b", next).start).toBe(sec(7));
    expect(media("c", next).start).toBe(sec(12));
  });
});

describe("linked clips", () => {
  it("link/unlink roundtrip via ops and expandLinked gathers partners", () => {
    const p = createProject();
    const va: MediaAsset = {
      id: "v", name: "v.mp4", kind: "video", sourceUrl: "blob:v", durationTicks: sec(10),
    };
    const aa: MediaAsset = {
      id: "au", name: "a.wav", kind: "audio", sourceUrl: "blob:a", durationTicks: sec(10),
    };
    p.assets.v = va; p.assets.au = aa;
    p.tracks.push(createTrack("video", "V1", "tV"), createTrack("audio", "A1", "tA"));
    let cur = applyOps(p, [
      {
        type: "clip.add", trackId: "tV",
        clip: makeVideoClip({ id: "vc", assetId: "v", start: 0, sourceIn: 0, sourceOut: sec(5) }),
      },
      {
        type: "clip.add", trackId: "tA",
        clip: makeAudioClip({ id: "ac", assetId: "au", start: 0, sourceIn: 0, sourceOut: sec(5) }),
      },
    ]).next;
    const { next, inverse } = applyOps(cur, [
      { type: "clip.link", clipIds: ["vc", "ac"], linkId: "link1" },
    ]);
    expect(findClip(next, "vc")!.clip.linkId).toBe("link1");
    // selecting one expands to both
    expect(expandLinked(next, ["vc"]).sort()).toEqual(["ac", "vc"]);
    // unlink via inverse
    const un = applyOps(next, inverse).next;
    expect(findClip(un, "vc")!.clip.linkId).toBeUndefined();
    expect(expandLinked(un, ["vc"])).toEqual(["vc"]);
  });
});

describe("markers", () => {
  it("add/set/remove with inverses; keeps sorted order", () => {
    const p = createProject();
    const { next: n1 } = applyOps(p, [
      { type: "marker.add", marker: { id: "m2", at: sec(5), label: "beat" } },
      { type: "marker.add", marker: { id: "m1", at: sec(1), label: "in" } },
    ]);
    expect(n1.markers!.map((m) => m.id)).toEqual(["m1", "m2"]);
    const { next: n2, inverse } = applyOps(n1, [
      { type: "marker.set", markerId: "m1", patch: { label: "intro", color: "#f0f" } },
    ]);
    expect(n2.markers![0]!.label).toBe("intro");
    const restored = applyOps(n2, inverse).next;
    expect(restored.markers![0]!.label).toBe("in");
    const { next: n3 } = applyOps(n2, [{ type: "marker.remove", markerId: "m2" }]);
    expect(n3.markers).toHaveLength(1);
  });
});
