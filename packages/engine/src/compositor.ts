import type { Clip, Project, Transform } from "@aiedit/core";
import { sample, ticks } from "@aiedit/core";
import type { TimeTicks } from "@aiedit/core";
import { uniformsFor, type EffectUniforms } from "./effects.js";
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
out vec4 frag;
void main() {
  vec2 uv = vec2(
    uCrop.x + vUV.x * (1.0 - uCrop.x - uCrop.z),
    uCrop.y + vUV.y * (1.0 - uCrop.y - uCrop.w));
  vec4 c = texture(uTex, uv);
  float keep = mix(1.0, texture(uMask, vUV).r, uHasMask);
  vec3 rgb = c.rgb * exp2(uExposure);
  rgb = (rgb - 0.5) * uContrast + 0.5;
  float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3(luma), rgb, uSaturation);
  rgb += vec3(uTemperature * 0.1, 0.0, -uTemperature * 0.1);
  rgb = mix(rgb, vec3(luma), uGrayscale);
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
  private uniforms: Record<string, WebGLUniformLocation | null>;

  constructor(private canvas: HTMLCanvasElement, project: Project) {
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
    for (const n of ["uTex", "uOpacity", "uExposure", "uContrast", "uSaturation", "uTemperature", "uGrayscale", "uVignette", "uCrop", "uMask", "uHasMask"]) {
      this.uniforms[n] = gl.getUniformLocation(prog, n);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    // offscreen target for the post-process (adjustment) pass
    this.fboTex = gl.createTexture()!;
    this.fbo = gl.createFramebuffer()!;
    this.resizeCanvas();
  }

  /** Backing canvas — exposed read-only for frame capture (e.g. vision review). */
  get element(): HTMLCanvasElement { return this.canvas; }

  /** Project format changed (project.set) — keep W/H in sync or all fit math is wrong. */
  setFormat(width: number, height: number): void {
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
    gl.uniform1f(this.u("uExposure"), post.exposure);
    gl.uniform1f(this.u("uContrast"), post.contrast);
    gl.uniform1f(this.u("uSaturation"), post.saturation);
    gl.uniform1f(this.u("uTemperature"), post.temperature);
    gl.uniform1f(this.u("uGrayscale"), post.grayscale);
    gl.uniform1f(this.u("uVignette"), post.vignette);
    gl.uniform4f(this.u("uCrop"), 0, 0, 0, 0);
    gl.uniform1f(this.u("uHasMask"), 0);
    const identity = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    gl.uniformMatrix3fv(this.uModel, false, identity);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  resizeCanvas(): void {
    // canvas pixel size is managed by CSS/layout; keep backing store matched
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(this.canvas.clientWidth * dpr) || this.W;
    const h = Math.round(this.canvas.clientHeight * dpr) || this.H;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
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

    const tr: Transform = sample(clip.transform, t - clip.start);
    const fx: EffectUniforms = uniformsFor(clip.effects);
    gl.uniform1f(this.u("uOpacity"), tr.opacity * opacityMul * (clip.enabled ? 1 : 0));
    gl.uniform1f(this.u("uExposure"), fx.exposure);
    gl.uniform1f(this.u("uContrast"), fx.contrast);
    gl.uniform1f(this.u("uSaturation"), fx.saturation);
    gl.uniform1f(this.u("uTemperature"), fx.temperature);
    gl.uniform1f(this.u("uGrayscale"), fx.grayscale);
    gl.uniform1f(this.u("uVignette"), fx.vignette);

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
    if (drawFx?.scissor) gl.disable(gl.SCISSOR_TEST);
  }
}
