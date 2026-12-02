import type { AssetQuery, AssetSourceType, CreativeAsset } from "./types.js";
import { assetMatchScore } from "./search.js";

export const LIBRARY_STATE_VERSION = 1;
const RECENTS_CAP = 24;

export interface LibraryState {
  version: number;
  favorites: string[];
  recents: string[];
  /** non-builtin asset records (user imports, provider refs). */
  assets: CreativeAsset[];
}

interface Scored { asset: CreativeAsset; score: number }

/**
 * AssetRegistry — the single catalog both the UI workspace and agent tools
 * query. Holds every CreativeAsset (builtin + user + provider) plus
 * favorites/recents/missing bookkeeping. Pure TS: persistence and blob
 * storage are injected by the host.
 */
export class AssetRegistry {
  private assets = new Map<string, CreativeAsset>();
  private favorites = new Set<string>();
  private recents: string[] = [];
  private missing = new Set<string>();
  private listeners = new Set<() => void>();

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(): void { for (const fn of this.listeners) fn(); }

  register(asset: CreativeAsset): void {
    this.assets.set(asset.id, asset);
    this.emit();
  }
  registerAll(list: CreativeAsset[]): void {
    for (const a of list) this.assets.set(a.id, a);
    this.emit();
  }
  unregister(id: string): void {
    this.assets.delete(id);
    this.favorites.delete(id);
    this.recents = this.recents.filter((r) => r !== id);
    this.missing.delete(id);
    this.emit();
  }

  get(id: string): CreativeAsset | undefined { return this.assets.get(id); }
  list(): CreativeAsset[] { return [...this.assets.values()]; }
  has(id: string): boolean { return this.assets.has(id); }

  /** Filtered + scored catalog query — same entry point for UI and agent. */
  query(q: AssetQuery = {}): CreativeAsset[] {
    const cats = q.category === undefined ? null : new Set(Array.isArray(q.category) ? q.category : [q.category]);
    const tagset = q.tags?.length ? new Set(q.tags.map((t) => t.toLowerCase())) : null;
    const out: Scored[] = [];
    for (const a of this.assets.values()) {
      if (cats && !cats.has(a.category)) continue;
      if (q.type && a.type !== q.type) continue;
      if (q.sourceType && a.source.type !== q.sourceType) continue;
      if (tagset && !a.tags.some((t) => tagset.has(t.toLowerCase()))) continue;
      if (q.favoritesOnly && !this.favorites.has(a.id)) continue;
      if (this.missing.has(a.id) && !q.includeMissing) continue;
      const score = q.text
        ? assetMatchScore(q.text, [
            { text: a.name, weight: 3 },
            { text: a.type, weight: 2 },
            { text: a.tags.join(" "), weight: 2 },
            { text: a.category, weight: 1 },
            { text: a.description ?? "", weight: 1 },
            { text: Object.values(a.metadata).filter((v): v is string => typeof v === "string").join(" "), weight: 0.8 },
          ])
        : 1;
      if (score <= 0) continue;
      out.push({ asset: a, score });
    }
    out.sort((x, y) => y.score - x.score || x.asset.name.localeCompare(y.asset.name));
    return q.limit ? out.slice(0, q.limit).map((s) => s.asset) : out.map((s) => s.asset);
  }

  toggleFavorite(id: string): boolean {
    if (!this.assets.has(id)) return false;
    if (this.favorites.has(id)) this.favorites.delete(id); else this.favorites.add(id);
    this.emit();
    return this.favorites.has(id);
  }
  isFavorite(id: string): boolean { return this.favorites.has(id); }
  favoriteIds(): string[] { return [...this.favorites]; }

  /** Record a use (preview or insert); recents are MRU-first, capped. */
  touchRecent(id: string): void {
    if (!this.assets.has(id)) return;
    this.recents = [id, ...this.recents.filter((r) => r !== id)].slice(0, RECENTS_CAP);
    this.emit();
  }
  recentIds(): string[] { return [...this.recents]; }
  recentAssets(limit = RECENTS_CAP): CreativeAsset[] {
    return this.recents.map((id) => this.assets.get(id)).filter((a): a is CreativeAsset => !!a).slice(0, limit);
  }

  /** Mark a file-backed asset whose backing bytes are unavailable. */
  markMissing(id: string, missing = true): void {
    if (missing) this.missing.add(id); else this.missing.delete(id);
    this.emit();
  }
  isMissing(id: string): boolean { return this.missing.has(id); }
  missingIds(): string[] { return [...this.missing]; }

  /**
   * Persist only host-owned state: user + provider assets (builtin re-loads
   * from the pack), favorites, recents. Missing flags are recomputed at
   * hydrate time, not stored.
   */
  serialize(): string {
    const state: LibraryState = {
      version: LIBRARY_STATE_VERSION,
      favorites: [...this.favorites],
      recents: this.recents,
      assets: this.list().filter((a) => a.source.type !== "builtin"),
    };
    return JSON.stringify(state);
  }

  /** Restore non-builtin assets + favorites/recents. Call after pack load. */
  restore(json: string | null): void {
    if (!json) return;
    let state: LibraryState;
    try { state = JSON.parse(json) as LibraryState; } catch { return; }
    if (state.version !== LIBRARY_STATE_VERSION || !Array.isArray(state.assets)) return;
    for (const a of state.assets) if (a?.id) this.assets.set(a.id, a);
    this.favorites = new Set((state.favorites ?? []).filter((id) => this.assets.has(id)));
    this.recents = (state.recents ?? []).filter((id) => this.assets.has(id));
    this.emit();
  }

  /** Convenience filter used by both nav and agent category queries. */
  bySourceType(t: AssetSourceType): CreativeAsset[] {
    return this.list().filter((a) => a.source.type === t);
  }
}
