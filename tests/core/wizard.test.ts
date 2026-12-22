import { describe, expect, it, vi } from "vitest";
import { createRegistry } from "../../src/core/registry.js";
import type { Adapter } from "../../src/core/types.js";
import { type WizardIO, probeCredential, runSetupWizard } from "../../src/core/wizard.js";

function makeAdapters(): Adapter[] {
  return [
    {
      name: "hackernews",
      displayName: "Hacker News",
      description: "HN search",
      tier: 0,
      requirements: {},
      search: async () => ({
        items: [],
        status: { source: "hackernews", state: "no-results", attempted: true },
      }),
    },
    {
      name: "web",
      displayName: "Web",
      description: "Web search",
      tier: 0,
      requirements: {
        optionalEnv: ["BRAVE_API_KEY", "EXA_API_KEY", "SERPER_API_KEY", "PARALLEL_API_KEY"],
      },
      search: async () => ({ items: [], status: { source: "web", state: "no-results", attempted: true } }),
    },
    {
      name: "bluesky",
      displayName: "Bluesky",
      description: "Bluesky search",
      aliases: ["bsky"],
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
      aliases: ["twitter"],
      tier: 2,
      requirements: {
        anyOf: [
          { env: ["X_BEARER_TOKEN"] },
          { env: ["XAI_API_KEY"] },
          { env: ["AUTH_TOKEN", "CT0"] },
          { env: ["PANSEEK_FROM_BROWSER"], envEquals: { PANSEEK_BROWSER_CONSENT: "true" } },
        ],
      },
      search: async () => ({ items: [], status: { source: "x", state: "no-results", attempted: true } }),
    },
    {
      name: "tiktok",
      displayName: "TikTok",
      description: "TikTok search",
      tier: 2,
      requirements: { anyOf: [{ env: ["SCRAPECREATORS_API_KEY"] }, { binaries: ["yt-dlp"] }] },
      search: async () => ({ items: [], status: { source: "tiktok", state: "no-results", attempted: true } }),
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
        optionalEnv: ["XIAOHONGSHU_API_BASE"],
      },
      search: async () => ({
        items: [],
        status: { source: "xiaohongshu", state: "no-results", attempted: true },
      }),
    },
  ];
}

function makeMockIO(opts: {
  isTTY: boolean;
  prompts?: string[];
  secrets?: string[];
  confirms?: boolean[];
}) {
  let out = "";
  let err = "";
  const promptCalls: string[] = [];
  const secretCalls: string[] = [];
  const confirmCalls: string[] = [];
  const prompts = [...(opts.prompts ?? [])];
  const secrets = [...(opts.secrets ?? [])];
  const confirms = [...(opts.confirms ?? [])];

  const io: WizardIO = {
    isTTY: opts.isTTY,
    prompt: async (q) => {
      promptCalls.push(q);
      return prompts.shift() ?? "";
    },
    promptSecret: async (q) => {
      secretCalls.push(q);
      return secrets.shift() ?? "";
    },
    confirm: async (q) => {
      confirmCalls.push(q);
      return confirms.shift() ?? false;
    },
    writeOut: (msg) => {
      out += msg;
    },
    writeErr: (msg) => {
      err += msg;
    },
  };

  return {
    io,
    getOut: () => out,
    getErr: () => err,
    promptCalls,
    secretCalls,
    confirmCalls,
  };
}

describe("probeCredential", () => {
  it("validates Bluesky credentials via createSession", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://bsky.social/xrpc/com.atproto.server.createSession");
      expect(init?.method).toBe("POST");
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({ identifier: "alice.bsky.social", password: "app-password-secret" });
      return new Response(JSON.stringify({ accessJwt: "jwt-123" }), { status: 200 });
    });

    const ok = await probeCredential(
      "bluesky",
      { BSKY_HANDLE: "alice.bsky.social", BSKY_APP_PASSWORD: "app-password-secret" },
      fetchMock,
    );
    expect(ok).toEqual({ ok: true });

    const fetchFail = vi.fn<typeof fetch>(async () => new Response("nope", { status: 401 }));
    const bad = await probeCredential(
      "bluesky",
      { BSKY_HANDLE: "alice.bsky.social", BSKY_APP_PASSWORD: "app-password-secret" },
      fetchFail,
    );
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain("401");
    expect(bad.detail).not.toContain("app-password-secret");
  });

  it("validates X bearer token via recent search endpoint", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://api.x.com/2/tweets/search/recent?query=panseek&max_results=10");
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer tok-12345678");
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });

    const res = await probeCredential("x", { X_BEARER_TOKEN: "tok-12345678" }, fetchMock);
    expect(res).toEqual({ ok: true });
  });

  it("validates X xAI key, cookie jar, and browser consent", async () => {
    const xaiFetch = vi.fn<typeof fetch>(async (url) => {
      expect(String(url)).toBe("https://api.x.ai/v1/models");
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    expect(await probeCredential("x", { XAI_API_KEY: "xai-key-12345" }, xaiFetch)).toEqual({ ok: true });

    const cookieFetch = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://x.com/i/api/2/search/adaptive.json?q=test&count=1");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Cookie).toBe("auth_token=auth-123456; ct0=ct0-123456");
      return new Response(JSON.stringify({}), { status: 200 });
    });
    expect(await probeCredential("x", { AUTH_TOKEN: "auth-123456", CT0: "ct0-123456" }, cookieFetch)).toEqual(
      {
        ok: true,
      },
    );

    const unusedFetch = vi.fn<typeof fetch>(async () => {
      throw new Error("should not call fetch");
    });
    const consentRes = await probeCredential(
      "x",
      { PANSEEK_BROWSER_CONSENT: "true", PANSEEK_FROM_BROWSER: "firefox" },
      unusedFetch,
    );
    expect(consentRes.ok).toBe(true);
    expect(consentRes.detail).toContain("memory");
    expect(unusedFetch).not.toHaveBeenCalled();
  });

  it("validates TikTok ScrapeCreators and Xiaohongshu health endpoint", async () => {
    const ttFetch = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://api.scrapecreators.com/v1/tiktok/search/keyword?query=test");
      expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("sc-secret-123");
      return new Response(JSON.stringify({}), { status: 200 });
    });
    expect(await probeCredential("tiktok", { SCRAPECREATORS_API_KEY: "sc-secret-123" }, ttFetch)).toEqual({
      ok: true,
    });

    const xhsFetch = vi.fn<typeof fetch>(async (url) => {
      expect(String(url)).toBe("http://localhost:19000/health");
      return new Response("not found", { status: 404 });
    });
    expect(
      await probeCredential("xiaohongshu", { XIAOHONGSHU_API_BASE: "http://localhost:19000" }, xhsFetch),
    ).toEqual({ ok: true });

    const xhs500 = vi.fn<typeof fetch>(async () => new Response("err", { status: 500 }));
    expect(await probeCredential("xiaohongshu", {}, xhs500)).toMatchObject({ ok: false });
  });

  it("validates paid web keys and redacts errors", async () => {
    const braveFetch = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://api.search.brave.com/res/v1/web/search?q=test&count=1");
      expect((init?.headers as Record<string, string>)["X-Subscription-Token"]).toBe("brave-key-12345");
      return new Response("{}", { status: 200 });
    });
    expect(await probeCredential("web", { BRAVE_API_KEY: "brave-key-12345" }, braveFetch)).toEqual({
      ok: true,
    });

    const exaFetch = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://api.exa.ai/search");
      expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("exa-key-12345");
      return new Response("{}", { status: 200 });
    });
    expect(await probeCredential("web", { EXA_API_KEY: "exa-key-12345" }, exaFetch)).toEqual({ ok: true });

    const serperFetch = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://google.serper.dev/search");
      expect((init?.headers as Record<string, string>)["X-API-KEY"]).toBe("serper-key-12345");
      return new Response("{}", { status: 200 });
    });
    expect(await probeCredential("web", { SERPER_API_KEY: "serper-key-12345" }, serperFetch)).toEqual({
      ok: true,
    });

    const parallelFetch = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://api.parallel.ai/v1beta/search");
      expect((init?.headers as Record<string, string>)["x-api-key"]).toBe("parallel-key-12345");
      return new Response("{}", { status: 200 });
    });
    expect(await probeCredential("web", { PARALLEL_API_KEY: "parallel-key-12345" }, parallelFetch)).toEqual({
      ok: true,
    });

    const errSecret = "brave-super-secret-xyz";
    const errFetch = vi.fn<typeof fetch>(async () => {
      throw new Error(`failed with ${errSecret}`);
    });
    const res = await probeCredential("web", { BRAVE_API_KEY: errSecret }, errFetch);
    expect(res.ok).toBe(false);
    expect(res.detail).not.toContain(errSecret);
    expect(res.detail).toContain("[redacted]");
  });
});

describe("runSetupWizard", () => {
  it("prints non-interactive env hints without prompting on non-TTY", async () => {
    const secretVal = "never-print-this-secret-12345";
    const mock = makeMockIO({ isTTY: false });
    const saveEnv = vi.fn();
    const fetchMock = vi.fn<typeof fetch>();

    const code = await runSetupWizard(
      {},
      {
        io: mock.io,
        config: { BSKY_APP_PASSWORD: secretVal, X_BEARER_TOKEN: secretVal },
        fetch: fetchMock,
        envFilePath: "/home/dev/.config/panseek/.env",
        saveEnv,
        registry: createRegistry(makeAdapters()),
        probe: { config: {}, hasBinary: () => false },
      },
    );

    expect(code).toBe(0);
    expect(mock.promptCalls).toHaveLength(0);
    expect(mock.secretCalls).toHaveLength(0);
    expect(mock.confirmCalls).toHaveLength(0);
    expect(saveEnv).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    const out = mock.getOut();
    expect(out).toContain("/home/dev/.config/panseek/.env");
    expect(out).toContain("BSKY_HANDLE");
    expect(out).toContain("BSKY_APP_PASSWORD");
    expect(out).toContain("X_BEARER_TOKEN");
    expect(out).toContain("SCRAPECREATORS_API_KEY");
    expect(out).not.toContain(secretVal);
  });

  it("walks Bluesky interactive happy path, saves both vars, updates ready count, and never echoes password", async () => {
    const secretPassword = "bsky-super-secret-password-999";
    const mock = makeMockIO({
      isTTY: true,
      prompts: ["alice.bsky.social"],
      secrets: [secretPassword],
    });
    const saveEnv = vi.fn();
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ accessJwt: "jwt-secret-999" }), { status: 200 });
    });

    const code = await runSetupWizard(
      { singleSource: "bsky" },
      {
        io: mock.io,
        config: {},
        fetch: fetchMock,
        envFilePath: "/home/dev/.config/panseek/.env",
        saveEnv,
        registry: createRegistry(makeAdapters()),
        probe: { config: {}, hasBinary: () => false },
      },
    );

    expect(code).toBe(0);
    expect(mock.secretCalls.length).toBe(1);
    expect(saveEnv).toHaveBeenCalledTimes(1);
    expect(saveEnv).toHaveBeenCalledWith({
      BSKY_HANDLE: "alice.bsky.social",
      BSKY_APP_PASSWORD: secretPassword,
    });
    expect(mock.getOut()).not.toContain(secretPassword);
    expect(mock.getErr()).not.toContain(secretPassword);
    expect(mock.getOut()).toContain("BSKY_HANDLE");
    expect(mock.getOut()).toContain("BSKY_APP_PASSWORD");
    expect(mock.getOut()).toContain("3/6");
    expect(mock.getOut()).toContain('panseek "your topic"');
  });

  it("offers retry on invalid credential and skips without saving when user declines", async () => {
    const badPw = "wrong-password-12345";
    const mock = makeMockIO({
      isTTY: true,
      prompts: ["alice.bsky.social"],
      secrets: [badPw],
      confirms: [false],
    });
    const saveEnv = vi.fn();
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("Unauthorized", { status: 401 }));

    const code = await runSetupWizard(
      { singleSource: "bluesky" },
      {
        io: mock.io,
        config: {},
        fetch: fetchMock,
        envFilePath: "/home/dev/.config/panseek/.env",
        saveEnv,
        registry: createRegistry(makeAdapters()),
        probe: { config: {}, hasBinary: () => false },
      },
    );

    expect(code).toBe(0);
    expect(saveEnv).not.toHaveBeenCalled();
    expect(mock.confirmCalls.length).toBe(1);
    expect(mock.getOut()).toContain("401");
    expect(mock.getOut()).not.toContain(badPw);
    expect(mock.getErr()).not.toContain(badPw);
  });

  it("retries when invalid credential is followed by retry=true and succeeds", async () => {
    const badPw = "wrong-password-11111";
    const goodPw = "right-password-22222";
    const mock = makeMockIO({
      isTTY: true,
      prompts: ["alice.bsky.social", "alice.bsky.social"],
      secrets: [badPw, goodPw],
      confirms: [true],
    });
    const saveEnv = vi.fn();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ accessJwt: "ok-jwt" }), { status: 200 }));

    const code = await runSetupWizard(
      { singleSource: "bluesky" },
      {
        io: mock.io,
        config: {},
        fetch: fetchMock,
        envFilePath: "/home/dev/.config/panseek/.env",
        saveEnv,
        registry: createRegistry(makeAdapters()),
        probe: { config: {}, hasBinary: () => false },
      },
    );

    expect(code).toBe(0);
    expect(saveEnv).toHaveBeenCalledTimes(1);
    expect(saveEnv).toHaveBeenCalledWith({
      BSKY_HANDLE: "alice.bsky.social",
      BSKY_APP_PASSWORD: goodPw,
    });
    expect(mock.getOut()).not.toContain(badPw);
    expect(mock.getOut()).not.toContain(goodPw);
  });

  it("writes nothing when X browser cookie consent is declined", async () => {
    const mock = makeMockIO({
      isTTY: true,
      prompts: ["4"],
      confirms: [false],
    });
    const saveEnv = vi.fn();
    const fetchMock = vi.fn<typeof fetch>();

    const code = await runSetupWizard(
      { singleSource: "x" },
      {
        io: mock.io,
        config: {},
        fetch: fetchMock,
        envFilePath: "/home/dev/.config/panseek/.env",
        saveEnv,
        registry: createRegistry(makeAdapters()),
        probe: { config: {}, hasBinary: () => false },
      },
    );

    expect(code).toBe(0);
    expect(saveEnv).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("writes PANSEEK_BROWSER_CONSENT=true and PANSEEK_FROM_BROWSER when X browser cookie consent is granted", async () => {
    const mock = makeMockIO({
      isTTY: true,
      prompts: ["4", "chrome"],
      confirms: [true],
    });
    const saveEnv = vi.fn();
    const fetchMock = vi.fn<typeof fetch>();

    const code = await runSetupWizard(
      { singleSource: "x" },
      {
        io: mock.io,
        config: {},
        fetch: fetchMock,
        envFilePath: "/home/dev/.config/panseek/.env",
        saveEnv,
        registry: createRegistry(makeAdapters()),
        probe: { config: {}, hasBinary: () => false },
      },
    );

    expect(code).toBe(0);
    expect(saveEnv).toHaveBeenCalledTimes(1);
    expect(saveEnv).toHaveBeenCalledWith({
      PANSEEK_BROWSER_CONSENT: "true",
      PANSEEK_FROM_BROWSER: "chrome",
    });
    expect(mock.getOut()).toContain("in memory");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("writes XIAOHONGSHU_API_BASE only when a custom URL is entered", async () => {
    const saveEnvDefault = vi.fn();
    const mockDefault = makeMockIO({ isTTY: true, prompts: [""] });
    const okFetch = vi.fn<typeof fetch>(async () => new Response("ok", { status: 200 }));

    expect(
      await runSetupWizard(
        { singleSource: "xiaohongshu" },
        {
          io: mockDefault.io,
          config: {},
          fetch: okFetch,
          envFilePath: "/home/dev/.config/panseek/.env",
          saveEnv: saveEnvDefault,
          registry: createRegistry(makeAdapters()),
          probe: { config: {}, hasBinary: () => false },
        },
      ),
    ).toBe(0);
    expect(saveEnvDefault).not.toHaveBeenCalled();

    const saveEnvCustom = vi.fn();
    const mockCustom = makeMockIO({ isTTY: true, prompts: ["http://localhost:19000"] });
    expect(
      await runSetupWizard(
        { singleSource: "xiaohongshu" },
        {
          io: mockCustom.io,
          config: {},
          fetch: okFetch,
          envFilePath: "/home/dev/.config/panseek/.env",
          saveEnv: saveEnvCustom,
          registry: createRegistry(makeAdapters()),
          probe: { config: {}, hasBinary: () => false },
        },
      ),
    ).toBe(0);
    expect(saveEnvCustom).toHaveBeenCalledWith({ XIAOHONGSHU_API_BASE: "http://localhost:19000" });
  });

  it("returns 2 for unknown singleSource or sources", async () => {
    const mock = makeMockIO({ isTTY: true });
    const saveEnv = vi.fn();
    const code = await runSetupWizard(
      { singleSource: "unknown_src" },
      {
        io: mock.io,
        config: {},
        fetch: vi.fn<typeof fetch>(),
        envFilePath: "/home/dev/.config/panseek/.env",
        saveEnv,
        registry: createRegistry(makeAdapters()),
        probe: { config: {}, hasBinary: () => false },
      },
    );
    expect(code).toBe(2);
    expect(mock.getErr()).toContain("unknown_src");
    expect(saveEnv).not.toHaveBeenCalled();

    const mockList = makeMockIO({ isTTY: false });
    const codeList = await runSetupWizard(
      { sources: ["bluesky", "nope"] },
      {
        io: mockList.io,
        config: {},
        fetch: vi.fn<typeof fetch>(),
        envFilePath: "/home/dev/.config/panseek/.env",
        saveEnv,
        registry: createRegistry(makeAdapters()),
        probe: { config: {}, hasBinary: () => false },
      },
    );
    expect(codeList).toBe(2);
    expect(mockList.getErr()).toContain("nope");
  });
});
