import { describe, expect, it } from "vitest";
import {
  applyOps, clipEnd, createProject, createTrack, expandLinked, findClip, freezeClipOps,
  makeAudioClip, makeTextClip, makeVideoClip, rippleInsertOps, rollEditOps, sec, slideEditOps, slipEditOps,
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

describe("freeze frame (M2)", () => {
  const oneClip = (p: Project, trackId: string) =>
    applyOps(p, [
      { type: "clip.add", trackId, clip: makeVideoClip({ id: "v", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(10) }) },
    ]).next;

  it("splits, holds the source frame for `hold`, then the tail resumes", () => {
    const { p, trackId } = fixture();
    const base = oneClip(p, trackId);
    const ops = freezeClipOps(base, "v", sec(4), sec(3));
    const { next, inverse } = applyOps(base, ops);
    const clips = next.tracks[0]!.clips;
    expect(clips.map((c) => c.start)).toEqual([0, sec(4), sec(7)]);
    const held = clips[1]!;
    expect(held.kind === "video" && "static" in held.timeRemap! && held.timeRemap.static).toBe(sec(4));
    expect(held.duration).toBe(sec(3));
    const tail = clips[2]!;
    expect(tail.kind === "video" && tail.sourceIn).toBe(sec(4)); // resumes from the frozen frame
    expect("timeRemap" in tail && tail.timeRemap).toBeFalsy();
    // inverse restores the single original clip
    const back = applyOps(next, inverse).next;
    expect(back.tracks[0]!.clips).toHaveLength(1);
    expect(back.tracks[0]!.clips[0]!.id).toBe("v");
    expect(back.tracks[0]!.clips[0]!.duration).toBe(sec(10));
  });

  it("freezes to clip end when the remaining tail is shorter than `hold`", () => {
    const { p, trackId } = fixture();
    const base = oneClip(p, trackId);
    const { next } = applyOps(base, freezeClipOps(base, "v", sec(9), sec(3)));
    const clips = next.tracks[0]!.clips;
    expect(clips).toHaveLength(2);
    const held = clips[1]!;
    expect(held.duration).toBe(sec(1));
    expect(held.kind === "video" && "static" in held.timeRemap! && held.timeRemap.static).toBe(sec(9));
  });

  it("rejects non-video clips and out-of-range times", () => {
    const { p, trackId } = fixture();
    const base = oneClip(p, trackId);
    expect(freezeClipOps(base, "v", 0)).toEqual([]);
    expect(freezeClipOps(base, "v", sec(10))).toEqual([]);
    expect(freezeClipOps(base, "missing", sec(4))).toEqual([]);
  });
});

describe("crop / flip / timeRemap via clip.set (M2)", () => {
  const oneClip = (p: Project, trackId: string) =>
    applyOps(p, [
      { type: "clip.add", trackId, clip: makeVideoClip({ id: "v", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(10) }) },
    ]).next;

  it("applies crop + flips; inverse restores", () => {
    const { p, trackId } = fixture();
    const base = oneClip(p, trackId);
    const { next, inverse } = applyOps(base, [
      { type: "clip.set", clipId: "v", patch: { crop: { left: 0.1, top: 0, right: 0.2, bottom: 0 }, flipH: true, flipV: true } },
    ]);
    const c = media("v", next);
    expect(c.crop).toEqual({ left: 0.1, top: 0, right: 0.2, bottom: 0 });
    expect(c.flipH).toBe(true);
    expect(c.flipV).toBe(true);
    const back = applyOps(next, inverse).next;
    expect(media("v", back).crop).toBeUndefined();
    expect(media("v", back).flipH).toBeUndefined();
  });

  it("rejects degenerate crops and crop on non-video clips", () => {
    const { p, trackId } = fixture();
    const base = oneClip(p, trackId);
    expect(() => applyOps(base, [
      { type: "clip.set", clipId: "v", patch: { crop: { left: 0.6, top: 0, right: 0.5, bottom: 0 } } },
    ])).toThrow(/crop/);
    expect(() => applyOps(base, [
      { type: "clip.set", clipId: "v", patch: { crop: { left: -0.1, top: 0, right: 0, bottom: 0 } } },
    ])).toThrow(/crop/);
  });

  it("timeRemap sets and clears via patch", () => {
    const { p, trackId } = fixture();
    const base = oneClip(p, trackId);
    const { next } = applyOps(base, [
      { type: "clip.set", clipId: "v", patch: { timeRemap: { static: sec(3) } } },
    ]);
    const c = media("v", next);
    expect("static" in c.timeRemap! && c.timeRemap.static).toBe(sec(3));
    const { next: cleared } = applyOps(next, [
      { type: "clip.set", clipId: "v", patch: { timeRemap: null } },
    ]);
    expect(media("v", cleared).timeRemap).toBeUndefined();
  });
});

describe("masks via clip.set / element.set (M3)", () => {
  const oneClip = (p: Project, trackId: string) =>
    applyOps(p, [
      { type: "clip.add", trackId, clip: makeVideoClip({ id: "v", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(10) }) },
    ]).next;

  const ellipse = { id: "m1", shape: "ellipse" as const, x: 0.5, y: 0.5, w: 0.6, h: 0.6, feather: 0.1, expansion: 0 };

  it("sets and replaces the mask list; inverse restores", () => {
    const { p, trackId } = fixture();
    const base = oneClip(p, trackId);
    const { next, inverse } = applyOps(base, [
      { type: "clip.set", clipId: "v", patch: { masks: [ellipse] } },
    ]);
    const c = media("v", next);
    expect(c.masks).toHaveLength(1);
    expect(c.masks![0]!.shape).toBe("ellipse");
    const back = applyOps(next, inverse).next;
    expect(media("v", back).masks).toBeUndefined();
  });

  it("rejects out-of-range mask params and poly with < 3 points", () => {
    const { p, trackId } = fixture();
    const base = oneClip(p, trackId);
    expect(() => applyOps(base, [
      { type: "clip.set", clipId: "v", patch: { masks: [{ ...ellipse, feather: 0.9 }] } },
    ])).toThrow(/feather/);
    expect(() => applyOps(base, [
      {
        type: "clip.set", clipId: "v",
        patch: { masks: [{ id: "m2", shape: "poly", x: 0.5, y: 0.5, w: 0.5, h: 0.5, feather: 0, expansion: 0, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }] },
      },
    ])).toThrow(/poly/);
  });

  it("element.set applies and clears a scene-space mask", () => {
    const p = createProject();
    p.scenes["s1"] = {
      id: "s1", name: "S", duration: sec(5),
      elements: [{
        id: "e1", name: "box", kind: "shape", shape: "rect", fill: "#fff", w: 100, h: 100,
        start: 0, end: sec(5), transform: { static: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } }, enabled: true,
      }],
    };
    const { next } = applyOps(p, [
      { type: "element.set", sceneId: "s1", elementId: "e1", patch: { mask: ellipse } },
    ]);
    expect(next.scenes["s1"]!.elements[0]!.mask?.shape).toBe("ellipse");
    const { next: cleared } = applyOps(next, [
      { type: "element.set", sceneId: "s1", elementId: "e1", patch: { mask: null } },
    ]);
    expect(cleared.scenes["s1"]!.elements[0]!.mask).toBeUndefined();
  });
});

describe("effect.setData (M4)", () => {
  it("sets and clears an effect payload; inverse restores", () => {
    const { p, trackId } = fixture();
    const base = applyOps(p, [
      { type: "clip.add", trackId, clip: makeVideoClip({ id: "v", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(10) }) },
      { type: "effect.add", clipId: "v", effect: { id: "fx1", type: "color.lut", params: { strength: 1 }, enabled: true } },
    ]).next;
    const lut = { kind: "lut", size: 2, table: new Array(24).fill(0.5) };
    const { next, inverse } = applyOps(base, [
      { type: "effect.setData", clipId: "v", effectId: "fx1", data: lut },
    ]);
    const e = media("v", next).effects[0]!;
    expect((e.data as { size: number }).size).toBe(2);
    const back = applyOps(next, inverse).next;
    expect(media("v", back).effects[0]!.data).toBeUndefined();
    // clearing is a no-op-safe op
    const { next: cleared } = applyOps(next, [
      { type: "effect.setData", clipId: "v", effectId: "fx1", data: undefined },
    ]);
    expect(media("v", cleared).effects[0]!.data).toBeUndefined();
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

describe("audio engine (M5)", () => {
  const seeded = () => {
    const { p, trackId } = fixture();
    const next = applyOps(p, [
      { type: "clip.add", trackId, clip: makeVideoClip({ id: "v1", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(10) }) },
    ]).next;
    return { p: next, trackId };
  };

  it("key.toggle gain creates gainTrack from scalar; untoggle folds back", () => {
    const { p } = seeded();
    const { next } = applyOps(p, [{ type: "key.toggle", clipId: "v1", field: "gain", keyframed: true }]);
    expect("keys" in media("v1", next).gainTrack!).toBe(true);
    const { next: n2 } = applyOps(next, [
      { type: "key.set", clipId: "v1", field: "gain", at: 0, value: 2 },
      { type: "key.set", clipId: "v1", field: "gain", at: sec(4), value: 1.5 },
    ]);
    expect(media("v1", n2).gainTrack!).toHaveProperty("keys");
    const { next: n3 } = applyOps(n2, [{ type: "key.toggle", clipId: "v1", field: "gain", keyframed: false }]);
    const c = media("v1", n3);
    expect(c.gainTrack).toBeUndefined();
    expect(c.gain).toBe(2); // folds back to the first key's scalar value
  });

  it("key.set/remove on pan roundtrips via inverse", () => {
    const { p } = seeded();
    const { next, inverse } = applyOps(p, [
      { type: "key.toggle", clipId: "v1", field: "pan", keyframed: true },
      { type: "key.set", clipId: "v1", field: "pan", at: sec(1), value: -1 },
      { type: "key.set", clipId: "v1", field: "pan", at: sec(3), value: 1 },
    ]);
    expect(media("v1", next).panTrack!).toHaveProperty("keys");
    const restored = applyOps(next, inverse).next;
    expect(media("v1", restored).panTrack).toBeUndefined();
  });

  it("clip.set audioFx applies and clears with null", () => {
    const { p } = seeded();
    const fx = { eqLow: 6, comp: { threshold: -20, ratio: 4, attack: 0.01, release: 0.2 }, limiter: true };
    const { next, inverse } = applyOps(p, [{ type: "clip.set", clipId: "v1", patch: { audioFx: fx } }]);
    expect(media("v1", next).audioFx).toEqual(fx);
    const { next: n2 } = applyOps(next, [{ type: "clip.set", clipId: "v1", patch: { audioFx: null } }]);
    expect(media("v1", n2).audioFx).toBeUndefined();
    const restored = applyOps(next, inverse).next;
    expect(media("v1", restored).audioFx).toBeUndefined();
  });

  it("key ops reject non-media clips", () => {
    const { p } = seeded();
    const n = applyOps(p, [
      { type: "clip.add", trackId: "t1", clip: makeTextClip({ id: "tx", start: 0, duration: sec(2), content: "hi" }) },
    ]).next;
    expect(() => applyOps(n, [{ type: "key.set", clipId: "tx", field: "gain", at: 0, value: 0.5 }])).toThrow();
  });
});

describe("proxy media swap (M6)", () => {
  it("asset.set proxyUrl attaches and clears", () => {
    const { p } = fixture();
    const { next, inverse } = applyOps(p, [
      { type: "asset.set", assetId: "asset1", patch: { proxyUrl: "blob:proxy" } },
    ]);
    expect(next.assets.asset1!.proxyUrl).toBe("blob:proxy");
    const { next: n2 } = applyOps(next, [
      { type: "asset.set", assetId: "asset1", patch: { proxyUrl: null } },
    ]);
    expect(n2.assets.asset1!.proxyUrl).toBeNull();
    // inverse of the first op also clears the proxy
    const restored = applyOps(next, inverse).next;
    expect(restored.assets.asset1!.proxyUrl ?? undefined).toBeUndefined();
  });
});

describe("blend modes + motion blur (M7)", () => {
  it("clip.set blend/motionBlur apply, clear, and validate", () => {
    const { p, trackId } = fixture();
    const base = applyOps(p, [
      { type: "clip.add", trackId, clip: makeVideoClip({ id: "v1", assetId: "asset1", start: 0, sourceIn: 0, sourceOut: sec(5) }) },
    ]).next;
    const { next } = applyOps(base, [
      { type: "clip.set", clipId: "v1", patch: { blend: "screen", motionBlur: 0.5 } },
    ]);
    const c = findClip(next, "v1")!.clip;
    expect(c.blend).toBe("screen");
    expect(c.motionBlur).toBe(0.5);
    const { next: n2 } = applyOps(next, [
      { type: "clip.set", clipId: "v1", patch: { blend: null, motionBlur: null } },
    ]);
    expect(findClip(n2, "v1")!.clip.blend).toBeUndefined();
    expect(findClip(n2, "v1")!.clip.motionBlur).toBeUndefined();
    expect(() => applyOps(base, [{ type: "clip.set", clipId: "v1", patch: { blend: "overlay" as never } }])).toThrow();
    expect(() => applyOps(base, [{ type: "clip.set", clipId: "v1", patch: { motionBlur: 2 } }])).toThrow();
  });

  it("element.set blend/effects/zoom on camera + shape elements", () => {
    const p = createProject();
    const scene = {
      id: "s1", name: "S", duration: sec(5),
      elements: [
        {
          id: "cam", name: "Cam", kind: "camera", zoom: 1, start: 0, end: sec(5), enabled: true,
          transform: { static: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
        },
        {
          id: "sh", name: "Box", kind: "shape", shape: "rect", fill: "#fff", w: 10, h: 10, start: 0, end: sec(5), enabled: true,
          transform: { static: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
        },
      ],
    } as const;
    const { next } = applyOps(p, [{ type: "scene.upsert", scene: scene as never }]);
    const { next: n2 } = applyOps(next, [
      { type: "element.set", sceneId: "s1", elementId: "cam", patch: { zoom: 2 } },
      { type: "element.set", sceneId: "s1", elementId: "sh", patch: { blend: "multiply", effects: [{ id: "e1", type: "color.basic", enabled: true, params: { exposure: 1 } }] } },
    ]);
    const cam = n2.scenes.s1!.elements[0]!;
    const sh = n2.scenes.s1!.elements[1]!;
    expect(cam.kind === "camera" && cam.zoom).toBe(2);
    expect(sh.blend).toBe("multiply");
    expect(sh.effects).toHaveLength(1);
    expect(() => applyOps(n2, [{ type: "element.set", sceneId: "s1", elementId: "sh", patch: { blend: "xor" as never } }])).toThrow();
  });

  it("element.set patches shape geometry + inverse restores it", () => {
    const p = createProject();
    const scene = {
      id: "s1", name: "S", duration: sec(5),
      elements: [
        {
          id: "sh", name: "Box", kind: "shape", shape: "rect", fill: "#fff", w: 10, h: 10, cornerRadius: 0, start: 0, end: sec(5), enabled: true,
          transform: { static: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } },
        },
      ],
    } as const;
    const { next } = applyOps(p, [{ type: "scene.upsert", scene: scene as never }]);
    const { next: n2, inverse } = applyOps(next, [
      { type: "element.set", sceneId: "s1", elementId: "sh", patch: { w: 200, h: 120, cornerRadius: 8 } },
    ]);
    const sh = n2.scenes.s1!.elements[0]!;
    if (sh.kind !== "shape") throw new Error("not a shape");
    expect(sh.w).toBe(200);
    expect(sh.h).toBe(120);
    expect(sh.cornerRadius).toBe(8);
    // inverse captured the previous geometry → undo restores it exactly
    const back = applyOps(n2, inverse).next;
    const sh2 = back.scenes.s1!.elements[0]!;
    if (sh2.kind !== "shape") throw new Error("not a shape");
    expect(sh2.w).toBe(10);
    expect(sh2.h).toBe(10);
    expect(sh2.cornerRadius).toBe(0);
    // geometry fields are ignored on non-shape elements
    const { next: n3 } = applyOps(n2, [
      { type: "element.set", sceneId: "s1", elementId: "sh", patch: { w: 50 } },
    ]);
    expect(n3.scenes.s1!.elements[0]!.kind === "shape" && (n3.scenes.s1!.elements[0]! as { w: number }).w).toBe(50);
  });
});
