import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeConfig } from "../../src/core/config.js";
import { configDir, loadNodeConfig } from "../../src/platform/node-config.js";

describe("loadNodeConfig", () => {
  it("loads flat env layers (.env < env) separately from structured config.json (AppConfig)", () => {
    const dir = mkdtempSync(join(tmpdir(), "panseek-cfg-"));
    try {
      writeFileSync(
        join(dir, "config.json"),
        JSON.stringify({ defaultSources: ["web", "hn"], timeouts: { default: 45 } }),
      );
      writeFileSync(
        join(dir, ".env"),
        "# comment\r\nexport A=1\r\nB=x=y\r\nBRAVE_API_KEY=from-file\r\n\ngarbage row\r\n",
      );
      const { envLayers, appConfig } = loadNodeConfig({ configDir: dir, env: { B: "from-env" } });
      expect(envLayers.map((l) => l.name)).toEqual([".env", "env"]);
      const merged = mergeConfig(envLayers);
      expect(merged.A).toBe("1");
      expect(merged.B).toBe("from-env");
      expect(merged.BRAVE_API_KEY).toBe("from-file");
      expect(appConfig).toEqual({ defaultSources: ["web", "hn"], timeouts: { default: 45 } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("returns empty .env layer and empty appConfig when config files do not exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "panseek-empty-"));
    try {
      const { envLayers, appConfig } = loadNodeConfig({ configDir: dir, env: { FOO: "bar" } });
      expect(envLayers).toEqual([
        { name: ".env", values: {} },
        { name: "env", values: { FOO: "bar" } },
      ]);
      expect(appConfig).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("throws a clear error naming the file path when config.json is malformed", () => {
    const dir = mkdtempSync(join(tmpdir(), "panseek-bad-"));
    try {
      writeFileSync(join(dir, "config.json"), "{ invalid json");
      expect(() => loadNodeConfig({ configDir: dir, env: {} })).toThrow(/config\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("honors PANSEEK_CONFIG_DIR and expands leading ~", () => {
    expect(configDir({ PANSEEK_CONFIG_DIR: "/tmp/x" })).toBe("/tmp/x");
    expect(configDir({ PANSEEK_CONFIG_DIR: "~/custom-panseek" })).toBe(join(homedir(), "custom-panseek"));
    expect(configDir({ PANSEEK_CONFIG_DIR: "   " })).toBe(join(homedir(), ".config", "panseek"));
  });
});
