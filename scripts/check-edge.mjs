import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entryFile = path.join(rootDir, "dist", "core", "index.js");

if (!existsSync(entryFile)) {
  console.error("Edge bundle check failed: dist/core/index.js not found. Run `pnpm build` first.");
  process.exit(1);
}

const nodeBuiltins = new Set(builtinModules.map((mod) => mod.replace(/^node:/, "")));

// Matches:
// - import/export ... from "specifier" (including multiline)
// - import "specifier" (side-effect import)
// - import("specifier") (dynamic import)
const FROM_RE = /\b(?:import|export)\b[^"'`]*?\bfrom\s*["']([^"']+)["']/g;
const SIDE_EFFECT_RE = /^\s*import\s*["']([^"']+)["']/gm;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

function extractSpecifiers(source) {
  const specs = [];
  for (const re of [FROM_RE, SIDE_EFFECT_RE, DYNAMIC_IMPORT_RE]) {
    re.lastIndex = 0;
    let match = re.exec(source);
    while (match !== null) {
      const spec = match[1];
      if (spec) specs.push(spec);
      match = re.exec(source);
    }
  }
  return specs;
}

function isForbiddenSpecifier(spec) {
  if (spec.startsWith("node:")) return true;
  if (nodeBuiltins.has(spec)) return true;
  if (spec === "cheerio") return true;
  if (spec === "@modelcontextprotocol/server" || spec.startsWith("@modelcontextprotocol/")) return true;
  return false;
}

const visited = new Set();
const queue = [entryFile];
const violations = [];

while (queue.length > 0) {
  const current = queue.shift();
  if (!current || visited.has(current)) continue;
  visited.add(current);

  const source = readFileSync(current, "utf8");
  const relFile = path.relative(rootDir, current);

  for (const spec of extractSpecifiers(source)) {
    if (isForbiddenSpecifier(spec)) {
      violations.push({ file: relFile, specifier: spec });
      continue;
    }

    if (spec.startsWith("./") || spec.startsWith("../")) {
      const resolved = path.resolve(path.dirname(current), spec);
      if (existsSync(resolved) && !visited.has(resolved)) {
        queue.push(resolved);
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`Edge bundle check FAILED (${violations.length} forbidden import(s)):`);
  for (const v of violations) {
    console.error(`  - ${v.file}: "${v.specifier}"`);
  }
  process.exit(1);
}

console.log(`Edge bundle OK: checked ${visited.size} file(s) from dist/core/index.js, 0 forbidden imports`);
