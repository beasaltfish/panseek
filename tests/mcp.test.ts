import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import type { AppRuntime } from "../src/app.js";
import type { Adapter } from "../src/core/types.js";
import { createPanseekMcpServer, redirectConsoleToStderr, runMcpServer } from "../src/mcp.js";

function makeRuntime(over: Partial<AppRuntime> = {}): AppRuntime {
  return {
    env: {},
    fetch: (async () => {
      throw new Error("no network in tests");
    }) as typeof fetch,
    hasBinary: () => true,
    version: "0.1.1-test",
    now: () => new Date("2026-12-21T00:00:00Z"),
    adapters: [],
    ...over,
  };
}

async function connectPair(runtime: AppRuntime) {
  const server = createPanseekMcpServer(runtime);
  const client = new Client({ name: "test-client", version: "0.0.1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    server,
    client,
    close: async () => {
      await Promise.all([client.close(), server.close()]);
    },
  };
}

function firstText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  const block = content[0];
  return block?.type === "text" && typeof block.text === "string" ? block.text : "";
}

describe("panseek MCP server", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop();
      if (fn) {
        await fn();
      }
    }
  });

  it("lists panseek_search and panseek_sources with read-only annotations", async () => {
    const pair = await connectPair(makeRuntime());
    closers.push(pair.close);

    const { tools } = await pair.client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(Object.keys(byName).sort()).toEqual(["panseek_search", "panseek_sources"]);

    expect(byName.panseek_search?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    });
    expect(byName.panseek_sources?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it("panseek_sources returns description, aliases, tier, readiness, and supports only_ready", async () => {
    const ready: Adapter = {
      name: "hackernews",
      aliases: ["hn"],
      displayName: "Hacker News",
      description: "Search HN stories and comments",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [],
        status: { source: "hackernews", state: "no-results", attempted: true },
      }),
    };
    const unready: Adapter = {
      name: "x",
      displayName: "X",
      description: "Search X posts",
      tier: 2,
      requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }] },
      search: async () => ({ items: [], status: { source: "x", state: "no-results", attempted: true } }),
    };

    const pair = await connectPair(makeRuntime({ adapters: [ready, unready] }));
    closers.push(pair.close);

    const allRes = await pair.client.callTool({ name: "panseek_sources", arguments: {} });
    expect(allRes.isError).toBeFalsy();
    const allRows = JSON.parse(firstText(allRes));
    expect(allRows).toEqual([
      {
        name: "hackernews",
        displayName: "Hacker News",
        description: "Search HN stories and comments",
        aliases: ["hn"],
        tier: 0,
        ready: true,
        detail: "",
      },
      {
        name: "x",
        displayName: "X",
        description: "Search X posts",
        aliases: [],
        tier: 2,
        ready: false,
        detail: expect.stringContaining("X_BEARER_TOKEN"),
      },
    ]);

    const readyRes = await pair.client.callTool({
      name: "panseek_sources",
      arguments: { only_ready: true },
    });
    const readyRows = JSON.parse(firstText(readyRes));
    expect(readyRows).toHaveLength(1);
    expect(readyRows[0].name).toBe("hackernews");
  });

  it("panseek_search supports md and json formats, alias resolution, and default limit 10", async () => {
    let seenLimit: number | undefined;
    const hn: Adapter = {
      name: "hackernews",
      aliases: ["hn"],
      displayName: "Hacker News",
      description: "HN",
      tier: 0,
      requirements: {},
      search: async (ctx) => {
        seenLimit = ctx.limit;
        return {
          items: [
            {
              source: "hackernews",
              id: "1",
              url: "https://news.ycombinator.com/item?id=1",
              title: "Hello MCP",
              snippet: "Works great",
            },
          ],
          status: { source: "hackernews", state: "ok", attempted: true },
        };
      },
    };

    const pair = await connectPair(makeRuntime({ adapters: [hn] }));
    closers.push(pair.close);

    const mdRes = await pair.client.callTool({
      name: "panseek_search",
      arguments: { query: "mcp", sources: ["hn"], format: "md" },
    });
    expect(mdRes.isError).toBeFalsy();
    expect(seenLimit).toBe(10);
    const mdText = firstText(mdRes);
    expect(mdText).toContain("# panseek: mcp");
    expect(mdText).toContain("[Hello MCP](https://news.ycombinator.com/item?id=1)");
    expect(mdText).toContain("sources: hackernews ok (1)");

    const jsonRes = await pair.client.callTool({
      name: "panseek_search",
      arguments: { query: "mcp", sources: ["hn"], format: "json", limit: 3 },
    });
    expect(jsonRes.isError).toBeFalsy();
    expect(seenLimit).toBe(3);
    const report = JSON.parse(firstText(jsonRes));
    expect(report.query).toBe("mcp");
    expect(report.sources.hackernews).toMatchObject({ state: "ok", itemCount: 1 });
  });

  it("marks panseek_search isError: true when every requested source fails or is skipped", async () => {
    const unready: Adapter = {
      name: "x",
      displayName: "X",
      description: "X",
      tier: 2,
      requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }] },
      search: async () => ({ items: [], status: { source: "x", state: "ok", attempted: true } }),
    };

    const pair = await connectPair(makeRuntime({ adapters: [unready] }));
    closers.push(pair.close);

    const res = await pair.client.callTool({
      name: "panseek_search",
      arguments: { query: "mcp", sources: ["x"], format: "json" },
    });
    expect(res.isError).toBe(true);
    const report = JSON.parse(firstText(res));
    expect(report.sources.x.state).toBe("skipped-unconfigured");
  });

  it("rejects empty sources array, unknown sources, and invalid date windows", async () => {
    const pair = await connectPair(makeRuntime({ adapters: [] }));
    closers.push(pair.close);

    const emptyRes = await pair.client.callTool({
      name: "panseek_search",
      arguments: { query: "mcp", sources: [] },
    });
    expect(emptyRes.isError).toBe(true);

    const unknownRes = await pair.client.callTool({
      name: "panseek_search",
      arguments: { query: "mcp", sources: ["does-not-exist"] },
    });
    expect(unknownRes.isError).toBe(true);
    expect(firstText(unknownRes)).toContain("does-not-exist");

    const badWindowRes = await pair.client.callTool({
      name: "panseek_search",
      arguments: { query: "mcp", from: "2026-12-01" },
    });
    expect(badWindowRes.isError).toBe(true);
  });

  it("redacts secrets in panseek_search responses and error messages", async () => {
    const secret = "sk-super-secret-value-123456";
    const leaky: Adapter = {
      name: "leaky",
      displayName: "Leaky",
      description: "Leaky",
      tier: 0,
      requirements: {},
      search: async () => {
        throw new Error(`request failed with key=${secret}`);
      },
    };

    const pair = await connectPair(
      makeRuntime({
        env: { BRAVE_API_KEY: secret },
        adapters: [leaky],
      }),
    );
    closers.push(pair.close);

    const res = await pair.client.callTool({
      name: "panseek_search",
      arguments: { query: "test", sources: ["leaky"], format: "md" },
    });
    expect(res.isError).toBe(true);
    const text = firstText(res);
    expect(text).not.toContain(secret);
    expect(text).toContain("[redacted]");
  });

  it("propagates client AbortSignal cancellation to runSearch", async () => {
    let aborted = false;
    const slow: Adapter = {
      name: "slow",
      displayName: "Slow",
      description: "Slow",
      tier: 0,
      requirements: {},
      search: async (ctx) => {
        await new Promise<void>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("timeout")), 5_000);
          ctx.signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              clearTimeout(timer);
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
        return { items: [], status: { source: "slow", state: "no-results", attempted: true } };
      },
    };

    const pair = await connectPair(makeRuntime({ adapters: [slow] }));
    closers.push(pair.close);

    const ac = new AbortController();
    const callPromise = pair.client.callTool(
      { name: "panseek_search", arguments: { query: "test", sources: ["slow"] } },
      { signal: ac.signal },
    );
    setTimeout(() => ac.abort(), 20);
    await expect(callPromise).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 20));
    expect(aborted).toBe(true);
  });

  it("hot-reloads config per call and caches plugins until the specifier list changes", async () => {
    let configCall = 0;
    let pluginLoadCount = 0;
    const loadedSpecs: string[][] = [];

    const makePlugin = (name: string): Adapter => ({
      name,
      displayName: name,
      description: `Plugin ${name}`,
      tier: 0,
      requirements: {},
      search: async () => ({ items: [], status: { source: name, state: "no-results", attempted: true } }),
    });

    const pair = await connectPair(
      makeRuntime({
        loadNodeConfig: () => {
          configCall += 1;
          const plugins = configCall <= 2 ? ["./a.mjs"] : ["./b.mjs"];
          return {
            envLayers: [{ name: "env", values: {} }],
            appConfig: { plugins },
          };
        },
        loadPlugins: async (specifiers) => {
          pluginLoadCount += 1;
          loadedSpecs.push(specifiers);
          return specifiers.map((s) => makePlugin(s.includes("a.mjs") ? "plugin_a" : "plugin_b"));
        },
      }),
    );
    closers.push(pair.close);

    const r1 = JSON.parse(firstText(await pair.client.callTool({ name: "panseek_sources", arguments: {} })));
    const r2 = JSON.parse(firstText(await pair.client.callTool({ name: "panseek_sources", arguments: {} })));
    const r3 = JSON.parse(firstText(await pair.client.callTool({ name: "panseek_sources", arguments: {} })));

    expect(r1.map((r: { name: string }) => r.name)).toEqual(["plugin_a"]);
    expect(r2.map((r: { name: string }) => r.name)).toEqual(["plugin_a"]);
    expect(r3.map((r: { name: string }) => r.name)).toEqual(["plugin_b"]);
    expect(pluginLoadCount).toBe(2);
    expect(loadedSpecs).toEqual([["./a.mjs"], ["./b.mjs"]]);
  });

  it("redirects console methods (including console.error) to stderr with redaction and restores them cleanly", () => {
    const secret = "super-secret-token-987654";
    const stderrChunks: string[] = [];
    const restore = redirectConsoleToStderr(
      (chunk) => stderrChunks.push(chunk),
      () => ({ API_TOKEN: secret }),
    );
    try {
      console.log("hello", secret);
      console.warn("warn", secret);
      console.error("err", secret);
      console.info("info");
      console.debug("debug");
    } finally {
      restore();
    }

    const combined = stderrChunks.join("");
    expect(combined).toContain("hello [redacted]");
    expect(combined).toContain("warn [redacted]");
    expect(combined).toContain("err [redacted]");
    expect(combined).toContain("info");
    expect(combined).toContain("debug");
    expect(combined).not.toContain(secret);
  });

  it("runMcpServer serves modern 2026-07-28, emits TTY hint, redacts onerror, and restores console on close", async () => {
    const secret = "mcp-secret-err-123456789";
    const originalLog = console.log;
    const stderrChunks: string[] = [];
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    const received: Array<Record<string, unknown>> = [];
    let resolveDone: (() => void) | undefined;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    clientTransport.onmessage = (msg) => {
      received.push(msg as Record<string, unknown>);
      if (received.length >= 2) {
        resolveDone?.();
      }
    };
    await clientTransport.start();

    const handle = runMcpServer(makeRuntime({ env: { API_TOKEN: secret } }), {
      transport: serverTransport,
      isStdinTTY: true,
      writeErr: (chunk) => stderrChunks.push(chunk),
    });
    closers.push(async () => {
      await handle.close();
      await clientTransport.close();
    });

    expect(stderrChunks.join("")).toContain("panseek search mcp");
    expect(console.log).not.toBe(originalLog);

    serverTransport.onerror?.(new Error(`boom with ${secret}`));
    expect(stderrChunks.join("")).toContain("[redacted]");
    expect(stderrChunks.join("")).not.toContain(secret);

    await clientTransport.send({
      jsonrpc: "2.0",
      id: 1,
      method: "server/discover",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    } as never);
    await clientTransport.send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    } as never);

    await done;
    const discover = received.find((m) => m.id === 1);
    const list = received.find((m) => m.id === 2);
    expect((discover?.result as { supportedVersions?: string[] } | undefined)?.supportedVersions).toContain(
      "2026-07-28",
    );
    expect(
      ((list?.result as { tools?: Array<{ name: string }> } | undefined)?.tools ?? [])
        .map((t) => t.name)
        .sort(),
    ).toEqual(["panseek_search", "panseek_sources"]);

    await handle.close();
    expect(console.log).toBe(originalLog);
  });

  it("runMcpServer serves legacy 2025-11-25 initialize handshake via serveStdio legacy mode", async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const received: Array<Record<string, unknown>> = [];
    let resolveDone: (() => void) | undefined;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    clientTransport.onmessage = (msg) => {
      received.push(msg as Record<string, unknown>);
      if (received.length >= 2) {
        resolveDone?.();
      }
    };
    await clientTransport.start();

    const handle = runMcpServer(makeRuntime(), {
      transport: serverTransport,
      isStdinTTY: false,
      writeErr: () => {},
    });
    closers.push(async () => {
      await handle.close();
      await clientTransport.close();
    });

    await clientTransport.send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "legacy-client", version: "0.0.1" },
      },
    } as never);
    await clientTransport.send({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    } as never);
    await clientTransport.send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    } as never);

    await done;
    const init = received.find((m) => m.id === 1);
    const list = received.find((m) => m.id === 2);
    expect((init?.result as { protocolVersion?: string } | undefined)?.protocolVersion).toBe("2025-11-25");
    expect(
      ((list?.result as { tools?: Array<{ name: string }> } | undefined)?.tools ?? [])
        .map((t) => t.name)
        .sort(),
    ).toEqual(["panseek_search", "panseek_sources"]);
  });
});
