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
const CONTENT_LENGTH_RE = /^\d+$/;

export const DEFAULT_MAX_BODY_BYTES = 5 * 1024 * 1024;

export class ResponseTooLargeError extends Error {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`response too large (> ${maxBytes} bytes)`);
    this.name = "ResponseTooLargeError";
    this.maxBytes = maxBytes;
  }
}

function declaredContentLength(res: Response): number | undefined {
  const raw = res.headers.get("Content-Length")?.trim();
  if (!raw || !CONTENT_LENGTH_RE.test(raw)) {
    return undefined;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

export async function readTextCapped(
  res: Response,
  maxBytes: number = DEFAULT_MAX_BODY_BYTES,
): Promise<string> {
  const contentLength = declaredContentLength(res);
  if (contentLength !== undefined && contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new ResponseTooLargeError(maxBytes);
  }

  const body = res.body;
  if (!body) {
    const text = await res.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new ResponseTooLargeError(maxBytes);
    }
    return text;
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ResponseTooLargeError(maxBytes);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock();
  }
}

export async function readJsonCapped<T = unknown>(
  res: Response,
  maxBytes: number = DEFAULT_MAX_BODY_BYTES,
): Promise<T> {
  const text = await readTextCapped(res, maxBytes);
  return JSON.parse(text) as T;
}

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
