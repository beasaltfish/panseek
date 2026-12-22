import { builtInAdapters } from "./adapters/index.js";
import {
  type SearchOptions,
  type SearchRuntime,
  UnknownSourceError,
  VERSION,
  WindowError,
  search as coreSearch,
} from "./core/index.js";
import type {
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
} from "./core/index.js";
import { makeHasBinary } from "./platform/binaries.js";
import { makeReadBrowserCookies } from "./platform/browser-cookies.js";
import { makeExec } from "./platform/exec.js";
import { configDir, loadNodeConfig } from "./platform/node-config.js";
import { loadPlugins } from "./platform/plugins.js";
import { makeHasService } from "./platform/services.js";

export type {
  Adapter,
  AppConfig,
  ConfigLayer,
  Depth,
  RequirementOption,
  ResultItem,
  SearchContext,
  SearchOptions,
  SearchReport,
  SearchRuntime,
  ServiceRequirement,
  SourceState,
  SourceStatus,
  WebResult,
  WebSearchOutcome,
  Window,
};

export { UnknownSourceError, VERSION, WindowError };

export async function search(options: SearchOptions, runtime?: SearchRuntime): Promise<SearchReport> {
  const needsConfigLayers = runtime?.configLayers === undefined;
  const needsAppConfig = runtime?.appConfig === undefined;
  const loaded = needsConfigLayers || needsAppConfig ? loadNodeConfig({ env: runtime?.env }) : undefined;
  const appConfig = runtime?.appConfig ?? loaded?.appConfig;

  let adapters = runtime?.adapters;
  if (adapters === undefined && appConfig?.plugins && appConfig.plugins.length > 0) {
    const pluginSpecifiers = appConfig.plugins.map((spec) => spec.trim()).filter((spec) => spec.length > 0);
    if (pluginSpecifiers.length > 0) {
      const loadedPlugins = await loadPlugins(pluginSpecifiers, { baseDir: configDir(runtime?.env) });
      adapters = [...builtInAdapters, ...loadedPlugins];
    }
  }

  return coreSearch(options, {
    ...runtime,
    adapters,
    configLayers: runtime?.configLayers ?? loaded?.envLayers,
    appConfig,
    hasBinary: runtime?.hasBinary ?? makeHasBinary(runtime?.env),
    hasService: runtime?.hasService ?? makeHasService(),
    exec: runtime?.exec ?? makeExec(),
    readBrowserCookies: runtime?.readBrowserCookies ?? makeReadBrowserCookies(),
  });
}
