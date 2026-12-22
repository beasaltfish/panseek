#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { type CliPlatform, runCli } from "./cli.js";
import { VERSION } from "./core/config.js";
import { makeHasBinary } from "./platform/binaries.js";
import { makeReadBrowserCookies } from "./platform/browser-cookies.js";
import { upsertEnvFile } from "./platform/env-file.js";
import { makeExec } from "./platform/exec.js";
import { configDir, loadNodeConfig } from "./platform/node-config.js";
import { loadPlugins } from "./platform/plugins.js";
import { scaffoldAdapter } from "./platform/scaffold.js";
import { makeHasService } from "./platform/services.js";
import { makeNodeWizardIO } from "./platform/tty.js";

const platform: CliPlatform = {
  env: process.env,
  fetch: globalThis.fetch,
  writeOut: (chunk) => {
    process.stdout.write(chunk);
  },
  writeErr: (chunk) => {
    process.stderr.write(chunk);
  },
  hasBinary: makeHasBinary(),
  hasService: makeHasService(),
  exec: makeExec(),
  readBrowserCookies: makeReadBrowserCookies(),
  loadNodeConfig: () => loadNodeConfig(),
  configDir: () => configDir(),
  loadPlugins: (specifiers) => loadPlugins(specifiers, { baseDir: configDir() }),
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
  sleep: async (ms, signal) => {
    await delay(ms, undefined, { signal });
  },
  version: VERSION,
};

process.exitCode = await runCli(process.argv.slice(2), platform);
