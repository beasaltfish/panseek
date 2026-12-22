import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const ADAPTER_NAME_RE = /^[a-z][a-z0-9_]*$/;

function toCamelCase(name: string): string {
  return name.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function toDisplayName(name: string): string {
  return name
    .split("_")
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function renderAdapterSource(name: string, camelName: string, displayName: string): string {
  return `import { fetchWithRetry } from "../../core/http.js";
import type { Adapter, ResultItem, SearchContext } from "../../core/types.js";
import { isInWindow } from "../../core/window.js";

interface RawItem {
  id?: unknown;
  url?: unknown;
  title?: unknown;
  snippet?: unknown;
  publishedAt?: unknown;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export const ${camelName}Adapter: Adapter = {
  name: "${name}",
  displayName: "${displayName}",
  description: "Search ${displayName} items",
  tier: 0,
  runtime: "any",
  requirements: {},
  async search(ctx: SearchContext) {
    // Replace with the real endpoint URL for ${displayName}.
    const url = \`https://example.com/api/search?q=\${encodeURIComponent(ctx.query)}\`;

    let res: Response;
    try {
      res = await fetchWithRetry(
        ctx.fetch,
        url,
        { headers: { Accept: "application/json", "User-Agent": "panseek" }, signal: ctx.signal },
      );
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return {
          items: [],
          status: { source: "${name}", state: "timeout", detail: "request aborted", attempted: true, itemCount: 0 },
        };
      }
      return {
        items: [],
        status: {
          source: "${name}",
          state: "unreachable",
          detail: err instanceof Error ? err.message : String(err),
          attempted: true,
          itemCount: 0,
        },
      };
    }

    if (res.status === 429) {
      return {
        items: [],
        status: { source: "${name}", state: "rate-limited", detail: "HTTP 429", attempted: true, itemCount: 0 },
      };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        items: [],
        status: {
          source: "${name}",
          state: "auth-failed",
          detail: \`HTTP \${res.status}\`,
          attempted: true,
          itemCount: 0,
        },
      };
    }
    if (!res.ok) {
      return {
        items: [],
        status: {
          source: "${name}",
          state: "error",
          detail: \`HTTP \${res.status}\`,
          attempted: true,
          itemCount: 0,
        },
      };
    }

    let payload: unknown;
    try {
      payload = await res.json();
    } catch {
      return {
        items: [],
        status: { source: "${name}", state: "schema-drift", detail: "invalid JSON", attempted: true, itemCount: 0 },
      };
    }

    if (!Array.isArray(payload)) {
      return {
        items: [],
        status: {
          source: "${name}",
          state: "schema-drift",
          detail: "expected JSON array response",
          attempted: true,
          itemCount: 0,
        },
      };
    }

    const items: ResultItem[] = [];
    for (const raw of payload as RawItem[]) {
      const id = nonEmptyString(raw.id);
      const itemUrl = nonEmptyString(raw.url);
      const title = nonEmptyString(raw.title);
      const publishedAt = nonEmptyString(raw.publishedAt);
      if (!id || !itemUrl || !title || !publishedAt) {
        continue;
      }
      if (!isInWindow(publishedAt, { since: ctx.since, until: ctx.until })) {
        continue;
      }
      items.push({
        source: "${name}",
        id,
        url: itemUrl,
        title,
        snippet: nonEmptyString(raw.snippet) ?? "",
        publishedAt,
      });
      if (items.length >= ctx.limit) {
        break;
      }
    }

    return {
      items,
      status: {
        source: "${name}",
        state: items.length > 0 ? "ok" : "no-results",
        attempted: true,
        itemCount: items.length,
      },
    };
  },
};
`;
}

function renderTestSource(name: string, camelName: string): string {
  return `import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ${camelName}Adapter } from "../../src/adapters/${name}/index.js";
import type { SearchContext } from "../../src/core/types.js";

const fixtureJson = readFileSync(new URL("../fixtures/${name}.json", import.meta.url), "utf8");

function makeContext(fetchImpl: typeof fetch): SearchContext {
  return {
    query: "example",
    since: "2026-01-01",
    until: "2026-01-31",
    today: "2026-01-31",
    limit: 20,
    depth: "default",
    signal: new AbortController().signal,
    config: {},
    fetch: fetchImpl,
    log: () => {},
    webSearch: async () => ({ items: [], state: "no-results" }),
  };
}

describe("${name}Adapter", () => {
  it("maps fixture items inside the requested time window", async () => {
    const fetchMock = vi.fn(async () => new Response(fixtureJson, { status: 200 }));
    const { items, status } = await ${camelName}Adapter.search(makeContext(fetchMock));

    expect(status.state).toBe("ok");
    expect(items).toHaveLength(1);
    expect(items[0]?.source).toBe("${name}");
    expect(items[0]?.id).toBe("sample-1");
  });
});
`;
}

function renderFixtureJson(name: string, displayName: string): string {
  const fixture = [
    {
      id: "sample-1",
      url: `https://example.com/${name}/sample-1`,
      title: `Sample ${displayName} Item`,
      snippet: "In-window sample result for fixture testing.",
      publishedAt: "2026-01-15T12:00:00Z",
    },
    {
      id: "sample-old",
      url: `https://example.com/${name}/sample-old`,
      title: `Out-of-window ${displayName} Item`,
      snippet: "Should be filtered out by the time window.",
      publishedAt: "2025-01-01T00:00:00Z",
    },
  ];
  return `${JSON.stringify(fixture, null, 2)}\n`;
}

/**
 * Scaffolds a new adapter module, fixture-based Vitest test, and sample JSON fixture
 * under `rootDir`. Returns the created file paths relative to `rootDir`.
 */
export function scaffoldAdapter(name: string, rootDir: string): { createdFiles: string[] } {
  if (!ADAPTER_NAME_RE.test(name)) {
    throw new Error(
      `Invalid adapter name "${name}": must match ${ADAPTER_NAME_RE} (lowercase letters, digits, and underscores, starting with a letter)`,
    );
  }

  const adapterDir = join(rootDir, "src", "adapters", name);
  const adapterRel = `src/adapters/${name}/index.ts`;
  const testRel = `tests/adapters/${name}.test.ts`;
  const fixtureRel = `tests/fixtures/${name}.json`;

  const targets = [
    { rel: adapterRel, abs: join(rootDir, adapterRel) },
    { rel: testRel, abs: join(rootDir, testRel) },
    { rel: fixtureRel, abs: join(rootDir, fixtureRel) },
  ];

  if (existsSync(adapterDir)) {
    throw new Error(`Adapter "${name}" already exists at src/adapters/${name}`);
  }
  for (const target of targets) {
    if (existsSync(target.abs)) {
      throw new Error(`Target file already exists: ${target.rel}`);
    }
  }

  const camelName = toCamelCase(name);
  const displayName = toDisplayName(name);
  const contents = [
    renderAdapterSource(name, camelName, displayName),
    renderTestSource(name, camelName),
    renderFixtureJson(name, displayName),
  ];

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    const content = contents[i];
    if (!target || content === undefined) {
      continue;
    }
    mkdirSync(dirname(target.abs), { recursive: true });
    writeFileSync(target.abs, content, "utf8");
  }

  return { createdFiles: targets.map((t) => t.rel) };
}
