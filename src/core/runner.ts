import { redact } from "./config.js";
import { parseResultItems } from "./normalize.js";
import { mergeAndRank } from "./rank.js";
import { type AdapterRegistry, UnknownSourceError, checkReadiness, describeMissing } from "./registry.js";
import type {
  Adapter,
  Depth,
  ResultItem,
  SearchContext,
  SearchReport,
  ServiceRequirement,
  SourceStatus,
  WebSearchOutcome,
  Window,
} from "./types.js";
import { resolveWindow } from "./window.js";

const DEFAULT_LIMIT = 20;
const DEFAULT_DEPTH: Depth = "default";
const DEFAULT_ADAPTER_TIMEOUT_MS = 30_000;
const DEFAULT_OVERALL_TIMEOUT_MS = 120_000;
const DEFAULT_CONCURRENCY = 6;

export interface RunOptions {
  query: string;
  window: Window;
  windowIsDefault?: boolean;
  sources: string[];
  limit?: number;
  depth?: Depth;
  timeoutMs?: number; // explicit CLI/caller override (beats adapter default)
  sourceTimeoutsMs?: Record<string, number>; // from config.json timeouts (in ms)
  overallTimeoutMs?: number; // default 120_000
  concurrency?: number; // default 6
  sourceWeights?: Record<string, number>;
  signal?: AbortSignal; // optional caller cancellation signal
}

export interface RunDeps {
  config: Record<string, string | undefined>;
  fetch: typeof fetch;
  webSearch: (
    query: string,
    opts?: { count?: number; site?: string; signal?: AbortSignal },
  ) => Promise<WebSearchOutcome>;
  exec?: SearchContext["exec"];
  readBrowserCookies?: SearchContext["readBrowserCookies"];
  log: (msg: string) => void;
  version: string;
  now?: () => Date;
  hasBinary: (name: string) => boolean;
  hasService?: (
    service: ServiceRequirement,
    config: Record<string, string | undefined>,
  ) => Promise<boolean> | boolean;
}

interface AdapterOutcome {
  items: ResultItem[];
  status: SourceStatus;
}

function resolveAdapters(registry: AdapterRegistry, sources: string[]): Adapter[] {
  const known = registry.list().map((adapter) => adapter.name);
  const seen = new Set<string>();
  const resolved: Adapter[] = [];

  for (const raw of sources) {
    const adapter = registry.get(raw);
    if (!adapter) {
      throw new UnknownSourceError(raw, known);
    }
    if (seen.has(adapter.name)) {
      continue;
    }
    seen.add(adapter.name);
    resolved.push(adapter);
  }

  return resolved;
}

function resolveTimeoutMs(adapter: Adapter, options: RunOptions): number {
  return (
    options.timeoutMs ??
    options.sourceTimeoutsMs?.[adapter.name] ??
    options.sourceTimeoutsMs?.default ??
    adapter.defaultTimeoutMs ??
    DEFAULT_ADAPTER_TIMEOUT_MS
  );
}

function formatOverallTimeoutDetail(overallTimeoutMs: number): string {
  return `overall run budget (${overallTimeoutMs}ms) exceeded`;
}

export async function runSearch(
  registry: AdapterRegistry,
  options: RunOptions,
  deps: RunDeps,
): Promise<SearchReport> {
  const adapters = resolveAdapters(registry, options.sources);

  const startedAt = deps.now?.() ?? new Date();
  const today = startedAt.toISOString().slice(0, 10);
  const startMs = startedAt.getTime();

  const limit = options.limit ?? DEFAULT_LIMIT;
  const depth = options.depth ?? DEFAULT_DEPTH;
  const overallTimeoutMs = options.overallTimeoutMs ?? DEFAULT_OVERALL_TIMEOUT_MS;
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  const safeLog = (msg: string) => deps.log(redact(msg, deps.config));

  const activeControllers = new Set<AbortController>();
  let overallExpired = false;
  let externalAborted = false;
  const overallTimer = setTimeout(() => {
    overallExpired = true;
    for (const controller of activeControllers) {
      controller.abort("overall");
    }
  }, overallTimeoutMs);

  const onExternalAbort = () => {
    externalAborted = true;
    for (const controller of activeControllers) {
      controller.abort("cancelled");
    }
  };
  if (options.signal) {
    if (options.signal.aborted) {
      externalAborted = true;
    } else {
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const outcomes: Array<AdapterOutcome | undefined> = new Array(adapters.length);

  const runAdapter = async (adapter: Adapter): Promise<AdapterOutcome> => {
    if (externalAborted) {
      return {
        items: [],
        status: {
          source: adapter.name,
          state: "timeout",
          attempted: false,
          itemCount: 0,
          detail: "aborted by caller",
        },
      };
    }

    if (overallExpired) {
      return {
        items: [],
        status: {
          source: adapter.name,
          state: "timeout",
          attempted: false,
          itemCount: 0,
          detail: formatOverallTimeoutDetail(overallTimeoutMs),
        },
      };
    }

    const readiness = await checkReadiness(adapter, {
      config: deps.config,
      hasBinary: deps.hasBinary,
      hasService: deps.hasService,
    });
    if (!readiness.ready) {
      return {
        items: [],
        status: {
          source: adapter.name,
          state: "skipped-unconfigured",
          attempted: false,
          detail: redact(describeMissing(readiness), deps.config),
        },
      };
    }

    if (externalAborted) {
      return {
        items: [],
        status: {
          source: adapter.name,
          state: "timeout",
          attempted: false,
          itemCount: 0,
          detail: "aborted by caller",
        },
      };
    }

    if (overallExpired) {
      return {
        items: [],
        status: {
          source: adapter.name,
          state: "timeout",
          attempted: false,
          itemCount: 0,
          detail: formatOverallTimeoutDetail(overallTimeoutMs),
        },
      };
    }

    const timeoutMs = resolveTimeoutMs(adapter, options);
    const controller = new AbortController();
    activeControllers.add(controller);

    let onAbort: (() => void) | undefined;
    const abortPromise = new Promise<never>((_, reject) => {
      onAbort = () => {
        reject(
          controller.signal.reason instanceof Error
            ? controller.signal.reason
            : new Error(String(controller.signal.reason ?? "aborted")),
        );
      };
      if (controller.signal.aborted) {
        onAbort();
      } else {
        controller.signal.addEventListener("abort", onAbort, { once: true });
      }
    });

    const adapterTimer = setTimeout(() => {
      controller.abort("timeout");
    }, timeoutMs);

    const lookbackDays = adapter.defaultLookbackDays;
    const adapterWindow =
      options.windowIsDefault === true &&
      lookbackDays !== undefined &&
      Number.isInteger(lookbackDays) &&
      lookbackDays >= 1 &&
      lookbackDays <= 3650
        ? resolveWindow({ days: lookbackDays }, new Date(`${options.window.until}T00:00:00Z`))
        : options.window;

    const execFn = deps.exec;
    const ctx: SearchContext = {
      query: options.query,
      since: adapterWindow.since,
      until: adapterWindow.until,
      today,
      limit,
      depth,
      signal: controller.signal,
      config: deps.config,
      fetch: deps.fetch,
      log: safeLog,
      webSearch: (query, opts) => deps.webSearch(query, { ...opts, signal: controller.signal }),
      exec: execFn
        ? (cmd, args, opts) =>
            execFn(cmd, args, {
              ...opts,
              signal: opts?.signal ? AbortSignal.any([controller.signal, opts.signal]) : controller.signal,
            })
        : undefined,
      readBrowserCookies: deps.readBrowserCookies,
    };

    try {
      let searchPromise: Promise<{ items: ResultItem[]; status: SourceStatus }>;
      try {
        searchPromise = Promise.resolve(adapter.search(ctx));
      } catch (err) {
        searchPromise = Promise.reject(err);
      }
      // Prevent unhandled rejections if the abort race settles first and search rejects later.
      searchPromise.catch(() => {});

      const raw = await Promise.race([searchPromise, abortPromise]);
      const { items, invalid } = parseResultItems(raw.items);
      const capped = items.slice(0, limit);

      const status: SourceStatus = {
        ...raw.status,
        source: adapter.name,
        itemCount: capped.length,
      };
      if (status.detail !== undefined) {
        status.detail = redact(status.detail, deps.config);
      }

      if (invalid > 0) {
        const note = `${invalid} invalid item(s) dropped`;
        status.detail = status.detail ? `${status.detail}; ${note}` : note;
        if (capped.length === 0 && (status.state === "ok" || status.state === "no-results")) {
          status.state = "schema-drift";
        } else if (status.state === "ok") {
          status.state = "partial";
        }
      } else if (status.state === "ok" && capped.length === 0) {
        status.state = "no-results";
      }

      return { items: capped, status };
    } catch (err) {
      if (controller.signal.aborted) {
        const detail =
          controller.signal.reason === "overall"
            ? formatOverallTimeoutDetail(overallTimeoutMs)
            : controller.signal.reason === "cancelled"
              ? "aborted by caller"
              : `timed out after ${timeoutMs}ms`;
        return {
          items: [],
          status: {
            source: adapter.name,
            state: "timeout",
            attempted: true,
            itemCount: 0,
            detail: redact(detail, deps.config),
          },
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        items: [],
        status: {
          source: adapter.name,
          state: "error",
          attempted: true,
          itemCount: 0,
          detail: redact(message, deps.config),
        },
      };
    } finally {
      clearTimeout(adapterTimer);
      activeControllers.delete(controller);
      if (onAbort) {
        controller.signal.removeEventListener("abort", onAbort);
      }
    }
  };

  try {
    let nextIndex = 0;
    const workerCount = Math.min(concurrency, adapters.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIndex;
        nextIndex += 1;
        const adapter = adapters[idx];
        if (!adapter) {
          break;
        }
        outcomes[idx] = await runAdapter(adapter);
      }
    });
    await Promise.all(workers);
  } finally {
    clearTimeout(overallTimer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }

  const sources: Record<string, SourceStatus> = {};
  const bySource: Record<string, ResultItem[]> = {};
  for (let i = 0; i < adapters.length; i += 1) {
    const adapter = adapters[i];
    const outcome = outcomes[i];
    if (!adapter || !outcome) {
      continue;
    }
    sources[adapter.name] = outcome.status;
    bySource[adapter.name] = outcome.items;
  }

  const results = mergeAndRank(bySource, options.sourceWeights);
  const durationMs = Math.max(0, (deps.now?.() ?? new Date()).getTime() - startMs);

  return {
    query: options.query,
    window: options.window,
    results,
    sources,
    meta: {
      durationMs,
      version: deps.version,
    },
  };
}
