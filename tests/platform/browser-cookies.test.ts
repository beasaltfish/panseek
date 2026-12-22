import { describe, expect, it, vi } from "vitest";
import type { SearchContext } from "../../src/core/types.js";
import { ALLOWED_BROWSERS, makeReadBrowserCookies } from "../../src/platform/browser-cookies.js";

describe("makeReadBrowserCookies", () => {
  it("exports the browser allowlist", () => {
    expect(ALLOWED_BROWSERS).toEqual(["chrome", "chromium", "brave", "edge", "firefox"]);
  });

  it("returns undefined on win32 without calling exec", async () => {
    const exec = vi.fn<NonNullable<SearchContext["exec"]>>();
    const read = makeReadBrowserCookies({
      platform: "win32",
      homeDir: "C:\\Users\\alice",
      exec,
      exists: () => true,
      listDir: () => ["default-release"],
    });

    const cookies = await read("x.com", ["firefox", "chrome"]);
    expect(cookies).toBeUndefined();
    expect(exec).not.toHaveBeenCalled();
  });

  it("rejects unknown or unsafe browser names without calling exec", async () => {
    const exec = vi.fn<NonNullable<SearchContext["exec"]>>();
    const read = makeReadBrowserCookies({
      platform: "darwin",
      homeDir: "/Users/alice",
      exec,
      exists: () => true,
      listDir: () => ["abc.default-release"],
    });

    const cookies = await read("x.com", ["../etc", "safari", "chrome; rm -rf /", ""]);
    expect(cookies).toBeUndefined();
    expect(exec).not.toHaveBeenCalled();
  });

  it("rejects unsafe domain values without calling exec", async () => {
    const exec = vi.fn<NonNullable<SearchContext["exec"]>>();
    const read = makeReadBrowserCookies({
      platform: "darwin",
      homeDir: "/Users/alice",
      exec,
      exists: () => true,
      listDir: () => ["abc.default-release"],
    });

    expect(await read("x.com' OR '1'='1", ["firefox"])).toBeUndefined();
    expect(await read("", ["firefox"])).toBeUndefined();
    expect(exec).not.toHaveBeenCalled();
  });

  it("reads Firefox cookies.sqlite via sqlite3 -readonly on darwin and parses TSV in memory", async () => {
    const exec = vi.fn<NonNullable<SearchContext["exec"]>>(async () => ({
      stdout: "auth_token\tfirefox-auth-val\nct0\tfirefox-ct0-val\n",
      stderr: "",
      code: 0,
    }));
    const expectedDb =
      "/Users/alice/Library/Application Support/Firefox/Profiles/abc.default-release/cookies.sqlite";

    const read = makeReadBrowserCookies({
      platform: "darwin",
      homeDir: "/Users/alice",
      exec,
      exists: (p) => p === expectedDb,
      listDir: (dir) =>
        dir === "/Users/alice/Library/Application Support/Firefox/Profiles" ? ["abc.default-release"] : [],
    });

    const cookies = await read("x.com", ["firefox"]);
    expect(cookies).toEqual({
      auth_token: "firefox-auth-val",
      ct0: "firefox-ct0-val",
    });
    expect(exec).toHaveBeenCalledTimes(1);
    const [cmd, args] = exec.mock.calls[0] ?? [];
    expect(cmd).toBe("sqlite3");
    expect(args?.[0]).toBe("-readonly");
    expect(args?.[1]).toBe("-separator");
    expect(args?.[2]).toBe("\t");
    expect(args?.[3]).toBe(expectedDb);
    expect(args?.[4]).toContain("moz_cookies");
    expect(args?.[4]).toContain("x.com");
  });

  it("reads Firefox cookies.sqlite on linux", async () => {
    const exec = vi.fn<NonNullable<SearchContext["exec"]>>(async () => ({
      stdout: "auth_token\tlinux-auth\nct0\tlinux-ct0\n",
      stderr: "",
      code: 0,
    }));
    const expectedDb = "/home/alice/.mozilla/firefox/xyz.default/cookies.sqlite";

    const read = makeReadBrowserCookies({
      platform: "linux",
      homeDir: "/home/alice",
      exec,
      exists: (p) => p === expectedDb,
      listDir: (dir) => (dir === "/home/alice/.mozilla/firefox" ? ["xyz.default"] : []),
    });

    const cookies = await read("x.com", ["firefox"]);
    expect(cookies).toEqual({ auth_token: "linux-auth", ct0: "linux-ct0" });
    expect(exec.mock.calls[0]?.[1]?.[3]).toBe(expectedDb);
  });

  it("returns undefined cleanly when Chromium cookies are encrypted (empty value) and falls back to next browser", async () => {
    const chromeDb = "/Users/alice/Library/Application Support/Google/Chrome/Default/Cookies";
    const firefoxDb = "/Users/alice/Library/Application Support/Firefox/Profiles/p1/cookies.sqlite";
    const exec = vi.fn<NonNullable<SearchContext["exec"]>>(async (_cmd, args) => {
      if (args[3] === chromeDb) {
        return { stdout: "auth_token\t\nct0\t\n", stderr: "", code: 0 };
      }
      return { stdout: "auth_token\tff-auth\nct0\tff-ct0\n", stderr: "", code: 0 };
    });

    const read = makeReadBrowserCookies({
      platform: "darwin",
      homeDir: "/Users/alice",
      exec,
      exists: (p) => p === chromeDb || p === firefoxDb,
      listDir: (dir) => {
        if (dir === "/Users/alice/Library/Application Support/Google/Chrome") {
          return ["Default"];
        }
        if (dir === "/Users/alice/Library/Application Support/Firefox/Profiles") {
          return ["p1"];
        }
        return [];
      },
    });

    const cookies = await read("x.com", ["chrome", "firefox"]);
    expect(cookies).toEqual({ auth_token: "ff-auth", ct0: "ff-ct0" });
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it("handles sqlite3 errors or non-zero exit codes cleanly and returns undefined", async () => {
    const db = "/home/alice/.mozilla/firefox/p1/cookies.sqlite";
    const exec = vi.fn<NonNullable<SearchContext["exec"]>>(async () => {
      throw new Error("sqlite3 not found");
    });

    const read = makeReadBrowserCookies({
      platform: "linux",
      homeDir: "/home/alice",
      exec,
      exists: (p) => p === db,
      listDir: () => ["p1"],
    });

    expect(await read("x.com", ["firefox"])).toBeUndefined();
  });
});
