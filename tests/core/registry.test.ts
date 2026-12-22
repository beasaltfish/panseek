import { describe, expect, it } from "vitest";
import {
  UnknownSourceError,
  checkReadiness,
  createRegistry,
  describeMissing,
} from "../../src/core/registry.js";
import type { Adapter } from "../../src/core/types.js";

const base: Adapter = {
  name: "x",
  displayName: "X",
  description: "x",
  tier: 0,
  requirements: {},
  search: async () => ({
    items: [],
    status: { source: "x", state: "no-results" as const, attempted: true },
  }),
};

describe("createRegistry", () => {
  it("indexes adapters by name and adapter-declared aliases, rejecting collisions", () => {
    const reg = createRegistry([{ ...base, name: "hackernews", aliases: ["hn"] }]);
    expect(reg.resolveName(" HN ")).toBe("hackernews");
    expect(reg.get("hn")?.name).toBe("hackernews");
    expect(reg.resolveName("Unknown")).toBe("unknown");
    expect(reg.list().map((a) => a.name)).toEqual(["hackernews"]);
    expect(() =>
      createRegistry([
        { ...base, name: "web" },
        { ...base, name: "web" },
      ]),
    ).toThrow(/duplicate/i);
    expect(() =>
      createRegistry([
        { ...base, name: "a", aliases: ["b"] },
        { ...base, name: "b" },
      ]),
    ).toThrow(/duplicate|collision/i);
    expect(() =>
      createRegistry([
        { ...base, name: "a" },
        { ...base, name: "b", aliases: ["a"] },
      ]),
    ).toThrow(/duplicate|collision/i);
    expect(() =>
      createRegistry([
        { ...base, name: "a", aliases: ["shared"] },
        { ...base, name: "b", aliases: ["shared"] },
      ]),
    ).toThrow(/duplicate|collision/i);
  });
});

describe("UnknownSourceError", () => {
  it("stores source and known list and formats a helpful message", () => {
    const err = new UnknownSourceError("foo", ["hackernews", "web"]);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("UnknownSourceError");
    expect(err.source).toBe("foo");
    expect(err.known).toEqual(["hackernews", "web"]);
    expect(err.message).toContain("foo");
    expect(err.message).toContain("hackernews");
    expect(err.message).toContain("web");

    const emptyErr = new UnknownSourceError("foo", []);
    expect(emptyErr.message).toContain("none");
  });
});

describe("checkReadiness", () => {
  const probe = (config: Record<string, string | undefined>, binary = true, service = true) => ({
    config,
    hasBinary: () => binary,
    hasService: async () => service,
  });

  it("is ready when anyOf is omitted or empty", async () => {
    expect(await checkReadiness({ ...base, requirements: {} }, probe({}))).toEqual({
      ready: true,
      missingOptions: [],
    });
    expect(await checkReadiness({ ...base, requirements: { anyOf: [] } }, probe({}))).toEqual({
      ready: true,
      missingOptions: [],
    });
    expect(describeMissing({ ready: true, missingOptions: [] })).toBe("");
  });

  it("supports DNF anyOf paths (e.g. X multi-auth and TikTok env-or-binary)", async () => {
    const xAdapter: Adapter = {
      ...base,
      tier: 2,
      requirements: { anyOf: [{ env: ["X_BEARER_TOKEN"] }, { env: ["AUTH_TOKEN", "CT0"] }] },
    };
    expect((await checkReadiness(xAdapter, probe({ X_BEARER_TOKEN: "tok" }))).ready).toBe(true);
    expect((await checkReadiness(xAdapter, probe({ AUTH_TOKEN: "a", CT0: "b" }))).ready).toBe(true);
    const half = await checkReadiness(xAdapter, probe({ AUTH_TOKEN: "a" }));
    expect(half.ready).toBe(false);
    expect(describeMissing(half)).toBe("needs env: X_BEARER_TOKEN or env: CT0");

    const blank = await checkReadiness(xAdapter, probe({ X_BEARER_TOKEN: "   " }));
    expect(blank.ready).toBe(false);

    const tiktok: Adapter = {
      ...base,
      tier: 2,
      requirements: { anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { binaries: ["yt-dlp"] }] },
    };
    expect((await checkReadiness(tiktok, probe({}, true))).ready).toBe(true);
    const missingTt = await checkReadiness(tiktok, probe({}, false));
    expect(missingTt.ready).toBe(false);
    expect(describeMissing(missingTt)).toBe("needs env: SCRAPECREATORS_API_KEY or binary: yt-dlp");
  });

  it("supports async service probes", async () => {
    const xhs: Adapter = {
      ...base,
      tier: 2,
      requirements: {
        anyOf: [{ service: { name: "xiaohongshu-mcp", defaultUrl: "http://localhost:18060" } }],
      },
    };
    expect((await checkReadiness(xhs, probe({}, true, true))).ready).toBe(true);
    const down = await checkReadiness(xhs, probe({}, true, false));
    expect(down.ready).toBe(false);
    expect(describeMissing(down)).toContain("needs service: xiaohongshu-mcp");

    const noServiceProbe = await checkReadiness(xhs, { config: {}, hasBinary: () => true });
    expect(noServiceProbe.ready).toBe(false);
  });

  it("enforces envEquals case-insensitively after trim without leaking actual values", async () => {
    const xWithBrowser: Adapter = {
      ...base,
      tier: 2,
      requirements: {
        anyOf: [
          { env: ["X_BEARER_TOKEN"] },
          { env: ["PANSEEK_FROM_BROWSER"], envEquals: { PANSEEK_BROWSER_CONSENT: "true" } },
        ],
      },
    };

    const denied = await checkReadiness(
      xWithBrowser,
      probe({ PANSEEK_BROWSER_CONSENT: "false", PANSEEK_FROM_BROWSER: "chrome" }),
    );
    expect(denied.ready).toBe(false);
    expect(describeMissing(denied)).toBe("needs env: X_BEARER_TOKEN or env: PANSEEK_BROWSER_CONSENT=true");
    expect(describeMissing(denied)).not.toContain("false");

    const missingBoth = await checkReadiness(xWithBrowser, probe({}));
    expect(missingBoth.ready).toBe(false);
    expect(describeMissing(missingBoth)).toBe(
      "needs env: X_BEARER_TOKEN or env: PANSEEK_BROWSER_CONSENT=true + PANSEEK_FROM_BROWSER",
    );

    const consented = await checkReadiness(
      xWithBrowser,
      probe({ PANSEEK_BROWSER_CONSENT: " TRUE ", PANSEEK_FROM_BROWSER: "chrome" }),
    );
    expect(consented.ready).toBe(true);
    expect(consented.missingOptions).toEqual([]);
  });
});
