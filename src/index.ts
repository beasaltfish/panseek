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
import { loadNodeConfig } from "./platform/node-config.js";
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

  return coreSearch(options, {
    ...runtime,
    configLayers: runtime?.configLayers ?? loaded?.envLayers,
    appConfig: runtime?.appConfig ?? loaded?.appConfig,
    hasBinary: runtime?.hasBinary ?? makeHasBinary(runtime?.env),
    hasService: runtime?.hasService ?? makeHasService(),
    exec: runtime?.exec ?? makeExec(),
    readBrowserCookies: runtime?.readBrowserCookies ?? makeReadBrowserCookies(),
  });
}
