import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UnknownSourceError, search as coreSearch } from "../src/core/index.js";
import type { Adapter } from "../src/core/types.js";
import { search } from "../src/index.js";

describe("search (panseek/core & panseek library APIs)", () => {
  it("coreSearch returns a report using injected adapters and zero Node I/O", async () => {
    const adapter: Adapter = {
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
    const report = await coreSearch(
      { query: "q", days: 7, sources: ["a"] },
      {
        adapters: [adapter],
        env: {},
        now: () => new Date("2026-12-21T00:00:00Z"),
        webSearch: async () => ({ items: [], state: "no-results" }),
      },
    );
    expect(report.window).toEqual({ since: "2026-12-14", until: "2026-12-21" });
    expect(report.results).toHaveLength(1);
    expect(report.sources.a).toMatchObject({ state: "ok", itemCount: 1 });
  });

  it("resolves aliases in appConfig.defaultSources and throws UnknownSourceError on unknown names", async () => {
    const adapter: Adapter = {
      name: "hackernews",
      aliases: ["hn"],
      displayName: "HN",
      description: "hn",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [],
        status: { source: "hackernews", state: "no-results", attempted: true },
      }),
    };
    const report = await coreSearch(
      { query: "q" },
      {
        adapters: [adapter],
        env: {},
        appConfig: { defaultSources: ["hn"] },
        webSearch: async () => ({ items: [], state: "no-results" }),
      },
    );
    expect(Object.keys(report.sources)).toEqual(["hackernews"]);
    await expect(
      coreSearch(
        { query: "q", sources: ["nope"] },
        { adapters: [], env: {}, webSearch: async () => ({ items: [], state: "no-results" }) },
      ),
    ).rejects.toThrow(UnknownSourceError);
  });

  it("honors appConfig.timeouts (seconds -> ms) in coreSearch", async () => {
    const slow: Adapter = {
      name: "slow",
      displayName: "Slow",
      description: "slow",
      tier: 0,
      requirements: {},
      search: () => new Promise(() => {}),
    };
    const report = await coreSearch(
      { query: "q", sources: ["slow"] },
      {
        adapters: [slow],
        env: {},
        appConfig: { timeouts: { slow: 0.02 } },
        webSearch: async () => ({ items: [], state: "no-results" }),
      },
    );
    expect(report.sources.slow?.state).toBe("timeout");
  });

  it("Node search does not throw when every source is unconfigured", async () => {
    const adapter: Adapter = {
      name: "x",
      displayName: "X",
      description: "x",
      tier: 2,
      requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }] },
      search: async () => ({ items: [], status: { source: "x", state: "ok", attempted: true } }),
    };
    const report = await search(
      { query: "q", sources: ["x"] },
      {
        adapters: [adapter],
        env: {},
        configLayers: [{ name: "env", values: {} }],
        appConfig: {},
        webSearch: async () => ({ items: [], state: "no-results" }),
      },
    );
    expect(report.sources.x?.state).toBe("skipped-unconfigured");
  });

  it("Node search fills only missing configLayers or appConfig from PANSEEK_CONFIG_DIR", async () => {
    const dir = mkdtempSync(join(tmpdir(), "panseek-index-test-"));
    try {
      writeFileSync(join(dir, ".env"), "DISK_TOKEN=from-dotenv\n", "utf8");
      writeFileSync(join(dir, "config.json"), JSON.stringify({ defaultSources: ["a"] }), "utf8");

      const seen: Array<string | undefined> = [];
      const a: Adapter = {
        name: "a",
        displayName: "A",
        description: "a",
        tier: 0,
        requirements: {},
        search: async (ctx) => {
          seen.push(ctx.config.DISK_TOKEN);
          return { items: [], status: { source: "a", state: "no-results", attempted: true } };
        },
      };
      const b: Adapter = {
        name: "b",
        displayName: "B",
        description: "b",
        tier: 0,
        requirements: {},
        search: async (ctx) => {
          seen.push(ctx.config.DISK_TOKEN);
          return { items: [], status: { source: "b", state: "no-results", attempted: true } };
        },
      };

      // Supply configLayers only -> appConfig should come from disk (defaultSources: ["a"]),
      // while configLayers stays caller-supplied (no DISK_TOKEN).
      const r1 = await search(
        { query: "q" },
        {
          adapters: [a, b],
          env: { PANSEEK_CONFIG_DIR: dir },
          configLayers: [{ name: "custom", values: {} }],
          webSearch: async () => ({ items: [], state: "no-results" }),
        },
      );
      expect(Object.keys(r1.sources)).toEqual(["a"]);
      expect(seen[0]).toBeUndefined();

      // Supply appConfig only -> configLayers should come from disk (.env DISK_TOKEN),
      // while appConfig stays caller-supplied (defaultSources: ["b"]).
      const r2 = await search(
        { query: "q" },
        {
          adapters: [a, b],
          env: { PANSEEK_CONFIG_DIR: dir },
          appConfig: { defaultSources: ["b"] },
          webSearch: async () => ({ items: [], state: "no-results" }),
        },
      );
      expect(Object.keys(r2.sources)).toEqual(["b"]);
      expect(seen[1]).toBe("from-dotenv");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Node search loads appConfig.plugins from PANSEEK_CONFIG_DIR when runtime.adapters is omitted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "panseek-plugin-search-"));
    try {
      const pluginCode = `export default {
  name: "temp_plugin",
  displayName: "Temp Plugin",
  description: "Loaded from temp mjs file",
  tier: 0,
  requirements: {},
  async search() {
    return {
      items: [{ source: "temp_plugin", id: "p1", url: "https://plugin.test/1", title: "Temp Hit", snippet: "from plugin" }],
      status: { source: "temp_plugin", state: "ok", attempted: true },
    };
  },
};\n`;
      writeFileSync(join(dir, "temp-plugin.mjs"), pluginCode, "utf8");
      writeFileSync(join(dir, "config.json"), JSON.stringify({ plugins: ["./temp-plugin.mjs"] }), "utf8");

      const report = await search(
        { query: "q", sources: ["temp_plugin"] },
        {
          env: { PANSEEK_CONFIG_DIR: dir },
          webSearch: async () => ({ items: [], state: "no-results" }),
        },
      );
      expect(report.sources.temp_plugin).toMatchObject({ state: "ok", itemCount: 1 });
      expect(report.results).toEqual([
        expect.objectContaining({ source: "temp_plugin", id: "p1", title: "Temp Hit" }),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses an adapter defaultLookbackDays for an implicit core window and lets explicit days win", async () => {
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
        return { items: [], status: { source: "paper", state: "no-results", attempted: true } };
      },
    };
    const runtime = {
      adapters: [paper],
      env: {},
      now: () => new Date("2026-12-21T00:00:00Z"),
      webSearch: async () => ({ items: [], state: "no-results" as const }),
    };
    const r1 = await coreSearch({ query: "q", sources: ["paper"] }, runtime);
    expect(seen[0]).toBe("2025-12-21");
    expect(r1.window).toEqual({ since: "2026-11-21", until: "2026-12-21" });
    await coreSearch({ query: "q", sources: ["paper"], days: 7 }, runtime);
    expect(seen[1]).toBe("2026-12-14");
  });
});
