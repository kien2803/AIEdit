/**
 * Media Asset Storage — IndexedDB-backed persistent media store.
 *
 * blob: URLs die with the page session, so every imported file is stored here
 * keyed by asset id. Project JSON only stores asset metadata; on load we
 * re-resolve `sourceUrl` from this store. Peaks are stored too so waveforms
 * survive reload without re-decoding audio.
 */

const DB_NAME = "aiedit-media";
const DB_VERSION = 2;
const STORE = "media"; // key: assetId → { blob: Blob, peaks?: number[] }
const SNAP_STORE = "snapshots"; // key: snapshotId → { label, at, project }

interface MediaRecord {
  blob: Blob;
  peaks?: number[];
  /** Poster thumbnail (dataURL, ~160px wide). */
  thumb?: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE);
      if (!d.objectStoreNames.contains(SNAP_STORE)) d.createObjectStore(SNAP_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const t = d.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function putMedia(assetId: string, blob: Blob): Promise<void> {
  const existing = await tx<MediaRecord | undefined>("readonly", (s) => s.get(assetId) as IDBRequest<MediaRecord | undefined>).catch(() => undefined);
  await tx("readwrite", (s) => s.put({ blob, ...(existing?.peaks ? { peaks: existing.peaks } : {}) }, assetId));
}

export async function getMedia(assetId: string): Promise<Blob | null> {
  const rec = await tx<MediaRecord | undefined>("readonly", (s) => s.get(assetId) as IDBRequest<MediaRecord | undefined>).catch(() => undefined);
  return rec?.blob ?? null;
}

export async function putPeaks(assetId: string, peaks: number[]): Promise<void> {
  const rec = await tx<MediaRecord | undefined>("readonly", (s) => s.get(assetId) as IDBRequest<MediaRecord | undefined>).catch(() => undefined);
  if (!rec) return;
  await tx("readwrite", (s) => s.put({ ...rec, peaks }, assetId));
}

export async function getPeaks(assetId: string): Promise<number[] | null> {
  const rec = await tx<MediaRecord | undefined>("readonly", (s) => s.get(assetId) as IDBRequest<MediaRecord | undefined>).catch(() => undefined);
  return rec?.peaks ?? null;
}

export async function putThumb(assetId: string, thumb: string): Promise<void> {
  const rec = await tx<MediaRecord | undefined>("readonly", (s) => s.get(assetId) as IDBRequest<MediaRecord | undefined>).catch(() => undefined);
  if (!rec) return;
  await tx("readwrite", (s) => s.put({ ...rec, thumb }, assetId));
}

export async function getThumb(assetId: string): Promise<string | null> {
  const rec = await tx<MediaRecord | undefined>("readonly", (s) => s.get(assetId) as IDBRequest<MediaRecord | undefined>).catch(() => undefined);
  return rec?.thumb ?? null;
}

export async function deleteMedia(assetId: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(assetId)).catch(() => {});
}

/** GC helper: ids present in the store that are not referenced by the project. */
export async function listMediaIds(): Promise<string[]> {
  const keys = await tx<IDBValidKey[]>("readonly", (s) => s.getAllKeys()).catch(() => [] as IDBValidKey[]);
  return keys.map(String);
}

export interface SnapshotRecord {
  id: string;
  label: string;
  at: number;
  /** serialized Project JSON — media rehydrated on restore via getMedia. */
  project: import("@aiedit/core").Project;
}

function snapTx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const t = d.transaction(SNAP_STORE, mode);
        const req = fn(t.objectStore(SNAP_STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function putSnapshot(rec: SnapshotRecord): Promise<void> {
  await snapTx("readwrite", (s) => s.put(rec, rec.id));
}

export async function listSnapshots(): Promise<SnapshotRecord[]> {
  const all = await snapTx<SnapshotRecord[]>("readonly", (s) => s.getAll() as IDBRequest<SnapshotRecord[]>).catch(() => [] as SnapshotRecord[]);
  return all.sort((a, b) => b.at - a.at).slice(0, 8);
}

export async function deleteSnapshot(id: string): Promise<void> {
  await snapTx("readwrite", (s) => s.delete(id)).catch(() => {});
}
