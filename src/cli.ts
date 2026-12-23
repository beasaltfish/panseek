import { Command, CommanderError } from "commander";
import { builtInAdapters } from "./adapters/index.js";
import { type ConfigLayer, mergeConfig, redact } from "./core/config.js";
import { type OutputFormat, formatReport, formatStatusSummary } from "./core/output.js";
import {
  type AdapterRegistry,
  type ReadinessProbe,
  checkReadiness,
  createRegistry,
  describeMissing,
} from "./core/registry.js";
import { runSearch } from "./core/runner.js";
import type { Adapter, AppConfig, Depth, SearchContext, ServiceRequirement } from "./core/types.js";
import { createWebSearch } from "./core/websearch.js";
import { WindowError, resolveWindow } from "./core/window.js";
import { type WizardIO, runSetupWizard } from "./core/wizard.js";

export interface CliPlatform {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  writeOut: (chunk: string) => void;
  writeErr: (chunk: string) => void;
  hasBinary: (name: string) => boolean;
  hasService?: (
    service: ServiceRequirement,
    config: Record<string, string | undefined>,
  ) => Promise<boolean> | boolean;
  loadNodeConfig?: () => { envLayers: ConfigLayer[]; appConfig: AppConfig };
  writeFile?: (path: string, data: string) => void;
  now?: () => Date;
  version: string;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  exec?: SearchContext["exec"];
  readBrowserCookies?: SearchContext["readBrowserCookies"];
  configDir?: () => string;
  loadPlugins?: (specifiers: string[]) => Promise<Adapter[]>;
  scaffoldAdapter?: (name: string) => { createdFiles: string[] };
  fileExists?: (path: string) => boolean;
  nodeVersion?: string;
  wizardIO?: WizardIO;
  saveEnv?: (envFilePath: string, updates: Record<string, string>) => void;
  adapters?: Adapter[]; // test override; default builtInAdapters
}

interface SearchCliOptions {
  sources?: string;
  days?: string;
  from?: string;
  to?: string;
  limit?: string;
  depth: string;
  format: string;
  output?: string;
  timeout?: string;
  concurrency?: string;
  verbose?: boolean;
}

const POSITIVE_INT_RE = /^[1-9]\d*$/;
const VALID_DEPTHS = new Set<string>(["quick", "default", "deep"]);
const VALID_FORMATS = new Set<string>(["table", "md", "json", "ndjson"]);
const SUCCESS_STATES = new Set(["ok", "no-results", "partial"]);
const NO_READY_SOURCES_MSG = 'No ready sources; run "panseek sources" to see requirements';
const PAID_WEB_KEYS = ["BRAVE_API_KEY", "EXA_API_KEY", "SERPER_API_KEY", "PARALLEL_API_KEY"] as const;
const STANDARD_BINARIES = ["yt-dlp", "gh"] as const;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function parsePositiveIntFlag(
  raw: string | undefined,
  flag: string,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, value: undefined };
  }
  if (!POSITIVE_INT_RE.test(raw)) {
    return { ok: false, error: `Invalid ${flag} value "${raw}": expected a positive integer` };
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    return { ok: false, error: `Invalid ${flag} value "${raw}": expected a positive integer` };
  }
  return { ok: true, value };
}

function loadConfig(
  platform: CliPlatform,
):
  | { ok: true; config: Record<string, string | undefined>; appConfig: AppConfig }
  | { ok: false; error: string } {
  try {
    const loaded = platform.loadNodeConfig?.() ?? {
      envLayers: [{ name: "env", values: platform.env }],
      appConfig: {},
    };
    return {
      ok: true,
      config: mergeConfig(loaded.envLayers),
      appConfig: loaded.appConfig,
    };
  } catch (err) {
    return { ok: false, error: redact(errorMessage(err), platform.env) };
  }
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

function resolveExplicitSources(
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

async function resolveRequestedSources(
  rawSourcesOption: string | undefined,
  appConfig: AppConfig,
  registry: AdapterRegistry,
  probe: ReadinessProbe,
): Promise<{ ok: true; sources: string[] } | { ok: false; code: 2 | 3; error: string }> {
  if (rawSourcesOption !== undefined) {
    const names = rawSourcesOption
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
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

async function loadRegistry(
  platform: CliPlatform,
  appConfig: AppConfig,
  config: Record<string, string | undefined>,
): Promise<
  | { ok: true; registry: AdapterRegistry; configuredPlugins: string[]; loadedPlugins: string[] }
  | { ok: false; error: string }
> {
  const baseAdapters = platform.adapters ?? builtInAdapters;
  const pluginSpecifiers = (appConfig.plugins ?? [])
    .map((spec) => spec.trim())
    .filter((spec) => spec.length > 0);

  let pluginAdapters: Adapter[] = [];
  if (pluginSpecifiers.length > 0) {
    if (!platform.loadPlugins) {
      return { ok: false, error: "Plugin loading is not supported in this runtime" };
    }
    try {
      pluginAdapters = await platform.loadPlugins(pluginSpecifiers);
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

function resolveServiceUrl(service: ServiceRequirement, config: Record<string, string | undefined>): string {
  const override = service.envUrlVar ? config[service.envUrlVar]?.trim() : undefined;
  return override && override.length > 0 ? override : service.defaultUrl;
}

function resolveConfigPaths(platform: CliPlatform): {
  rawConfigDir: string;
  envPath: string;
  configPath: string;
} {
  const rawConfigDir = platform.configDir?.() ?? "~/.config/panseek";
  const normalizedDir = rawConfigDir.replace(/[\\/]+$/, "");
  return {
    rawConfigDir,
    envPath: `${normalizedDir}/.env`,
    configPath: `${normalizedDir}/config.json`,
  };
}

function makeNonTtyWizardIO(platform: CliPlatform): WizardIO {
  return {
    isTTY: false,
    prompt: async () => {
      throw new Error("Interactive prompt unavailable in non-TTY mode");
    },
    promptSecret: async () => {
      throw new Error("Interactive prompt unavailable in non-TTY mode");
    },
    confirm: async () => {
      throw new Error("Interactive prompt unavailable in non-TTY mode");
    },
    writeOut: platform.writeOut,
    writeErr: platform.writeErr,
  };
}

async function runWizardCommand(
  opts: { sources?: string[]; singleSource?: string },
  platform: CliPlatform,
): Promise<number> {
  const loaded = loadConfig(platform);
  if (!loaded.ok) {
    platform.writeErr(`${loaded.error}\n`);
    return 2;
  }
  const { config, appConfig } = loaded;

  const regResult = await loadRegistry(platform, appConfig, config);
  if (!regResult.ok) {
    platform.writeErr(`${regResult.error}\n`);
    return 2;
  }

  const wizardIO = platform.wizardIO ?? makeNonTtyWizardIO(platform);
  if (wizardIO.isTTY && !platform.saveEnv) {
    platform.writeErr("Saving credentials to .env is not supported in this runtime\n");
    return 2;
  }

  const { envPath } = resolveConfigPaths(platform);
  const saveEnv = (updates: Record<string, string>) => {
    platform.saveEnv?.(envPath, updates);
  };

  return runSetupWizard(opts, {
    io: wizardIO,
    config,
    fetch: platform.fetch,
    envFilePath: envPath,
    saveEnv,
    registry: regResult.registry,
    probe: {
      config,
      hasBinary: platform.hasBinary,
      hasService: platform.hasService,
    },
  });
}

function formatDoctorText(report: {
  version: string;
  nodeVersion: string;
  configDir: string;
  files: {
    envFile: { path: string; exists: boolean };
    configFile: { path: string; exists: boolean };
  };
  webBackend: { selected: string; configuredKeys: string[] };
  binaries: Array<{ name: string; available: boolean }>;
  services: Array<{ name: string; url: string; reachable: boolean }>;
  plugins: { configured: string[]; loaded: string[] };
  sources: Array<{ name: string; displayName: string; tier: 0 | 1 | 2; ready: boolean; missing: string }>;
}): string {
  const lines: string[] = [
    `panseek doctor v${report.version}`,
    `node: ${report.nodeVersion}`,
    `config dir: ${report.configDir}`,
    `env file: ${report.files.envFile.path} (${report.files.envFile.exists ? "present" : "missing"})`,
    `config file: ${report.files.configFile.path} (${report.files.configFile.exists ? "present" : "missing"})`,
    `web backend: ${report.webBackend.selected} (keys: ${
      report.webBackend.configuredKeys.length > 0 ? report.webBackend.configuredKeys.join(", ") : "none"
    })`,
    "binaries:",
  ];

  for (const bin of report.binaries) {
    lines.push(`  ${bin.name}  ${bin.available ? "available" : "missing"}`);
  }

  if (report.services.length === 0) {
    lines.push("services: none");
  } else {
    lines.push("services:");
    for (const service of report.services) {
      lines.push(`  ${service.name}  ${service.url}  ${service.reachable ? "reachable" : "unreachable"}`);
    }
  }

  const pluginSummary = report.plugins.loaded.length > 0 ? ` (${report.plugins.loaded.join(", ")})` : "";
  lines.push(
    `plugins: ${report.plugins.configured.length} configured, ${report.plugins.loaded.length} loaded${pluginSummary}`,
  );

  const readyCount = report.sources.filter((source) => source.ready).length;
  lines.push(`sources (${readyCount}/${report.sources.length} ready):`);
  for (const source of report.sources) {
    lines.push(`  ${source.name}  tier ${source.tier}  ${source.ready ? "ready" : source.missing}`);
  }

  return `${lines.join("\n")}\n`;
}

export async function runCli(argv: string[], platform: CliPlatform): Promise<number> {
  let exitCode = 0;

  const program = new Command("panseek")
    .description("Search many platforms in one call.")
    .version(platform.version)
    .exitOverride()
    .configureOutput({
      writeOut: platform.writeOut,
      writeErr: platform.writeErr,
    });

  program
    .command("sources")
    .description("List available sources and their readiness")
    .option("--json", "Output sources as JSON")
    .action(async (options: { json?: boolean }) => {
      const loaded = loadConfig(platform);
      if (!loaded.ok) {
        platform.writeErr(`${loaded.error}\n`);
        exitCode = 2;
        return;
      }

      const regResult = await loadRegistry(platform, loaded.appConfig, loaded.config);
      if (!regResult.ok) {
        platform.writeErr(`${regResult.error}\n`);
        exitCode = 2;
        return;
      }
      const { registry } = regResult;

      const probe: ReadinessProbe = {
        config: loaded.config,
        hasBinary: platform.hasBinary,
        hasService: platform.hasService,
      };

      const rows = [];
      for (const adapter of registry.list()) {
        const readiness = await checkReadiness(adapter, probe);
        rows.push({
          name: adapter.name,
          displayName: adapter.displayName,
          description: adapter.description,
          tier: adapter.tier,
          ready: readiness.ready,
          detail: describeMissing(readiness),
        });
      }

      if (options.json) {
        platform.writeOut(`${JSON.stringify(rows, null, 2)}\n`);
      } else {
        for (const row of rows) {
          platform.writeOut(`${row.name}  tier ${row.tier}  ${row.ready ? "ready" : row.detail}\n`);
        }
      }
      exitCode = 0;
    });

  program
    .command("doctor")
    .description("Inspect runtime, config files, binaries, services, plugins, and source readiness")
    .option("--json", "Output diagnostics as JSON")
    .action(async (options: { json?: boolean }) => {
      const loaded = loadConfig(platform);
      if (!loaded.ok) {
        platform.writeErr(`${loaded.error}\n`);
        exitCode = 2;
        return;
      }
      const { config, appConfig } = loaded;

      const regResult = await loadRegistry(platform, appConfig, config);
      if (!regResult.ok) {
        platform.writeErr(`${regResult.error}\n`);
        exitCode = 2;
        return;
      }
      const { registry, configuredPlugins, loadedPlugins } = regResult;

      const { rawConfigDir, envPath, configPath } = resolveConfigPaths(platform);
      const exists = platform.fileExists ?? (() => false);

      const configuredKeys = PAID_WEB_KEYS.filter((key) => {
        const value = config[key];
        return typeof value === "string" && value.trim().length > 0;
      });

      const adapters = registry.list();
      const binaryNames = new Set<string>(STANDARD_BINARIES);
      const serviceSpecs: ServiceRequirement[] = [];
      const seenServices = new Set<string>();

      for (const adapter of adapters) {
        for (const opt of adapter.requirements.anyOf ?? []) {
          for (const bin of opt.binaries ?? []) {
            binaryNames.add(bin);
          }
          if (opt.service) {
            const url = resolveServiceUrl(opt.service, config);
            const key = `${opt.service.name}|${url}`;
            if (!seenServices.has(key)) {
              seenServices.add(key);
              serviceSpecs.push(opt.service);
            }
          }
        }
      }

      const binaries = Array.from(binaryNames).map((name) => ({
        name,
        available: platform.hasBinary(name),
      }));

      const services: Array<{ name: string; url: string; reachable: boolean }> = [];
      for (const service of serviceSpecs) {
        const url = redact(resolveServiceUrl(service, config), config);
        const reachable = platform.hasService ? await platform.hasService(service, config) : false;
        services.push({ name: service.name, url, reachable });
      }

      const probe: ReadinessProbe = {
        config,
        hasBinary: platform.hasBinary,
        hasService: platform.hasService,
      };

      const sources: Array<{
        name: string;
        displayName: string;
        tier: 0 | 1 | 2;
        ready: boolean;
        missing: string;
      }> = [];
      for (const adapter of adapters) {
        const readiness = await checkReadiness(adapter, probe);
        sources.push({
          name: adapter.name,
          displayName: adapter.displayName,
          tier: adapter.tier,
          ready: readiness.ready,
          missing: describeMissing(readiness),
        });
      }

      const report = {
        version: platform.version,
        nodeVersion: platform.nodeVersion ?? "unknown",
        configDir: rawConfigDir,
        files: {
          envFile: { path: envPath, exists: exists(envPath) },
          configFile: { path: configPath, exists: exists(configPath) },
        },
        webBackend: {
          selected: appConfig.webBackend ?? "auto",
          configuredKeys,
        },
        binaries,
        services,
        plugins: {
          configured: configuredPlugins,
          loaded: loadedPlugins,
        },
        sources,
      };

      if (options.json) {
        platform.writeOut(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        platform.writeOut(formatDoctorText(report));
      }
      exitCode = 0;
    });

  program
    .command("setup")
    .description("Interactively configure credentials for optional sources (TTY only)")
    .option("--sources <list>", "Comma-separated list of sources to configure")
    .action(async (options: { sources?: string }) => {
      let sources: string[] | undefined;
      if (options.sources !== undefined) {
        sources = options.sources
          .split(",")
          .map((part) => part.trim())
          .filter((part) => part.length > 0);
        if (sources.length === 0) {
          platform.writeErr("Option --sources must list at least one source\n");
          exitCode = 2;
          return;
        }
      }
      exitCode = await runWizardCommand({ sources }, platform);
    });

  program
    .command("auth")
    .argument("<source>", "Source name or alias to configure")
    .description("Interactively configure credentials for one source (TTY only)")
    .action(async (source: string) => {
      exitCode = await runWizardCommand({ singleSource: source }, platform);
    });

  const adapterCmd = program.command("adapter").description("Adapter development helpers");
  adapterCmd
    .command("new")
    .argument("<name>", "Adapter identifier (lowercase letters, digits, and underscores)")
    .description("Scaffold a new adapter, test, and fixture")
    .action((name: string) => {
      if (!platform.scaffoldAdapter) {
        platform.writeErr("Adapter scaffolding is not supported in this runtime\n");
        exitCode = 2;
        return;
      }
      try {
        const result = platform.scaffoldAdapter(name);
        platform.writeOut(`Created adapter "${name}":\n`);
        for (const file of result.createdFiles) {
          platform.writeOut(`  ${file}\n`);
        }
        platform.writeOut("Next: register the adapter in src/adapters/index.ts and run tests.\n");
        exitCode = 0;
      } catch (err) {
        platform.writeErr(`${redact(errorMessage(err), platform.env)}\n`);
        exitCode = 2;
      }
    });

  program
    .argument("[query]", "Search query")
    .option("--sources <list>", "Comma-separated list of sources")
    .option("--days <n>", "Look back N days (UTC)")
    .option("--from <date>", "Start date (YYYY-MM-DD, UTC)")
    .option("--to <date>", "End date (YYYY-MM-DD, UTC)")
    .option("--limit <n>", "Maximum results per source")
    .option("--depth <level>", "Search depth (quick, default, deep)", "default")
    .option("--format <format>", "Output format (table, md, json, ndjson)", "table")
    .option("--output <file>", "Write formatted report to file instead of stdout")
    .option("--timeout <seconds>", "Per-adapter timeout in seconds")
    .option("--concurrency <n>", "Maximum concurrent adapters")
    .option("--verbose", "Write diagnostic logs to stderr")
    .action(async (query: string | undefined, options: SearchCliOptions) => {
      const loaded = loadConfig(platform);
      if (!loaded.ok) {
        platform.writeErr(`${loaded.error}\n`);
        exitCode = 2;
        return;
      }
      const { config, appConfig } = loaded;
      const fail = (code: 2 | 3, msg: string) => {
        platform.writeErr(`${redact(msg, config)}\n`);
        exitCode = code;
      };

      const regResult = await loadRegistry(platform, appConfig, config);
      if (!regResult.ok) {
        fail(2, regResult.error);
        return;
      }
      const { registry } = regResult;

      if (!query || !query.trim()) {
        fail(2, "Missing required query argument");
        return;
      }

      if (!VALID_DEPTHS.has(options.depth)) {
        fail(2, `Invalid --depth value "${options.depth}": expected quick, default, or deep`);
        return;
      }
      const depth = options.depth as Depth;

      if (!VALID_FORMATS.has(options.format)) {
        fail(2, `Invalid --format value "${options.format}": expected table, md, json, or ndjson`);
        return;
      }
      const format = options.format as OutputFormat;

      const daysParsed = parsePositiveIntFlag(options.days, "--days");
      if (!daysParsed.ok) {
        fail(2, daysParsed.error);
        return;
      }
      const limitParsed = parsePositiveIntFlag(options.limit, "--limit");
      if (!limitParsed.ok) {
        fail(2, limitParsed.error);
        return;
      }
      const timeoutParsed = parsePositiveIntFlag(options.timeout, "--timeout");
      if (!timeoutParsed.ok) {
        fail(2, timeoutParsed.error);
        return;
      }
      const concurrencyParsed = parsePositiveIntFlag(options.concurrency, "--concurrency");
      if (!concurrencyParsed.ok) {
        fail(2, concurrencyParsed.error);
        return;
      }

      let timeWindow: { since: string; until: string };
      try {
        timeWindow = resolveWindow(
          { days: daysParsed.value, from: options.from, to: options.to },
          platform.now?.() ?? new Date(),
        );
      } catch (err) {
        if (err instanceof WindowError) {
          fail(2, err.message);
          return;
        }
        throw err;
      }

      const sourcesResult = await resolveRequestedSources(options.sources, appConfig, registry, {
        config,
        hasBinary: platform.hasBinary,
        hasService: platform.hasService,
      });
      if (!sourcesResult.ok) {
        fail(sourcesResult.code, sourcesResult.error);
        return;
      }

      const verboseLog = options.verbose
        ? (msg: string) => {
            platform.writeErr(`${redact(msg, config)}\n`);
          }
        : () => {};

      const report = await runSearch(
        registry,
        {
          query,
          window: timeWindow,
          windowIsDefault:
            daysParsed.value === undefined && options.from === undefined && options.to === undefined,
          sources: sourcesResult.sources,
          limit: limitParsed.value,
          depth,
          timeoutMs: timeoutParsed.value !== undefined ? timeoutParsed.value * 1000 : undefined,
          sourceTimeoutsMs: resolveSourceTimeoutsMs(appConfig.timeouts, registry),
          concurrency: concurrencyParsed.value,
        },
        {
          config,
          fetch: platform.fetch,
          webSearch: createWebSearch({
            config,
            fetch: platform.fetch,
            sleep: platform.sleep,
            log: verboseLog,
            webBackend: appConfig.webBackend,
          }),
          exec: platform.exec,
          readBrowserCookies: platform.readBrowserCookies,
          log: verboseLog,
          version: platform.version,
          now: platform.now,
          hasBinary: platform.hasBinary,
          hasService: platform.hasService,
        },
      );

      const formatted = `${formatReport(report, format)}\n`;

      if (options.output !== undefined) {
        if (!options.output) {
          fail(2, "Option --output requires a non-empty file path");
          return;
        }
        if (!platform.writeFile) {
          fail(2, "Option --output is not supported in this runtime");
          return;
        }
        try {
          platform.writeFile(options.output, formatted);
        } catch (err) {
          fail(2, `Failed to write output file "${options.output}": ${errorMessage(err)}`);
          return;
        }
      } else {
        platform.writeOut(formatted);
      }

      if (format === "table" || format === "md") {
        platform.writeErr(`${redact(formatStatusSummary(report), config)}\n`);
      }

      const anySuccess = Object.values(report.sources).some((status) => SUCCESS_STATES.has(status.state));
      exitCode = anySuccess ? 0 : 3;
    });

  try {
    await program.parseAsync(argv, { from: "user" });
  } catch (err) {
    if (err instanceof CommanderError) {
      return err.exitCode === 0 ? 0 : 2;
    }
    throw err;
  }

  return exitCode;
}
