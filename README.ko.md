<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/banner-light.svg" />
  <img alt="panseek — 한 번의 호출로 20개 플랫폼 통합 검색" src="./assets/banner-light.svg" width="100%" />
</picture>

<br />

**단 한 줄의 명령으로 HN, Reddit, GitHub, arXiv, YouTube, 팟캐스트, 뉴스, Polymarket, Dev.to, Bluesky, X, TikTok, 샤오홍슈(Xiaohongshu)를 병렬 검색하세요.**  
*14개 소스 API 키 없이 바로 사용 · LLM 없음 · 정직한 소스별 상태 · Node &amp; Edge TypeScript SDK*

<p>
  <a href="https://www.npmjs.com/package/panseek"><img alt="npm" src="https://img.shields.io/npm/v/panseek?style=flat-square" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" /></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-20%2B-339933?style=flat-square" />
  <img alt="14 Keyless Sources" src="https://img.shields.io/badge/keyless%20sources-14%20%2F%2020-0284C7?style=flat-square" />
  <img alt="Zero LLM and Telemetry" src="https://img.shields.io/badge/LLM%20%2F%20telemetry-zero-0F172A?style=flat-square" />
  <img alt="Edge-Safe Core" src="https://img.shields.io/badge/panseek%2Fcore-edge--safe-6366F1?style=flat-square" />
</p>

<p>
  <a href="./README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.ja.md">日本語</a> · <strong>한국어</strong> · <a href="./README.es.md">Español</a>
</p>

<p>
  <a href="#빠른-시작">빠른 시작</a> ·
  <a href="#왜-panseek인가">왜 panseek인가</a> ·
  <a href="#주요-활용-사례">AI 에이전트 &amp; SDK</a> ·
  <a href="#20개-내장-소스">20개 소스</a> ·
  <a href="#10줄로-플러그인-만들기">플러그인</a> ·
  <a href="#레퍼런스">레퍼런스</a>
</p>

</div>

---

<div align="center">
  <img alt="panseek CLI 터미널 데모" src="./assets/demo.svg" width="100%" />
</div>

## 빠른 시작

설치도, API 키 설정도 필요 없이 14개 소스를 바로 검색할 수 있습니다:

```bash
npx panseek "local llm"
```

현재 환경에서 준비된 소스를 확인하고 필요 시 대화형으로 설정하세요:

```bash
panseek sources   # 20개 전체 소스의 Tier와 필요한 조건 확인
panseek doctor    # 바이너리, 로컬 서비스, 플러그인, 설정 진단 (시크릿 값은 절대 출력하지 않음)
panseek setup     # Tier 1/2 인증 정보 대화형 설정 마법사 (TTY 전용, 옵트인)
```

---

## 왜 panseek인가?

대부분의 멀티소스 검색 도구는 유료 API 키 여러 개를 먼저 요구하거나, 자체 LLM 요약을 강제하거나, 에러를 조용히 빈 배열 `[]`로 숨깁니다. **`panseek`은 가장 깔끔하고 정직한 검색 파이프라인 계층에 집중합니다.**

| 항목 | **panseek** | 유료 검색 API 래퍼 | LLM 내장 리서치 에이전트 |
|---|---|---|---|
| **API 키 없이 사용 가능** | **14 / 20개 소스 완전 무료·무키** | 0 (사전 키 발급 필수) | 보통 1~2개 유료 API 의존 |
| **코어 내 LLM 여부** | **없음** — 순수 구조화 데이터, 토큰 소모 0 | 없음 | 특정 모델에 강하게 결합 |
| **실패 투명성** | **10가지 명시적 상태** (`rate-limited`, `skipped-unconfigured`, `partial`…) — 가짜 `no-results` 없음 | 빈 배열 `[]` 반환 또는 중단 | 누락을 숨기거나 환각 발생 |
| **Edge / Serverless 지원** | **`panseek/core`는 `node:*` 임포트 0개** (Workers / Vercel Edge 지원) | Node 전용 | 서버/Python 의존성이 무거움 |
| **확장성** | **단일 파일 ESM 플러그인** + `panseek adapter new` | 폐쇄적 / 포크 필요 | 보일러플레이트 과다 |

---

## 주요 활용 사례

### 1. AI 에이전트와 셸 파이프라인에 최신 멀티플랫폼 컨텍스트 제공

Claude Code, Codex, Cursor, Gemini, Antigravity, OpenClaw, Hermes, RAG 파이프라인 또는 `jq`에 바로 연결하세요:

```bash
# 날짜, 스니펫, 크로스 소스 중복 표시("also in ...")가 포함된 깔끔한 Markdown
panseek "react compiler" --sources github,hn,reddit,arxiv --days 14 --format md

# 스트리밍 가능한 NDJSON (줄당 ResultItem 1개 + 마지막 _meta 요약 줄)
panseek "sqlite vector search" --format ndjson | jq -r 'select(.url) | "\(.source)\t\(.title)"'

# 결과만 파일로 저장 (상태 요약은 stderr에 유지)
panseek "mcp protocol" --format json --output report.json
```

### 2. TypeScript 라이브러리로 통합 (Node & Edge 지원)

Node `20+`용 듀얼 ESM 엔트리포인트와 완전한 TypeScript 타입을 제공합니다:

```ts
// Node 기본 엔트리 — ~/.config/panseek/.env, config.json, 플러그인, PATH 바이너리 자동 로드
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
// Edge / Cloudflare Workers / 격리 테스트 — node:* 임포트 0개 자동 검증
import { search } from "panseek/core";

const report = await search(
  { query: "local llm", sources: ["hackernews", "arxiv"], days: 7 },
  { fetch: globalThis.fetch, env: {} },
);
```

---

## 20개 내장 소스

짧은 별칭(`hn`, `gh`, `yt`, `pod`, `pm`, `news`, `dev`, `bsky`, `twitter`, `tt`, `xhs`, `st`, `v2`, `jj`, `bili`, `th`, `ig`)을 어디서나 사용할 수 있습니다. 미설정된 Tier 1/2 소스는 항상 `skipped-unconfigured`를 보고하며 절대 `no-results`로 위장하지 않습니다.

### Tier 0 — API 키 불필요 (14개 소스, 즉시 사용 가능)

| 소스 | 별칭 | 검색 방식 | 선택 업그레이드 / 의존성 |
|---|---|---|---|
| `web` | — | 무키 래더 (Reddit용 Brave HTML / DDG / Startpage / 선택 SearXNG) | `BRAVE_API_KEY`, `EXA_API_KEY`, `SERPER_API_KEY`, `PARALLEL_API_KEY`, `PANSEEK_SEARXNG_URL` |
| `hackernews` | `hn` | Algolia (`search` + `search_by_date`) + Firebase 인기 댓글 | 없음 |
| `reddit` | — | 무키 웹 탐색 (`site:reddit.com`) + Arctic Shift 아카이브 보강 | 없음 |
| `github` | `gh` | GitHub Search API (저장소, 이슈, PR) | 선택 `GITHUB_TOKEN` (또는 `gh auth token`) |
| `arxiv` | — | arXiv Atom API (`export.arxiv.org`, 구문 검색 + 관련도 정렬, 단어별 AND 폴백, 기본 365일 조회) | 없음 |
| `polymarket` | `pm` | Gamma API 예측 시장 및 배당률 | 없음 |
| `news_rss` | `news`, `rss` | Google News RSS + Bing News RSS (병렬 조회·병합, Bing 리디렉션 해제, 한쪽 실패 시 `partial`) | 없음 |
| `devto` | `dev` | Forem 공개 API 아티클 및 댓글 | 없음 |
| `youtube` | `yt` | `yt-dlp` 영상 검색 + VTT 자막 추출 | `yt-dlp` 바이너리 |
| `podcasts` | `pod` | `yt-dlp` 장편 팟캐스트 검색 + 타임스탬프 VTT 하이라이트 | `yt-dlp` 바이너리 |
| `stocktwits` | `st` | 공개 심볼 스트림 + 심볼 검색 (금융 주제 게이트, Bullish/Bearish 감정 집계) | 없음 |
| `v2ex` | `v2` | SOV2EX 전체 텍스트 검색 + V2EX 답글 보강 | 없음 |
| `juejin` | `jj` | Juejin 공개 검색 + 댓글 API (참여도 혼합 점수 순) | 없음 |
| `bilibili` | `bili` | Bilibili 공개 영상 검색 + 답글 API (`pubdate` 기간 지정) | 없음 |

### Tier 1 & Tier 2 — 무료 계정 / 선택 인증 · 로컬 서비스 (6개 소스)

| 소스 | Tier | 별칭 | 필요 조건 (하나 이상 충족) |
|---|---|---|---|
| `bluesky` | 1 | `bsky` | `BSKY_HANDLE` + `BSKY_APP_PASSWORD` (선택 `BSKY_SERVICE`) |
| `x` | 2 | `twitter` | `X_BEARER_TOKEN` → `XAI_API_KEY` → `AUTH_TOKEN`+`CT0` → 명시적 브라우저 쿠키 동의 (`PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`, macOS/Linux) |
| `tiktok` | 2 | `tt` | `SCRAPECREATORS_API_KEY`, 또는 무키 폴백 (`site:tiktok.com` + `yt-dlp`) |
| `xiaohongshu` | 2 | `xhs` | 로컬 `xiaohongshu-mcp` 서비스 (`http://localhost:18060`, 선택 `XIAOHONGSHU_API_BASE`) |
| `threads` | 2 | `th` | `SCRAPECREATORS_API_KEY` 또는 `THREADS_ACCESS_TOKEN` (공식 Graph `keyword_search`) |
| `instagram` | 2 | `ig`, `reels` | `SCRAPECREATORS_API_KEY`, 또는 무키 폴백 (`site:instagram.com` + `yt-dlp`) |

---

## 10줄로 플러그인 만들기

표준 ESM 모듈을 `~/.config/panseek/my-plugin.mjs`에 저장하세요:

```js
export default {
  name: "my_plugin",
  displayName: "My Plugin",
  description: "커스텀 검색 소스",
  tier: 0,
  requirements: {},
  async search(ctx) {
    const items = [{
      source: "my_plugin", id: "1",
      url: `https://example.com/?q=${encodeURIComponent(ctx.query)}`,
      title: `${ctx.query} 검색 결과`, snippet: "커스텀 플러그인에서 반환됨.", publishedAt: ctx.today,
    }];
    return { items, status: { source: "my_plugin", state: "ok", attempted: true, itemCount: 1 } };
  },
};
```

`~/.config/panseek/config.json`에 등록하면 바로 검색할 수 있습니다:

```json
{ "plugins": ["./my-plugin.mjs"] }
```

```bash
panseek "typescript" --sources my_plugin
```

내장 어댑터를 기여하고 싶다면 명령어 하나로 어댑터·테스트·픽스처를 생성할 수 있습니다:

```bash
panseek adapter new my_source
```

---

## 레퍼런스

<details>
<summary><strong>CLI 명령, 플래그, 출력 형식 및 종료 코드</strong></summary>

```bash
panseek "query" [--sources web,hackernews] [--days 30] [--from YYYY-MM-DD --to YYYY-MM-DD]
                [--limit 20] [--depth quick|default|deep]
                [--format table|md|json|ndjson] [--output FILE]
                [--timeout 30] [--concurrency 6] [--verbose]
panseek sources [--json]
panseek doctor [--json]
panseek setup [--sources list]
panseek auth <source>
panseek adapter new <name>
```

- **시간 범위**: 기본값은 최근 30일(UTC 양 끝 포함). 날짜 플래그를 지정하지 않으면 `arxiv`는 기본 365일 조회를 사용하며, 명시적인 `--days`나 `--from/--to`가 항상 우선합니다. `--days`와 `--from/--to`는 함께 쓸 수 없으며 `--from`과 `--to`는 쌍으로 지정해야 합니다.
- **출력 형식**: `table`(기본), `md`, `json`(전체 `SearchReport`), `ndjson`(줄당 1개 항목 + 마지막 `_meta` 요약).
- **종료 코드**: `0`(최소 1개 소스가 `ok`/`no-results`/`partial` 또는 서브커맨드 성공), `2`(사용법·설정·플러그인 오류), `3`(모든 요청 소스 실패 또는 사용 불가).

</details>

<details>
<summary><strong>정직한 상태 코드 (10가지)</strong></summary>

| 상태 | 의미 |
|---|---|
| `ok` | 요청 성공 및 기간 내 결과 1건 이상 반환 |
| `no-results` | 요청이 정상 완료되었으며 일치하는 결과 0건 |
| `partial` | 일부 결과를 반환했으나 보강 단계 또는 검색 래더가 일부 저하됨 |
| `rate-limited` | HTTP 429 또는 봇/CAPTCHA 차단 (우회 시도 없음) |
| `auth-failed` | 토큰/세션 오류 또는 HTTP 401/403 |
| `unreachable` | 네트워크 오류, DNS/TLS 실패 또는 HTTP 5xx |
| `timeout` | 소스별 타임아웃 또는 전체 실행 예산 초과 |
| `schema-drift` | 업스트림 JSON/HTML/XML 응답 구조 변경 |
| `skipped-unconfigured` | 필요한 환경 변수, 바이너리 또는 로컬 서비스 미설정 |
| `error` | 기타 예기치 못한 오류 |

</details>

<details>
<summary><strong>설정 계층 (<code>.env</code> vs <code>config.json</code>) 및 보안·프라이버시 원칙</strong></summary>

- **시크릿 계층 (`~/.config/panseek/.env`, 권한 `0600`)**: `process.env`가 `.env`보다 우선합니다. 유료 웹 백엔드는 `BRAVE_API_KEY` → `EXA_API_KEY` → `SERPER_API_KEY` → `PARALLEL_API_KEY` 순으로 자동 선택됩니다.
- **앱 설정 계층 (`~/.config/panseek/config.json`, 비시크릿 전용)**: `defaultSources`, `timeouts`, `webBackend`, `plugins`.
- **보안 원칙**: 읽기 전용 · 텔레메트리 없음 · 시크릿 자동 마스킹(`redact()`) · X 브라우저 쿠키는 `PANSEEK_BROWSER_CONSENT=true` 명시 시에만 메모리에서 읽기(디스크/로그 기록 금지) · CAPTCHA 우회 없음.

</details>

---

## 개발 및 기여

요구 사항: **Node `20+`**, **`pnpm`** (Bun 미사용):

```bash
pnpm install
pnpm test        # 300+ 오프라인 픽스처 및 계약 테스트 (실제 네트워크 호출 없음)
pnpm test:live   # 선택적 수동 라이브 스모크 테스트
pnpm typecheck   # strict tsc --noEmit
pnpm lint        # biome check .
pnpm build       # tsup -> dist/
pnpm check:edge  # dist/core 내 node:* 및 전체 cheerio 임포트 0건 검증
```

기여를 환영합니다! 30분 어댑터 추가 가이드와 PR 체크리스트는 **[CONTRIBUTING.md](./CONTRIBUTING.md)**, 변경 이력은 **[CHANGELOG.md](./CHANGELOG.md)**를 참고해 주세요.

## 라이선스

[MIT](./LICENSE)
