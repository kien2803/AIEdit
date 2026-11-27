import type { AssetId } from "@aiedit/core";
import type { AssetAnalysis } from "./types.js";

/** Analysis cache — IndexedDB in browser, MemoryCache in tests/Node. */
export interface AnalysisCache {
  get(assetId: AssetId): Promise<AssetAnalysis | null>;
  put(a: AssetAnalysis): Promise<void>;
  delete(assetId: AssetId): Promise<void>;
}

export class MemoryAnalysisCache implements AnalysisCache {
  private m = new Map<AssetId, AssetAnalysis>();
  async get(id: AssetId) { return this.m.get(id) ?? null; }
  async put(a: AssetAnalysis) { this.m.set(a.assetId, a); }
  async delete(id: AssetId) { this.m.delete(id); }
}

const DB_NAME = "aiedit-analysis";
const STORE = "analysis";

export class IdbAnalysisCache implements AnalysisCache {
  private dbp: Promise<IDBDatabase> | null = null;
  private db(): Promise<IDBDatabase> {
    // on failure reset dbp — a rejected promise must not poison future calls
    this.dbp ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((e) => { this.dbp = null; throw e; });
    return this.dbp;
  }
  private tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return this.db().then((d) => new Promise<T>((res, rej) => {
      const r = fn(d.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  }
  async get(id: AssetId) {
    return (await this.tx<AssetAnalysis | undefined>("readonly", (s) => s.get(id) as IDBRequest<AssetAnalysis | undefined>).catch(() => undefined)) ?? null;
  }
  async put(a: AssetAnalysis) { await this.tx("readwrite", (s) => s.put(a, a.assetId)); }
  async delete(id: AssetId) { await this.tx("readwrite", (s) => s.delete(id)).catch(() => {}); }
}
