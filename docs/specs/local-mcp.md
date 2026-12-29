# Local MCP Server 设计方案（`panseek mcp`）

**目标**：为 `panseek` 增加基于官方 TypeScript SDK v2（`@modelcontextprotocol/server`）的本地 stdio MCP Server（`panseek mcp`），原生支持最新 **`2026-07-28`** 无状态 MCP 规范并向下兼容 **`2025-11-25` 及更早**的握手客户端，让 Gemini Local MCP、Claude Code、Cursor、Codex 等客户端直接调用 `panseek` 的多源搜索能力，自动复用本机 `~/.config/panseek/.env`、`config.json`、插件与代理环境，同时严格保持 `panseek/core` 的 Edge-safe 边界不被破坏。

同时新增显式 `panseek search <query>` 子命令（保留根命令 `panseek <query>` 快捷方式），彻底消除搜索词与子命令同名时的歧义（如 `panseek search mcp`、`panseek search doctor`）。

## 1. 约束与设计原则

1. **采用官方 SDK v2 最小依赖**：
   - 在 `dependencies` 引入拆包后的 `@modelcontextprotocol/server`（不引入单体旧包 `@modelcontextprotocol/sdk`），仅在 `devDependencies` 引入 `@modelcontextprotocol/client` 用于离线测试。
   - 将 `zod` 升级至与 SDK v2 兼容的版本（Zod v4；当前仓库仅 `src/core/config.ts` 与 `src/core/normalize.ts` 使用 `zod`，且已采用双参 `z.record`，迁移平滑）。
   - SDK v2 附带的 `@opentelemetry/api` 为无操作接口桩，不注册 exporter 时不产生任何网络或遥测行为，符合 `panseek` 的零遥测原则。
2. **平级分层架构（CLI 与 MCP 解耦）**：
   - 保持单一 `panseek` bin，不额外新增 `panseek-mcp` bin（避免 `npx -y panseek-mcp` 包名歧义）。
   - 抽离无 Commander 依赖的共享服务层 `src/app.ts`（配置加载、插件与 registry 构建、源别名解析、源就绪列表、搜索执行与脱敏），由 `src/cli.ts` 和 `src/mcp.ts` **平级消费**；MCP 不再寄生于 `CliPlatform`。
3. **不破坏 `panseek/core` Edge-safe**：
   - `src/app.ts`、`src/mcp.ts` 位于 `src/` 下，`src/core/` 与 `src/adapters/` 不引入任何 MCP SDK 或 `node:*` 模块。
   - `src/core/runner.ts` 仅增加标准 Web `AbortSignal` 透传，保持 `pnpm check:edge` 与 `tests/core/boundary.test.ts` 全量通过。
4. **`stdout` 绝对隔离**：
   - 进入 `panseek mcp` 模式时，立即将 `console.log` / `console.info` / `console.debug` / `console.warn` 重定向到 `stderr`（经 `redact()` 脱敏），避免第三方插件或依赖意外写入 `stdout` 破坏 JSON-RPC 流。
   - `serveStdio` 的 `onerror` 回调与所有内部诊断日志一律经 `redact()` 脱敏后输出到 `stderr`。
5. **诚实状态汇报与取消透传**：
   - `panseek_search` 必须如实汇报每个数据源的最终状态（`ok`、`no-results`、`partial`、`rate-limited`、`skipped-unconfigured`、`timeout` 等），不吞错、不伪造空结果。
   - 将 MCP tool handler 的 `extra.signal` 透传给 `runSearch`，客户端发起取消时立即中止在途 adapter 请求。
6. **全链路脱敏与只读声明**：
   - 所有工具返回正文（`md`、`json`、错误说明与 `panseek_sources` 详情）在返回前统一经过 `redact(text, config)`。
   - 所有工具均声明只读行为标注（`readOnlyHint: true`、`destructiveHint: false`）。

## 2. CLI 命令形态与协议传输层

### 2.1 CLI 命令形态
- `panseek search <query> [flags]`（新增显式子命令）：与根命令搜索共享完全相同的 flags、输出格式、退出码与业务逻辑，用于无歧义搜索任何关键词（包括 `mcp`、`sources`、`doctor`、`setup`、`auth`、`adapter`、`search`）。
- `panseek <query> [flags]`（保留兼容）：根命令快捷搜索，内部复用同一份 search 执行函数，不破坏现有 README、脚本与单测。
- `panseek mcp`（新增子命令）：
  - 在 `src/cli.ts` 注册 `mcp` 子命令说明，确保 `panseek --help` 与 `panseek mcp --help` 正常展示帮助信息；
  - 实际启动时（`src/bin.ts` 检测到 `argv[0] === "mcp"` 且不含 `-h`/`--help` 时可直接进入 `runMcpServer`，或由轻量子命令动作转交 `runMcpServer`），直接启动 stdio MCP Server，不走 `CliPlatform` 回调绕路。
  - 若用户在交互终端直接敲 `panseek mcp`（`process.stdin.isTTY === true`），向 `stderr` 输出一行提示：`panseek mcp: listening on stdio (Ctrl+C to exit). To search for "mcp", run: panseek search mcp`，避免误以为卡死。

### 2.2 MCP 协议与传输层
- **传输入口**：使用 `@modelcontextprotocol/server/stdio` 提供的 `serveStdio`，配置 `legacy: "serve"` 开启**双代协议兼容（Dual-era）**：
  - **新代规范（`2026-07-28`）**：无状态请求模型，支持 `server/discover`、每请求 `_meta` 协议版本元数据与 `-32022`（`UnsupportedProtocolVersionError`）版本协商。
  - **旧代规范（`2025-11-25` / `2025-06-18` / `2025-03-26` / `2024-11-05`）**：自动兼容 `initialize` → `notifications/initialized` 传统握手流程，确保未升级到 `2026-07-28` 的本地客户端开箱即用。
- **并发、心跳与退出收尾**：并发请求分发、`ping` 心跳响应、取消信号以及 `stdin` EOF 时的在途请求收尾均由官方 SDK 传输层处理，不阻塞长耗时搜索期间的协议控制消息。

## 3. 配置、插件与生命周期策略

MCP Server 为长驻进程，生命周期策略如下：

1. **配置按调用轻量重读**：每次 `tools/call` 调用 `loadNodeConfig()` 重读 `.env` 与 `config.json`，用户修改 API Key 或 `defaultSources` 后无需重启 MCP 客户端即可生效。
2. **插件按配置列表缓存**：当 `config.json` 中 `plugins` 列表未变化时复用已加载的插件适配器数组（避免长驻进程反复走模块加载与校验）；列表变更时重新加载。
3. **按需就绪探测**：
   - `panseek_search` 显式传入 `sources`（或命中 `config.json` 的 `defaultSources`）时，仅由 `runSearch` 校验所选源的就绪度，不对无关数据源执行 `hasService` 网络探测。
   - 仅当未传 `sources` 且未配置 `defaultSources` 时，才遍历已注册源筛选就绪集合。

## 4. 暴露的工具定义（2 个）

使用 `McpServer#registerTool` 配合 Zod schema 注册，自动生成 JSON Schema 并执行运行时入参校验。

### 4.1 `panseek_search`
跨平台多源搜索并返回结构化 Markdown 或 JSON 报告。

- **Tool Annotations**：
  - `readOnlyHint: true`
  - `destructiveHint: false`
  - `idempotentHint: true`
  - `openWorldHint: true`
- **输入参数（Zod Schema）**：
  - `query` (`z.string().trim().min(1)`, required)：搜索关键词。
  - `sources` (`z.array(z.string().trim().min(1)).min(1).optional()`)：指定数据源名称或别名（如 `["github", "hn", "reddit", "v2ex", "juejin"]`）。传入空数组 `[]` 显式报错（不静默扩大为全量源）。省略时优先使用 `~/.config/panseek/config.json` 中的 `defaultSources`，未配置则使用当前所有就绪源。
  - `days` (`z.number().int().min(1).optional()`)：回溯天数（UTC），与 `from`/`to` 互斥。
  - `from` / `to` (`z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()`)：显式 UTC 日期范围（需成对传入）。
  - `limit` (`z.number().int().min(1).max(50).default(10)`)：每个数据源最多返回条数。*（说明：为节省 Agent 上下文 token，MCP 默认设为 `10`，有意低于 CLI 默认值 `20`。）*
  - `depth` (`z.enum(["quick", "default", "deep"]).default("default")`)：抓取深度。
  - `timeout` (`z.number().int().min(1).max(120).optional()`)：单源超时秒数（可选，覆盖 `config.json` 与适配器默认超时）。
  - `format` (`z.enum(["md", "json"]).default("md")`)：返回格式。
- **超时预算**：
  - 针对常见 MCP 客户端单次 tool call 60s 左右的超时限制，MCP 模式下 `overallTimeoutMs` 默认收紧为 **`45_000ms`**；若调用方显式传入了更大的 `timeout`，放宽为 `Math.min(120_000, Math.max(45_000, timeout * 1000 + 5_000))`。
  - 当 `extra.signal` 触发中止时，通过 `RunOptions.signal` 立即取消所有在途 adapter。
- **返回内容与 `isError` 语义**：
  - `format: "md"`：`redact(\`${formatReport(report, "md")}\n\n---\n${formatStatusSummary(report)}\`, config)`。
  - `format: "json"`：`redact(formatReport(report, "json"), config)`。
  - `isError` 规则：
    - 参数非法、未知源、`from`/`to` 窗口错误、配置损坏、零就绪源 → 返回 `{ isError: true, content: [{ type: "text", text: redact(msg, config) }] }`。
    - 搜索完成但**没有任何一个请求源**处于 `ok` / `no-results` / `partial`（对应 CLI exit code `3`）→ 返回 `{ isError: true, content: [{ type: "text", text: formatted }] }`，在保留完整状态摘要的同时明确提示模型本次调用失败。
    - 至少一个源处于 `ok` / `no-results` / `partial` → 返回正常结果（`isError` 为 `false` 或省略）。

### 4.2 `panseek_sources`
查询当前机器上所有已注册数据源（含自定义插件）的说明、别名、层级与就绪状态。

- **Tool Annotations**：
  - `readOnlyHint: true`
  - `destructiveHint: false`
  - `idempotentHint: true`
  - `openWorldHint: false`
- **输入参数（Zod Schema）**：
  - `only_ready` (`z.boolean().default(false)`)：设为 `true` 时仅返回当前可直接调用的源。
- **返回内容**：经 `redact()` 脱敏的 JSON 数组，每项包含：
  - `name`：规范源名称
  - `displayName`：展示名称
  - `description`：用途说明（帮助模型按主题精准选源）
  - `aliases`：支持的别名数组（无则返回 `[]`）
  - `tier`：`0 | 1 | 2`
  - `ready`：`boolean`
  - `detail`：就绪状态或缺失依赖说明（环境变量、二进制、本地服务，脱敏）

## 5. 文件改动清单

| 文件 | 变更说明 |
| :--- | :--- |
| `package.json` | `dependencies` 新增 `@modelcontextprotocol/server`，升级 `zod` 至 v4；`devDependencies` 新增 `@modelcontextprotocol/client`（测试专用）。保持仅暴露 `panseek` 单一 bin。 |
| `src/core/runner.ts` | 在 `RunOptions` 增加可选 `signal?: AbortSignal`，外部中止时联动 abort 所有在途 adapter，保持零 `node:*` 依赖。 |
| `src/core/config.ts`、`src/core/normalize.ts` | 验证并确保在 Zod v4 下类型检查与单测行为完全一致。 |
| `src/app.ts`（新增） | 无 Commander 依赖的共享应用层：定义轻量 `AppRuntime` 接口，提供 `loadAppConfig()`、`createPluginLoaderCache()`、`loadAppRegistry()`、`resolveExplicitSources()`、`resolveRequestedSources()`、`resolveSourceTimeoutsMs()`、`listSourceStatuses()` 与 `executeSearch()`，供 `src/cli.ts` 和 `src/mcp.ts` 平级复用。 |
| `src/mcp.ts`（新增） | 实现 `createPanseekMcpServer(runtime)`（构造 `McpServer` 并注册 `panseek_search` / `panseek_sources`）与 `runMcpServer(runtime, opts?)`（负责 `console` 重定向至 `stderr`、TTY 提示、调用 `serveStdio` 并启用 `legacy: "serve"` 与脱敏 `onerror`）。 |
| `src/cli.ts`（修改） | 复用 `src/app.ts`；新增显式 `panseek search <query>` 子命令（与根命令 `panseek <query>` 共享同一份搜索处理逻辑）；注册 `mcp` 子命令说明用于 `--help` 展示。 |
| `src/bin.ts`（修改） | 构造共享 `AppRuntime`；当 `argv[0] === "mcp"` 且未传 `-h`/`--help` 时直接调用 `runMcpServer(runtime)`，否则交由 `runCli(argv, cliPlatform)`。 |
| `tests/mcp.test.ts`（新增） | 基于 `InMemoryTransport` + `@modelcontextprotocol/client` 的纯离线测试，覆盖：`tools/list`（含 annotations）、`panseek_sources`（含 `only_ready`/`description`/`aliases`）、`panseek_search`（`md` 与 `json` 模式、全源失败 `isError: true`、空 `sources: []` 校验、未知源报错、非法日期窗口报错、敏感 Key 脱敏、`AbortSignal` 取消中止）、配置热重读与插件缓存、以及 `console` 隔离验证。 |
| `tests/cli.test.ts`（修改） | 补充 `panseek search <query>`（含搜索 `mcp`、`doctor`、`sources` 等同名关键词）及 `panseek mcp --help` 单测。 |
| `AGENTS.md`、`README.md`、`README.zh-CN.md` | 更新 CLI 子命令列表（含 `search` 与 `mcp`）并补充 `panseek mcp` 接入方式。 |

## 6. 客户端接入配置示例

- **推荐方式（通过 `npx`，无需硬编码本机路径）**：
  ```json
  {
    "mcpServers": {
      "panseek": {
        "command": "npx",
        "args": ["-y", "panseek", "mcp"]
      }
    }
  }
  ```
- **本地源码构建方式（开发或未发布版本，`pnpm build` 后）**：
  - 通用 MCP 客户端配置（Gemini Local MCP / Cursor / Codex 等）：
    ```json
    {
      "mcpServers": {
        "panseek": {
          "command": "node",
          "args": ["/path/to/panseek/dist/bin.js", "mcp"]
        }
      }
    }
    ```
  - **Claude Code**：
    ```bash
    claude mcp add panseek -- node /path/to/panseek/dist/bin.js mcp
    ```
    *（注：若客户端无法继承 shell `PATH`，将 `node` 替换为本机 `which node` 对应的绝对路径即可。）*

## 7. 验收标准

1. **全量校验通过**：
   ```bash
   pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm check:edge
   ```
2. **新规范（`2026-07-28`）stdio 冒烟通过**（验证 `server/discover` + `tools/list`，注意 `2026-07-28` `_meta` 需携带 `io.modelcontextprotocol/clientCapabilities`，且 `StdioServerTransport` 遇到 `stdin` 立即 EOF 会中止在途请求，因此管道需短暂保持打开直到响应返回）：
   ```bash
   (
     printf '%s\n' \
       '{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}' \
       '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
     sleep 0.5
   ) | node dist/bin.js mcp
   ```
3. **旧规范（`2025-11-25`）向下兼容冒烟通过**（验证 `initialize` + `notifications/initialized` + `tools/list` + `panseek_sources` 调用，确认 `stdout` 仅输出合法单行 JSON-RPC 响应，无日志污染）：
   ```bash
   (
     printf '%s\n' \
       '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"smoke","version":"0.1.0"}}}' \
       '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
       '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
       '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"panseek_sources","arguments":{"only_ready":true}}}'
     sleep 1
   ) | node dist/bin.js mcp
   ```
