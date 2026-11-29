/**
 * fetch with a hard timeout — every provider call goes through this so a
 * hung endpoint can't wedge the editor in a busy state forever.
 * `externalSignal` lets callers (e.g. agent cancel) abort in-flight too.
 */
export class FetchTimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(`request timed out after ${Math.round(timeoutMs / 1000)}s`);
    this.name = "FetchTimeoutError";
  }
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      const reason = externalSignal.reason;
      throw reason instanceof Error ? reason : new Error("aborted");
    }
    externalSignal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => ctl.abort(new FetchTimeoutError(timeoutMs)), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } catch (e) {
    // normalize: AbortError with our reason → FetchTimeoutError / caller reason
    if (ctl.signal.aborted) {
      const reason = ctl.signal.reason;
      if (reason instanceof FetchTimeoutError) throw reason;
      if (reason instanceof Error) throw reason;
      throw new FetchTimeoutError(timeoutMs);
    }
    throw e;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onAbort);
  }
}
