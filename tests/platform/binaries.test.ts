import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeHasBinary } from "../../src/platform/binaries.js";

describe("makeHasBinary", () => {
  it("finds executable files on PATH and ignores absent names and same-named directories", () => {
    const dir = mkdtempSync(join(tmpdir(), "panseek-bin-"));
    try {
      const file = join(dir, "dummy-tool");
      writeFileSync(file, "#!/bin/sh\nexit 0\n");
      chmodSync(file, 0o755);
      mkdirSync(join(dir, "dir-not-bin"));
      const has = makeHasBinary({ PATH: dir }, "linux");
      expect(has("dummy-tool")).toBe(true);
      expect(has("dir-not-bin")).toBe(false);
      expect(has("nope-tool")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
