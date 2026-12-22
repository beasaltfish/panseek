import { describe, expect, it, vi } from "vitest";
import { fetchWithRetry } from "../../src/core/http.js";

describe("fetchWithRetry", () => {
  it("retries once on HTTP 429, honors Retry-After seconds capped by maxDelayMs, and returns 200", async () => {
    const sleep = vi.fn(async () => {});
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("too many", { status: 429, headers: { "Retry-After": "10" } });
      }
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    const res = await fetchWithRetry(fetchImpl, "https://example.test/api", undefined, {
      retries: 1,
      maxDelayMs: 5_000,
      sleep,
    });

    expect(res.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(5_000, undefined);

    const sleep2 = vi.fn(async () => {});
    let calls2 = 0;
    const fetchSmallRa = vi.fn(async () => {
      calls2 += 1;
      if (calls2 === 1) {
        return new Response("too many", { status: 429, headers: { "Retry-After": "2" } });
      }
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    const res2 = await fetchWithRetry(fetchSmallRa, "https://example.test/api", undefined, {
      retries: 1,
      maxDelayMs: 5_000,
      sleep: sleep2,
    });
    expect(res2.status).toBe(200);
    expect(sleep2).toHaveBeenCalledWith(2_000, undefined);
  });

  it("retries once on HTTP 503 with jittered backoff and returns the second response even if it fails", async () => {
    const sleep = vi.fn(async () => {});
    const fetchImpl = vi.fn(
      async () => new Response("unavailable", { status: 503 }),
    ) as unknown as typeof fetch;

    const res = await fetchWithRetry(fetchImpl, "https://example.test/api", undefined, {
      retries: 1,
      baseDelayMs: 300,
      jitter: () => 0.5,
      sleep,
    });

    expect(res.status).toBe(503);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(300, undefined);
  });

  it.each([400, 401, 403, 404])("does not retry on HTTP %i", async (status) => {
    const sleep = vi.fn(async () => {});
    const fetchImpl = vi.fn(async () => new Response("err", { status })) as unknown as typeof fetch;

    const res = await fetchWithRetry(fetchImpl, "https://example.test/api", undefined, {
      retries: 2,
      sleep,
    });

    expect(res.status).toBe(status);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("aborts immediately without retrying when signal is aborted before or during backoff sleep", async () => {
    const preAborted = new AbortController();
    preAborted.abort(new Error("already aborted"));
    const fetchPre = vi.fn(async () => new Response("ok", { status: 200 })) as unknown as typeof fetch;

    await expect(
      fetchWithRetry(fetchPre, "https://example.test/api", { signal: preAborted.signal }),
    ).rejects.toThrow("already aborted");
    expect(fetchPre).not.toHaveBeenCalled();

    const duringSleep = new AbortController();
    const fetchSleep = vi.fn(
      async () => new Response("busy", { status: 429, headers: { "Retry-After": "10" } }),
    ) as unknown as typeof fetch;

    const promise = fetchWithRetry(
      fetchSleep,
      "https://example.test/api",
      { signal: duringSleep.signal },
      { retries: 1 },
    );

    await vi.waitFor(() => {
      expect(fetchSleep).toHaveBeenCalledTimes(1);
    });
    duringSleep.abort(new Error("cancelled in backoff"));

    await expect(promise).rejects.toThrow("cancelled in backoff");
    expect(fetchSleep).toHaveBeenCalledTimes(1);
  });
});
