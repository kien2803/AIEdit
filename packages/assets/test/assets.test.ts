import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyOps, AI_ALLOWED_OPS, createProject, createTrack, validateOps } from "@aiedit/core";
import {
  AssetRegistry, assetMatchScore, builtinPack, creativeAssetIdFor, idbKey, idbUrl,
  insertOpsFor, LIBRARY_KEY, loadRegistry, mediaAssetIdFor, persistRegistry,
  type CreativeAsset,
} from "../src/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const PACK_DIR = join(ROOT, "apps/web/public/pack");

function userAsset(over: Partial<CreativeAsset> = {}): CreativeAsset {
  return {
    id: "u_test", name: "User Clip", category: "sfx", type: "hit",
    tags: ["hit"], source: { type: "user" },
    durationTicks: 90_000,
    payload: { kind: "file", url: idbUrl("blobkey1"), mediaKind: "audio" },
    metadata: {},
    ...over,
  };
}

describe("registry", () => {
  it("indexes builtin pack: unique ids, categories, license on every asset", () => {
    const reg = new AssetRegistry();
    reg.registerAll(builtinPack());
    const all = reg.list();
    expect(all.length).toBeGreaterThanOrEqual(12);
    expect(new Set(all.map((a) => a.id)).size).toBe(all.length);
    for (const a of all) {
      expect(a.license?.name).toBe("AIEdit Generated Pack");
      expect(a.license?.commercialUseAllowed).toBe(true);
      expect(a.license?.redistributionAllowed).toBe(true);
    }
    expect(reg.query({ category: "music" }).every((a) => a.category === "music")).toBe(true);
    expect(reg.query({ category: "sfx" }).length).toBe(9);
  });

  it("text search: coverage beats partial match", () => {
    const reg = new AssetRegistry();
    reg.registerAll(builtinPack());
    const boom = reg.query({ text: "cinematic boom" })[0];
    expect(boom?.id).toBe("pk_boom");
    const riser = reg.query({ text: "tension riser" })[0];
    expect(riser?.id).toBe("pk_riser");
    // a query covering nothing returns empty, not arbitrary assets
    expect(reg.query({ text: "xyzzy plover" })).toEqual([]);
  });

  it("tag + source filters", () => {
    const reg = new AssetRegistry();
    reg.registerAll(builtinPack());
    reg.register(userAsset());
    expect(reg.query({ tags: ["ui"] }).map((a) => a.id).sort()).toEqual(["pk_click", "pk_pop"]);
    expect(reg.query({ sourceType: "user" }).map((a) => a.id)).toEqual(["u_test"]);
    expect(reg.query({ sourceType: "builtin" }).every((a) => a.source.type === "builtin")).toBe(true);
  });

  it("favorites + recents", () => {
    const reg = new AssetRegistry();
    reg.registerAll(builtinPack());
    expect(reg.toggleFavorite("pk_boom")).toBe(true);
    reg.touchRecent("pk_boom");
    reg.touchRecent("pk_whoosh");
    reg.touchRecent("pk_boom");
    expect(reg.favoriteIds()).toEqual(["pk_boom"]);
    expect(reg.recentIds()).toEqual(["pk_boom", "pk_whoosh"]); // dedupe, MRU first
    expect(reg.query({ favoritesOnly: true }).map((a) => a.id)).toEqual(["pk_boom"]);
    expect(reg.toggleFavorite("nope")).toBe(false); // unknown id is a no-op
  });

  it("missing assets are excluded by default, visible on request", () => {
    const reg = new AssetRegistry();
    reg.registerAll(builtinPack());
    reg.markMissing("pk_wind");
    expect(reg.query({ category: "sfx" }).map((a) => a.id)).not.toContain("pk_wind");
    expect(reg.query({ category: "sfx", includeMissing: true }).map((a) => a.id)).toContain("pk_wind");
    reg.markMissing("pk_wind", false);
    expect(reg.isMissing("pk_wind")).toBe(false);
  });
});

describe("persistence", () => {
  function memKv(): { get(k: string): string | null; set(k: string, v: string): void; store: Map<string, string> } {
    const store = new Map<string, string>();
    return { get: (k) => store.get(k) ?? null, set: (k, v) => void store.set(k, v), store };
  }

  it("round-trip: user assets + favorites + recents survive; builtins not serialized", () => {
    const kv = memKv();
    const reg = loadRegistry(kv);
    reg.register(userAsset());
    reg.register({ ...userAsset(), id: "u_voice1", category: "voice", name: "Narration EN" });
    reg.toggleFavorite("u_test");
    reg.toggleFavorite("pk_boom");
    reg.touchRecent("u_test");
    persistRegistry(reg, kv);

    const saved = JSON.parse(kv.store.get(LIBRARY_KEY)!);
    expect(saved.assets.map((a: CreativeAsset) => a.id).sort()).toEqual(["u_test", "u_voice1"]);

    const reg2 = loadRegistry(kv);
    expect(reg2.get("u_test")?.name).toBe("User Clip");
    expect(reg2.get("pk_boom")?.name).toBe("Cinematic Boom 01"); // builtin reloaded
    expect(reg2.favoriteIds().sort()).toEqual(["pk_boom", "u_test"]);
    expect(reg2.recentIds()).toEqual(["u_test"]);
  });

  it("corrupt/empty persisted state degrades to builtin-only", () => {
    const kv = memKv();
    kv.set(LIBRARY_KEY, "{not json");
    const reg = loadRegistry(kv);
    expect(reg.list().length).toBe(builtinPack().length);
    kv.set(LIBRARY_KEY, JSON.stringify({ version: 99, assets: "junk" }));
    expect(loadRegistry(kv).list().length).toBe(builtinPack().length);
  });

  it("idb url helpers round-trip", () => {
    expect(idbKey(idbUrl("k123"))).toBe("k123");
    expect(idbKey("/pack/x.wav")).toBeNull();
  });
});

describe("insert into project", () => {
  it("audio asset → audio track + clip; validates and applies; undoable", () => {
    const reg = new AssetRegistry();
    reg.registerAll(builtinPack());
    const asset = reg.get("pk_boom")!;
    const p = createProject();
    const r = insertOpsFor(p, asset);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // asset.add isn't in AI_ALLOWED_OPS (agent whitelist) — UI dispatch is
    // unaffected; Phase 4 agent tools must add assets via a host hook.
    const allowed = new Set([...AI_ALLOWED_OPS, "asset.add"]);
    expect(validateOps(p, r.ops, { allowedTypes: allowed }).ok).toBe(true);
    const { next } = applyOps(p, r.ops);
    const track = next.tracks.find((t) => t.kind === "audio")!;
    expect(track.clips).toHaveLength(1);
    expect(track.clips[0]!.kind).toBe("audio");
    expect(track.clips[0]!.duration).toBe(asset.durationTicks);
    const media = next.assets[mediaAssetIdFor(asset.id)]!;
    expect(media.sourceUrl).toBe("/pack/pk_boom.wav");
    // library linkage survives serialization via deterministic id
    expect(creativeAssetIdFor(media.id)).toBe(asset.id);
  });

  it("second insert reuses the materialized MediaAsset (no duplicate)", () => {
    const reg = new AssetRegistry();
    reg.registerAll(builtinPack());
    const asset = reg.get("pk_click")!;
    let p = createProject();
    const r1 = insertOpsFor(p, asset);
    if (!r1.ok) throw new Error("first insert failed");
    p = applyOps(p, r1.ops).next;
    const r2 = insertOpsFor(p, asset);
    expect(r2.ok && !r2.ops.some((o) => o.type === "asset.add")).toBe(true);
    expect(Object.keys(p.assets)).toHaveLength(1);
  });

  it("procedure + missing-duration assets fail with an error, not a throw", () => {
    const p = createProject();
    const proc = builtinPack().find((a) => a.payload.kind === "procedure")!;
    expect(insertOpsFor(p, proc).ok).toBe(false);
    const noDur = userAsset({ id: "u_nodur" });
    delete noDur.durationTicks;
    expect(insertOpsFor(p, noDur).ok).toBe(false);
    const wrongTrack = { ...createTrack("text", "T1", "t1") };
    p.tracks.push(wrongTrack);
    const audio = builtinPack().find((a) => a.payload.kind === "file")!;
    const bad = insertOpsFor(p, audio, { trackId: "t1" });
    expect(bad.ok).toBe(false);
  });
});

describe("pack integrity", () => {
  it("every manifest file exists on disk and is a RIFF wav", () => {
    for (const a of builtinPack()) {
      if (a.payload.kind !== "file") continue;
      const rel = a.payload.url.replace(/^\/pack\//, "");
      const f = join(PACK_DIR, rel);
      expect(existsSync(f), `${a.id} → ${rel}`).toBe(true);
      const head = readFileSync(f).subarray(0, 4).toString("ascii");
      expect(head).toBe("RIFF");
    }
  });

  it("match scoring: full coverage outranks partial", () => {
    const full = assetMatchScore("impact hit", [{ text: "Impact Hit 01", weight: 1 }]);
    const partial = assetMatchScore("deep impact", [{ text: "impact", weight: 1 }]);
    const none = assetMatchScore("xyzzy", [{ text: "impact", weight: 1 }]);
    expect(full).toBeGreaterThan(partial);
    expect(partial).toBeGreaterThan(0);
    expect(none).toBe(0);
  });
});
