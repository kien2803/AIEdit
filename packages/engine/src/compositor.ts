import type { Clip, EffectInstance, LutData, Project, Transform } from "@aiedit/core";
import { sample, ticks } from "@aiedit/core";
import type { TimeTicks } from "@aiedit/core";
import { uniformsFor, NEUTRAL_UNIFORMS, type EffectUniforms } from "./effects.js";
import { lutAtlasPixels } from "./lut.js";
import type { MediaHandle } from "./mediaPool.js";

const VERT = `#version 300 es
precision highp float;
in vec2 aPos;     // quad corner -1..1
in vec2 aUV;
uniform mat3 uModel;   // model -> clip space
out vec2 vUV;
void main() {
  vec3 p = uModel * vec3(aPos, 1.0);
  gl_Position = vec4(p.xy, 0.0, 1.0);
  vUV = aUV;
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uTex;
uniform float uOpacity;
uniform float uExposure;
uniform float uContrast;
uniform float uSaturation;
uniform float uTemperature;
uniform float uGrayscale;
uniform float uVignette;
uniform vec4 uCrop;      // edge fractions: left, top, right, bottom
uniform sampler2D uMask; // drawn-quad alpha mask (r channel = keep)
uniform float uHasMask;
// color v2 (M4)
uniform float uShadows;
uniform float uMidtones;
uniform float uHighlights;
uniform float uTintHue;
uniform float uTintAmt;
uniform float uHueShift;
uniform float uSatShift;
uniform float uLightShift;
uniform float uSharpen;
uniform vec2 uTexel;
uniform float uCurve[8];
uniform float uCurveOn;
uniform sampler2D uLut;
uniform float uLutSize;
uniform float uLutStrength;
// chroma key (M7): key hue (0..1), similarity threshold, edge softness
uniform float uChromaOn;
uniform float uChromaH;
uniform float uChromaTol;
uniform float uChromaSoft;
out vec4 frag;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

// hue (0..1) + saturation for chroma keying
vec2 rgb2hs(vec3 c) {
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float d = mx - mn;
  float h = 0.0;
  if (d > 1e-5) {
    if (mx == c.r) h = mod((c.g - c.b) / d, 6.0);
    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    h /= 6.0;
  }
  float s = mx > 1e-5 ? d / mx : 0.0;
  return vec2(h, s);
}

mat3 hueRot(float a) {
  vec3 k = vec3(0.57735);
  float c = cos(a), s = sin(a);
  vec3 kk = k * k * (1.0 - c);
  return mat3(
    kk.x + c,       kk.y + k.z * s, kk.z - k.y * s,
    kk.x - k.z * s, kk.y + c,       kk.z + k.x * s,
    kk.x + k.y * s, kk.y - k.x * s, kk.z + c);
}

float evalCurve(float v) {
  float x = clamp(v, 0.0, 1.0) * 7.0;
  float f = x - floor(x);
  int i = int(min(floor(x), 6.0));
  return mix(uCurve[i], uCurve[i + 1], f);
}

vec3 lutSample(vec3 c) {
  float n = uLutSize;
  float b = clamp(c.b, 0.0, 1.0) * (n - 1.0);
  float b0 = floor(b);
  float f = b - b0;
  float r = clamp(c.r, 0.0, 1.0) * (n - 1.0);
  float g = clamp(c.g, 0.0, 1.0) * (n - 1.0);
  vec2 t0 = vec2((b0 * n + r + 0.5) / (n * n), (g + 0.5) / n);
  vec2 t1 = vec2((min(b0 + 1.0, n - 1.0) * n + r + 0.5) / (n * n), (g + 0.5) / n);
  return mix(texture(uLut, t0).rgb, texture(uLut, t1).rgb, f);
}

void main() {
  vec2 uv = vec2(
    uCrop.x + vUV.x * (1.0 - uCrop.x - uCrop.z),
    uCrop.y + vUV.y * (1.0 - uCrop.y - uCrop.w));
  vec4 c = texture(uTex, uv);
  float keep = mix(1.0, texture(uMask, vUV).r, uHasMask);
  // chroma key acts on the source pixel before grading
  if (uChromaOn > 0.5) {
    vec2 hs = rgb2hs(c.rgb);
    float dh = abs(hs.x - uChromaH);
    dh = min(dh, 1.0 - dh);
    float score = max(0.0, 1.0 - dh * 4.0) * clamp(hs.y / 0.5, 0.0, 1.0);
    keep *= 1.0 - smoothstep(uChromaTol - uChromaSoft, uChromaTol + uChromaSoft, score);
  }
  vec3 rgb = c.rgb;
  if (uSharpen > 0.001) {
    vec3 nb = texture(uTex, uv + vec2(0.0, -uTexel.y)).rgb
            + texture(uTex, uv + vec2(0.0, uTexel.y)).rgb
            + texture(uTex, uv + vec2(-uTexel.x, 0.0)).rgb
            + texture(uTex, uv + vec2(uTexel.x, 0.0)).rgb;
    rgb += uSharpen * (rgb * 5.0 - nb);
  }
  rgb = rgb * exp2(uExposure);
  rgb = (rgb - 0.5) * uContrast + 0.5;
  float luma = dot(rgb, LUMA);
  rgb = mix(vec3(luma), rgb, uSaturation);
  rgb += vec3(uTemperature * 0.1, 0.0, -uTemperature * 0.1);
  rgb = mix(rgb, vec3(luma), uGrayscale);
  // three-way tonal offsets (color.wheels)
  float wSh = 1.0 - smoothstep(0.0, 0.5, luma);
  float wHi = smoothstep(0.5, 1.0, luma);
  float wMid = max(0.0, 1.0 - wSh - wHi);
  rgb += (wSh * uShadows + wMid * uMidtones + wHi * uHighlights) * 0.5;
  // 8-point luma curve
  if (uCurveOn > 0.5) {
    float nl = evalCurve(clamp(luma, 0.0, 1.0));
    rgb *= nl / max(luma, 1.0 / 255.0);
  }
  // HSL
  if (uHueShift != 0.0) rgb = hueRot(uHueShift) * rgb;
  if (uSatShift != 0.0) {
    float l2 = dot(rgb, LUMA);
    rgb = mix(vec3(l2), rgb, 1.0 + uSatShift);
  }
  rgb += uLightShift * rgb * (1.0 - rgb);
  // tint = blended hue rotation
  if (uTintAmt > 0.001) rgb = mix(rgb, hueRot(uTintHue) * rgb, uTintAmt);
  // LUT is applied last — it IS the grade
  if (uLutStrength > 0.001) rgb = mix(rgb, lutSample(rgb), uLutStrength);
  float d = distance(vUV, vec2(0.5));
  rgb *= 1.0 - uVignette * smoothstep(0.35, 0.75, d);
  frag = vec4(clamp(rgb, 0.0, 1.0), c.a * uOpacity * keep);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(s) ?? "shader compile failed");
  }
  return s;
}

/**
 * WebGL2 compositor. Given the set of visual clips active at t, draws each as
 * a textured quad bottom-to-top (track order: last video track = bottom).
 */
export class Compositor {
  private gl: WebGL2RenderingContext;

  /** Average luma (0..1) of the current framebuffer — strided readback. */
  sampleLuma(): number {
    const { width, height } = this.canvas;
    if (!width || !height) return 0;
    const buf = new Uint8Array(width * height * 4);
    this.gl.readPixels(0, 0, width, height, this.gl.RGBA, this.gl.UNSIGNED_BYTE, buf);
    let sum = 0;
    const step = 4 * 97; // ~97px stride
    let n = 0;
    for (let i = 0; i + 2 < buf.length; i += step) {
      sum += 0.2126 * buf[i]! + 0.7152 * buf[i + 1]! + 0.0722 * buf[i + 2]!;
      n++;
    }
    return n ? sum / n / 255 : 0;
  }
  private prog: WebGLProgram;
  private vbo: WebGLBuffer;
  private texCache = new WeakMap<object, WebGLTexture>();
  private maskTex: WebGLTexture | null = null;
  private fbo: WebGLFramebuffer;
  private fboTex: WebGLTexture;
  private W: number;
  private H: number;
  private uModel: WebGLUniformLocation;
  private uCurveLoc: WebGLUniformLocation | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null>;
  /** LUT atlas textures keyed by effect id; rebuilt when effect object identity changes. */
  private lutTex = new Map<string, { tex: WebGLTexture; ref: EffectInstance }>();

  constructor(private canvas: HTMLCanvasElement, private project: Project) {
    this.W = project.settings.width;
    this.H = project.settings.height;
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error("WebGL2 unavailable");
    this.gl = gl;

    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) ?? "link failed");
    }
    this.prog = prog;
    gl.useProgram(prog);

    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    // pos.xy (NDC quad) + uv
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 0, 0,  1, -1, 1, 0,  -1, 1, 0, 1,
      -1, 1, 0, 1,   1, -1, 1, 0,   1, 1, 1, 1,
    ]), gl.STATIC_DRAW);
    this.vbo = vbo;
    const aPos = gl.getAttribLocation(prog, "aPos");
    const aUV = gl.getAttribLocation(prog, "aUV");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(aUV);
    gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, 16, 8);

    this.uModel = gl.getUniformLocation(prog, "uModel")!;
    this.uniforms = {};
    for (const n of [
      "uTex", "uOpacity", "uExposure", "uContrast", "uSaturation", "uTemperature", "uGrayscale",
      "uVignette", "uCrop", "uMask", "uHasMask",
      "uShadows", "uMidtones", "uHighlights", "uTintHue", "uTintAmt",
      "uHueShift", "uSatShift", "uLightShift", "uSharpen", "uTexel", "uCurveOn",
      "uLut", "uLutSize", "uLutStrength",
      "uChromaOn", "uChromaH", "uChromaTol", "uChromaSoft",
    ]) {
      this.uniforms[n] = gl.getUniformLocation(prog, n);
    }
    this.uCurveLoc = gl.getUniformLocation(prog, "uCurve[0]") ?? gl.getUniformLocation(prog, "uCurve");
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    // offscreen target for the post-process (adjustment) pass
    this.fboTex = gl.createTexture()!;
    this.fbo = gl.createFramebuffer()!;
    this.resizeCanvas();
  }

  /**
   * Preview quality scale (M6): 1 = full device-pixel rendering, 0.5 = half
   * resolution. Scales the backing store only — layout/CSS size is unchanged.
   */
  quality = 1;

  /** Backing canvas — exposed read-only for frame capture (e.g. vision review). */
  get element(): HTMLCanvasElement { return this.canvas; }

  /** Project format changed (project.set) — keep W/H (+ fps ref) in sync or fit/motion-blur math is wrong. */
  setFormat(width: number, height: number, project?: Project): void {
    if (project) this.project = project;
    if (width === this.W && height === this.H) return;
    this.W = width;
    this.H = height;
    this.resizeCanvas();
  }

  /** Begin rendering into the offscreen buffer. */
  beginScene(): void {
    const gl = this.gl;
    const w = Math.max(2, this.canvas.width), h = Math.max(2, this.canvas.height);
    gl.bindTexture(gl.TEXTURE_2D, this.fboTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fboTex, 0);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Blit the offscreen buffer to screen, applying post uniforms (adjustment layer). */
  finishScene(post: EffectUniforms): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fboTex);
    gl.uniform1i(this.u("uTex"), 0);
    gl.uniform1f(this.u("uOpacity"), 1);
    gl.uniform4f(this.u("uCrop"), 0, 0, 0, 0);
    gl.uniform1f(this.u("uHasMask"), 0);
    this.applyFx(post, this.canvas.width || 1, this.canvas.height || 1);
    const identity = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    gl.uniformMatrix3fv(this.uModel, false, identity);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  resizeCanvas(): void {
    // canvas pixel size is managed by CSS/layout; keep backing store matched
    const dpr = (window.devicePixelRatio || 1) * this.quality;
    const w = Math.round(this.canvas.clientWidth * dpr) || this.W;
    const h = Math.round(this.canvas.clientHeight * dpr) || this.H;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /** Blit a cached/external image fullscreen with neutral uniforms (frame cache hits). */
  blit(src: TexImageSource): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fboTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.uniform1i(this.u("uTex"), 0);
    gl.uniform1f(this.u("uOpacity"), 1);
    gl.uniform4f(this.u("uCrop"), 0, 0, 0, 0);
    gl.uniform1f(this.u("uHasMask"), 0);
    this.applyFx(NEUTRAL_UNIFORMS, this.canvas.width || 1, this.canvas.height || 1);
    const identity = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    gl.uniformMatrix3fv(this.uModel, false, identity);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  private u(name: string): WebGLUniformLocation | null {
    return this.uniforms[name] ?? null;
  }

  clear(): void {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Push the shared effect-uniform block; srcW/srcH give the texel size for sharpen. */
  private applyFx(fx: EffectUniforms, srcW: number, srcH: number): void {
    const gl = this.gl;
    gl.uniform1f(this.u("uExposure"), fx.exposure);
    gl.uniform1f(this.u("uContrast"), fx.contrast);
    gl.uniform1f(this.u("uSaturation"), fx.saturation);
    gl.uniform1f(this.u("uTemperature"), fx.temperature);
    gl.uniform1f(this.u("uGrayscale"), fx.grayscale);
    gl.uniform1f(this.u("uVignette"), fx.vignette);
    gl.uniform1f(this.u("uShadows"), fx.shadows);
    gl.uniform1f(this.u("uMidtones"), fx.midtones);
    gl.uniform1f(this.u("uHighlights"), fx.highlights);
    gl.uniform1f(this.u("uTintHue"), fx.tintHue);
    gl.uniform1f(this.u("uTintAmt"), fx.tintAmt);
    gl.uniform1f(this.u("uHueShift"), fx.hueShift);
    gl.uniform1f(this.u("uSatShift"), fx.satShift);
    gl.uniform1f(this.u("uLightShift"), fx.lightShift);
    gl.uniform1f(this.u("uSharpen"), fx.sharpen);
    gl.uniform2f(this.u("uTexel"), 1 / Math.max(1, srcW), 1 / Math.max(1, srcH));
    gl.uniform1fv(this.uCurveLoc, fx.curve);
    gl.uniform1f(this.u("uCurveOn"), fx.curveOn);
    gl.uniform1f(this.u("uChromaOn"), fx.chromaOn);
    gl.uniform1f(this.u("uChromaH"), fx.chromaH);
    gl.uniform1f(this.u("uChromaTol"), fx.chromaTol);
    gl.uniform1f(this.u("uChromaSoft"), fx.chromaSoft);
    // LUT atlas on texture unit 2
    const lut = fx.lutEffect && fx.lutStrength > 0 ? this.lutTexture(fx.lutEffect) : null;
    if (lut) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, lut.tex);
      gl.uniform1i(this.u("uLut"), 2);
      gl.uniform1f(this.u("uLutSize"), lut.size);
      gl.uniform1f(this.u("uLutStrength"), fx.lutStrength);
      gl.activeTexture(gl.TEXTURE0);
    } else {
      gl.uniform1f(this.u("uLutStrength"), 0);
    }
  }

  private lutTexture(effect: EffectInstance): { tex: WebGLTexture; size: number } | null {
    const gl = this.gl;
    const cached = this.lutTex.get(effect.id);
    if (cached && cached.ref === effect) return { tex: cached.tex, size: (effect.data as LutData).size };
    const d = effect.data as LutData | undefined;
    if (!d || d.kind !== "lut" || !d.size || !d.table?.length) return null;
    const { data, w, h } = lutAtlasPixels(d);
    const tex = cached?.tex ?? gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.lutTex.set(effect.id, { tex, ref: effect });
    return { tex, size: d.size };
  }

  private textureFor(source: TexImageSource, key: object): WebGLTexture | null {
    const gl = this.gl;
    let tex = this.texCache.get(key);
    if (!tex) {
      tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.texCache.set(key, tex);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, tex);
    }
    try {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    } catch {
      return null; // element not ready (metadata not loaded)
    }
    return tex;
  }

  /** Per-frame transition draw modifiers (P5 presentations). `mask` = rasterized alpha canvas (drawn-quad space). */
  drawClip(clip: Clip, handle: MediaHandle, source: TexImageSource, srcW: number, srcH: number, t: TimeTicks, opacityMul = 1,
    drawFx?: { offsetX?: number; scissor?: { x: number; y: number; w: number; h: number } },
    mask?: TexImageSource,
  ): void {
    const gl = this.gl;
    const tex = this.textureFor(source, handle);
    if (!tex) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.u("uTex"), 0);

    if (mask) {
      if (!this.maskTex) {
        this.maskTex = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
      }
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask);
      gl.uniform1i(this.u("uMask"), 1);
      gl.uniform1f(this.u("uHasMask"), 1);
      gl.activeTexture(gl.TEXTURE0);
    } else {
      gl.uniform1f(this.u("uHasMask"), 0);
    }

    if (drawFx?.scissor) {
      const s = drawFx.scissor;
      gl.enable(gl.SCISSOR_TEST);
      const sx = s.x * (this.canvas.width / this.W);
      const sh = s.h * (this.canvas.height / this.H);
      const sy = this.canvas.height - (s.y + s.h) * (this.canvas.height / this.H); // project y-down -> GL y-up
      gl.scissor(Math.round(sx), Math.round(sy), Math.round(s.w * (this.canvas.width / this.W)), Math.round(sh));
    }

    const fx: EffectUniforms = uniformsFor(clip.effects);
    this.applyFx(fx, srcW, srcH);

    // source crop: remap texture UVs into the kept region; fit math uses
    // the cropped source size
    const crop = "crop" in clip ? clip.crop : undefined;
    gl.uniform4f(this.u("uCrop"),
      crop?.left ?? 0, crop?.top ?? 0, crop?.right ?? 0, crop?.bottom ?? 0);
    const effW = srcW * (crop ? 1 - crop.left - crop.right : 1);
    const effH = srcH * (crop ? 1 - crop.top - crop.bottom : 1);

    // contain-fit (letterbox) or cover-fit (crop overflow) into project frame
    const cover = "fit" in clip && clip.fit === "cover";
    const fit = cover ? Math.max(this.W / effW, this.H / effH) : Math.min(this.W / effW, this.H / effH);
    const en = clip.enabled ? 1 : 0;

    this.setBlend("blend" in clip ? clip.blend : undefined);

    // Motion blur (M7): shutter fraction spreads N subframe transform
    // samples across the frame interval; each draws at 1/N opacity.
    const shutter = Math.max(0, Math.min(1, clip.motionBlur ?? 0));
    const N = shutter > 0.01 ? 4 : 1;
    const frameTicks = Math.round((90_000 * this.project.settings.fps.den) / this.project.settings.fps.num);
    const local = t - clip.start;
    for (let i = 0; i < N; i++) {
      const sub = N > 1 ? local + Math.round(((i / (N - 1)) - 0.5) * shutter * frameTicks) : local;
      const tr: Transform = sample(clip.transform, sub);
      gl.uniform1f(this.u("uOpacity"), (tr.opacity * opacityMul * en) / N);

      const w = effW * fit * tr.scaleX;
      const h = effH * fit * tr.scaleY;
      // model: scale to NDC, rotate, translate (project px -> NDC)
      // flip = mirrored clip-local scale
      const cos = Math.cos(tr.rotation), sin = Math.sin(tr.rotation);
      const sx = (w / 2) / (this.W / 2) * (clip.flipH ? -1 : 1);
      const sy = (h / 2) / (this.H / 2) * (clip.flipV ? -1 : 1);
      const tx = (tr.x + (drawFx?.offsetX ?? 0)) / (this.W / 2);
      const ty = -tr.y / (this.H / 2); // y down in project space
      // column-major mat3 for WebGL
      const m = new Float32Array([
        sx * cos, sx * sin, 0,
        -sy * sin, sy * cos, 0,
        tx, ty, 1,
      ]);
      gl.uniformMatrix3fv(this.uModel, false, m);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
    this.setBlend();
    if (drawFx?.scissor) gl.disable(gl.SCISSOR_TEST);
  }

  /** Blend mode over tracks below (M7); default = normal src-over. */
  private setBlend(mode?: string): void {
    const gl = this.gl;
    switch (mode) {
      case "add": gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.SRC_ALPHA, gl.ONE); break;
      case "screen": gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR); break;
      case "multiply": gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA); break;
      case "lighten": gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE); break;
      case "darken": gl.blendEquation(gl.MIN); gl.blendFunc(gl.ONE, gl.ONE); break;
      default: gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }
  }
}
