import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPlugins, validatePluginAdapter } from "../../src/platform/plugins.js";

function makeValidAdapter(overrides: Record<string, unknown> = {}) {
  return {
    name: "acme_feed",
    displayName: "Acme Feed",
    description: "Search Acme Feed items",
    tier: 0,
    requirements: {},
    search: async () => ({
      items: [],
      status: { source: "acme_feed", state: "no-results", attempted: true, itemCount: 0 },
    }),
    ...overrides,
  };
}

describe("validatePluginAdapter", () => {
  it("accepts a valid adapter object with optional aliases and runtime", () => {
    const adapter = makeValidAdapter({ aliases: ["acme"], runtime: "node" });
    expect(validatePluginAdapter(adapter, "./acme.mjs")).toBe(adapter);
  });

  it("rejects non-object values", () => {
    expect(() => validatePluginAdapter(null, "bad-plugin")).toThrow(/bad-plugin/);
    expect(() => validatePluginAdapter("nope", "bad-plugin")).toThrow(/bad-plugin/);
    expect(() => validatePluginAdapter([], "bad-plugin")).toThrow(/bad-plugin/);
  });

  it("rejects missing or invalid name", () => {
    expect(() => validatePluginAdapter(makeValidAdapter({ name: "" }), "empty-name")).toThrow(
      /empty-name.*name/i,
    );
    expect(() => validatePluginAdapter(makeValidAdapter({ name: "Bad-Name" }), "bad-name")).toThrow(
      /bad-name.*name/i,
    );
  });

  it("rejects missing displayName, description, tier, requirements, or search", () => {
    expect(() => validatePluginAdapter(makeValidAdapter({ displayName: "" }), "no-display")).toThrow(
      /no-display.*displayName/i,
    );
    expect(() => validatePluginAdapter(makeValidAdapter({ description: "   " }), "no-desc")).toThrow(
      /no-desc.*description/i,
    );
    expect(() => validatePluginAdapter(makeValidAdapter({ tier: 3 }), "bad-tier")).toThrow(/bad-tier.*tier/i);
    expect(() => validatePluginAdapter(makeValidAdapter({ requirements: null }), "no-reqs")).toThrow(
      /no-reqs.*requirements/i,
    );
    expect(() => validatePluginAdapter(makeValidAdapter({ search: "not-a-fn" }), "no-search")).toThrow(
      /no-search.*search/i,
    );
  });

  it("rejects invalid optional aliases and runtime", () => {
    expect(() => validatePluginAdapter(makeValidAdapter({ aliases: ["ok", ""] }), "bad-alias")).toThrow(
      /bad-alias.*aliases/i,
    );
    expect(() => validatePluginAdapter(makeValidAdapter({ aliases: "acme" }), "str-alias")).toThrow(
      /str-alias.*aliases/i,
    );
    expect(() => validatePluginAdapter(makeValidAdapter({ runtime: "edge" }), "bad-runtime")).toThrow(
      /bad-runtime.*runtime/i,
    );
  });
});

describe("loadPlugins", () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "panseek-plugins-test-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads a real temp .mjs plugin via relative path (default export)", async () => {
    const dir = makeTempDir();
    const pluginPath = join(dir, "sample-plugin.mjs");
    writeFileSync(
      pluginPath,
      `export default {
  name: "sample_plugin",
  displayName: "Sample Plugin",
  description: "A sample plugin adapter",
  tier: 0,
  requirements: {},
  async search() {
    return {
      items: [],
      status: { source: "sample_plugin", state: "no-results", attempted: true, itemCount: 0 },
    };
  },
};
`,
      "utf8",
    );

    const adapters = await loadPlugins(["./sample-plugin.mjs"], { baseDir: dir });
    expect(adapters).toHaveLength(1);
    expect(adapters[0]?.name).toBe("sample_plugin");
    expect(adapters[0]?.displayName).toBe("Sample Plugin");
  });

  it("loads a real temp .mjs plugin via named adapter export", async () => {
    const dir = makeTempDir();
    const pluginPath = join(dir, "named-plugin.mjs");
    writeFileSync(
      pluginPath,
      `export const adapter = {
  name: "named_plugin",
  displayName: "Named Plugin",
  description: "A named export plugin adapter",
  tier: 1,
  requirements: { anyOf: [{ env: ["NAMED_API_KEY"] }] },
  async search() {
    return {
      items: [],
      status: { source: "named_plugin", state: "no-results", attempted: true, itemCount: 0 },
    };
  },
};
`,
      "utf8",
    );

    const adapters = await loadPlugins([pluginPath], { baseDir: dir });
    expect(adapters).toHaveLength(1);
    expect(adapters[0]?.name).toBe("named_plugin");
    expect(adapters[0]?.tier).toBe(1);
  });

  it("resolves ../ relative specifiers to file:// URLs and passes package specifiers through", async () => {
    const dir = makeTempDir();
    const importModule = vi.fn(async () => ({ default: makeValidAdapter() }));

    await loadPlugins(["  ", "../outside.mjs", "@scope/panseek-plugin-acme"], {
      baseDir: join(dir, "sub"),
      importModule,
    });

    expect(importModule).toHaveBeenCalledTimes(2);
    expect(importModule).toHaveBeenNthCalledWith(1, pathToFileURL(join(dir, "outside.mjs")).href);
    expect(importModule).toHaveBeenNthCalledWith(2, "@scope/panseek-plugin-acme");
  });

  it("unwraps nested default export cleanly when inner object is an adapter", async () => {
    const importModule = vi.fn(async () => ({ default: { default: makeValidAdapter() } }));
    const adapters = await loadPlugins(["pkg-double-default"], { importModule });
    expect(adapters).toHaveLength(1);
    expect(adapters[0]?.name).toBe("acme_feed");
  });

  it("throws a descriptive error naming the specifier when module has no valid export", async () => {
    const importModule = vi.fn(async () => ({ somethingElse: 123 }));
    await expect(loadPlugins(["@acme/broken-plugin"], { importModule })).rejects.toThrow(
      /@acme\/broken-plugin/,
    );
  });

  it("throws a descriptive error naming the specifier when exported adapter is invalid", async () => {
    const importModule = vi.fn(async () => ({ default: { name: "invalid_only" } }));
    await expect(loadPlugins(["./invalid-plugin.mjs"], { importModule })).rejects.toThrow(
      /invalid-plugin\.mjs/,
    );
  });
});
