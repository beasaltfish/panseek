import type { Adapter, ServiceRequirement } from "./types.js";

export class UnknownSourceError extends Error {
  readonly source: string;
  readonly known: string[];

  constructor(source: string, known: string[]) {
    const list = known.length > 0 ? known.join(", ") : "none";
    super(`Unknown source "${source}". Known sources: ${list}`);
    this.name = "UnknownSourceError";
    this.source = source;
    this.known = [...known];
  }
}

export interface AdapterRegistry {
  adapters: Map<string, Adapter>;
  aliases: Map<string, string>;
  list(): Adapter[];
  get(nameOrAlias: string): Adapter | undefined;
  resolveName(raw: string): string;
}

function normalize(raw: string): string {
  return raw.trim().toLowerCase();
}

export function createRegistry(input: Adapter[]): AdapterRegistry {
  const adapters = new Map<string, Adapter>();
  const aliases = new Map<string, string>();
  const ordered: Adapter[] = [];

  for (const adapter of input) {
    const name = normalize(adapter.name);
    if (adapters.has(name)) {
      throw new Error(`Duplicate adapter name: "${name}"`);
    }
    const existingAliasOwner = aliases.get(name);
    if (existingAliasOwner !== undefined) {
      throw new Error(
        `Adapter name collision: "${name}" conflicts with alias declared by "${existingAliasOwner}"`,
      );
    }

    adapters.set(name, adapter);
    ordered.push(adapter);

    for (const rawAlias of adapter.aliases ?? []) {
      const alias = normalize(rawAlias);
      if (adapters.has(alias)) {
        throw new Error(`Alias collision: "${alias}" (for "${name}") conflicts with adapter name`);
      }
      const prevOwner = aliases.get(alias);
      if (prevOwner !== undefined) {
        throw new Error(
          `Duplicate alias collision: "${alias}" declared by both "${prevOwner}" and "${name}"`,
        );
      }
      aliases.set(alias, name);
    }
  }

  const resolveName = (raw: string): string => {
    const normalized = normalize(raw);
    return aliases.get(normalized) ?? normalized;
  };

  return {
    adapters,
    aliases,
    list: () => [...ordered],
    get: (nameOrAlias: string) => adapters.get(resolveName(nameOrAlias)),
    resolveName,
  };
}

export interface MissingOption {
  env: string[];
  binaries: string[];
  service?: ServiceRequirement;
}

export interface Readiness {
  ready: boolean;
  missingOptions: MissingOption[];
}

export interface ReadinessProbe {
  config: Record<string, string | undefined>;
  hasBinary: (name: string) => boolean;
  hasService?: (
    service: ServiceRequirement,
    config: Record<string, string | undefined>,
  ) => Promise<boolean> | boolean;
}

export async function checkReadiness(adapter: Adapter, probe: ReadinessProbe): Promise<Readiness> {
  const options = adapter.requirements.anyOf;
  if (!options || options.length === 0) {
    return { ready: true, missingOptions: [] };
  }

  const missingOptions: MissingOption[] = [];

  for (const opt of options) {
    const missingEnv: string[] = [];
    for (const [key, expected] of Object.entries(opt.envEquals ?? {})) {
      const value = probe.config[key];
      if (typeof value !== "string" || value.trim().toLowerCase() !== expected.trim().toLowerCase()) {
        missingEnv.push(`${key}=${expected}`);
      }
    }
    for (const key of opt.env ?? []) {
      const value = probe.config[key];
      if (typeof value !== "string" || value.trim() === "") {
        missingEnv.push(key);
      }
    }

    const missingBinaries: string[] = [];
    for (const bin of opt.binaries ?? []) {
      if (!probe.hasBinary(bin)) {
        missingBinaries.push(bin);
      }
    }

    let missingService: ServiceRequirement | undefined;
    if (opt.service) {
      const ok = probe.hasService ? await probe.hasService(opt.service, probe.config) : false;
      if (!ok) {
        missingService = opt.service;
      }
    }

    if (missingEnv.length === 0 && missingBinaries.length === 0 && !missingService) {
      return { ready: true, missingOptions: [] };
    }

    const missing: MissingOption = { env: missingEnv, binaries: missingBinaries };
    if (missingService) {
      missing.service = missingService;
    }
    missingOptions.push(missing);
  }

  return { ready: false, missingOptions };
}

export function describeMissing(readiness: Readiness): string {
  if (readiness.ready || readiness.missingOptions.length === 0) {
    return "";
  }

  const formatted = readiness.missingOptions.map((opt) => {
    const parts: string[] = [];
    if (opt.env.length > 0) {
      parts.push(`env: ${opt.env.join(" + ")}`);
    }
    if (opt.binaries.length > 0) {
      parts.push(`binary: ${opt.binaries.join(" + ")}`);
    }
    if (opt.service) {
      parts.push(`service: ${opt.service.name} (${opt.service.defaultUrl})`);
    }
    return parts.join(" + ");
  });

  return `needs ${formatted.join(" or ")}`;
}
