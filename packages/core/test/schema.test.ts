import { describe, expect, it } from "vitest";
import {
  capabilitySummary,
  getPropSpec,
  listTargets,
  PROP_TARGETS,
  propsForTarget,
  validatePropValue,
  validateProps,
  type PropSpec,
} from "../src/schema.js";

describe("property schema", () => {
  it("declares every expected target", () => {
    const targets = listTargets();
    for (const t of [
      "transform", "textStyle", "shape", "clip", "elementTiming",
      "transition", "particle", "animator",
      "effect.style.grayscale", "effect.style.vignette", "effect.color.basic",
    ]) {
      expect(targets).toContain(t);
    }
  });

  it("transform covers exactly the Transform fields, all keyframable", () => {
    const ids = propsForTarget("transform").map((p) => p.id);
    expect(ids.sort()).toEqual(["opacity", "rotation", "scaleX", "scaleY", "x", "y"]);
    expect(propsForTarget("transform").every((p) => p.keyframable && p.easable)).toBe(true);
  });

  it("every spec has label, default, and support flags", () => {
    for (const [target, specs] of Object.entries(PROP_TARGETS)) {
      for (const s of specs) {
        expect(s.label, `${target}.${s.id}`).toBeTruthy();
        expect(s.preview).toBe(true);
        expect(s.export).toBe(true);
        if (s.type === "enum") expect(s.options!.length).toBeGreaterThan(0);
      }
    }
  });

  it("validatePropValue enforces range + rules", () => {
    const op = getPropSpec("transform", "opacity")!;
    expect(validatePropValue(op, 0.5)).toEqual([]);
    expect(validatePropValue(op, 1.5).length).toBe(1);
    expect(validatePropValue(op, "hi").length).toBe(1);

    const size = getPropSpec("textStyle", "fontSize")!;
    expect(validatePropValue(size, -4).length).toBe(1);
    expect(validatePropValue(size, 48)).toEqual([]);
  });

  it("enforces enum options and color format", () => {
    const align = getPropSpec("textStyle", "align")!;
    expect(validatePropValue(align, "center")).toEqual([]);
    expect(validatePropValue(align, "justify").length).toBe(1);

    const color = getPropSpec("textStyle", "color")!;
    expect(validatePropValue(color, "#a1b2c3")).toEqual([]);
    expect(validatePropValue(color, "red").length).toBe(1);
  });

  it("validateProps flags unknown properties", () => {
    const issues = validateProps("transform", { x: 10, bogus: 1 });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.prop).toBe("bogus");
  });

  it("capabilitySummary exposes props + keyframable lists", () => {
    const s = capabilitySummary();
    expect(s.transform!.props).toContain("opacity");
    expect(s.transform!.keyframable).toContain("opacity");
    expect(s.textStyle!.keyframable).not.toContain("align");
    expect(s["effect.color.basic"]!.props).toContain("exposure");
  });

  it("integer and ticks types validate correctly", () => {
    const tick: PropSpec = {
      id: "t", type: "ticks", label: "t", default: 0,
      min: 0, keyframable: false, preview: true, export: true,
    };
    expect(validatePropValue(tick, 90000)).toEqual([]);
    expect(validatePropValue(tick, 1.5).length).toBe(1);
    expect(validatePropValue(tick, -3).length).toBe(1);
  });
});
