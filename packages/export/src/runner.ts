import type { ExportPlan } from "./plan.js";

export interface ExportFiles {
  /** file name (as in plan.inputs[].file) -> bytes */
  [file: string]: Uint8Array;
}

export interface FFmpegRunner {
  run(plan: ExportPlan, files: ExportFiles, onProgress?: (frac: number) => void): Promise<Uint8Array>;
}

/** Cooperative cancellation token shared by host + runner (P8). */
export interface ExportSignal {
  cancelled: boolean;
}

export class ExportCancelledError extends Error {
  constructor() { super("export cancelled"); this.name = "ExportCancelledError"; }
}

/** Browser runner: ffmpeg.wasm (single-threaded core, no COOP/COEP needed). */
export class WasmRunner implements FFmpegRunner {
  async run(plan: ExportPlan, files: ExportFiles, onProgress?: (frac: number) => void, signal?: ExportSignal): Promise<Uint8Array> {
    return this.runPhases(
      [plan.argv],
      files,
      plan.outFile,
      onProgress ? [onProgress] : undefined,
      signal,
    );
  }

  /**
   * Frame-export path (P8): like runPhases, but `stream` yields
   * [fileName, bytes] pairs (mjpeg chunks) that are written to the ffmpeg FS
   * as they arrive — peak JS memory is one chunk, not the whole film.
   * `signal.cancelled` aborts before the next chunk/phase; cleanup is
   * guaranteed via ffmpeg.terminate().
   */
  async runStreamingPhases(
    argvs: string[][],
    files: ExportFiles,
    stream: AsyncIterable<readonly [string, Uint8Array]>,
    outFile: string,
    onProgress?: ((frac: number) => void)[],
    signal?: ExportSignal,
  ): Promise<Uint8Array> {
    const { FFmpeg } = await import("@ffmpeg/ffmpeg");
    const { toBlobURL } = await import("@ffmpeg/util");
    const ffmpeg = new FFmpeg();
    const CORE = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm";
    await ffmpeg.load({
      coreURL: await toBlobURL(`${CORE}/ffmpeg-core.js`, "text/javascript"),
      wasmURL: await toBlobURL(`${CORE}/ffmpeg-core.wasm`, "application/wasm"),
    });
    let phase = -1; // -1 = streaming (no ffmpeg progress yet)
    ffmpeg.on("progress", ({ progress }) => {
      if (phase >= 0) onProgress?.[phase]?.(Math.max(0, Math.min(1, progress)));
    });
    const check = () => { if (signal?.cancelled) { ffmpeg.terminate(); throw new ExportCancelledError(); } };
    try {
      for (const [file, data] of Object.entries(files)) {
        check();
        await ffmpeg.writeFile(file, data as never);
      }
      for await (const [file, data] of stream) {
        check();
        await ffmpeg.writeFile(file, data as never);
      }
      for (let i = 0; i < argvs.length; i++) {
        check();
        phase = i;
        const code = await ffmpeg.exec(argvs[i]!);
        if (code !== 0) throw new Error(`ffmpeg phase ${i} exited ${code}`);
      }
      check();
      const out = await ffmpeg.readFile(outFile);
      return typeof out === "string" ? new TextEncoder().encode(out) : new Uint8Array(out);
    } finally {
      ffmpeg.terminate();
    }
  }

  /**
   * Run sequential ffmpeg phases. files maps runner-fs names to bytes;
   * each argv is one exec() call. onProgress[i] gets that phase's progress.
   */
  async runPhases(
    argvs: string[][],
    files: ExportFiles,
    outFile: string,
    onProgress?: ((frac: number) => void)[],
    signal?: ExportSignal,
  ): Promise<Uint8Array> {
    const { FFmpeg } = await import("@ffmpeg/ffmpeg");
    const { toBlobURL } = await import("@ffmpeg/util");
    const ffmpeg = new FFmpeg();
    // Pinned single-threaded core (~25MB on first export, then cached).
    // NOTE: the Tauri shell should serve these from bundled local files instead.
    const CORE = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm";
    const check = () => { if (signal?.cancelled) { ffmpeg.terminate(); throw new ExportCancelledError(); } };
    check();
    await ffmpeg.load({
      coreURL: await toBlobURL(`${CORE}/ffmpeg-core.js`, "text/javascript"),
      wasmURL: await toBlobURL(`${CORE}/ffmpeg-core.wasm`, "application/wasm"),
    });
    let phase = 0;
    ffmpeg.on("progress", ({ progress }) =>
      onProgress?.[phase]?.(Math.max(0, Math.min(1, progress))));
    try {
      for (const [file, data] of Object.entries(files)) {
        check();
        await ffmpeg.writeFile(file, data as never);
      }
      for (let i = 0; i < argvs.length; i++) {
        check();
        phase = i;
        const code = await ffmpeg.exec(argvs[i]!);
        if (code !== 0) throw new Error(`ffmpeg phase ${i} exited ${code}`);
      }
      check();
      const out = await ffmpeg.readFile(outFile);
      return typeof out === "string" ? new TextEncoder().encode(out) : new Uint8Array(out);
    } finally {
      ffmpeg.terminate();
    }
  }
}
