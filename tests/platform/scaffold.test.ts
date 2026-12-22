import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ADAPTER_NAME_RE, scaffoldAdapter } from "../../src/platform/scaffold.js";

describe("scaffoldAdapter", () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "panseek-scaffold-test-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates adapter, test, and fixture files in the target root directory", () => {
    const rootDir = makeTempDir();
    const result = scaffoldAdapter("my_source", rootDir);

    expect(result.createdFiles).toEqual([
      "src/adapters/my_source/index.ts",
      "tests/adapters/my_source.test.ts",
      "tests/fixtures/my_source.json",
    ]);

    for (const rel of result.createdFiles) {
      expect(existsSync(join(rootDir, rel))).toBe(true);
    }

    const adapterCode = readFileSync(join(rootDir, "src/adapters/my_source/index.ts"), "utf8");
    expect(adapterCode).toContain("export const mySourceAdapter: Adapter");
    expect(adapterCode).toContain('name: "my_source"');
    expect(adapterCode).toContain("fetchWithRetry");
    expect(adapterCode).toContain("isInWindow");
    expect(adapterCode).not.toMatch(/node:/);

    const testCode = readFileSync(join(rootDir, "tests/adapters/my_source.test.ts"), "utf8");
    expect(testCode).toContain("mySourceAdapter");
    expect(testCode).toContain("../fixtures/my_source.json");

    const fixture = JSON.parse(readFileSync(join(rootDir, "tests/fixtures/my_source.json"), "utf8"));
    expect(Array.isArray(fixture)).toBe(true);
    expect(fixture.length).toBeGreaterThan(0);
  });

  it("rejects invalid adapter names without creating any files", () => {
    const rootDir = makeTempDir();
    const invalidNames = ["", "../escape", "a/b", "a\\b", "BadName", "foo-bar", "foo bar", "1abc"];

    for (const name of invalidNames) {
      expect(ADAPTER_NAME_RE.test(name)).toBe(false);
      expect(() => scaffoldAdapter(name, rootDir)).toThrow();
    }

    expect(existsSync(join(rootDir, "src"))).toBe(false);
    expect(existsSync(join(rootDir, "tests"))).toBe(false);
  });

  it("rejects when adapter directory already exists without overwriting files", () => {
    const rootDir = makeTempDir();
    scaffoldAdapter("existing", rootDir);

    const adapterPath = join(rootDir, "src/adapters/existing/index.ts");
    const sentinel = "// custom user code\n";
    writeFileSync(adapterPath, sentinel, "utf8");

    expect(() => scaffoldAdapter("existing", rootDir)).toThrow(/already exists/i);
    expect(readFileSync(adapterPath, "utf8")).toBe(sentinel);
  });
});
