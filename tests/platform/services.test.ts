import { describe, expect, it } from "vitest";
import type { ServiceRequirement } from "../../src/core/types.js";
import { makeHasService } from "../../src/platform/services.js";

const xhsService: ServiceRequirement = {
  name: "xiaohongshu-mcp",
  defaultUrl: "http://localhost:18060",
  envUrlVar: "XIAOHONGSHU_API_BASE",
};

describe("makeHasService", () => {
  it("returns true when <base>/health responds with 2xx or 4xx", async () => {
    const seen: string[] = [];
    const probeOk = makeHasService((async (url: string | URL) => {
      seen.push(String(url));
      return new Response("ok", { status: 200 });
    }) as typeof fetch);
    expect(await probeOk(xhsService, {})).toBe(true);
    expect(seen).toEqual(["http://localhost:18060/health"]);

    const probe404 = makeHasService((async () => new Response("not found", { status: 404 })) as typeof fetch);
    expect(await probe404(xhsService, {})).toBe(true);
  });

  it("honors envUrlVar and strips trailing slashes", async () => {
    let seenUrl = "";
    const probe = makeHasService((async (url: string | URL) => {
      seenUrl = String(url);
      return new Response("ok", { status: 200 });
    }) as typeof fetch);

    expect(await probe(xhsService, { XIAOHONGSHU_API_BASE: " https://xhs.internal:9000/api/// " })).toBe(
      true,
    );
    expect(seenUrl).toBe("https://xhs.internal:9000/api/health");
  });

  it("returns false on 5xx, invalid URL, network error, or timeout", async () => {
    const probe500 = makeHasService((async () => new Response("err", { status: 500 })) as typeof fetch);
    expect(await probe500(xhsService, {})).toBe(false);

    const probeBadUrl = makeHasService((async () => {
      throw new Error("should not call fetch");
    }) as typeof fetch);
    expect(await probeBadUrl(xhsService, { XIAOHONGSHU_API_BASE: "ftp://example.com" })).toBe(false);
    expect(await probeBadUrl(xhsService, { XIAOHONGSHU_API_BASE: "not-a-url" })).toBe(false);

    const probeNetErr = makeHasService((async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch);
    expect(await probeNetErr(xhsService, {})).toBe(false);

    const probeTimeout = makeHasService(
      (async (_url: string | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        })) as typeof fetch,
      25,
    );
    expect(await probeTimeout(xhsService, {})).toBe(false);
  });
});
