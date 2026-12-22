export interface HostPacerOptions {
  ratePerSecond?: number;
  burst?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface HostPacer {
  acquire(host: string, signal?: AbortSignal): Promise<void>;
}

interface Bucket {
  tokens: number;
  lastRefill: number;
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  return new Error("aborted");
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

export function createHostPacer(opts: HostPacerOptions = {}): HostPacer {
  const ratePerSecond = opts.ratePerSecond ?? 1;
  const burst = opts.burst ?? 2;
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? defaultSleep;

  if (!Number.isFinite(ratePerSecond) || ratePerSecond <= 0) {
    throw new RangeError(`ratePerSecond must be a positive finite number, got ${ratePerSecond}`);
  }
  if (!Number.isFinite(burst) || burst < 1) {
    throw new RangeError(`burst must be a finite number >= 1, got ${burst}`);
  }

  const buckets = new Map<string, Bucket>();
  const hostQueues = new Map<string, Promise<void>>();

  function refill(bucket: Bucket): void {
    const current = now();
    const elapsedMs = Math.max(0, current - bucket.lastRefill);
    bucket.tokens = Math.min(burst, bucket.tokens + (elapsedMs * ratePerSecond) / 1000);
    bucket.lastRefill = current;
  }

  function acquire(host: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }

    const key = host.toLowerCase();
    const prev = hostQueues.get(key) ?? Promise.resolve();

    const run = prev
      .catch(() => {})
      .then(async () => {
        if (signal?.aborted) {
          throw createAbortError(signal);
        }

        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = { tokens: burst, lastRefill: now() };
          buckets.set(key, bucket);
        } else {
          refill(bucket);
        }

        while (bucket.tokens < 1) {
          const waitMs = Math.ceil(((1 - bucket.tokens) / ratePerSecond) * 1000);
          await sleep(waitMs, signal);
          if (signal?.aborted) {
            throw createAbortError(signal);
          }
          refill(bucket);
        }

        bucket.tokens -= 1;
      });

    const tail = run.catch(() => {});
    hostQueues.set(key, tail);
    void tail.finally(() => {
      if (hostQueues.get(key) === tail) {
        hostQueues.delete(key);
      }
    });

    return run;
  }

  return { acquire };
}
