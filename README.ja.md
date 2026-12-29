<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/banner-light.svg" />
  <img alt="panseek — 1つのコマンドで20プラットフォームを横断検索" src="./assets/banner-light.svg" width="100%" />
</picture>

<br />

**HN、Reddit、GitHub、arXiv、YouTube、Podcast、ニュース、Polymarket、Dev.to、Bluesky、X、TikTok、小紅書（Xiaohongshu）を1コマンドで並列検索。**  
*14ソースがAPIキー不要ですぐ使える · LLMなし · 誠実なソース別ステータス · Node &amp; Edge対応 TypeScript SDK*

<p>
  <a href="https://www.npmjs.com/package/panseek"><img alt="npm" src="https://img.shields.io/npm/v/panseek?style=flat-square" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" /></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-20%2B-339933?style=flat-square" />
  <img alt="14 Keyless Sources" src="https://img.shields.io/badge/keyless%20sources-14%20%2F%2020-0284C7?style=flat-square" />
  <img alt="Zero LLM and Telemetry" src="https://img.shields.io/badge/LLM%20%2F%20telemetry-zero-0F172A?style=flat-square" />
  <img alt="Edge-Safe Core" src="https://img.shields.io/badge/panseek%2Fcore-edge--safe-6366F1?style=flat-square" />
</p>

<p>
  <a href="./README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <strong>日本語</strong> · <a href="./README.ko.md">한국어</a> · <a href="./README.es.md">Español</a>
</p>

<p>
  <a href="#クイックスタート">クイックスタート</a> ·
  <a href="#なぜ-panseek-なのか">なぜ panseek か</a> ·
  <a href="#ユースケース">AIエージェント &amp; SDK</a> ·
  <a href="#cli-オプションと出力形式">CLIオプション</a> ·
  <a href="#20の組み込みソース">20のソース</a> ·
  <a href="#10行でプラグインを書く">プラグイン</a> ·
  <a href="#リファレンス">リファレンス</a>
</p>

</div>

---

<div align="center">
  <img alt="panseek CLI ターミナルデモ" src="./assets/demo.svg" width="100%" />
</div>

## クイックスタート

インストール不要・APIキー不要で14ソースをすぐに検索できます：

```bash
npx panseek "local llm"
```

現在の環境で利用可能なソースの確認や対話セットアップ：

```bash
panseek sources   # 全20ソースのTierと不足している要件を一覧表示
panseek doctor    # バイナリ・ローカルサービス・プラグイン・設定を診断（シークレット値は一切表示しません）
panseek setup     # Tier 1/2 認証情報の対話式セットアップ（TTY専用・オプトイン）
```

---

## なぜ panseek なのか

従来のマルチソース検索ツールは、最初から複数の有料APIキーを要求したり、特定のLLM要約を強制したり、上流エラーを空配列 `[]` に握りつぶしたりしがちです。**`panseek` はクリーンで誠実な検索パイプライン層に徹しています。**

| 機能・特徴 | **panseek** | 有料検索APIラッパー | LLM内蔵リサーチエージェント |
|---|---|---|---|
| **キー不要で使えるソース** | **14 / 20 ソースが完全無料・キー不要** | 0（事前に複数キーが必要） | 通常1〜2個の有料APIに依存 |
| **コア内のLLM** | **ゼロ** — 純粋な構造化データ、トークン消費なし | なし | 特定モデルに密結合 |
| **失敗時の誠実さ** | **10種類の明示的ステータス**（`rate-limited`, `skipped-unconfigured`, `partial`…）— 偽の `no-results` を返さない | 空配列 `[]` や例外になりがち | 情報欠落を隠したりハルシネーションが起きやすい |
| **Edge / Serverless対応** | **`panseek/core` は `node:*` インポートゼロ**（Workers / Vercel Edge対応） | Node専用 | サーバー/Python依存が重い |
| **拡張性** | **1ファイルのESMプラグイン** + `panseek adapter new` | クローズド / Fork必須 | 定型コードが多い |

---

## ユースケース

### 1. AIエージェントやシェルパイプラインに最新コンテキストを供給

Claude Code、Codex、Cursor、Gemini、Antigravity、OpenClaw、Hermes、RAGパイプライン、`jq` にそのまま渡せるクリーンな出力：

```bash
# 日付・スニペット・クロスソース重複統合 ("also in ...") 付きMarkdown
panseek "react compiler" --sources github,hn,reddit,arxiv --days 14 --format md

# ストリーミング可能なNDJSON（1行1ResultItem + 末尾に _meta サマリー行）
panseek "sqlite vector search" --format ndjson | jq -r 'select(.url) | "\(.source)\t\(.title)"'

# レポートのみファイルに書き出し（ステータス一覧はstderrへ出力）
panseek "mcp protocol" --format json --output report.json
```

### 2. TypeScriptライブラリとして組み込む（Node / Edge 両対応）

Node `20+` 向けのデュアルESMエントリポイントと完全な型定義を提供：

```ts
// Node標準エントリ — ~/.config/panseek/.env, config.json, プラグイン, PATHバイナリを自動読み込み
import { search } from "panseek";

const report = await search({
  query: "local llm",
  sources: ["github", "hn", "reddit", "arxiv"],
  days: 7,
  limit: 10,
});

console.log(report.results, report.sources);
```

```ts
// Edge / Cloudflare Workers / テスト向け — node:* インポート完全ゼロを自動保証
import { search } from "panseek/core";

const report = await search(
  { query: "local llm", sources: ["hackernews", "arxiv"], days: 7 },
  { fetch: globalThis.fetch, env: {} },
);
```

---

## CLI オプションと出力形式

### 検索フラグ

| フラグ | デフォルト | 説明 |
|---|---|---|
| `--sources <list>` | `defaultSources` または **準備完了の全ソース** | カンマ区切りのソース名またはエイリアス（例：`github,hn,arxiv`）。未指定かつ `defaultSources` 未設定の場合、実行環境で利用可能な全ソースを検索します（`yt-dlp` がある場合は `youtube` と `podcasts` も含まれます）。 |
| `--format <format>` | `table` | 出力形式：`table`、`md`、`json`、`ndjson`。 |
| `--limit <n>` | `20` | **ソースごと**の最大取得件数（合計ではありません）。 |
| `--depth <level>` | `default` | `quick` はコメント・返信・VTT字幕の補完をスキップしページ数を抑えます。`default` はページングと上位3件の補完のバランスを取ります。`deep` はさらに多くのページを取得します（Juejin/Bilibili は最大5ページ、StockTwits はより広いストリーム対象）。 |
| `--days <n>` | `30`（`arxiv`: `365`） | UTC両端含む直近 `N` 日間。日付フラグ未指定時、`arxiv` は `365` 日がデフォルトです。`--from`/`--to` とは排他です。 |
| `--from <YYYY-MM-DD> --to <YYYY-MM-DD>` | — | 明示的なUTC日付範囲（セット指定必須、`arxiv` の365日デフォルトを上書き）。 |
| `--output <file>` | `stdout` | レポートを `stdout` の代わりにファイルへ書き出します（`table`/`md` のステータスサマリーは `stderr` に出力されます）。 |
| `--timeout <seconds>` | `30`（`yt`/`pod`: `120`） | アダプター別タイムアウト秒数。優先順位：`--timeout` > `config.json` の `timeouts` > アダプターデフォルト（`youtube`/`podcasts` は `120s`、その他は `30s`）。全体バジェットは `120s` です。 |
| `--concurrency <n>` | `6` | 同時実行するアダプターの最大数。 |
| `--verbose` | `false` | マスク済みの診断ログを `stderr` に出力します。 |

### 出力形式の比較

| 形式 | `stdout` | `stderr` | 適した用途 |
|---|---|---|---|
| `table` | CJK表示幅対応の整列・切り詰めテーブル | `sources: ...` ステータスサマリー | ターミナルでの対話閲覧 |
| `md` | 日付・スニペット・クロスソース `also in ...` 付き Markdown | `sources: ...` ステータスサマリー | AIエージェント・プロンプト・メモ |
| `json` | 完全な `SearchReport` オブジェクト（`query`, `window`, `results`, `sources`, `meta`） | エラー / `--verbose` のみ | スクリプト・プログラム連携 |
| `ndjson` | 1行1 `ResultItem` JSON + 末尾に `_meta` サマリー行 | エラー / `--verbose` のみ | ストリーミング `jq` パイプライン |

> [!TIP]
> **低速ソースとパフォーマンスのヒント**
>
> **`youtube` (`yt`)** と **`podcasts` (`pod`)** は `yt-dlp` を呼び出して最大25件の動画ページを検査します（`default`/`deep` ではVTT字幕も取得）。デフォルトタイムアウトは `120s` で、通常 **30〜100秒** かかります（`github`、`hackernews`、`arxiv`、`news_rss`、`v2ex`、`juejin`、`bilibili` の **1〜5秒** に比べて大幅に遅くなります）。また、`SCRAPECREATORS_API_KEY` なしの `tiktok` (`tt`) / `instagram` (`ig`) キー不要フォールバック（Web探索 + `yt-dlp`）も時間がかかったりBotブロックに当たったりする場合があります。
>
> ```bash
> # 高速な技術・ニュース検索（yt-dlp ソースを除外）
> panseek "local llm" --sources github,hn,arxiv,news_rss --format md
>
> # ソース横断のクイックスキャン
> panseek "local llm" --depth quick --limit 5
>
> # YouTube とポッドキャストを明示指定（件数制限 + quick）
> panseek "local llm" --sources yt,pod --limit 5 --depth quick
> ```
>
> `~/.config/panseek/config.json` に高速なデフォルト設定を保存できます：
>
> ```json
> {
>   "defaultSources": ["github", "hn", "arxiv", "news_rss"],
>   "timeouts": { "youtube": 45, "podcasts": 45 }
> }
> ```

---

## 20の組み込みソース

エイリアス（`hn`, `gh`, `yt`, `pod`, `pm`, `news`, `dev`, `bsky`, `twitter`, `tt`, `xhs`, `st`, `v2`, `jj`, `bili`, `th`, `ig`）はどこでも利用可能です。未設定の Tier 1/2 ソースは必ず `skipped-unconfigured` を返し、偽の `no-results` にはしません。

### Tier 0 — キー不要（14ソース・すぐ利用可能）

| ソース | エイリアス | 検索方式 | オプション拡張 / 依存 |
|---|---|---|---|
| `web` | — | キー不要ラダー（Reddit向けBrave HTML / DDG / Startpage / 任意SearXNG） | `BRAVE_API_KEY`, `EXA_API_KEY`, `SERPER_API_KEY`, `PARALLEL_API_KEY`, `PANSEEK_SEARXNG_URL` |
| `hackernews` | `hn` | Algolia (`search` + `search_by_date`) + Firebase トップコメント | なし |
| `reddit` | — | キー不要Web探索 (`site:reddit.com`) + Arctic Shift アーカイブ補完 | なし |
| `github` | `gh` | GitHub Search API（リポジトリ・Issues・PR、関連度ベストマッチ順） | 任意 `GITHUB_TOKEN`（または `gh auth token`） |
| `arxiv` | — | arXiv Atom API（`export.arxiv.org`、フレーズ検索 + 関連度順、単語ANDフォールバック、デフォルト365日） | なし |
| `polymarket` | `pm` | Gamma API 予測市場・オッズ（クエリトークン関連度フィルタ付き） | なし |
| `news_rss` | `news`, `rss` | Google News RSS + Bing News RSS（並列統合、Bing はクエリ文字種に応じたロケール指定、リダイレクト展開、片側失敗時は `partial`） | なし |
| `devto` | `dev` | Forem 公開API（記事 + コメント） | なし |
| `youtube` | `yt` | ⏱ 低速（約 `30〜100s`、`120s` タイムアウト）— `yt-dlp` コンパクト `--print` メタデータ射影 + 上位3件のVTT字幕抽出 | `yt-dlp` バイナリ |
| `podcasts` | `pod` | ⏱ 低速（約 `30〜100s`、`120s` タイムアウト）— `yt-dlp` コンパクト `--print` メタデータ射影 + 上位3件のタイムスタンプ付きVTTハイライト | `yt-dlp` バイナリ |
| `stocktwits` | `st` | 公開シンボルストリーム + シンボル検索（金融トピック判定、Bullish/Bearish 感情集計） | なし |
| `v2ex` | `v2` | SOV2EX 全文検索 + V2EX 返信補完（関連度 + エンゲージメント混合ランキング） | なし |
| `juejin` | `jj` | Juejin 公開検索 + コメントAPI（関連度 + エンゲージメント混合ランキング） | なし |
| `bilibili` | `bili` | Bilibili 公開動画検索 + 返信API（`pubdate` 期間指定、関連度 + エンゲージメント混合ランキング） | なし |

### Tier 1 & Tier 2 — 無料アカウント / 任意認証・ローカルサービス（6ソース）

| ソース | Tier | エイリアス | 必要要件（いずれか1つ） |
|---|---|---|---|
| `bluesky` | 1 | `bsky` | `BSKY_HANDLE` + `BSKY_APP_PASSWORD`（任意 `BSKY_SERVICE`） |
| `x` | 2 | `twitter` | `X_BEARER_TOKEN` → `XAI_API_KEY` → `AUTH_TOKEN`+`CT0` → 明示的ブラウザCookie同意（`PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`、macOS/Linux） |
| `tiktok` | 2 | `tt` | `SCRAPECREATORS_API_KEY`、またはキー不要フォールバック（`site:tiktok.com` + `yt-dlp`） |
| `xiaohongshu` | 2 | `xhs` | ローカル `xiaohongshu-mcp` サービス（`http://localhost:18060`、任意 `XIAOHONGSHU_API_BASE`） |
| `threads` | 2 | `th` | `SCRAPECREATORS_API_KEY` または `THREADS_ACCESS_TOKEN`（公式Graph `keyword_search`） |
| `instagram` | 2 | `ig`, `reels` | `SCRAPECREATORS_API_KEY`、またはキー不要フォールバック（`site:instagram.com` + `yt-dlp`） |

---

## 10行でプラグインを書く

標準ESMモジュールを `~/.config/panseek/my-plugin.mjs` に配置します：

```js
export default {
  name: "my_plugin",
  displayName: "My Plugin",
  description: "カスタム検索ソース",
  tier: 0,
  requirements: {},
  async search(ctx) {
    const items = [{
      source: "my_plugin", id: "1",
      url: `https://example.com/?q=${encodeURIComponent(ctx.query)}`,
      title: `${ctx.query} の検索結果`, snippet: "カスタムプラグインからの結果です。", publishedAt: ctx.today,
    }];
    return { items, status: { source: "my_plugin", state: "ok", attempted: true, itemCount: 1 } };
  },
};
```

`~/.config/panseek/config.json` に登録すればすぐ検索できます：

```json
{ "plugins": ["./my-plugin.mjs"] }
```

```bash
panseek "typescript" --sources my_plugin
```

組み込みアダプターをコントリビュートする場合は、1コマンドで雛形・テスト・フィクスチャを生成できます：

```bash
panseek adapter new my_source
```

---

## リファレンス

<details>
<summary><strong>CLIサブコマンド・終了コード</strong></summary>

検索フラグと出力形式（`table`, `md`, `json`, `ndjson`）は上記の **[CLI オプションと出力形式](#cli-オプションと出力形式)** を参照してください。

```bash
panseek "query" [flags...]
panseek search "query" [flags...]   # 明示的な検索サブコマンド（mcp・doctor などの予約語検索に安全）
panseek mcp                         # ローカル stdio MCP サーバーを起動（2026-07-28 + 2025-11-25 互換）
panseek sources [--json]
panseek doctor [--json]
panseek setup [--sources list]
panseek auth <source>
panseek adapter new <name>
```

- **ローカル MCP サーバー（`panseek mcp`）**:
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
  読み取り専用の `panseek_search`（`md`/`json` 出力、デフォルト `limit: 10`）と `panseek_sources`（登録済みソース・説明・エイリアス・準備状態）を公開します。呼び出しごとに `~/.config/panseek/.env` と `config.json` を軽量リロードします。

- **終了コード**: `0`（1つ以上のソースが `ok`/`no-results`/`partial`、またはヘルプ・サブコマンド成功）、`2`（引数・設定・プラグインエラー）、`3`（全ソースが利用不可または失敗）。

</details>

<details>
<summary><strong>誠実なステータス一覧（全10種）</strong></summary>

| ステータス | 意味 |
|---|---|
| `ok` | 成功し、期間内の結果を1件以上取得 |
| `no-results` | 正常完了したが該当結果が0件 |
| `partial` | 一部結果を取得したが補完処理や検索ラダーが部分的に縮退 |
| `rate-limited` | HTTP 429 またはBot/CAPTCHAブロック（回避処理は行いません） |
| `auth-failed` | トークン/セッション無効または HTTP 401/403 |
| `unreachable` | ネットワーク障害・DNS/TLSエラー・HTTP 5xx |
| `timeout` | ソース別タイムアウトまたは全体バジェット超過 |
| `schema-drift` | 上流レスポンス形式（JSON/HTML/XML）の予期しない変化 |
| `skipped-unconfigured` | 必要な環境変数・バイナリ・ローカルサービスが未設定 |
| `error` | その他の予期しないエラー |

</details>

<details>
<summary><strong>設定レイヤー（<code>.env</code> と <code>config.json</code>）およびプライバシー原則</strong></summary>

- **シークレット層（`~/.config/panseek/.env`、権限 `0600`）**: `process.env` が `.env` より優先されます。有料Webバックエンドは `BRAVE_API_KEY` → `EXA_API_KEY` → `SERPER_API_KEY` → `PARALLEL_API_KEY` の順で自動選択されます。
- **アプリ設定層（`~/.config/panseek/config.json`、非シークレットのみ）**: `defaultSources`, `timeouts`, `webBackend`, `plugins`。
- **セキュリティ原則**: 読み取り専用・テレメトリゼロ・シークレット自動マスク（`redact()`）・XブラウザCookieは `PANSEEK_BROWSER_CONSENT=true` 明示時のみメモリ上で読み取り（ディスク・ログ書き込み一切なし）・CAPTCHA回避なし。

</details>

---

## 開発とコントリビューション

動作環境：**Node `20+`**、**`pnpm`**（Bun不使用）：

```bash
pnpm install
pnpm test        # 400+ オフラインフィクスチャ & 契約テスト（外部通信なし）
pnpm test:live   # 任意の手動ライブスモークテスト
pnpm typecheck   # strict tsc --noEmit
pnpm lint        # biome check .
pnpm build       # tsup -> dist/
pnpm check:edge  # dist/core のゼロ node:* / ゼロ全量 cheerio 検証
```

PR大歓迎です！30分でアダプターを追加する手順とレビューチェックリストは **[CONTRIBUTING.md](./CONTRIBUTING.md)**、変更履歴は **[CHANGELOG.md](./CHANGELOG.md)** をご覧ください。

## ライセンス

[MIT](./LICENSE)
