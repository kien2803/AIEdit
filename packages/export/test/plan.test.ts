import { describe, expect, it } from "vitest";
import {
  applyOps, createProject, createTrack, makeAudioClip, makeVideoClip,
  makeTextClip, sec, type MediaAsset, type Project, type VideoClip,
} from "@aiedit/core";
import { buildExportPlan, buildFramePlan, needsFrameRender } from "../src/plan.js";

function proj(clips: Parameters<typeof makeVideoClip>[0][], kind: "video" | "audio" | "text" = "video"): Project {
  const p = createProject({ width: 1280, height: 720, fps: { num: 30, den: 1 } });
  const a: MediaAsset = {
    id: "a1", name: "v.mp4", kind: "video", sourceUrl: "blob:x",
    durationTicks: sec(30), width: 1280, height: 720, hasAudio: true,
  };
  p.assets[a.id] = a;
  p.tracks.push(createTrack(kind, "T", "t1"));
  for (const c of clips) {
    const clip = kind === "audio"
      ? makeAudioClip({ ...c })
      : makeVideoClip({ ...c });
    p.tracks[0]!.clips.push(clip);
  }
  return p;
}

describe("buildExportPlan", () => {
  it("single clip → trim + overlay onto base", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: sec(1), sourceOut: sec(6) }]);
    const plan = buildExportPlan(p);
    expect(plan.durationSec).toBeCloseTo(5);
    expect(plan.inputs).toHaveLength(1);
    const fc = plan.filterComplex;
    expect(fc).toContain("trim=start=1:end=6");
    expect(fc).toContain("color=c=black:s=1280x720");
    expect(fc).toContain("overlay");
    expect(fc).toContain("atrim");
    expect(plan.argv.join(" ")).toContain("-c:v libx264");
  });

  it("two clips at different times get separate enable windows", () => {
    const p = proj([
      { assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(5) },
      { assetId: "a1", start: sec(5), sourceIn: sec(10), sourceOut: sec(15) },
    ]);
    const plan = buildExportPlan(p);
    expect(plan.durationSec).toBeCloseTo(10);
    expect(plan.filterComplex).toContain("between(t,0,5)");
    expect(plan.filterComplex).toContain("between(t,5,10)");
  });

  it("speed maps to setpts + atempo", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(10), speed: 2 }]);
    const plan = buildExportPlan(p);
    expect(plan.durationSec).toBeCloseTo(5);
    expect(plan.filterComplex).toContain("setpts=PTS/2");
    expect(plan.filterComplex).toContain("atempo=2");
  });

  it("audio clip contributes delayed audio branch", () => {
    const p = proj([{ assetId: "a1", start: sec(3), sourceIn: 0, sourceOut: sec(5) }], "audio");
    const plan = buildExportPlan(p);
    expect(plan.filterComplex).toContain("adelay=3000|3000");
  });

  it("negative speed maps to setpts + reverse (video + audio)", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(10), speed: -2 }]);
    const plan = buildExportPlan(p);
    const fc = plan.filterComplex;
    expect(fc).toContain("setpts=PTS/2");
    expect(fc).toContain("reverse");
    expect(fc).toContain("areverse");
  });

  it("crop + flip map to ffmpeg crop/hflip/vflip filters", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(5) }]);
    const c = p.tracks[0]!.clips[0] as VideoClip;
    c.crop = { left: 0.25, top: 0.1, right: 0.25, bottom: 0.1 };
    c.flipH = true;
    c.flipV = true;
    const fc = buildExportPlan(p).filterComplex;
    expect(fc).toContain("crop=iw*0.5000:ih*0.8000:iw*0.2500:ih*0.1000");
    expect(fc).toContain("hflip");
    expect(fc).toContain("vflip");
  });

  it("flipped text clip flips its PNG input", () => {
    const p = createProject({ width: 1280, height: 720 });
    p.tracks.push(createTrack("text", "T1", "t1"));
    const tc = makeTextClip({ start: 0, duration: sec(3), content: "hi" });
    tc.id = "tx1";
    tc.flipH = true;
    p.tracks[0]!.clips.push(tc);
    expect(buildExportPlan(p, { tx1: { w: 200, h: 80 } }).filterComplex).toContain("hflip");
  });

  it("color v2 effects map to ffmpeg filters (colorbalance/hue/curves/unsharp)", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(5) }]);
    const c = p.tracks[0]!.clips[0] as VideoClip;
    c.effects.push(
      { id: "w", type: "color.wheels", enabled: true, params: { shadows: -0.2, midtones: 0, highlights: 0.4, tint: 0, tintAmt: 0 } },
      { id: "h", type: "color.hsl", enabled: true, params: { hue: 30, saturation: -0.2, lightness: 0 } },
      { id: "cv", type: "color.curves", enabled: true, params: { p0: 0, p1: 0.1, p2: 0.3, p3: 0.5, p4: 0.6, p5: 0.7, p6: 0.9, p7: 1 } },
      { id: "sh", type: "fx.sharpen", enabled: true, params: { amount: 0.5 } },
    );
    const fc = buildExportPlan(p).filterComplex;
    expect(fc).toContain("colorbalance=");
    expect(fc).toContain("hue=h=30.0:s=0.800");
    expect(fc).toContain("curves=master=");
    expect(fc).toContain("unsharp=5:5:1.00");
  });

  it("linear curves are a no-op in the filter graph", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(5) }]);
    const c = p.tracks[0]!.clips[0] as VideoClip;
    c.effects.push({
      id: "cv", type: "color.curves", enabled: true,
      params: { p0: 0, p1: 1 / 7, p2: 2 / 7, p3: 3 / 7, p4: 4 / 7, p5: 5 / 7, p6: 6 / 7, p7: 1 },
    });
    expect(buildExportPlan(p).filterComplex).not.toContain("curves=");
  });

  it("text clip becomes a looped PNG input", () => {
    const p = createProject({ width: 1280, height: 720 });
    p.tracks.push(createTrack("text", "T1", "t1"));
    const tc = makeTextClip({ start: sec(1), duration: sec(3), content: "hi" });
    tc.id = "tx1";
    p.tracks[0]!.clips.push(tc);
    const plan = buildExportPlan(p, { tx1: { w: 200, h: 80 } });
    expect(plan.inputs[0]!.textClipId).toBe("tx1");
    expect(plan.argv.join(" ")).toContain("-loop 1");
    expect(plan.filterComplex).toContain("between(t,1,4)");
  });
});

describe("buildFramePlan (P8)", () => {
  const frameProject = () => proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(10) }]);

  it("unchunked: single frames.mjpeg input", () => {
    const plan = buildFramePlan(frameProject());
    expect(plan.chunkFiles).toHaveLength(0);
    expect(plan.videoArgv.join(" ")).toContain("-i frames.mjpeg");
    expect(plan.frameCount).toBe(300);
  });

  it("chunked: concat-protocol input + named chunk files", () => {
    const plan = buildFramePlan(frameProject(), { chunkFrames: 90 });
    expect(plan.chunkFiles).toHaveLength(4); // 300 frames / 90
    expect(plan.chunkFiles[0]).toBe("chunk000.mjpeg");
    const argv = plan.videoArgv.join(" ");
    expect(argv).toContain("-i concat:chunk000.mjpeg|chunk001.mjpeg|chunk002.mjpeg|chunk003.mjpeg");
    expect(argv).toContain("image2pipe");
  });

  it("timeRemap (freeze / speed ramp) forces the frame-render path", () => {
    const p = frameProject();
    (p.tracks[0]!.clips[0] as VideoClip).timeRemap = { static: sec(2) };
    expect(needsFrameRender(p)).toBe(true);
  });

  it("track transitions force the frame-render path", () => {
    const p = frameProject();
    p.tracks[0]!.transitions = [{ id: "tr1", aId: "x", bId: "y", duration: sec(1), timing: "linear", presentation: "crossfade" }];
    expect(needsFrameRender(p)).toBe(true);
  });

  it("clip masks force the frame-render path", () => {
    const p = frameProject();
    (p.tracks[0]!.clips[0] as VideoClip).masks = [
      { id: "m1", shape: "ellipse", x: 0.5, y: 0.5, w: 0.6, h: 0.6, feather: 0.1, expansion: 0 },
    ];
    expect(needsFrameRender(p)).toBe(true);
  });

  it("color.lut forces the frame-render path", () => {
    const p = frameProject();
    (p.tracks[0]!.clips[0] as VideoClip).effects.push(
      { id: "l", type: "color.lut", enabled: true, params: { strength: 1 }, data: { kind: "lut", size: 2, table: new Array(24).fill(0.5) } },
    );
    expect(needsFrameRender(p)).toBe(true);
  });

  it("element masks inside scenes force the frame-render path", () => {
    const p = frameProject();
    p.scenes["s1"] = {
      id: "s1", name: "S", duration: sec(5),
      elements: [{
        id: "e1", name: "box", kind: "shape", shape: "rect", fill: "#fff", w: 100, h: 100,
        start: 0, end: sec(5), transform: { static: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 } }, enabled: true,
        mask: { id: "m1", shape: "rect", x: 0.5, y: 0.5, w: 0.8, h: 0.8, feather: 0, expansion: 0 },
      }],
    };
    expect(needsFrameRender(p)).toBe(true);
  });
});

describe("audio engine (M5)", () => {
  it("audioFx maps to equalizer/acompressor/alimiter filters", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(10) }]);
    (p.tracks[0]!.clips[0] as VideoClip).audioFx = {
      eqLow: 6, eqMid: -3, eqHigh: 2,
      comp: { threshold: -20, ratio: 4, attack: 0.01, release: 0.2 },
      limiter: true,
    };
    const fc = buildExportPlan(p).filterComplex;
    expect(fc).toContain("equalizer=f=200");
    expect(fc).toContain("equalizer=f=1000");
    expect(fc).toContain("equalizer=f=4000");
    expect(fc).toContain("acompressor=");
    expect(fc).toContain("alimiter=");
  });

  it("keyframed gain emits a per-frame volume expression", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(10) }]);
    (p.tracks[0]!.clips[0] as VideoClip).gainTrack = {
      keys: [
        { at: 0, value: 0, ease: { kind: "linear" } },
        { at: sec(5), value: 1, ease: { kind: "linear" } },
      ],
    };
    const fc = buildExportPlan(p).filterComplex;
    expect(fc).toContain("volume=volume='if(lt(t,5)");
    expect(fc).toContain("eval=frame");
  });

  it("keyframed pan uses channelsplit + per-channel volume expr", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(10) }], "audio");
    (p.tracks[0]!.clips[0] as VideoClip).panTrack = {
      keys: [
        { at: 0, value: -1, ease: { kind: "linear" } },
        { at: sec(10), value: 1, ease: { kind: "linear" } },
      ],
    };
    const fc = buildExportPlan(p).filterComplex;
    expect(fc).toContain("channelsplit");
    expect(fc).toContain("cos((");
    expect(fc).toContain("sin((");
  });

  it("A/B transition extends audio tail + fades in/out", () => {
    const p = proj([
      { id: "a", assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(5) },
      { id: "b", assetId: "a1", start: sec(5), sourceIn: sec(10), sourceOut: sec(15) },
    ]);
    p.tracks[0]!.transitions = [{ id: "tr1", aId: "a", bId: "b", duration: sec(1), timing: "linear", presentation: "crossfade" }];
    const fc = buildExportPlan(p).filterComplex;
    expect(fc).toContain("atrim=start=0:end=6");      // tail borrows source
    expect(fc).toContain("afade=t=out:st=5:d=1");    // tail fades out
    expect(fc).toContain("afade=t=in:st=0:d=1");     // incoming fades in
  });
});

describe("M7 — chroma key + blend/motionBlur routing", () => {
  it("fx.chroma maps to chromakey filter (green default)", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(5) }]);
    (p.tracks[0]!.clips[0] as VideoClip).effects.push(
      { id: "ck", type: "fx.chroma", enabled: true, params: { hue: 120, similarity: 0.4, softness: 0.1 } },
    );
    const fc = buildExportPlan(p).filterComplex;
    expect(fc).toContain("chromakey=0x00ff00:0.400:0.100");
  });

  it("non-normal blend forces frame render", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(5) }]);
    (p.tracks[0]!.clips[0] as VideoClip).blend = "screen";
    expect(needsFrameRender(p)).toBe(true);
  });

  it("motionBlur forces frame render", () => {
    const p = proj([{ assetId: "a1", start: 0, sourceIn: 0, sourceOut: sec(5) }]);
    (p.tracks[0]!.clips[0] as VideoClip).motionBlur = 0.5;
    expect(needsFrameRender(p)).toBe(true);
  });
});
