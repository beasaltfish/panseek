import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(join(dir, d.name)) : d.name.endsWith(".ts") ? [join(dir, d.name)] : [],
  );

describe("runtime boundary", () => {
  it("forbids node:*, @modelcontextprotocol/*, and full cheerio imports in src/core and src/adapters", () => {
    const files = [...walk("src/core"), ...walk("src/adapters")];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, `${file} must not import node:*`).not.toMatch(/from\s+["']node:/);
      expect(text, `${file} must not import @modelcontextprotocol/*`).not.toMatch(
        /from\s+["']@modelcontextprotocol\//,
      );
      expect(text, `${file} must import cheerio/slim, not full cheerio`).not.toMatch(
        /from\s+["']cheerio["']/,
      );
    }
  });
});
