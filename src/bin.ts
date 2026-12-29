#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { AppRuntime } from "./app.js";
import { type CliPlatform, runCli } from "./cli.js";
import { VERSION } from "./core/config.js";
import { runMcpServer } from "./mcp.js";
import { makeHasBinary } from "./platform/binaries.js";
import { makeReadBrowserCookies } from "./platform/browser-cookies.js";
import { upsertEnvFile } from "./platform/env-file.js";
import { makeExec } from "./platform/exec.js";
import { configDir, loadNodeConfig } from "./platform/node-config.js";
import { loadPlugins } from "./platform/plugins.js";
import { scaffoldAdapter } from "./platform/scaffold.js";
import { makeHasService } from "./platform/services.js";
import { makeNodeWizardIO } from "./platform/tty.js";

const runtime: AppRuntime = {
  env: process.env,
  fetch: globalThis.fetch,
  hasBinary: makeHasBinary(),
  hasService: makeHasService(),
  exec: makeExec(),
  readBrowserCookies: makeReadBrowserCookies(),
  loadNodeConfig: () => loadNodeConfig(),
  loadPlugins: (specifiers) => loadPlugins(specifiers, { baseDir: configDir() }),
  sleep: async (ms, signal) => {
    await delay(ms, undefined, { signal });
  },
  version: VERSION,
};

const argv = process.argv.slice(2);

if (argv.length === 1 && argv[0] === "mcp") {
  runMcpServer(runtime);
} else {
  const platform: CliPlatform = {
    ...runtime,
    writeOut: (chunk) => {
      process.stdout.write(chunk);
    },
    writeErr: (chunk) => {
      process.stderr.write(chunk);
    },
    configDir: () => configDir(),
    scaffoldAdapter: (name) => scaffoldAdapter(name, process.cwd()),
    fileExists: (path) => existsSync(path),
    nodeVersion: process.version,
    wizardIO: makeNodeWizardIO(),
    saveEnv: (filePath, updates) => {
      upsertEnvFile(filePath, updates);
    },
    writeFile: (path, data) => {
      writeFileSync(path, data, "utf8");
    },
  };

  process.exitCode = await runCli(argv, platform);
}
