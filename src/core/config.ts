import { z } from "zod";
import type { AppConfig } from "./types.js";

export const VERSION: string = typeof __PANSEEK_VERSION__ === "string" ? __PANSEEK_VERSION__ : "0.0.0-dev";

export interface ConfigLayer {
  name: string;
  values: Record<string, string | undefined>;
}

export function mergeConfig(layers: ConfigLayer[]): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = {};
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer.values)) {
      if (value !== undefined) {
        merged[key] = value;
      }
    }
  }
  return merged;
}

const appConfigSchema = z.object({
  defaultSources: z.array(z.string().min(1)).optional(),
  webBackend: z.string().min(1).optional(),
  timeouts: z.record(z.string(), z.number().positive()).optional(),
  plugins: z.array(z.string().min(1)).optional(),
});

export function parseAppConfig(raw: unknown): AppConfig {
  return appConfigSchema.parse(raw);
}

const SECRET_KEY_RE = /KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|^CT0$/i;
const BEARER_RE = /\bBearer\s+\S+/gi;
const COOKIE_HEADER_RE = /\bCookie:\s*[^\r\n]+/gi;

export function redact(text: string, config: Record<string, string | undefined>): string {
  const secrets = new Set<string>();
  for (const [key, value] of Object.entries(config)) {
    if (value !== undefined && value.length >= 8 && SECRET_KEY_RE.test(key)) {
      secrets.add(value);
    }
  }

  let out = text;
  const sortedSecrets = Array.from(secrets).sort((a, b) => b.length - a.length);
  for (const secret of sortedSecrets) {
    out = out.replaceAll(secret, "[redacted]");
  }

  out = out.replace(BEARER_RE, "Bearer [redacted]");
  out = out.replace(COOKIE_HEADER_RE, "Cookie: [redacted]");
  return out;
}
