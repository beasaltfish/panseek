import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import dotenv from "dotenv";
import { type ConfigLayer, parseAppConfig } from "../core/config.js";
import type { AppConfig } from "../core/types.js";

const IGNORABLE_READ_ERROR_CODES = new Set(["ENOENT", "EPERM", "EACCES"]);

function isIgnorableReadError(err: unknown): boolean {
  const code =
    typeof err === "object" && err !== null && "code" in err ? (err as { code?: unknown }).code : undefined;
  return typeof code === "string" && IGNORABLE_READ_ERROR_CODES.has(code);
}

export function configDir(env: Record<string, string | undefined> = process.env): string {
  const override = env.PANSEEK_CONFIG_DIR?.trim();
  if (override) {
    if (override === "~") {
      return resolve(homedir());
    }
    if (override.startsWith("~/") || override.startsWith("~\\")) {
      return resolve(join(homedir(), override.slice(2)));
    }
    return resolve(override);
  }
  return join(homedir(), ".config", "panseek");
}

type ReadTextFile = (path: string, encoding: "utf8") => string;

function readDotenv(dotenvPath: string, readText: ReadTextFile): Record<string, string> {
  let content: string;
  try {
    content = readText(dotenvPath, "utf8");
  } catch (err) {
    if (isIgnorableReadError(err)) {
      return {};
    }
    throw err;
  }

  const normalized = content
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^(\s*)export\s+(?=[A-Za-z_][A-Za-z0-9_]*\s*=)/, "$1"))
    .join("\n");

  return dotenv.parse(normalized);
}

function readAppConfig(configPath: string, readText: ReadTextFile): AppConfig {
  let content: string;
  try {
    content = readText(configPath, "utf8");
  } catch (err) {
    if (isIgnorableReadError(err)) {
      return {};
    }
    throw err;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid config file ${configPath}: ${message}`);
  }

  try {
    return parseAppConfig(parsed);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid config file ${configPath}: ${message}`);
  }
}

export function loadNodeConfig(
  opts: {
    env?: Record<string, string | undefined>;
    configDir?: string;
    readFile?: ReadTextFile;
  } = {},
): {
  envLayers: ConfigLayer[];
  appConfig: AppConfig;
} {
  const env = opts.env ?? process.env;
  const dir = opts.configDir ?? configDir(env);
  const readText: ReadTextFile = opts.readFile ?? readFileSync;

  const parsedDotenv = readDotenv(join(dir, ".env"), readText);
  const envLayers: ConfigLayer[] = [
    { name: ".env", values: parsedDotenv },
    { name: "env", values: env },
  ];

  const appConfig = readAppConfig(join(dir, "config.json"), readText);
  return { envLayers, appConfig };
}
