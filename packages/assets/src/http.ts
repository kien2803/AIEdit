/**
 * Minimal fetch helpers for provider adapters — timeout + abort, no deps.
 * Mirrors media-analysis/fetchWithTimeout semantics (keep this package free
 * of DOM-coupled deps; provider adapters must run headless too).
 */
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(`HTTP ${status}: ${message}`);
    this.name = "HttpError";
  }
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 30_000,
  signal?: AbortSignal,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) { clearTimeout(timer); ctrl.abort(signal.reason); }
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }
}

export async function fetchJson(
  url: string,
  init: RequestInit,
  timeoutMs = 30_000,
  signal?: AbortSignal,
): Promise<unknown> {
  const res = await fetchWithTimeout(url, init, timeoutMs, signal);
  if (!res.ok) throw new HttpError(res.status, (await res.text()).slice(0, 300));
  return res.json();
}

export async function fetchBytes(
  url: string,
  init: RequestInit,
  timeoutMs = 30_000,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const res = await fetchWithTimeout(url, init, timeoutMs, signal);
  if (!res.ok) throw new HttpError(res.status, (await res.text()).slice(0, 300));
  return new Uint8Array(await res.arrayBuffer());
}
