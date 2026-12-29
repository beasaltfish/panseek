import { builtInAdapters } from "./adapters/index.js";
import { type ConfigLayer, mergeConfig, redact } from "./core/config.js";
import {
  type AdapterRegistry,
  type ReadinessProbe,
  checkReadiness,
  createRegistry,
  describeMissing,
} from "./core/registry.js";
import { runSearch } from "./core/runner.js";
import type {
  Adapter,
  AppConfig,
  Depth,
  SearchContext,
  SearchReport,
  ServiceRequirement,
  Window,
} from "./core/types.js";
import { createWebSearch } from "./core/websearch.js";

export interface AppRuntime {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  hasBinary: (name: string) => boolean;
  hasService?: (
    service: ServiceRequirement,
    config: Record<string, string | undefined>,
  ) => Promise<boolean> | boolean;
  loadNodeConfig?: () => { envLayers: ConfigLayer[]; appConfig: AppConfig };
  now?: () => Date;
  version: string;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  exec?: SearchContext["exec"];
  readBrowserCookies?: SearchContext["readBrowserCookies"];
  loadPlugins?: (specifiers: string[]) => Promise<Adapter[]>;
  adapters?: Adapter[]; // test override; default builtInAdapters
}

export interface SourceStatusRow {
  name: string;
  displayName: string;
  description: string;
  aliases: string[];
  tier: 0 | 1 | 2;
  ready: boolean;
  detail: string;
}

export interface ExecuteSearchParams {
  query: string;
  window: Window;
  windowIsDefault: boolean;
  sources: string[];
  limit?: number;
  depth?: Depth;
  timeoutMs?: number;
  overallTimeoutMs?: number;
  concurrency?: number;
  signal?: AbortSignal;
  config: Record<string, string | undefined>;
  appConfig: AppConfig;
  log?: (msg: string) => void;
}

export const SUCCESS_STATES = new Set(["ok", "no-results", "partial"]);
export const NO_READY_SOURCES_MSG = 'No ready sources; run "panseek sources" to see requirements';

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function loadAppConfig(
  runtime: Pick<AppRuntime, "env" | "loadNodeConfig">,
):
  | { ok: true; config: Record<string, string | undefined>; appConfig: AppConfig }
  | { ok: false; error: string } {
  try {
    const loaded = runtime.loadNodeConfig?.() ?? {
      envLayers: [{ name: "env", values: runtime.env }],
      appConfig: {},
    };
    return {
      ok: true,
      config: mergeConfig(loaded.envLayers),
      appConfig: loaded.appConfig,
    };
  } catch (err) {
    return { ok: false, error: redact(errorMessage(err), runtime.env) };
  }
}

export function createPluginLoaderCache(
  loader: ((specifiers: string[]) => Promise<Adapter[]>) | undefined,
): ((specifiers: string[]) => Promise<Adapter[]>) | undefined {
  if (!loader) {
    return undefined;
  }
  let cachedKey: string | undefined;
  let cachedAdapters: Adapter[] | undefined;

  return async (specifiers: string[]) => {
    const key = JSON.stringify(specifiers);
    if (cachedKey === key && cachedAdapters !== undefined) {
      return cachedAdapters;
    }
    const loaded = await loader(specifiers);
    cachedKey = key;
    cachedAdapters = loaded;
    return loaded;
  };
}

export async function loadAppRegistry(
  runtime: Pick<AppRuntime, "adapters" | "loadPlugins">,
  appConfig: AppConfig,
  config: Record<string, string | undefined>,
  loadPluginsFn?: (specifiers: string[]) => Promise<Adapter[]>,
): Promise<
  | { ok: true; registry: AdapterRegistry; configuredPlugins: string[]; loadedPlugins: string[] }
  | { ok: false; error: string }
> {
  const baseAdapters = runtime.adapters ?? builtInAdapters;
  const pluginSpecifiers = (appConfig.plugins ?? [])
    .map((spec) => spec.trim())
    .filter((spec) => spec.length > 0);

  let pluginAdapters: Adapter[] = [];
  if (pluginSpecifiers.length > 0) {
    const effectiveLoader = loadPluginsFn ?? runtime.loadPlugins;
    if (!effectiveLoader) {
      return { ok: false, error: "Plugin loading is not supported in this runtime" };
    }
    try {
      pluginAdapters = await effectiveLoader(pluginSpecifiers);
    } catch (err) {
      return { ok: false, error: redact(errorMessage(err), config) };
    }
  }

  try {
    const registry = createRegistry([...baseAdapters, ...pluginAdapters]);
    return {
      ok: true,
      registry,
      configuredPlugins: pluginSpecifiers,
      loadedPlugins: pluginAdapters.map((adapter) => adapter.name),
    };
  } catch (err) {
    return { ok: false, error: redact(errorMessage(err), config) };
  }
}

export function resolveSourceTimeoutsMs(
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

export function resolveExplicitSources(
  rawNames: string[],
  registry: AdapterRegistry,
): { ok: true; sources: string[] } | { ok: false; code: 2; error: string } {
  const known = registry
    .list()
    .map((adapter) => adapter.name)
    .join(", ");
  const seen = new Set<string>();
  const resolved: string[] = [];

  for (const raw of rawNames) {
    const name = registry.resolveName(raw);
    if (!registry.get(name)) {
      const list = known.length > 0 ? known : "none";
      return {
        ok: false,
        code: 2,
        error: `Unknown source "${raw}". Known sources: ${list}`,
      };
    }
    if (!seen.has(name)) {
      seen.add(name);
      resolved.push(name);
    }
  }

  return { ok: true, sources: resolved };
}

export async function resolveRequestedSources(
  explicitSources: string[] | undefined,
  appConfig: AppConfig,
  registry: AdapterRegistry,
  probe: ReadinessProbe,
): Promise<{ ok: true; sources: string[] } | { ok: false; code: 2 | 3; error: string }> {
  if (explicitSources !== undefined) {
    const names = explicitSources.map((part) => part.trim()).filter((part) => part.length > 0);
    if (names.length === 0) {
      return { ok: false, code: 2, error: "Option --sources must list at least one source" };
    }
    return resolveExplicitSources(names, registry);
  }

  if (appConfig.defaultSources !== undefined) {
    if (appConfig.defaultSources.length === 0) {
      return { ok: false, code: 3, error: NO_READY_SOURCES_MSG };
    }
    return resolveExplicitSources(appConfig.defaultSources, registry);
  }

  const ready: string[] = [];
  for (const adapter of registry.list()) {
    const readiness = await checkReadiness(adapter, probe);
    if (readiness.ready) {
      ready.push(adapter.name);
    }
  }
  if (ready.length === 0) {
    return { ok: false, code: 3, error: NO_READY_SOURCES_MSG };
  }
  return { ok: true, sources: ready };
}

export async function listSourceStatuses(
  registry: AdapterRegistry,
  probe: ReadinessProbe,
  config?: Record<string, string | undefined>,
): Promise<SourceStatusRow[]> {
  const rows: SourceStatusRow[] = [];
  for (const adapter of registry.list()) {
    const readiness = await checkReadiness(adapter, probe);
    const rawDetail = describeMissing(readiness);
    rows.push({
      name: adapter.name,
      displayName: adapter.displayName,
      description: adapter.description,
      aliases: adapter.aliases ? [...adapter.aliases] : [],
      tier: adapter.tier,
      ready: readiness.ready,
      detail: config ? redact(rawDetail, config) : rawDetail,
    });
  }
  return rows;
}

export async function executeSearch(
  runtime: AppRuntime,
  registry: AdapterRegistry,
  params: ExecuteSearchParams,
): Promise<SearchReport> {
  const log = params.log ?? (() => {});
  return runSearch(
    registry,
    {
      query: params.query,
      window: params.window,
      windowIsDefault: params.windowIsDefault,
      sources: params.sources,
      limit: params.limit,
      depth: params.depth,
      timeoutMs: params.timeoutMs,
      sourceTimeoutsMs: resolveSourceTimeoutsMs(params.appConfig.timeouts, registry),
      overallTimeoutMs: params.overallTimeoutMs,
      concurrency: params.concurrency,
      signal: params.signal,
    },
    {
      config: params.config,
      fetch: runtime.fetch,
      webSearch: createWebSearch({
        config: params.config,
        fetch: runtime.fetch,
        sleep: runtime.sleep,
        log,
        webBackend: params.appConfig.webBackend,
      }),
      exec: runtime.exec,
      readBrowserCookies: runtime.readBrowserCookies,
      log,
      version: runtime.version,
      now: runtime.now,
      hasBinary: runtime.hasBinary,
      hasService: runtime.hasService,
    },
  );
}
