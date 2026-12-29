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

  it("doctor outputs diagnostics in text and --json without leaking secret values", async () => {
    const bskySecret = "bsky-super-secret-password-999";
    const braveSecret = "brave-super-secret-key-888";
    const xSecret = "x-bearer-secret-token-777";

    const adapters: Adapter[] = [
      {
        name: "bluesky",
        displayName: "Bluesky",
        description: "Bluesky search",
        tier: 1,
        requirements: { anyOf: [{ env: ["BSKY_HANDLE", "BSKY_APP_PASSWORD"] }] },
        search: async () => ({
          items: [],
          status: { source: "bluesky", state: "no-results", attempted: true },
        }),
      },
      {
        name: "x",
        displayName: "X",
        description: "X search",
        tier: 2,
        requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }] },
        search: async () => ({ items: [], status: { source: "x", state: "no-results", attempted: true } }),
      },
      {
        name: "xiaohongshu",
        displayName: "Xiaohongshu",
        description: "XHS search",
        tier: 2,
        requirements: {
          anyOf: [
            {
              service: {
                name: "xiaohongshu-mcp",
                defaultUrl: "http://localhost:18060",
                envUrlVar: "XIAOHONGSHU_API_BASE",
              },
            },
          ],
        },
        search: async () => ({
          items: [],
          status: { source: "xiaohongshu", state: "no-results", attempted: true },
        }),
      },
    ];

    const sharedOver: Partial<Parameters<typeof runCli>[1]> = {
      adapters,
      nodeVersion: "v22.11.0",
      configDir: () => "/home/dev/.config/panseek/",
      fileExists: (path) => path.endsWith(".env"),
      hasBinary: (name) => name === "yt-dlp",
      hasService: async (service) => service.name === "xiaohongshu-mcp",
      loadNodeConfig: () => ({
        envLayers: [
          {
            name: ".env",
            values: {
              BSKY_HANDLE: "alice.bsky.social",
              BSKY_APP_PASSWORD: bskySecret,
              BRAVE_API_KEY: braveSecret,
              X_BEARER_TOKEN: xSecret,
              XIAOHONGSHU_API_BASE: "http://localhost:19000",
            },
          },
        ],
        appConfig: { webBackend: "brave" },
      }),
    };

    // Text mode
    const pText = makePlatform(sharedOver);
    expect(await runCli(["doctor"], pText.platform)).toBe(0);
    const textOut = pText.getOut();
    expect(textOut).toContain("0.0.1");
    expect(textOut).toContain("v22.11.0");
    expect(textOut).toContain("/home/dev/.config/panseek");
    expect(textOut).toContain("brave");
    expect(textOut).toContain("BRAVE_API_KEY");
    expect(textOut).toContain("yt-dlp");
    expect(textOut).toContain("gh");
    expect(textOut).toContain("xiaohongshu-mcp");
    expect(textOut).toContain("http://localhost:19000");
    expect(textOut).toContain("bluesky");
    expect(textOut).not.toContain(bskySecret);
    expect(textOut).not.toContain(braveSecret);
    expect(textOut).not.toContain(xSecret);

    // JSON mode
    const pJson = makePlatform(sharedOver);
    expect(await runCli(["doctor", "--json"], pJson.platform)).toBe(0);
    const rawJson = pJson.getOut();
    expect(rawJson).not.toContain(bskySecret);
    expect(rawJson).not.toContain(braveSecret);
    expect(rawJson).not.toContain(xSecret);
    const report = JSON.parse(rawJson);
    expect(report).toMatchObject({
      version: "0.0.1",
      nodeVersion: "v22.11.0",
      configDir: "/home/dev/.config/panseek/",
      files: {
        envFile: { path: "/home/dev/.config/panseek/.env", exists: true },
        configFile: { path: "/home/dev/.config/panseek/config.json", exists: false },
      },
      webBackend: {
        selected: "brave",
        configuredKeys: ["BRAVE_API_KEY"],
      },
      plugins: {
        configured: [],
        loaded: [],
      },
    });
    expect(report.binaries).toEqual(
      expect.arrayContaining([
        { name: "yt-dlp", available: true },
        { name: "gh", available: false },
      ]),
    );
    expect(report.services).toEqual([
      { name: "xiaohongshu-mcp", url: "http://localhost:19000", reachable: true },
    ]);
    expect(report.sources).toEqual([
      expect.objectContaining({ name: "bluesky", tier: 1, ready: true, missing: "" }),
      expect.objectContaining({ name: "x", tier: 2, ready: true, missing: "" }),
      expect.objectContaining({ name: "xiaohongshu", tier: 2, ready: true, missing: "" }),
    ]);
  });

  it("doctor exits 2 when config.json is invalid", async () => {
    const p = makePlatform({
      adapters: noNetworkAdapters,
      loadNodeConfig: () => {
        throw new Error("Invalid config.json");
      },
    });
    expect(await runCli(["doctor"], p.platform)).toBe(2);
    expect(p.getErr()).toContain("config.json");
  });

  it("adapter new scaffolds files and prints registration reminder", async () => {
    const p = makePlatform({
      adapters: noNetworkAdapters,
      scaffoldAdapter: (name) => ({
        createdFiles: [
          `src/adapters/${name}/index.ts`,
          `tests/adapters/${name}.test.ts`,
          `tests/fixtures/${name}.json`,
        ],
      }),
    });
    expect(await runCli(["adapter", "new", "foo"], p.platform)).toBe(0);
    expect(p.getOut()).toContain("src/adapters/foo/index.ts");
    expect(p.getOut()).toContain("tests/adapters/foo.test.ts");
    expect(p.getOut()).toContain("tests/fixtures/foo.json");
    expect(p.getOut()).toContain("src/adapters/index.ts");
  });

  it("adapter new exits 2 on invalid name or missing scaffoldAdapter helper", async () => {
    const pBad = makePlatform({
      adapters: noNetworkAdapters,
      scaffoldAdapter: () => {
        throw new Error('Invalid adapter name "../bad"');
      },
    });
    expect(await runCli(["adapter", "new", "../bad"], pBad.platform)).toBe(2);
    expect(pBad.getErr()).toContain("../bad");

    const pMissing = makePlatform({
      adapters: noNetworkAdapters,
      scaffoldAdapter: undefined,
    });
    expect(await runCli(["adapter", "new", "foo"], pMissing.platform)).toBe(2);
    expect(pMissing.getErr().length).toBeGreaterThan(0);
  });

  it("loads appConfig.plugins in sources, search, and doctor", async () => {
    const pluginAdapter: Adapter = {
      name: "acme",
      displayName: "Acme",
      description: "Acme plugin",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [{ source: "acme", id: "1", url: "https://acme.test/1", title: "Plugin Hit", snippet: "ok" }],
        status: { source: "acme", state: "ok", attempted: true },
      }),
    };
    const over: Partial<Parameters<typeof runCli>[1]> = {
      adapters: noNetworkAdapters,
      loadNodeConfig: () => ({
        envLayers: [{ name: "env", values: {} }],
        appConfig: { plugins: ["./acme.mjs"] },
      }),
      loadPlugins: async (specifiers) => {
        expect(specifiers).toEqual(["./acme.mjs"]);
        return [pluginAdapter];
      },
    };

    const pSources = makePlatform(over);
    expect(await runCli(["sources", "--json"], pSources.platform)).toBe(0);
    expect(JSON.parse(pSources.getOut())).toEqual([
      expect.objectContaining({ name: "acme", tier: 0, ready: true }),
    ]);

    const pSearch = makePlatform(over);
    expect(await runCli(["q", "--sources", "acme", "--format", "json"], pSearch.platform)).toBe(0);
    expect(JSON.parse(pSearch.getOut()).results).toEqual([
      expect.objectContaining({ source: "acme", title: "Plugin Hit" }),
    ]);

    const pDoctor = makePlatform(over);
    expect(await runCli(["doctor", "--json"], pDoctor.platform)).toBe(0);
    expect(JSON.parse(pDoctor.getOut()).plugins).toEqual({
      configured: ["./acme.mjs"],
      loaded: ["acme"],
    });
  });

  it("exits 2 when plugin loading fails, loadPlugins is missing, or plugin duplicates an adapter name", async () => {
    const pMissing = makePlatform({
      adapters: noNetworkAdapters,
      loadNodeConfig: () => ({
        envLayers: [{ name: "env", values: {} }],
        appConfig: { plugins: ["./acme.mjs"] },
      }),
      loadPlugins: undefined,
    });
    expect(await runCli(["sources"], pMissing.platform)).toBe(2);
    expect(pMissing.getErr().length).toBeGreaterThan(0);

    const pLoadErr = makePlatform({
      adapters: noNetworkAdapters,
      loadNodeConfig: () => ({
        envLayers: [{ name: "env", values: {} }],
        appConfig: { plugins: ["./broken.mjs"] },
      }),
      loadPlugins: async () => {
        throw new Error('Invalid plugin "./broken.mjs": "search" must be a function');
      },
    });
    expect(await runCli(["q", "--sources", "broken"], pLoadErr.platform)).toBe(2);
    expect(pLoadErr.getErr()).toContain("broken.mjs");

    const dup: Adapter = {
      name: "dup",
      displayName: "Dup",
      description: "Dup",
      tier: 0,
      requirements: {},
      search: async () => ({ items: [], status: { source: "dup", state: "no-results", attempted: true } }),
    };
    const pDup = makePlatform({
      adapters: [dup],
      loadNodeConfig: () => ({
        envLayers: [{ name: "env", values: {} }],
        appConfig: { plugins: ["./dup.mjs"] },
      }),
      loadPlugins: async () => [dup],
    });
    expect(await runCli(["sources"], pDup.platform)).toBe(2);
    expect(pDup.getErr()).toContain("Duplicate adapter name");
  });

  it("setup runs non-interactively on non-TTY and exits 0 with env hints", async () => {
    const bsky: Adapter = {
      name: "bluesky",
      displayName: "Bluesky",
      description: "Bluesky search",
      tier: 1,
      requirements: { anyOf: [{ env: ["BSKY_HANDLE", "BSKY_APP_PASSWORD"] }] },
      search: async () => ({
        items: [],
        status: { source: "bluesky", state: "no-results", attempted: true },
      }),
    };
    const saveEnv = () => {
      throw new Error("must not save on non-TTY");
    };
    const p = makePlatform({
      adapters: [bsky],
      configDir: () => "/home/dev/.config/panseek",
      saveEnv,
    });
    expect(await runCli(["setup"], p.platform)).toBe(0);
    expect(p.getOut()).toContain("/home/dev/.config/panseek/.env");
    expect(p.getOut()).toContain("BSKY_HANDLE");
    expect(p.getOut()).toContain("BSKY_APP_PASSWORD");
  });

  it("auth bluesky runs interactive wizard via mock wizardIO and saves env", async () => {
    const secretPw = "bsky-cli-secret-pw-999";
    const saved: Array<{ path: string; updates: Record<string, string> }> = [];
    const bsky: Adapter = {
      name: "bluesky",
      aliases: ["bsky"],
      displayName: "Bluesky",
      description: "Bluesky search",
      tier: 1,
      requirements: { anyOf: [{ env: ["BSKY_HANDLE", "BSKY_APP_PASSWORD"] }] },
      search: async () => ({
        items: [],
        status: { source: "bluesky", state: "no-results", attempted: true },
      }),
    };
    const prompts = ["alice.bsky.social"];
    const secrets = [secretPw];
    let wizardOut = "";
    let wizardErr = "";
    const p = makePlatform({
      adapters: [bsky],
      configDir: () => "/home/dev/.config/panseek",
      fetch: (async () =>
        new Response(JSON.stringify({ accessJwt: "jwt-ok" }), { status: 200 })) as typeof fetch,
      saveEnv: (path, updates) => {
        saved.push({ path, updates });
      },
      wizardIO: {
        isTTY: true,
        prompt: async () => prompts.shift() ?? "",
        promptSecret: async () => secrets.shift() ?? "",
        confirm: async () => false,
        writeOut: (msg) => {
          wizardOut += msg;
        },
        writeErr: (msg) => {
          wizardErr += msg;
        },
      },
    });
    expect(await runCli(["auth", "bluesky"], p.platform)).toBe(0);
    expect(saved).toEqual([
      {
        path: "/home/dev/.config/panseek/.env",
        updates: { BSKY_HANDLE: "alice.bsky.social", BSKY_APP_PASSWORD: secretPw },
      },
    ]);
    expect(wizardOut).not.toContain(secretPw);
    expect(wizardErr).not.toContain(secretPw);
    expect(p.getOut()).not.toContain(secretPw);
    expect(p.getErr()).not.toContain(secretPw);
  });

  it("auth unknown exits 2", async () => {
    const p = makePlatform({ adapters: noNetworkAdapters });
    expect(await runCli(["auth", "unknown"], p.platform)).toBe(2);
    expect(p.getErr()).toContain("unknown");
  });

  it("applies adapter defaultLookbackDays for an implicit CLI window unless --days or --from/--to is passed", async () => {
    const seen: string[] = [];
    const paper: Adapter = {
      name: "paper",
      displayName: "Paper",
      description: "paper",
      tier: 0,
      defaultLookbackDays: 365,
      requirements: {},
      search: async (ctx) => {
        seen.push(ctx.since);
        return {
          items: [{ source: "paper", id: "1", url: "https://paper.test/1", title: "T", snippet: "s" }],
          status: { source: "paper", state: "ok", attempted: true },
        };
      },
    };
    const p1 = makePlatform({ adapters: [paper] });
    expect(await runCli(["q", "--sources", "paper", "--format", "json"], p1.platform)).toBe(0);
    expect(seen[0]).toBe("2025-12-21");
    expect(JSON.parse(p1.getOut()).window).toEqual({ since: "2026-11-21", until: "2026-12-21" });
    const p2 = makePlatform({ adapters: [paper] });
    expect(await runCli(["q", "--sources", "paper", "--days", "7", "--format", "json"], p2.platform)).toBe(0);
    expect(seen[1]).toBe("2026-12-14");
    const p3 = makePlatform({ adapters: [paper] });
    expect(
      await runCli(
        ["q", "--sources", "paper", "--from", "2026-12-01", "--to", "2026-12-10", "--format", "json"],
        p3.platform,
      ),
    ).toBe(0);
    expect(seen[2]).toBe("2026-12-01");
  });

  it("supports explicit search subcommand including reserved subcommand names", async () => {
    const seenQueries: string[] = [];
    const echo: Adapter = {
      name: "echo",
      displayName: "Echo",
      description: "Echo",
      tier: 0,
      requirements: {},
      search: async (ctx) => {
        seenQueries.push(ctx.query);
        return {
          items: [
            {
              source: "echo",
              id: ctx.query,
              url: `https://echo.test/${ctx.query}`,
              title: ctx.query,
              snippet: "ok",
            },
          ],
          status: { source: "echo", state: "ok", attempted: true },
        };
      },
    };

    for (const q of ["mcp", "doctor", "sources", "search"]) {
      const p = makePlatform({ adapters: [echo] });
      expect(await runCli(["search", q, "--sources", "echo", "--format", "json"], p.platform)).toBe(0);
      expect(JSON.parse(p.getOut()).query).toBe(q);
    }
    expect(seenQueries).toEqual(["mcp", "doctor", "sources", "search"]);
  });

  it("shows mcp help cleanly via --help and mcp --help", async () => {
    const pRoot = makePlatform({ adapters: noNetworkAdapters });
    expect(await runCli(["--help"], pRoot.platform)).toBe(0);
    expect(pRoot.getOut()).toContain("mcp");
    expect(pRoot.getOut()).toContain("search");

    const pMcp = makePlatform({ adapters: noNetworkAdapters });
    expect(await runCli(["mcp", "--help"], pMcp.platform)).toBe(0);
    expect(pMcp.getOut()).toContain("stdio MCP server");

    const pDirect = makePlatform({ adapters: noNetworkAdapters });
    expect(await runCli(["mcp"], pDirect.platform)).toBe(2);
    expect(pDirect.getErr()).toContain("panseek search mcp");
  });
});
