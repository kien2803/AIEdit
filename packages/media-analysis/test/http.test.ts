import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithTimeout, FetchTimeoutError } from "../src/http.js";

/** fetchWithTimeout: hung endpoints and caller aborts must not wedge the app. */
describe("fetchWithTimeout", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("resolves normally when the request completes in time", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok")));
    const res = await fetchWithTimeout("https://x.test", {}, 1000);
    expect(await res.text()).toBe("ok");
  });

  it("rejects with FetchTimeoutError when fetch hangs", async () => {
    vi.stubGlobal("fetch", vi.fn((_u: unknown, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener("abort", () => rej(init.signal!.reason));
      })));
    await expect(fetchWithTimeout("https://x.test", {}, 20)).rejects.toBeInstanceOf(FetchTimeoutError);
  });

  it("rejects with the caller's reason on external abort", async () => {
    vi.stubGlobal("fetch", vi.fn((_u: unknown, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener("abort", () => rej(init.signal!.reason));
      })));
    const ctl = new AbortController();
    const p = fetchWithTimeout("https://x.test", {}, 60_000, ctl.signal);
    ctl.abort(new Error("user cancelled"));
    await expect(p).rejects.toThrow("user cancelled");
  });

  it("already-aborted external signal rejects immediately", async () => {
    const fetchSpy = vi.fn(async () => new Response("never"));
    vi.stubGlobal("fetch", fetchSpy);
    const ctl = new AbortController();
    ctl.abort(new Error("nope"));
    await expect(fetchWithTimeout("https://x.test", {}, 1000, ctl.signal)).rejects.toThrow("nope");
  });
});
