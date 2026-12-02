import { AssetRegistry } from "./registry.js";
import { builtinPack } from "./pack.js";

export const LIBRARY_KEY = "aiedit.assets.v1";

/**
 * Host-injected key-value persistence — the package stays DOM-free; the web
 * shell passes a localStorage adapter, tests a Map. Blobs are NOT stored
 * here: user-imported bytes live in the media store (mediadb) under the
 * creative asset's persist key, so project hydration reuses one path.
 */
export interface AssetKv {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export function loadRegistry(kv: AssetKv): AssetRegistry {
  const reg = new AssetRegistry();
  reg.registerAll(builtinPack());
  reg.restore(kv.get(LIBRARY_KEY));
  return reg;
}

export function persistRegistry(reg: AssetRegistry, kv: AssetKv): void {
  try { kv.set(LIBRARY_KEY, reg.serialize()); } catch { /* quota */ }
}

/** Media-store key for a user-imported asset's bytes ("idb:<key>" url form). */
export function idbUrl(key: string): string { return `idb:${key}`; }
export function idbKey(url: string): string | null {
  return url.startsWith("idb:") ? url.slice(4) : null;
}
