import { builtInAdapters } from "../adapters/index.js";
import { type ConfigLayer, VERSION, mergeConfig } from "./config.js";
import { type AdapterRegistry, UnknownSourceError, checkReadiness, createRegistry } from "./registry.js";
import { runSearch } from "./runner.js";
import type {
  Adapter,
  AppConfig,
  Depth,
  RequirementOption,
  ResultItem,
  SearchContext,
  SearchReport,
  ServiceRequirement,
  SourceState,
  SourceStatus,
  WebResult,
  WebSearchOutcome,
  Window,
} from "./types.js";
import { createWebSearch } from "./websearch.js";
import { WindowError, resolveWindow } from "./window.js";

export type {
  Adapter,
  AppConfig,
  ConfigLayer,
  Depth,
  RequirementOption,
  ResultItem,
  SearchContext,
  SearchReport,
  ServiceRequirement,
  SourceState,
  SourceStatus,
  WebResult,
  WebSearchOutcome,
  Window,
};

export { UnknownSourceError, VERSION, WindowError };

export interface SearchOptions {
  query: string;
  sources?: string[];
  days?: number;
  from?: string;
  to?: string;
  limit?: number;
  depth?: Depth;
  timeoutMs?: number;
  concurrency?: number;
}

export interface SearchRuntime {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  hasBinary?: (name: string) => boolean;
  hasService?: (
    service: ServiceRequirement,
    config: Record<string, string | undefined>,
  ) => Promise<boolean> | boolean;
  now?: () => Date;
  configLayers?: ConfigLayer[];
  appConfig?: AppConfig;
  adapters?: Adapter[];
  webSearch?: Parameters<typeof runSearch>[2]["webSearch"];
  exec?: SearchContext["exec"];
  readBrowserCookies?: SearchContext["readBrowserCookies"];
  version?: string;
  log?: (msg: string) => void;
}

function resolveSourceTimeoutsMs(
  timeouts: Record<string, number> | undefined,
  registry: AdapterRegistry,
): Record<string, number> | undefined {
  if (!timeouts) {
    return undefined;
  }
  const resolved: Record<string, number> = {};
  const entries = Object.entries(timeouts);
  for (const [key, seconds] of entries) {
    const canonical = registry.resolveName(key);
    if (canonical !== key.trim().toLowerCase()) {
      resolved[canonical] = seconds * 1000;
    }
  }
  for (const [key, seconds] of entries) {
    const canonical = registry.resolveName(key);
    if (canonical === key.trim().toLowerCase()) {
      resolved[canonical] = seconds * 1000;
    }
  }
  return resolved;
}

export async function search(options: SearchOptions, runtime?: SearchRuntime): Promise<SearchReport> {
  const envLayers: ConfigLayer[] = runtime?.configLayers ?? [{ name: "env", values: runtime?.env ?? {} }];
  const config = mergeConfig(envLayers);
  const now = runtime?.now;
  const timeWindow = resolveWindow(
    { days: options.days, from: options.from, to: options.to },
    now?.() ?? new Date(),
  );

  const registry = createRegistry(runtime?.adapters ?? builtInAdapters);
  const hasBinary = runtime?.hasBinary ?? (() => false);
  const fetchFn = runtime?.fetch ?? globalThis.fetch;
  const log = runtime?.log ?? (() => {});

  let requestedSources: string[];
  if (options.sources !== undefined || runtime?.appConfig?.defaultSources !== undefined) {
    const rawSources = options.sources ?? runtime?.appConfig?.defaultSources ?? [];
    const known = registry.list().map((adapter) => adapter.name);
    const seen = new Set<string>();
    requestedSources = [];
    for (const raw of rawSources) {
      const name = registry.resolveName(raw);
      if (!registry.get(name)) {
        throw new UnknownSourceError(raw, known);
      }
      if (!seen.has(name)) {
        seen.add(name);
        requestedSources.push(name);
      }
    }
  } else {
    requestedSources = [];
    for (const adapter of registry.list()) {
      const readiness = await checkReadiness(adapter, {
        config,
        hasBinary,
        hasService: runtime?.hasService,
      });
      if (readiness.ready) {
        requestedSources.push(adapter.name);
      }
    }
  }

  const sourceTimeoutsMs = resolveSourceTimeoutsMs(runtime?.appConfig?.timeouts, registry);
  const webSearch =
    runtime?.webSearch ??
    createWebSearch({
      config,
      fetch: fetchFn,
      log,
      webBackend: runtime?.appConfig?.webBackend,
    });

  return runSearch(
    registry,
    {
      query: options.query,
      window: timeWindow,
      windowIsDefault: options.days === undefined && options.from === undefined && options.to === undefined,
      sources: requestedSources,
      limit: options.limit,
      depth: options.depth,
      timeoutMs: options.timeoutMs,
      sourceTimeoutsMs,
      concurrency: options.concurrency,
    },
    {
      config,
      fetch: fetchFn,
      webSearch,
      exec: runtime?.exec,
      readBrowserCookies: runtime?.readBrowserCookies,
      log,
      version: runtime?.version ?? VERSION,
      now,
      hasBinary,
      hasService: runtime?.hasService,
    },
  );
}
