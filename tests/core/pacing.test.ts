import { describe, expect, it } from "vitest";
import { createHostPacer } from "../../src/core/pacing.js";

describe("createHostPacer", () => {
  it("allows burst then waits for tokens on the same host even under concurrent acquire", async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const pacer = createHostPacer({
      ratePerSecond: 1,
      burst: 2,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });
    await Promise.all([
      pacer.acquire("a.test"),
      pacer.acquire("a.test"),
      pacer.acquire("a.test"),
      pacer.acquire("a.test"),
    ]);
    expect(sleeps).toHaveLength(2);
    expect(sleeps.every((ms) => ms > 0)).toBe(true);
  });
  it("aborts immediately when signal is aborted", async () => {
    const ac = new AbortController();
    const pacer = createHostPacer({
      ratePerSecond: 1,
      burst: 1,
      now: () => 0,
      sleep: (_ms, signal) =>
        new Promise((_res, rej) => signal?.addEventListener("abort", () => rej(new Error("aborted")))),
    });
    await pacer.acquire("a.test");
    const pending = pacer.acquire("a.test", ac.signal);
    ac.abort();
    await expect(pending).rejects.toThrow("aborted");
  });
  it("does not delay a different host", async () => {
    const sleeps: number[] = [];
    const pacer = createHostPacer({
      ratePerSecond: 1,
      burst: 1,
      now: () => 0,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await pacer.acquire("a.test");
    await pacer.acquire("b.test");
    expect(sleeps).toHaveLength(0);
  });
});
