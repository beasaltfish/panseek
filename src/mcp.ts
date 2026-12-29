import { formatWithOptions } from "node:util";
import { McpServer } from "@modelcontextprotocol/server";
import {
  type ServeStdioOptions,
  type StdioServerHandle,
  serveStdio,
} from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import {
  type AppRuntime,
  SUCCESS_STATES,
  createPluginLoaderCache,
  errorMessage,
  executeSearch,
  listSourceStatuses,
  loadAppConfig,
  loadAppRegistry,
  resolveRequestedSources,
} from "./app.js";
import { redact } from "./core/config.js";
import { formatReport, formatStatusSummary } from "./core/output.js";
import type { Adapter } from "./core/types.js";
import { WindowError, resolveWindow } from "./core/window.js";

const MCP_DEFAULT_OVERALL_TIMEOUT_MS = 45_000;
const MCP_MAX_OVERALL_TIMEOUT_MS = 120_000;
const MCP_OVERALL_TIMEOUT_BUFFER_MS = 5_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const searchInputSchema = z.object({
  query: z.string().trim().min(1).describe("Search query string."),
  sources: z
    .array(z.string().trim().min(1))
    .min(1)
    .optional()
    .describe(
      "Source names or aliases to query (e.g. ['github', 'hn', 'reddit']). Omit to use configured defaultSources or all ready sources.",
    ),
  days: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Look back N days (UTC). Mutually exclusive with from/to."),
  from: z.string().regex(DATE_RE).optional().describe("Start date (YYYY-MM-DD, UTC). Requires 'to'."),
  to: z.string().regex(DATE_RE).optional().describe("End date (YYYY-MM-DD, UTC). Requires 'from'."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("Maximum results per source (1-50, default 10)."),
  depth: z.enum(["quick", "default", "deep"]).default("default").describe("Search depth."),
  timeout: z
    .number()
    .int()
    .min(1)
    .max(120)
    .optional()
    .describe("Per-source timeout in seconds (1-120). Overrides config.json and adapter defaults."),
  format: z.enum(["md", "json"]).default("md").describe("Output format: 'md' or 'json'."),
});

const sourcesInputSchema = z.object({
  only_ready: z
    .boolean()
    .default(false)
    .describe("When true, return only sources that are currently ready to query."),
});

export interface CreatePanseekMcpServerOptions {
  cachedLoadPlugins?: (specifiers: string[]) => Promise<Adapter[]>;
  onConfigLoaded?: (config: Record<string, string | undefined>) => void;
}

export interface RunMcpServerOptions {
  legacy?: ServeStdioOptions["legacy"];
  transport?: ServeStdioOptions["transport"];
  writeErr?: (chunk: string) => void;
  isStdinTTY?: boolean;
}

function errorResult(message: string, config: Record<string, string | undefined>) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: redact(message, config) }],
  };
}

export function redirectConsoleToStderr(
  writeErr: (chunk: string) => void,
  getConfig: () => Record<string, string | undefined>,
): () => void {
  const original = {
    log: console.log,
    info: console.info,
    debug: console.debug,
    warn: console.warn,
    error: console.error,
  };

  const forward = (...args: unknown[]) => {
    const formatted = formatWithOptions({ colors: false }, ...args);
    writeErr(`${redact(formatted, getConfig())}\n`);
  };

  console.log = forward;
  console.info = forward;
  console.debug = forward;
  console.warn = forward;
  console.error = forward;

  return () => {
    console.log = original.log;
    console.info = original.info;
    console.debug = original.debug;
    console.warn = original.warn;
    console.error = original.error;
  };
}

export function createPanseekMcpServer(
  runtime: AppRuntime,
  options?: CreatePanseekMcpServerOptions,
): McpServer {
  const cachedLoadPlugins = options?.cachedLoadPlugins ?? createPluginLoaderCache(runtime.loadPlugins);

  const server = new McpServer(
    { name: "panseek", version: runtime.version },
    { capabilities: { tools: {} } },
  );

  server.registerTool(
    "panseek_search",
    {
      title: "Search across platforms",
      description:
        "Search multiple platforms in parallel via panseek and return a Markdown or JSON report with per-source status.",
      inputSchema: searchInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args, ctx) => {
      const loaded = loadAppConfig(runtime);
      if (!loaded.ok) {
        return errorResult(loaded.error, runtime.env);
      }
      const { config, appConfig } = loaded;
      options?.onConfigLoaded?.(config);

      const regResult = await loadAppRegistry(runtime, appConfig, config, cachedLoadPlugins);
      if (!regResult.ok) {
        return errorResult(regResult.error, config);
      }
      const { registry } = regResult;

      let timeWindow: { since: string; until: string };
      try {
        timeWindow = resolveWindow(
          { days: args.days, from: args.from, to: args.to },
          runtime.now?.() ?? new Date(),
        );
      } catch (err) {
        if (err instanceof WindowError) {
          return errorResult(err.message, config);
        }
        return errorResult(errorMessage(err), config);
      }

      const sourcesResult = await resolveRequestedSources(args.sources, appConfig, registry, {
        config,
        hasBinary: runtime.hasBinary,
        hasService: runtime.hasService,
      });
      if (!sourcesResult.ok) {
        return errorResult(sourcesResult.error, config);
      }

      const overallTimeoutMs =
        args.timeout !== undefined
          ? Math.min(
              MCP_MAX_OVERALL_TIMEOUT_MS,
              Math.max(MCP_DEFAULT_OVERALL_TIMEOUT_MS, args.timeout * 1000 + MCP_OVERALL_TIMEOUT_BUFFER_MS),
            )
          : MCP_DEFAULT_OVERALL_TIMEOUT_MS;

      const report = await executeSearch(runtime, registry, {
        query: args.query,
        window: timeWindow,
        windowIsDefault: args.days === undefined && args.from === undefined && args.to === undefined,
        sources: sourcesResult.sources,
        limit: args.limit,
        depth: args.depth,
        timeoutMs: args.timeout !== undefined ? args.timeout * 1000 : undefined,
        overallTimeoutMs,
        signal: ctx.mcpReq.signal,
        config,
        appConfig,
      });

      const formatted =
        args.format === "json"
          ? redact(formatReport(report, "json"), config)
          : redact(`${formatReport(report, "md")}\n\n---\n${formatStatusSummary(report)}`, config);

      const anySuccess = Object.values(report.sources).some((status) => SUCCESS_STATES.has(status.state));
      return {
        isError: anySuccess ? undefined : true,
        content: [{ type: "text", text: formatted }],
      };
    },
  );

  server.registerTool(
    "panseek_sources",
    {
      title: "List available sources",
      description:
        "List all registered panseek data sources (including plugins) with descriptions, aliases, tiers, and readiness status.",
      inputSchema: sourcesInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const loaded = loadAppConfig(runtime);
      if (!loaded.ok) {
        return errorResult(loaded.error, runtime.env);
      }
      const { config, appConfig } = loaded;
      options?.onConfigLoaded?.(config);

      const regResult = await loadAppRegistry(runtime, appConfig, config, cachedLoadPlugins);
      if (!regResult.ok) {
        return errorResult(regResult.error, config);
      }

      const rows = await listSourceStatuses(
        regResult.registry,
        {
          config,
          hasBinary: runtime.hasBinary,
          hasService: runtime.hasService,
        },
        config,
      );
      const filtered = args.only_ready ? rows.filter((row) => row.ready) : rows;
      return {
        content: [{ type: "text", text: redact(JSON.stringify(filtered, null, 2), config) }],
      };
    },
  );

  return server;
}

export function runMcpServer(runtime: AppRuntime, options?: RunMcpServerOptions): StdioServerHandle {
  const writeErr =
    options?.writeErr ??
    ((chunk: string) => {
      process.stderr.write(chunk);
    });
  let latestConfig: Record<string, string | undefined> = runtime.env;
  const restoreConsole = redirectConsoleToStderr(writeErr, () => latestConfig);
  const cachedLoadPlugins = createPluginLoaderCache(runtime.loadPlugins);

  if (options?.isStdinTTY ?? Boolean(process.stdin.isTTY)) {
    writeErr(
      'panseek mcp: listening on stdio (Ctrl+C to exit). To search for "mcp", run: panseek search mcp\n',
    );
  }

  const handle = serveStdio(
    () =>
      createPanseekMcpServer(runtime, {
        cachedLoadPlugins,
        onConfigLoaded: (cfg) => {
          latestConfig = cfg;
        },
      }),
    {
      legacy: options?.legacy ?? "serve",
      transport: options?.transport,
      onerror: (err) => {
        writeErr(`panseek mcp error: ${redact(errorMessage(err), latestConfig)}\n`);
      },
    },
  );

  return {
    async close() {
      try {
        await handle.close();
      } finally {
        restoreConsole();
      }
    },
  };
}
