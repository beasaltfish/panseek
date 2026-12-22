import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import type { Adapter } from "../src/core/types.js";

const makePlatform = (over: Partial<Parameters<typeof runCli>[1]> = {}) => {
  let out = "";
  let err = "";
  const written: Record<string, string> = {};
  return {
    platform: {
      env: {},
      fetch: (async () => {
        throw new Error("no network in tests");
      }) as typeof fetch,
      writeOut: (s: string) => {
        out += s;
      },
      writeErr: (s: string) => {
        err += s;
      },
      hasBinary: () => true,
      version: "0.0.1",
      now: () => new Date("2026-12-21T00:00:00Z"),
      writeFile: (p: string, d: string) => {
        written[p] = d;
      },
      ...over,
    } as Parameters<typeof runCli>[1],
    getOut: () => out,
    getErr: () => err,
    written,
  };
};
const noNetworkAdapters: Adapter[] = [];

describe("runCli", () => {
  it("exits 0 for --help and --version", async () => {
    const ph = makePlatform({ adapters: noNetworkAdapters });
    expect(await runCli(["--help"], ph.platform)).toBe(0);
    expect(ph.getOut()).toContain("panseek");
    const pv = makePlatform({ adapters: noNetworkAdapters });
    expect(await runCli(["--version"], pv.platform)).toBe(0);
    expect(pv.getOut()).toContain("0.0.1");
  });

  it("exits 0 for --help and --version even when loadNodeConfig throws", async () => {
    const broken = () => {
      throw new Error("Invalid config.json");
    };
    const ph = makePlatform({ adapters: noNetworkAdapters, loadNodeConfig: broken });
    expect(await runCli(["--help"], ph.platform)).toBe(0);
    const pv = makePlatform({ adapters: noNetworkAdapters, loadNodeConfig: broken });
    expect(await runCli(["--version"], pv.platform)).toBe(0);
  });

  it("exits 2 for missing query, bad window, empty --sources, or invalid numeric flags", async () => {
    expect(await runCli([], makePlatform({ adapters: noNetworkAdapters }).platform)).toBe(2);
    expect(
      await runCli(["q", "--from", "2026-12-01"], makePlatform({ adapters: noNetworkAdapters }).platform),
    ).toBe(2);
    expect(await runCli(["q", "--sources", ""], makePlatform({ adapters: noNetworkAdapters }).platform)).toBe(
      2,
    );
    expect(
      await runCli(["q", "--concurrency", "0"], makePlatform({ adapters: noNetworkAdapters }).platform),
    ).toBe(2);
    expect(
      await runCli(["q", "--limit", "abc"], makePlatform({ adapters: noNetworkAdapters }).platform),
    ).toBe(2);
    expect(
      await runCli(["q", "--timeout", "0"], makePlatform({ adapters: noNetworkAdapters }).platform),
    ).toBe(2);
    expect(await runCli(["q", "--days", "1.5"], makePlatform({ adapters: noNetworkAdapters }).platform)).toBe(
      2,
    );
    expect(
      await runCli(["q", "--format", "markdown"], makePlatform({ adapters: noNetworkAdapters }).platform),
    ).toBe(2);
    expect(
      await runCli(["q", "--depth", "shallow"], makePlatform({ adapters: noNetworkAdapters }).platform),
    ).toBe(2);
    expect(
      await runCli(["q", "--unknown-flag"], makePlatform({ adapters: noNetworkAdapters }).platform),
    ).toBe(2);
  });

  it("resolves adapter aliases via --sources (e.g. hn -> hackernews)", async () => {
    const hn: Adapter = {
      name: "hackernews",
      aliases: ["hn"],
      displayName: "HN",
      description: "hn",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [{ source: "hackernews", id: "1", url: "https://hn.test/1", title: "T", snippet: "s" }],
        status: { source: "hackernews", state: "ok", attempted: true },
      }),
    };
    const p = makePlatform({ adapters: [hn] });
    expect(await runCli(["q", "--sources", "hn", "--format", "json"], p.platform)).toBe(0);
    expect(Object.keys(JSON.parse(p.getOut()).sources)).toEqual(["hackernews"]);
  });

  it("exits 2 when loadNodeConfig throws (e.g. malformed config.json)", async () => {
    const p = makePlatform({
      adapters: noNetworkAdapters,
      loadNodeConfig: () => {
        throw new Error("Invalid config.json");
      },
    });
    expect(await runCli(["q"], p.platform)).toBe(2);
    expect(p.getErr()).toContain("config.json");
  });

  it("exits 3 with a hint when default run has zero ready sources", async () => {
    const unready: Adapter = {
      name: "x",
      displayName: "X",
      description: "x",
      tier: 2,
      requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }] },
      search: async () => ({ items: [], status: { source: "x", state: "ok", attempted: true } }),
    };
    const p = makePlatform({ adapters: [unready] });
    expect(await runCli(["q"], p.platform)).toBe(3);
    expect(p.getErr()).toContain("panseek sources");
  });

  it("exits 2 for an unknown source", async () => {
    const p = makePlatform({ adapters: noNetworkAdapters });
    expect(await runCli(["q", "--sources", "nope"], p.platform)).toBe(2);
    expect(p.getErr()).toContain("nope");
  });

  it("sources lists tier and readiness in text and JSON", async () => {
    const adapters: Adapter[] = [
      {
        name: "x",
        displayName: "X",
        description: "x",
        tier: 2,
        requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }, { env: ["XAI_API_KEY"] }] },
        search: async () => ({ items: [], status: { source: "x", state: "no-results", attempted: true } }),
      },
      {
        name: "hn",
        displayName: "Hacker News",
        description: "HN search",
        tier: 0,
        requirements: {},
        search: async () => ({ items: [], status: { source: "hn", state: "no-results", attempted: true } }),
      },
    ];
    const p = makePlatform({ adapters });
    expect(await runCli(["sources"], p.platform)).toBe(0);
    expect(p.getOut()).toContain("x");
    expect(p.getOut()).toContain("X_BEARER_TOKEN");
    expect(p.getOut()).toContain("hn  tier 0  ready");
    const pj = makePlatform({ adapters });
    await runCli(["sources", "--json"], pj.platform);
    expect(JSON.parse(pj.getOut())[0]).toMatchObject({ name: "x", tier: 2, ready: false });
    expect(JSON.parse(pj.getOut())[1]).toMatchObject({ name: "hn", tier: 0, ready: true, detail: "" });
  });

  it("search JSON output includes skipped-unconfigured and exits 3 when nothing runs", async () => {
    const adapters: Adapter[] = [
      {
        name: "x",
        displayName: "X",
        description: "x",
        tier: 2,
        requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }] },
        search: async () => ({ items: [], status: { source: "x", state: "ok", attempted: true } }),
      },
    ];
    const p = makePlatform({ adapters });
    const code = await runCli(["q", "--sources", "x", "--format", "json"], p.platform);
    expect(code).toBe(3);
    const report = JSON.parse(p.getOut());
    expect(report.sources.x).toMatchObject({ state: "skipped-unconfigured", attempted: false });
    expect(report.sources.x.detail).toContain("X_BEARER_TOKEN");
  });

  it("writes only to --output file (not stdout) and still prints status summary to stderr", async () => {
    const adapters: Adapter[] = [
      {
        name: "a",
        displayName: "A",
        description: "a",
        tier: 0,
        requirements: {},
        search: async () => ({
          items: [{ source: "a", id: "1", url: "https://a.test", title: "T", snippet: "s" }],
          status: { source: "a", state: "ok", attempted: true },
        }),
      },
    ];
    const p = makePlatform({ adapters });
    const code = await runCli(["q", "--sources", "a", "--output", "/tmp/out.txt"], p.platform);
    expect(code).toBe(0);
    expect(p.getOut()).toBe("");
    expect(p.getErr()).toContain("sources: a ok (1)");
    expect(p.written["/tmp/out.txt"]).toContain("https://a.test");
  });

  it("default run selects only ready adapters, and honors appConfig.defaultSources (including aliases)", async () => {
    const readyA: Adapter = {
      name: "a",
      displayName: "A",
      description: "a",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [{ source: "a", id: "1", url: "https://a.test", title: "T", snippet: "s" }],
        status: { source: "a", state: "ok", attempted: true },
      }),
    };
    const readyB: Adapter = {
      name: "b",
      aliases: ["b-short"],
      displayName: "B",
      description: "b",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [{ source: "b", id: "1", url: "https://b.test", title: "T", snippet: "s" }],
        status: { source: "b", state: "ok", attempted: true },
      }),
    };
    const unready: Adapter = {
      name: "x",
      displayName: "X",
      description: "x",
      tier: 2,
      requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }] },
      search: async () => ({ items: [], status: { source: "x", state: "ok", attempted: true } }),
    };
    const p = makePlatform({ adapters: [readyA, unready] });
    expect(await runCli(["q", "--format", "json"], p.platform)).toBe(0);
    expect(Object.keys(JSON.parse(p.getOut()).sources)).toEqual(["a"]);
    const pCfg = makePlatform({
      adapters: [readyA, readyB],
      loadNodeConfig: () => ({
        envLayers: [{ name: "env", values: {} }],
        appConfig: { defaultSources: ["b-short"] },
      }),
    });
    expect(await runCli(["q", "--format", "json"], pCfg.platform)).toBe(0);
    expect(Object.keys(JSON.parse(pCfg.getOut()).sources)).toEqual(["b"]);
  });

  it("redacts secrets in --verbose logs and loadNodeConfig errors", async () => {
    const secret = "supersecretvalue12345";
    const noisy: Adapter = {
      name: "noisy",
      displayName: "Noisy",
      description: "noisy",
      tier: 0,
      requirements: {},
      search: async (ctx) => {
        ctx.log(`using token=${secret}`);
        return {
          items: [],
          status: { source: "noisy", state: "no-results", attempted: true },
        };
      },
    };
    const p = makePlatform({
      adapters: [noisy],
      env: { API_TOKEN: secret },
    });
    expect(await runCli(["q", "--sources", "noisy", "--verbose", "--format", "json"], p.platform)).toBe(0);
    expect(p.getErr()).not.toContain(secret);
    expect(p.getErr()).toContain("[redacted]");

    const pErr = makePlatform({
      adapters: noNetworkAdapters,
      env: { API_TOKEN: secret },
      loadNodeConfig: () => {
        throw new Error(`bad config with ${secret}`);
      },
    });
    expect(await runCli(["q"], pErr.platform)).toBe(2);
    expect(pErr.getErr()).not.toContain(secret);
    expect(pErr.getErr()).toContain("[redacted]");
  });

  it("converts appConfig.timeouts seconds to ms and resolves aliases", async () => {
    const slow: Adapter = {
      name: "hackernews",
      aliases: ["hn"],
      displayName: "HN",
      description: "hn",
      tier: 0,
      requirements: {},
      search: async (ctx) => {
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 250);
          ctx.signal.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new Error("aborted"));
          });
        });
        return { items: [], status: { source: "hackernews", state: "no-results", attempted: true } };
      },
    };
    const p = makePlatform({
      adapters: [slow],
      loadNodeConfig: () => ({
        envLayers: [{ name: "env", values: {} }],
        appConfig: { timeouts: { hn: 0.05 } },
      }),
    });
    const code = await runCli(["q", "--sources", "hn", "--format", "json"], p.platform);
    expect(code).toBe(3);
    const report = JSON.parse(p.getOut());
    expect(report.sources.hackernews.state).toBe("timeout");
    expect(report.sources.hackernews.detail).toContain("50ms");
  });

  it("exits 2 when --output is given without writeFile support or writeFile throws", async () => {
    const ok: Adapter = {
      name: "a",
      displayName: "A",
      description: "a",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [{ source: "a", id: "1", url: "https://a.test", title: "T", snippet: "s" }],
        status: { source: "a", state: "ok", attempted: true },
      }),
    };
    const pNoWrite = makePlatform({ adapters: [ok], writeFile: undefined });
    expect(await runCli(["q", "--sources", "a", "--output", "/tmp/x"], pNoWrite.platform)).toBe(2);
    expect(pNoWrite.getOut()).toBe("");

    const pThrow = makePlatform({
      adapters: [ok],
      writeFile: () => {
        throw new Error("EACCES denied");
      },
    });
    expect(await runCli(["q", "--sources", "a", "--output", "/tmp/x"], pThrow.platform)).toBe(2);
    expect(pThrow.getErr()).toContain("EACCES denied");
    expect(pThrow.getOut()).toBe("");
  });

  it("exits 0 when at least one source is partial or no-results", async () => {
    const noRes: Adapter = {
      name: "a",
      displayName: "A",
      description: "a",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [],
        status: { source: "a", state: "no-results", attempted: true },
      }),
    };
    const fail: Adapter = {
      name: "b",
      displayName: "B",
      description: "b",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [],
        status: { source: "b", state: "rate-limited", attempted: true },
      }),
    };
    const p = makePlatform({ adapters: [noRes, fail] });
    expect(await runCli(["q", "--sources", "a,b", "--format", "json"], p.platform)).toBe(0);
  });

  it("supports --format md with markdown stdout and status summary on stderr", async () => {
    const a: Adapter = {
      name: "a",
      displayName: "A",
      description: "a",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [{ source: "a", id: "1", url: "https://a.test", title: "Hello", snippet: "world" }],
        status: { source: "a", state: "ok", attempted: true },
      }),
    };
    const p = makePlatform({ adapters: [a] });
    expect(await runCli(["q", "--sources", "a", "--format", "md"], p.platform)).toBe(0);
    expect(p.getOut()).toContain("# panseek: q");
    expect(p.getOut()).toContain("[Hello](https://a.test)");
    expect(p.getErr()).toContain("sources: a ok (1)");
  });

  it("supports --format ndjson with valid NDJSON stdout and empty stderr", async () => {
    const a: Adapter = {
      name: "a",
      displayName: "A",
      description: "a",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [{ source: "a", id: "1", url: "https://a.test", title: "Hello", snippet: "world" }],
        status: { source: "a", state: "ok", attempted: true },
      }),
    };
    const p = makePlatform({ adapters: [a] });
    expect(await runCli(["q", "--sources", "a", "--format", "ndjson"], p.platform)).toBe(0);
    const lines = p.getOut().trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({ source: "a", title: "Hello" });
    expect(JSON.parse(lines[1] ?? "")).toHaveProperty("_meta");
    expect(p.getErr()).toBe("");
  });
});
