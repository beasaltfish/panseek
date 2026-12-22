import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Adapter } from "../core/types.js";
import { ADAPTER_NAME_RE } from "./scaffold.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Validates that an unknown value satisfies the panseek `Adapter` contract.
 * Throws a descriptive Error naming `specifier` if any check fails.
 */
export function validatePluginAdapter(value: unknown, specifier: string): Adapter {
  if (!isRecord(value)) {
    throw new Error(`Invalid plugin "${specifier}": expected an adapter object export`);
  }

  if (!isNonEmptyString(value.name) || !ADAPTER_NAME_RE.test(value.name)) {
    throw new Error(
      `Invalid plugin "${specifier}": "name" must be a non-empty identifier matching ${ADAPTER_NAME_RE}`,
    );
  }

  if (!isNonEmptyString(value.displayName)) {
    throw new Error(`Invalid plugin "${specifier}": "displayName" must be a non-empty string`);
  }

  if (!isNonEmptyString(value.description)) {
    throw new Error(`Invalid plugin "${specifier}": "description" must be a non-empty string`);
  }

  if (value.tier !== 0 && value.tier !== 1 && value.tier !== 2) {
    throw new Error(`Invalid plugin "${specifier}": "tier" must be 0, 1, or 2`);
  }

  if (!isRecord(value.requirements)) {
    throw new Error(`Invalid plugin "${specifier}": "requirements" must be an object`);
  }

  if (typeof value.search !== "function") {
    throw new Error(`Invalid plugin "${specifier}": "search" must be a function`);
  }

  if (value.aliases !== undefined) {
    if (!Array.isArray(value.aliases) || !value.aliases.every((entry) => isNonEmptyString(entry))) {
      throw new Error(`Invalid plugin "${specifier}": "aliases" must be an array of non-empty strings`);
    }
  }

  if (value.runtime !== undefined && value.runtime !== "any" && value.runtime !== "node") {
    throw new Error(`Invalid plugin "${specifier}": "runtime" must be "any" or "node"`);
  }

  return value as unknown as Adapter;
}

function resolvePluginSpecifier(specifier: string, baseDir: string): string {
  if (specifier.startsWith("./") || specifier.startsWith("../") || isAbsolute(specifier)) {
    return pathToFileURL(resolve(baseDir, specifier)).href;
  }
  return specifier;
}

function extractCandidate(mod: unknown, specifier: string): unknown {
  if (!isRecord(mod)) {
    throw new Error(`Invalid plugin "${specifier}": module namespace must be an object`);
  }

  let candidate: unknown = mod.default !== undefined ? mod.default : mod.adapter;

  // Handle CJS-to-ESM double-default wrapping cleanly.
  if (isRecord(candidate) && typeof candidate.search !== "function" && candidate.default !== undefined) {
    candidate = candidate.default;
  }

  if (candidate === undefined || candidate === null) {
    throw new Error(
      `Invalid plugin "${specifier}": module must export a default adapter or named "adapter" export`,
    );
  }

  return candidate;
}

export interface LoadPluginsOptions {
  baseDir?: string;
  importModule?: (specifier: string) => Promise<unknown>;
}

/**
 * Dynamically imports ESM plugin modules and validates each exported `Adapter`.
 * Relative (`./`, `../`) and absolute paths are resolved against `opts.baseDir ?? process.cwd()`
 * and converted to `file://` URLs before importing.
 */
export async function loadPlugins(specifiers: string[], opts?: LoadPluginsOptions): Promise<Adapter[]> {
  const baseDir = opts?.baseDir ?? process.cwd();
  const importModule = opts?.importModule ?? ((spec: string) => import(spec));
  const adapters: Adapter[] = [];

  for (const raw of specifiers) {
    const specifier = raw.trim();
    if (!specifier) {
      continue;
    }

    const target = resolvePluginSpecifier(specifier, baseDir);
    const mod = await importModule(target);
    const candidate = extractCandidate(mod, specifier);
    adapters.push(validatePluginAdapter(candidate, specifier));
  }

  return adapters;
}
