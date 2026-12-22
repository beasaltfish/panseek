import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SearchContext } from "../core/types.js";
import { makeExec } from "./exec.js";

export const ALLOWED_BROWSERS = ["chrome", "chromium", "brave", "edge", "firefox"] as const;
export type AllowedBrowser = (typeof ALLOWED_BROWSERS)[number];

const ALLOWED_BROWSER_SET = new Set<string>(ALLOWED_BROWSERS);
const SAFE_DOMAIN_RE = /^[a-z0-9.-]+$/i;
const DEFAULT_SQLITE_TIMEOUT_MS = 5000;

export interface BrowserCookieReaderOptions {
  platform?: NodeJS.Platform;
  homeDir?: string;
  exec?: SearchContext["exec"];
  exists?: (path: string) => boolean;
  listDir?: (path: string) => string[];
}

function defaultListDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function validateDomain(domain: string): string | undefined {
  const trimmed = domain.trim().toLowerCase();
  if (!trimmed || trimmed.includes("..") || !SAFE_DOMAIN_RE.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function sanitizeBrowsers(browsers: string[]): AllowedBrowser[] {
  const seen = new Set<AllowedBrowser>();
  const out: AllowedBrowser[] = [];
  for (const raw of browsers) {
    const normalized = raw.trim().toLowerCase();
    if (ALLOWED_BROWSER_SET.has(normalized)) {
      const browser = normalized as AllowedBrowser;
      if (!seen.has(browser)) {
        seen.add(browser);
        out.push(browser);
      }
    }
  }
  return out;
}

function chromiumBaseDir(
  browser: Exclude<AllowedBrowser, "firefox">,
  platform: "darwin" | "linux",
  homeDir: string,
): string {
  if (platform === "darwin") {
    switch (browser) {
      case "chrome":
        return join(homeDir, "Library", "Application Support", "Google", "Chrome");
      case "chromium":
        return join(homeDir, "Library", "Application Support", "Chromium");
      case "brave":
        return join(homeDir, "Library", "Application Support", "BraveSoftware", "Brave-Browser");
      case "edge":
        return join(homeDir, "Library", "Application Support", "Microsoft Edge");
    }
  }
  switch (browser) {
    case "chrome":
      return join(homeDir, ".config", "google-chrome");
    case "chromium":
      return join(homeDir, ".config", "chromium");
    case "brave":
      return join(homeDir, ".config", "BraveSoftware", "Brave-Browser");
    case "edge":
      return join(homeDir, ".config", "microsoft-edge");
  }
}

function findCandidateDbPaths(
  browser: AllowedBrowser,
  platform: "darwin" | "linux",
  homeDir: string,
  exists: (path: string) => boolean,
  listDir: (path: string) => string[],
): string[] {
  const paths: string[] = [];

  if (browser === "firefox") {
    const profilesDir =
      platform === "darwin"
        ? join(homeDir, "Library", "Application Support", "Firefox", "Profiles")
        : join(homeDir, ".mozilla", "firefox");
    for (const entry of listDir(profilesDir)) {
      const dbPath = join(profilesDir, entry, "cookies.sqlite");
      if (exists(dbPath)) {
        paths.push(dbPath);
      }
    }
    return paths;
  }

  const baseDir = chromiumBaseDir(browser, platform, homeDir);
  const profileNames: string[] = [];
  const entries = listDir(baseDir);
  if (entries.includes("Default")) {
    profileNames.push("Default");
  }
  for (const entry of entries) {
    if (entry.startsWith("Profile ")) {
      profileNames.push(entry);
    }
  }
  if (profileNames.length === 0) {
    profileNames.push("Default");
  }

  for (const profile of profileNames) {
    const directDb = join(baseDir, profile, "Cookies");
    if (exists(directDb)) {
      paths.push(directDb);
    }
    const networkDb = join(baseDir, profile, "Network", "Cookies");
    if (exists(networkDb)) {
      paths.push(networkDb);
    }
  }

  return paths;
}

function buildCookieQuery(browser: AllowedBrowser, safeDomain: string): string {
  if (browser === "firefox") {
    return `SELECT name, value FROM moz_cookies WHERE (host = '${safeDomain}' OR host LIKE '%.${safeDomain}') AND name IN ('auth_token', 'ct0');`;
  }
  return `SELECT name, value FROM cookies WHERE (host_key = '${safeDomain}' OR host_key LIKE '%.${safeDomain}') AND name IN ('auth_token', 'ct0');`;
}

function parseSessionCookies(stdout: string): Record<string, string> | undefined {
  let authToken: string | undefined;
  let ct0: string | undefined;

  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!rawLine) {
      continue;
    }
    const tabIdx = rawLine.indexOf("\t");
    if (tabIdx === -1) {
      continue;
    }
    const name = rawLine.slice(0, tabIdx).trim();
    const value = rawLine.slice(tabIdx + 1).trim();
    if (!value) {
      continue;
    }
    if (name === "auth_token") {
      authToken = value;
    } else if (name === "ct0") {
      ct0 = value;
    }
  }

  if (authToken && ct0) {
    return { auth_token: authToken, ct0 };
  }
  return undefined;
}

export function makeReadBrowserCookies(
  opts?: BrowserCookieReaderOptions,
): NonNullable<SearchContext["readBrowserCookies"]> {
  const platform = opts?.platform ?? process.platform;
  const homeDir = opts?.homeDir ?? homedir();
  const exec = opts?.exec ?? makeExec(DEFAULT_SQLITE_TIMEOUT_MS);
  const exists = opts?.exists ?? existsSync;
  const listDir = opts?.listDir ?? defaultListDir;

  return async (domain, browsers) => {
    if (platform !== "darwin" && platform !== "linux") {
      return undefined;
    }

    const safeDomain = validateDomain(domain);
    if (!safeDomain) {
      return undefined;
    }

    const allowed = sanitizeBrowsers(browsers);
    if (allowed.length === 0) {
      return undefined;
    }

    for (const browser of allowed) {
      const dbPaths = findCandidateDbPaths(browser, platform, homeDir, exists, listDir);
      const query = buildCookieQuery(browser, safeDomain);
      for (const dbPath of dbPaths) {
        try {
          const result = await exec("sqlite3", ["-readonly", "-separator", "\t", dbPath, query]);
          if (result.code !== 0) {
            continue;
          }
          const parsed = parseSessionCookies(result.stdout);
          if (parsed) {
            return parsed;
          }
        } catch {
          // locked DB, missing sqlite3 binary, or timeout — try next candidate
        }
      }
    }

    return undefined;
  };
}
