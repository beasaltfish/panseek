import { describe, expect, it } from "vitest";
import { UnknownSourceError, createRegistry } from "../../src/core/registry.js";
import { runSearch } from "../../src/core/runner.js";
import type { Adapter, ResultItem } from "../../src/core/types.js";

const window = { since: "2026-11-21", until: "2026-12-21" };
const item = (source: string): ResultItem => ({
  source,
  id: "1",
  url: `https://${source}.test/a`,
  title: "T",
  snippet: "s",
});
const make = (name: string, search: Adapter["search"], extra: Partial<Adapter> = {}): Adapter => ({
  name,
  displayName: name,
  description: name,
  tier: 0,
  requirements: {},
  search,
  ...extra,
});
const deps = (over: Partial<Parameters<typeof runSearch>[2]> = {}) => ({
  config: {} as Record<string, string | undefined>,
  fetch: (async () => new Response("{}")) as typeof fetch,
  webSearch: async () => ({ items: [], state: "no-results" as const }),
  log: () => {},
  version: "0.0.1",
  now: () => new Date("2026-12-21T00:00:00Z"),
  hasBinary: () => true,
  ...over,
});
const base = { query: "q", window, sources: [] as string[] };

describe("runSearch", () => {
  it("runs adapters, normalizes, records itemCount, merges results, and reports statuses", async () => {
    const reg = createRegistry([
      make("a", async () => ({ items: [item("a")], status: { source: "a", state: "ok", attempted: true } })),
      make("b", async () => ({ items: [], status: { source: "b", state: "no-results", attempted: true } })),
    ]);
    const report = await runSearch(reg, { ...base, sources: ["a", "b"] }, deps());
    expect(report.results).toHaveLength(1);
    expect(report.sources.a).toMatchObject({ state: "ok", itemCount: 1 });
    expect(report.sources.b).toMatchObject({ state: "no-results", itemCount: 0 });
    expect(report.meta.version).toBe("0.0.1");
  });
  it("isolates thrown errors, redacts secrets in details/logs, and maps ok-with-zero-items to no-results", async () => {
    const logs: string[] = [];
    const reg = createRegistry([
      make("boom", async (ctx) => {
        ctx.log("using super-secret-key-999");
        throw new Error("kaput super-secret-key-999");
      }),
      make("empty", async () => ({ items: [], status: { source: "empty", state: "ok", attempted: true } })),
    ]);
    const report = await runSearch(
      reg,
      { ...base, sources: ["boom", "empty"] },
      deps({ config: { BRAVE_API_KEY: "super-secret-key-999" }, log: (m) => logs.push(m) }),
    );
    expect(report.sources.boom).toMatchObject({ state: "error", attempted: true });
    expect(report.sources.boom?.detail).toContain("kaput");
    expect(report.sources.boom?.detail).not.toContain("super-secret-key-999");
    expect(logs[0]).not.toContain("super-secret-key-999");
    expect(report.sources.empty?.state).toBe("no-results");
  });
  it("times out adapters even if they ignore ctx.signal (Promise.race safeguard)", async () => {
    const reg = createRegistry([
      make("hung", () => new Promise(() => {})),
      make("fast", async () => ({
        items: [item("fast")],
        status: { source: "fast", state: "ok", attempted: true },
      })),
    ]);
    const report = await runSearch(reg, { ...base, sources: ["hung", "fast"], timeoutMs: 15 }, deps());
    expect(report.sources.hung?.state).toBe("timeout");
    expect(report.sources.fast?.state).toBe("ok");
  });
  it("skips unready adapters asynchronously with skipped-unconfigured and never calls them", async () => {
    let called = false;
    const reg = createRegistry([
      make(
        "x",
        async () => {
          called = true;
          return { items: [], status: { source: "x", state: "ok", attempted: true } };
        },
        {
          tier: 2,
          requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }, { env: ["XAI_API_KEY"] }] },
        },
      ),
    ]);
    const report = await runSearch(reg, { ...base, sources: ["x"] }, deps());
    expect(called).toBe(false);
    expect(report.sources.x).toMatchObject({ state: "skipped-unconfigured", attempted: false });
    expect(report.sources.x?.detail).toContain("X_BEARER_TOKEN");
  });
  it("enforces the concurrency cap", async () => {
    let active = 0;
    let peak = 0;
    const slow = async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { items: [], status: { source: "s", state: "no-results" as const, attempted: true } };
    };
    const reg = createRegistry(["s1", "s2", "s3"].map((n) => make(n, slow)));
    await runSearch(reg, { ...base, sources: ["s1", "s2", "s3"], concurrency: 2 }, deps());
    expect(peak).toBeLessThanOrEqual(2);
  });
  it("honors timeout precedence: timeoutMs > sourceTimeoutsMs[name] > sourceTimeoutsMs.default > adapter.defaultTimeoutMs", async () => {
    const reg = createRegistry([
      make("short", () => new Promise(() => {}), { defaultTimeoutMs: 15 }),
      make("cfg", () => new Promise(() => {}), { defaultTimeoutMs: 5_000 }),
    ]);
    const report = await runSearch(
      reg,
      { ...base, sources: ["short", "cfg"], sourceTimeoutsMs: { cfg: 15 } },
      deps(),
    );
    expect(report.sources.short?.state).toBe("timeout");
    expect(report.sources.cfg?.state).toBe("timeout");
  });
  it("honors overallTimeoutMs: keeps completed fast results and times out unfinished slow ones", async () => {
    const reg = createRegistry([
      make("fast", async () => ({
        items: [item("fast")],
        status: { source: "fast", state: "ok", attempted: true },
      })),
      make("slow", () => new Promise(() => {})),
    ]);
    const report = await runSearch(
      reg,
      { ...base, sources: ["fast", "slow"], timeoutMs: 5_000, overallTimeoutMs: 20 },
      deps(),
    );
    expect(report.results).toHaveLength(1);
    expect(report.sources.fast?.state).toBe("ok");
    expect(report.sources.slow?.state).toBe("timeout");
    expect(report.sources.slow?.detail).toContain("overall");
  });
  it("throws UnknownSourceError on unknown source and enforces per-source limit cap", async () => {
    const reg = createRegistry([
      make("many", async () => ({
        items: [
          item("many"),
          { ...item("many"), id: "2", url: "https://many.test/b" },
          { ...item("many"), id: "3", url: "https://many.test/c" },
        ],
        status: { source: "many", state: "ok", attempted: true },
      })),
    ]);
    await expect(runSearch(reg, { ...base, sources: ["nope"] }, deps())).rejects.toThrow(UnknownSourceError);
    const report = await runSearch(reg, { ...base, sources: ["many"], limit: 2 }, deps());
    expect(report.results).toHaveLength(2);
    expect(report.sources.many?.itemCount).toBe(2);
  });
  it("marks all-invalid rows as schema-drift and partial-invalid rows as partial", async () => {
    const reg = createRegistry([
      make("allbad", async () => ({
        items: [{ source: "allbad" } as unknown as ResultItem],
        status: { source: "allbad", state: "ok", attempted: true },
      })),
      make("mixed", async () => ({
        items: [item("mixed"), { source: "mixed" } as unknown as ResultItem],
        status: { source: "mixed", state: "ok", attempted: true },
      })),
    ]);
    const report = await runSearch(reg, { ...base, sources: ["allbad", "mixed"] }, deps());
    expect(report.sources.allbad?.state).toBe("schema-drift");
    expect(report.sources.allbad?.detail).toContain("invalid");
    expect(report.sources.mixed?.state).toBe("partial");
    expect(report.sources.mixed?.itemCount).toBe(1);
  });

  it("applies adapter.defaultLookbackDays only when the window is the implicit default", async () => {
    let seenSince = "";
    let seenUntil = "";
    const reg = createRegistry([
      make(
        "paper",
        async (ctx) => {
          seenSince = ctx.since;
          seenUntil = ctx.until;
          return { items: [], status: { source: "paper", state: "no-results", attempted: true } };
        },
        { defaultLookbackDays: 365 },
      ),
    ]);
    const report = await runSearch(reg, { ...base, windowIsDefault: true, sources: ["paper"] }, deps());
    expect(seenSince).toBe("2025-12-21");
    expect(seenUntil).toBe("2026-12-21");
    expect(report.window).toEqual(window);
    await runSearch(reg, { ...base, windowIsDefault: false, sources: ["paper"] }, deps());
    expect(seenSince).toBe("2026-11-21");

    for (const bad of [0, -5, 1.5, 3651]) {
      let seenBad = "";
      const badReg = createRegistry([
        make(
          "bad",
          async (ctx) => {
            seenBad = ctx.since;
            return { items: [], status: { source: "bad", state: "no-results", attempted: true } };
          },
          { defaultLookbackDays: bad },
        ),
      ]);
      await runSearch(badReg, { ...base, windowIsDefault: true, sources: ["bad"] }, deps());
      expect(seenBad).toBe("2026-11-21");
    }
  });

  it("aborts in-flight adapters immediately when external options.signal aborts", async () => {
    let adapterAborted = false;
    const ac = new AbortController();
    const reg = createRegistry([
      make("slow", async (ctx) => {
        await new Promise<void>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("should have been aborted")), 5_000);
          ctx.signal.addEventListener(
            "abort",
            () => {
              adapterAborted = true;
              clearTimeout(timer);
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
        return { items: [], status: { source: "slow", state: "no-results", attempted: true } };
      }),
    ]);

    const runPromise = runSearch(reg, { ...base, sources: ["slow"], signal: ac.signal }, deps());
    setTimeout(() => ac.abort("user-cancelled"), 15);
    const report = await runPromise;

    expect(adapterAborted).toBe(true);
    expect(report.sources.slow).toMatchObject({
      state: "timeout",
      attempted: true,
      detail: "aborted by caller",
    });
  });

  it("skips adapters without calling them when options.signal is already aborted", async () => {
    let called = false;
    const ac = new AbortController();
    ac.abort("pre-aborted");
    const reg = createRegistry([
      make("a", async () => {
        called = true;
        return { items: [item("a")], status: { source: "a", state: "ok", attempted: true } };
      }),
    ]);

    const report = await runSearch(reg, { ...base, sources: ["a"], signal: ac.signal }, deps());
    expect(called).toBe(false);
    expect(report.sources.a).toMatchObject({
      state: "timeout",
      attempted: false,
      detail: "aborted by caller",
    });
  });
});
