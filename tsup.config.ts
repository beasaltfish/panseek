import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};

export default defineConfig({
  entry: { index: "src/index.ts", "core/index": "src/core/index.ts", bin: "src/bin.ts" },
  format: ["esm"],
  clean: true,
  dts: { entry: { index: "src/index.ts", "core/index": "src/core/index.ts" } },
  define: { __PANSEEK_VERSION__: JSON.stringify(pkg.version) },
});
