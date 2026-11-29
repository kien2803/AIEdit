/// <reference path="./raw.d.ts" />
/**
 * Bundled doctrine sources — `.md` files inlined via `?raw` imports so the
 * resolver works identically in the browser bundle and under vitest.
 * The .md files remain the editable source of truth; this file only wires
 * them into code. Node-side consumers must read the files from disk.
 */
import motionDoctrine from "../../skills/motion-doctrine.md?raw";
import compositionAndHierarchy from "../../skills/composition-and-hierarchy.md?raw";
import kineticTypography from "../../skills/kinetic-typography.md?raw";
import timingAndEasing from "../../skills/timing-and-easing.md?raw";
import sceneContinuity from "../../skills/scene-continuity.md?raw";
import transitionDesign from "../../skills/transition-design.md?raw";
import cameraAndParallax from "../../skills/camera-and-parallax.md?raw";
import shapeAnimation from "../../skills/shape-animation.md?raw";
import motionBlur from "../../skills/motion-blur.md?raw";
import motionCritique from "../../skills/motion-critique.md?raw";

export const RAW_SKILL_DOCS: Record<string, string> = {
  "motion-doctrine": motionDoctrine,
  "composition-and-hierarchy": compositionAndHierarchy,
  "kinetic-typography": kineticTypography,
  "timing-and-easing": timingAndEasing,
  "scene-continuity": sceneContinuity,
  "transition-design": transitionDesign,
  "camera-and-parallax": cameraAndParallax,
  "shape-animation": shapeAnimation,
  "motion-blur": motionBlur,
  "motion-critique": motionCritique,
};
