import type { LutData } from "@aiedit/core";

/**
 * Parse an Adobe .cube LUT file into a LutData payload (serializable, carried
 * in EffectInstance.data). Supports LUT_3D_SIZE tables; 1D LUTs are expanded
 * to a 33³ identity-mapped cube of per-channel curves.
 */
export function parseCubeLut(text: string): LutData {
  const lines = text.split(/\r?\n/);
  let size = 0;
  const table: number[] = [];
  let oneD: number[][] | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const kw = line.split(/\s+/)[0]!.toUpperCase();
    if (kw === "LUT_3D_SIZE") {
      size = Number(line.split(/\s+/)[1]);
    } else if (kw === "LUT_1D_SIZE") {
      oneD = [];
    } else if (/^[0-9.+-eE]/.test(line)) {
      const [r, g, b] = line.split(/\s+/).map(Number);
      if (oneD) oneD.push([r!, g!, b!]);
      else table.push(r!, g!, b!);
    }
  }
  if (oneD) {
    // expand 1D curves into a 16³ cube
    const n = 16;
    const lut: number[] = new Array(n * n * n * 3);
    const curve = (v: number, ch: number) => {
      const x = Math.max(0, Math.min(1, v)) * (oneD.length - 1);
      const i = Math.floor(Math.min(x, oneD.length - 2));
      const f = x - i;
      return oneD[i]![ch]! * (1 - f) + oneD[i + 1]![ch]! * f;
    };
    for (let b = 0; b < n; b++) {
      for (let g = 0; g < n; g++) {
        for (let r = 0; r < n; r++) {
          const i = (b * n * n + g * n + r) * 3;
          lut[i] = curve(r / (n - 1), 0);
          lut[i + 1] = curve(g / (n - 1), 1);
          lut[i + 2] = curve(b / (n - 1), 2);
        }
      }
    }
    return { kind: "lut", size: n, table: lut };
  }
  if (!size || table.length !== size * size * size * 3) {
    throw new Error(`parseCubeLut: expected ${size || "?"}³×3 values, got ${table.length}`);
  }
  return { kind: "lut", size, table };
}

/** Flatten a LutData cube into an n²×n RGBA8 atlas (slice per n-column block). */
export function lutAtlasPixels(lut: LutData): { data: Uint8Array; w: number; h: number } {
  const n = lut.size;
  const data = new Uint8Array(n * n * n * 4);
  for (let i = 0; i < n * n * n; i++) {
    data[i * 4] = Math.round(Math.max(0, Math.min(1, lut.table[i * 3]!)) * 255);
    data[i * 4 + 1] = Math.round(Math.max(0, Math.min(1, lut.table[i * 3 + 1]!)) * 255);
    data[i * 4 + 2] = Math.round(Math.max(0, Math.min(1, lut.table[i * 3 + 2]!)) * 255);
    data[i * 4 + 3] = 255;
  }
  return { data, w: n * n, h: n };
}
