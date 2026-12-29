<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/banner-light.svg" />
  <img alt="panseek — Busca en 20 plataformas con una sola llamada" src="./assets/banner-light.svg" width="100%" />
</picture>

<br />

**Un solo comando para buscar en HN, Reddit, GitHub, arXiv, YouTube, Podcasts, Noticias, Polymarket, Dev.to, Bluesky, X, TikTok y Xiaohongshu.**  
*14 fuentes sin claves API · Cero LLM · Estados honestos por fuente · SDK TypeScript para Node y Edge*

<p>
  <a href="https://www.npmjs.com/package/panseek"><img alt="npm" src="https://img.shields.io/npm/v/panseek?style=flat-square" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" /></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-20%2B-339933?style=flat-square" />
  <img alt="14 Keyless Sources" src="https://img.shields.io/badge/keyless%20sources-14%20%2F%2020-0284C7?style=flat-square" />
  <img alt="Zero LLM and Telemetry" src="https://img.shields.io/badge/LLM%20%2F%20telemetry-zero-0F172A?style=flat-square" />
  <img alt="Edge-Safe Core" src="https://img.shields.io/badge/panseek%2Fcore-edge--safe-6366F1?style=flat-square" />
</p>

<p>
  <a href="./README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a> · <strong>Español</strong>
</p>

<p>
  <a href="#inicio-rápido">Inicio rápido</a> ·
  <a href="#por-qué-panseek">Por qué panseek</a> ·
  <a href="#casos-de-uso">Agentes IA y SDK</a> ·
  <a href="#opciones-cli-y-formatos-de-salida">Opciones CLI</a> ·
  <a href="#20-fuentes-integradas">20 Fuentes</a> ·
  <a href="#crea-un-plugin-en-10-líneas">Plugins</a> ·
  <a href="#referencia">Referencia</a>
</p>

</div>

---

<div align="center">
  <img alt="Demostración de terminal de panseek CLI" src="./assets/demo.svg" width="100%" />
</div>

## Inicio rápido

Sin instalación ni claves API necesarias para 14 fuentes listas para usar:

```bash
npx panseek "local llm"
```

Comprueba qué fuentes están listas en tu máquina ahora mismo:

```bash
panseek sources   # lista las 20 fuentes, niveles y requisitos faltantes
panseek doctor    # diagnostica binarios, servicios locales, plugins y configuración (nunca imprime secretos)
panseek setup     # asistente interactivo opcional para credenciales Tier 1/2 (solo TTY)
```

---

## ¿Por qué panseek?

La mayoría de las herramientas de búsqueda multifuente te exigen múltiples API keys de pago desde el inicio, acoplan un LLM para resumir por ti o esconden los fallos devolviendo un `[]` vacío. **`panseek` es la capa de recuperación limpia y honesta debajo de tus agentes y scripts.**

| Capacidad | **panseek** | Wrappers de APIs de pago | Agentes con LLM integrado |
|---|---|---|---|
| **Fuentes sin API key listas al instante** | **14 / 20 gratis y sin claves** | 0 (claves obligatorias) | Normalmente 1–2 APIs de pago |
| **LLM en el núcleo** | **Ninguno** — datos estructurados puros, cero gasto de tokens | Ninguno | Acoplado a modelos concretos |
| **Honestidad ante fallos** | **10 estados explícitos** (`rate-limited`, `skipped-unconfigured`, `partial`…) — nunca finge `no-results` | Suele devolver `[]` o lanzar error | Oculta huecos o alucina |
| **Soporte Edge y Serverless** | **`panseek/core` tiene cero imports `node:*`** (Workers / Vercel Edge) | Solo Node | Dependencias pesadas de servidor/Python |
| **Extensibilidad** | **Plugins ESM en 1 archivo** + `panseek adapter new` | Cerrado / requiere fork | Mucho código repetitivo |

---

## Casos de uso

### 1. Alimenta tu Agente de IA o Pipelines de Shell con Contexto Reciente

Envía Markdown limpio o NDJSON en streaming directamente a Claude Code, Codex, Cursor, Gemini, Antigravity, OpenClaw, Hermes, pipelines RAG o `jq`:

```bash
# Markdown limpio con fechas, fragmentos y deduplicación entre fuentes ("also in ...")
panseek "react compiler" --sources github,hn,reddit,arxiv --days 14 --format md

# NDJSON en streaming (un ResultItem por línea + línea final _meta)
panseek "sqlite vector search" --format ndjson | jq -r 'select(.url) | "\(.source)\t\(.title)"'

# Escribe el informe exclusivamente a un archivo (el resumen de estados queda en stderr)
panseek "mcp protocol" --format json --output report.json
```

### 2. Úsalo como librería TypeScript en Node o Edge

`panseek` publica puntos de entrada ESM duales (Node `20+`) con tipos completos:

```ts
// Entrada Node por defecto — carga ~/.config/panseek/.env, config.json, plugins y binarios en PATH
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
// Edge / Cloudflare Workers / Tests aislados — garantizado con cero imports `node:*`
import { search } from "panseek/core";

const report = await search(
  { query: "local llm", sources: ["hackernews", "arxiv"], days: 7 },
  { fetch: globalThis.fetch, env: {} },
);
```

---

## Opciones CLI y formatos de salida

### Flags de búsqueda

| Flag | Por defecto | Descripción |
|---|---|---|
| `--sources <list>` | `defaultSources` o **todas las fuentes listas** | Lista separada por comas de fuentes o alias (p. ej. `github,hn,arxiv`). Si se omite y no hay `defaultSources`, ejecuta todas las fuentes listas en tu equipo — incluyendo `youtube` y `podcasts` si `yt-dlp` está instalado. |
| `--format <format>` | `table` | Formato de salida: `table`, `md`, `json` o `ndjson`. |
| `--limit <n>` | `20` | Máximo de resultados **por fuente** (no total). |
| `--depth <level>` | `default` | `quick` omite comentarios, respuestas y subtítulos VTT y consulta menos páginas; `default` equilibra paginación y enriquecimiento top-3; `deep` consulta más páginas (hasta 5 en Juejin/Bilibili y objetivos de stream mayores en StockTwits). |
| `--days <n>` | `30` (`arxiv`: `365`) | Últimos `N` días en UTC (inclusivo). Sin flags de fecha, `arxiv` usa `365` días por defecto. Mutuamente excluyente con `--from`/`--to`. |
| `--from <YYYY-MM-DD> --to <YYYY-MM-DD>` | — | Ventana de fechas UTC explícita (deben pasarse juntos; sobrescribe los 365 días por defecto de `arxiv`). |
| `--output <file>` | `stdout` | Escribe el informe formateado en un archivo en lugar de `stdout` (el resumen de estados de `table`/`md` sigue saliendo por `stderr`). |
| `--timeout <seconds>` | `30` (`yt`/`pod`: `120`) | Timeout por adaptador en segundos. Prioridad: `--timeout` > `timeouts` en `config.json` > valor por defecto del adaptador (`120s` para `youtube`/`podcasts`, `30s` para los demás). Presupuesto global: `120s`. |
| `--concurrency <n>` | `6` | Máximo de adaptadores ejecutándose en paralelo. |
| `--verbose` | `false` | Imprime logs de diagnóstico redactados en `stderr`. |

### Formatos de salida

| Formato | `stdout` | `stderr` | Mejor para |
|---|---|---|---|
| `table` | Columnas alineadas con ancho de pantalla y truncado compatible con CJK | Resumen `sources: ...` | Exploración en terminal |
| `md` | Informe Markdown con fechas, extractos y notas `also in ...` | Resumen `sources: ...` | Agentes de IA, prompts y notas |
| `json` | Objeto `SearchReport` completo (`query`, `window`, `results`, `sources`, `meta`) | Solo errores / `--verbose` | Scripts y APIs |
| `ndjson` | Un objeto JSON `ResultItem` por línea + línea final `_meta` | Solo errores / `--verbose` | Pipelines en streaming con `jq` |

> [!TIP]
> **Fuentes lentas y consejos de rendimiento**
>
> **`youtube` (`yt`)** y **`podcasts` (`pod`)** invocan `yt-dlp` para inspeccionar hasta 25 páginas de video (más subtítulos VTT en `default`/`deep`). Tienen un timeout por defecto de `120s` y suelen tardar **30–100s**, frente a **1–5s** de las fuentes API/RSS directas (`github`, `hackernews`, `arxiv`, `news_rss`, `v2ex`, `juejin`, `bilibili`). Los respaldos sin clave de `tiktok` (`tt`) e `instagram` (`ig`) (descubrimiento web + `yt-dlp` sin `SCRAPECREATORS_API_KEY`) también pueden ser más lentos o toparse con bloqueos anti-bot.
>
> ```bash
> # Búsqueda rápida de tecnología y noticias (sin fuentes yt-dlp)
> panseek "local llm" --sources github,hn,arxiv,news_rss --format md
>
> # Escaneo rápido entre fuentes
> panseek "local llm" --depth quick --limit 5
>
> # Incluir YouTube y Podcasts explícitamente con límite reducido
> panseek "local llm" --sources yt,pod --limit 5 --depth quick
> ```
>
> Guarda tus valores rápidos por defecto en `~/.config/panseek/config.json`:
>
> ```json
> {
>   "defaultSources": ["github", "hn", "arxiv", "news_rss"],
>   "timeouts": { "youtube": 45, "podcasts": 45 }
> }
> ```

---

## 20 fuentes integradas

Los alias funcionan en todas partes (`hn`, `gh`, `yt`, `pod`, `pm`, `news`, `dev`, `bsky`, `twitter`, `tt`, `xhs`, `st`, `v2`, `jj`, `bili`, `th`, `ig`). Las fuentes Tier 1/2 sin configurar siempre reportan `skipped-unconfigured` — nunca un falso `no-results`.

### Tier 0 — Sin API key (14 fuentes listas para usar)

| Fuente | Alias | Mecanismo de búsqueda | Mejora opcional / dependencia |
|---|---|---|---|
| `web` | — | Escalera sin clave (Brave HTML para Reddit, DDG, Startpage, SearXNG opcional) | `BRAVE_API_KEY`, `EXA_API_KEY`, `SERPER_API_KEY`, `PARALLEL_API_KEY`, `PANSEEK_SEARXNG_URL` |
| `hackernews` | `hn` | Algolia (`search` + `search_by_date`) + comentarios principales en Firebase | Ninguna |
| `reddit` | — | Descubrimiento web sin clave (`site:reddit.com`) + enriquecimiento en Arctic Shift | Ninguna |
| `github` | `gh` | GitHub Search API (relevancia *best-match* en repositorios, issues y PRs) | `GITHUB_TOKEN` opcional (o `gh auth token`) |
| `arxiv` | — | arXiv Atom API (`export.arxiv.org`, frase exacta + orden por relevancia, respaldo AND por término, ventana por defecto de 365 días) | Ninguna |
| `polymarket` | `pm` | Gamma API de mercados de predicción y probabilidades (con filtro de relevancia por tokens) | Ninguna |
| `news_rss` | `news`, `rss` | Google News RSS + Bing News RSS (fusión concurrente, locale de Bing según script de la consulta, desenrollado de enlaces Bing y `partial` honesto) | Ninguna |
| `devto` | `dev` | API pública de Forem (artículos y comentarios) | Ninguna |
| `youtube` | `yt` | ⏱ Lento (`~30–100s`, timeout `120s`) — proyección compacta `yt-dlp --print` + subtítulos VTT top-3 | Binario `yt-dlp` |
| `podcasts` | `pod` | ⏱ Lento (`~30–100s`, timeout `120s`) — proyección compacta `yt-dlp --print` + destacados VTT con marca de tiempo top-3 | Binario `yt-dlp` |
| `stocktwits` | `st` | Stream público de símbolos + búsqueda de símbolos (filtro financiero, sentimiento Bullish/Bearish) | Ninguna |
| `v2ex` | `v2` | Búsqueda full-text en SOV2EX + respuestas de V2EX (ranking mixto relevancia + engagement) | Ninguna |
| `juejin` | `jj` | Búsqueda pública de Juejin + API de comentarios (ranking mixto relevancia + engagement) | Ninguna |
| `bilibili` | `bili` | Búsqueda pública de videos de Bilibili + API de respuestas (`pubdate` por ventana, ranking mixto relevancia + engagement) | Ninguna |

### Tier 1 y Tier 2 — Cuenta gratuita / Credenciales opcionales (6 fuentes)

| Fuente | Tier | Alias | Requisitos (basta una vía) |
|---|---|---|---|
| `bluesky` | 1 | `bsky` | `BSKY_HANDLE` + `BSKY_APP_PASSWORD` (`BSKY_SERVICE` opcional) |
| `x` | 2 | `twitter` | `X_BEARER_TOKEN` → `XAI_API_KEY` → `AUTH_TOKEN`+`CT0` → consentimiento explícito de cookies del navegador (`PANSEEK_BROWSER_CONSENT=true` + `PANSEEK_FROM_BROWSER=<browser>`, macOS/Linux) |
| `tiktok` | 2 | `tt` | `SCRAPECREATORS_API_KEY`, o respaldo sin clave (`site:tiktok.com` + `yt-dlp`) |
| `xiaohongshu` | 2 | `xhs` | Servicio local `xiaohongshu-mcp` (`http://localhost:18060`, `XIAOHONGSHU_API_BASE` opcional) |
| `threads` | 2 | `th` | `SCRAPECREATORS_API_KEY` o `THREADS_ACCESS_TOKEN` (Graph oficial `keyword_search`) |
| `instagram` | 2 | `ig`, `reels` | `SCRAPECREATORS_API_KEY`, o respaldo sin clave (`site:instagram.com` + `yt-dlp`) |

---

## Crea un plugin en 10 líneas

Guarda cualquier módulo ESM estándar en `~/.config/panseek/my-plugin.mjs`:

```js
export default {
  name: "my_plugin",
  displayName: "My Plugin",
  description: "Fuente de búsqueda personalizada",
  tier: 0,
  requirements: {},
  async search(ctx) {
    const items = [{
      source: "my_plugin", id: "1",
      url: `https://example.com/?q=${encodeURIComponent(ctx.query)}`,
      title: `Resultado para ${ctx.query}`, snippet: "Devuelto por un plugin personalizado.", publishedAt: ctx.today,
    }];
    return { items, status: { source: "my_plugin", state: "ok", attempted: true, itemCount: 1 } };
  },
};
```

Regístralo en `~/.config/panseek/config.json` y úsalo al instante:

```json
{ "plugins": ["./my-plugin.mjs"] }
```

```bash
panseek "typescript" --sources my_plugin
```

¿Prefieres contribuir un adaptador integrado? Genera el adaptador, el test y el fixture JSON con un comando:

```bash
panseek adapter new my_source
```

---

## Referencia

<details>
<summary><strong>Subcomandos CLI y códigos de salida</strong></summary>

Para consultar los flags de búsqueda y formatos de salida (`table`, `md`, `json`, `ndjson`), revisa **[Opciones CLI y formatos de salida](#opciones-cli-y-formatos-de-salida)** más arriba.

```bash
panseek "query" [flags...]
panseek search "query" [flags...]   # forma explícita (segura para palabras reservadas como "mcp" o "doctor")
panseek mcp                         # inicia servidor MCP local por stdio (compatible con 2026-07-28 y 2025-11-25)
panseek sources [--json]
panseek doctor [--json]
panseek setup [--sources list]
panseek auth <source>
panseek adapter new <name>
```

- **Servidor MCP local (`panseek mcp`)**:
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
  Expone `panseek_search` (búsqueda multifuente de solo lectura con salida `md`/`json` y `limit: 10` por defecto) y `panseek_sources` (fuentes registradas, descripciones, alias y disponibilidad). Recarga `~/.config/panseek/.env` y `config.json` en cada llamada.

- **Códigos de salida**: `0` (al menos una fuente en `ok`, `no-results` o `partial`, o subcomandos exitosos), `2` (error de uso, configuración o plugin), `3` (todas las fuentes solicitadas fallaron o no están disponibles).

</details>

<details>
<summary><strong>Vocabulario honesto de estados (10 estados)</strong></summary>

| Estado | Significado |
|---|---|
| `ok` | Éxito con ≥ 1 resultado dentro de la ventana temporal |
| `no-results` | Éxito limpio con 0 coincidencias |
| `partial` | Se devolvieron resultados parciales pero falló el enriquecimiento o un nivel de respaldo |
| `rate-limited` | HTTP 429 o bloqueo CAPTCHA/anti-bot (nunca se elude) |
| `auth-failed` | Token/sesión inválidos o HTTP 401/403 |
| `unreachable` | Error de red, DNS/TLS o HTTP 5xx |
| `timeout` | Se agotó el tiempo límite por fuente o el presupuesto global |
| `schema-drift` | Cambio inesperado en la estructura JSON/HTML/XML del proveedor |
| `skipped-unconfigured` | Falta variable de entorno, binario o servicio local requerido |
| `error` | Otro error inesperado |

</details>

<details>
<summary><strong>Capas de configuración (<code>.env</code> y <code>config.json</code>) y principios de privacidad</strong></summary>

- **Credenciales (`~/.config/panseek/.env`, modo `0600`)**: `process.env` tiene prioridad sobre `.env`. Los backends web de pago se seleccionan automáticamente en orden `BRAVE_API_KEY` → `EXA_API_KEY` → `SERPER_API_KEY` → `PARALLEL_API_KEY`.
- **Configuración estructurada (`~/.config/panseek/config.json`, sin secretos)**: `defaultSources`, `timeouts`, `webBackend`, `plugins`.
- **Seguridad y privacidad**: Solo lectura · cero telemetría · redacción automática de secretos (`redact()`) · cookies de navegador para X solo en memoria tras consentimiento explícito `PANSEEK_BROWSER_CONSENT=true` · sin evasión de CAPTCHA.

</details>

---

## Desarrollo y contribuciones

Requiere **Node `20+`** y **`pnpm`**:

```bash
pnpm install
pnpm test        # 400+ tests offline con fixtures y contratos (cero tráfico de red)
pnpm test:live   # pruebas manuales opcionales contra endpoints públicos
pnpm typecheck   # tsc --noEmit estricto
pnpm lint        # biome check .
pnpm build       # tsup -> dist/
pnpm check:edge  # verifica cero imports node:* o cheerio completo en dist/core
```

¡Las contribuciones son bienvenidas! Consulta **[CONTRIBUTING.md](./CONTRIBUTING.md)** para la guía de 30 minutos para añadir adaptadores y **[CHANGELOG.md](./CHANGELOG.md)** para el historial de versiones.

## Licencia

[MIT](./LICENSE)
