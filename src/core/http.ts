export interface RetryOptions {
  retries?: number; // default 1
  baseDelayMs?: number; // default 300
  maxDelayMs?: number; // default 5_000
  jitter?: () => number; // default Math.random (0..1)
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const DEFAULT_RETRIES = 1;
const DEFAULT_BASE_DELAY_MS = 300;
const DEFAULT_MAX_DELAY_MS = 5_000;
const RETRY_AFTER_SECONDS_RE = /^\d+$/;

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  return new Error(signal?.reason !== undefined ? String(signal.reason) : "aborted");
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function computeDelayMs(
  res: Response,
  baseDelayMs: number,
  maxDelayMs: number,
  jitter: () => number,
): number {
  const retryAfter = res.headers.get("Retry-After")?.trim();
  if (retryAfter !== undefined && RETRY_AFTER_SECONDS_RE.test(retryAfter)) {
    return Math.min(Number(retryAfter) * 1000, maxDelayMs);
  }
  return Math.min(maxDelayMs, Math.round(baseDelayMs * (0.5 + jitter())));
}

export async function fetchWithRetry(
  fetchImpl: typeof fetch,
  input: string | URL,
  init?: RequestInit,
  opts?: RetryOptions,
): Promise<Response> {
  const retries = Math.max(0, opts?.retries ?? DEFAULT_RETRIES);
  const baseDelayMs = opts?.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = opts?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const jitter = opts?.jitter ?? Math.random;
  const sleep = opts?.sleep ?? defaultSleep;
  const signal = init?.signal ?? undefined;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }

    const res = await fetchImpl(input, init);
    if (!isRetryableStatus(res.status) || attempt >= retries) {
      return res;
    }

    const delayMs = computeDelayMs(res, baseDelayMs, maxDelayMs, jitter);
    await res.body?.cancel().catch(() => {});
    await sleep(delayMs, signal);
  }

  throw new Error("fetchWithRetry exited unexpectedly");
}
