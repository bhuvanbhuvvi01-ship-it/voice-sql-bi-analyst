# Vox — voice-first SQL & BI analyst

[![CI](https://github.com/bhuvanbhuvvi01-ship-it/voice-sql-bi-analyst/actions/workflows/ci.yml/badge.svg)](https://github.com/bhuvanbhuvvi01-ship-it/voice-sql-bi-analyst/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-8-646cff?logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind-4-06b6d4?logo=tailwindcss&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169e1?logo=postgresql&logoColor=white)
![Drizzle](https://img.shields.io/badge/Drizzle-ORM-c5f74f?logo=drizzle&logoColor=black)
![Docker](https://img.shields.io/badge/Docker-ready-2496ed?logo=docker&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

**Ask your data out loud.** Vox turns a spoken (or typed) business question into a single,
read-only PostgreSQL query, proves it is safe with a real SQL parser, runs it under a read-only
role with a timeout, masks PII, picks the right chart, and reads the answer back to you.

It works **without any API key**: the default NL→SQL engine is an offline semantic parser built
on the introspected schema, scoring **60/60 (100%)** on a result-checked evaluation set. An
OpenAI-compatible adapter (OpenAI, vLLM, Ollama, LM Studio, …) plugs into the same interface,
and its output goes through exactly the same guard.

![Asking a question by voice: live transcript while listening](docs/screenshots/listening-dark.png)

| Question → SQL → auto chart | Explain-the-SQL panel |
| --- | --- |
| ![Line chart answer](docs/screenshots/ask-line-light.png) | ![SQL and explanation](docs/screenshots/sql-explain-light.png) |
| ![Bar chart in dark mode](docs/screenshots/ask-bar-dark.png) | ![Editable chart config with series](docs/screenshots/chart-editor-light.png) |
| ![Live dashboard](docs/screenshots/dashboard-light.png) | ![PII masked for a viewer](docs/screenshots/masked-table-dark.png) |

More: [KPI answer](docs/screenshots/kpi-dark.png) · [dashboard (dark)](docs/screenshots/dashboard-dark.png) ·
[schema explorer](docs/screenshots/schema-dark.png) · [history](docs/screenshots/history-dark.png) ·
[admin settings](docs/screenshots/settings-light.png) · [mobile](docs/screenshots/mobile-dark.png) ·
[sign-in](docs/screenshots/login-light.png)

---

## Features

**Voice**
- Web Speech API recognition with **interim results** streamed into a live transcript, an animated
  listening state, and automatic submission when you stop talking.
- Microphone permission tracking (Permissions API) with clear messages for *blocked*, *no speech*,
  *no microphone* and *network* errors; cancel discards what was heard.
- **Graceful fallback**: where `SpeechRecognition` is missing (e.g. Firefox) the mic is disabled
  with an explanation and the typed input does everything.
- Answers are summarised in one sentence ("Home & Kitchen leads revenue with $138 thousand (24% of
  the total)…") and spoken with `SpeechSynthesis`; toggle "Speak answers" any time.

**NL → SQL (offline, no keys)**
- Lexicon from table/column names, **sampled low-cardinality values** (countries, categories,
  statuses…), a configurable semantic model and admin-defined synonyms; fuzzy matching (Damerau
  distance) for misheard words ("reveneu by catagory"), speech slips ("revenue *buy* month").
- Aggregates (count / sum / avg / min / max / count-distinct / percentages), grouping with
  *by / per / for each / across / X-wise*, multiple dimensions, *mobile vs online* comparisons.
- Time: *in 2025*, *in March*, *Q1 2025*, *last 30 days*, *last month*, *this quarter*, *YTD*,
  *since June 2025*, *between Jan and Mar 2025*, *yesterday*; grains by day/week/month/quarter/year.
- Filters: values, negation (*excluding cancelled*), comparisons (*over $500*, *at least 3*,
  *between 100 and 200*), quoted text (*customers named "Smith"*), HAVING (*customers with more
  than 20 orders*, *customers who spent more than 5000*).
- Ranking: top-N / bottom-N, superlatives (*which region has the highest revenue*), adjectives
  (*most expensive*, *10 most recent*), nested averages (*average number of orders per customer*).
- **Join planning over the FK graph** with **fan-out-safe grain selection**: "revenue by category"
  is summed from line items, "revenue by region" from orders — never double counted.

**Guardrails** (see [below](#how-the-guardrails-work))
- Real PostgreSQL grammar (`pgsql-ast-parser`), single SELECT, allow-listed tables/columns/functions,
  no DML/DDL/CTE-DML/locking/side-effect functions, canonical SQL execution, outer LIMIT,
  READ ONLY transaction + `statement_timeout` + dedicated read-only role, PII masking by policy.

**BI**
- Auto chart from result shape (KPI, line, multi-series line, bar, scatter, table) with an
  **editable chart config** (type, x, values, series; plus area and donut).
- Explain-the-SQL panel: how the question was understood + clause-by-clause description of the SQL,
  copy, and **edit & re-run** (analysts) through the same guard.
- Query history (including rejected queries), saved questions, live dashboards (half/full width
  tiles re-run with the viewer's masking), schema explorer, admin settings.

**Platform**
- RBAC: **ADMIN** (first user) › **ANALYST** (hand-written SQL, save, dashboards) › **VIEWER**
  (ask, view). JWT in an httpOnly SameSite cookie; strict Zod validation; structured JSON errors.
- Rate limiting with real 429s per route group: global, auth (per IP), query execution (per user).
- Responsive minimalist UI, dark/light/system themes, skeletons, empty states, toasts.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (React + Vite)"]
    MIC["Mic button<br/>SpeechRecognition<br/>(interim results)"]
    UI["Answer card<br/>charts · table · SQL panel"]
    TTS["SpeechSynthesis<br/>spoken summary"]
  end
  subgraph Web["web (nginx, $PORT)"]
    STATIC["Static SPA"]
    PROXY["/api reverse proxy<br/>same-origin cookie"]
  end
  subgraph API["api (Fastify, $PORT)"]
    AUTH["JWT cookie auth · RBAC<br/>Zod validation · rate limits"]
    NL["NL→SQL providers<br/>semantic parser | OpenAI-compatible"]
    GUARD["SQL guard<br/>AST allow-lists · masking rules"]
    EXEC["Executor<br/>READ ONLY txn · statement_timeout<br/>SET LOCAL ROLE voicebi_reader"]
    POST["Masking · chart choice<br/>spoken summary"]
  end
  subgraph PG["PostgreSQL"]
    APPDB[("public schema<br/>users · history · saved<br/>dashboards · policies · synonyms")]
    RETAIL[("retail schema<br/>customers · orders · items<br/>products · regions · targets")]
  end
  LLM["Optional LLM endpoint<br/>(OpenAI-compatible)"]

  MIC -->|transcript| UI
  UI -->|fetch /api| PROXY
  PROXY --> AUTH
  AUTH --> NL
  NL -.->|optional| LLM
  NL --> GUARD --> EXEC
  EXEC -->|read-only role| RETAIL
  EXEC --> POST --> UI
  AUTH --> APPDB
  UI --> TTS
  STATIC --> UI
```

### NL → SQL pipeline

```mermaid
flowchart TD
  Q["Spoken / typed question<br/>“top 5 products by revenue this year”"] --> N["Normalise<br/>numbers, $5k, ISO dates,<br/>speech slips (buy → by)"]
  N --> C["Claim phrases<br/>comparisons · time ranges · grains<br/>top-N · superlatives · adjectives"]
  C --> L["Lexicon match (longest n-gram)<br/>tables · columns · measures · sampled values<br/>admin synonyms · fuzzy for misheard words"]
  L --> K["Keywords<br/>aggregates · by/per · negation · vs · %"]
  K --> P["Query plan<br/>measures · dimensions · filters<br/>HAVING · order · limit"]
  P --> G["Grain & joins<br/>fan-out-safe grain per measure<br/>FK-graph paths (many-to-one)"]
  G --> S["Render PostgreSQL<br/>+ interpretation + explanation"]
  S --> V{"SQL guard"}
  V -- "rejected" --> R["400 SQL_REJECTED<br/>rule + recorded in history"]
  V -- "canonical SQL + outer LIMIT" --> X["READ ONLY transaction<br/>statement_timeout · read-only role"]
  X --> M["Mask PII by result provenance"]
  M --> CH["Pick chart from result shape<br/>KPI · line · bar · scatter · table"]
  CH --> SP["Summary sentence → SpeechSynthesis"]
```

Example — *"top 5 products by revenue this year"* becomes:

```sql
SELECT p.name AS product,
  ROUND(SUM(oi.quantity * oi.unit_price * (1 - oi.discount)), 2) AS revenue
FROM retail.order_items AS oi
JOIN retail.orders AS o ON o.order_id = oi.order_id
JOIN retail.products AS p ON p.product_id = oi.product_id
WHERE o.order_date >= date_trunc('year', CURRENT_DATE)::date
GROUP BY p.name
ORDER BY revenue DESC, product
LIMIT 5
```

## How the guardrails work

Every query — from the semantic parser, an LLM, or an analyst's keyboard — goes through the same
layers. Any one of them alone would stop most attacks; together they fail closed.

| Layer | What it does | Blocks |
| --- | --- | --- |
| **1. Parse** | `pgsql-ast-parser` (real PostgreSQL grammar). Exactly one statement. | `SELECT 1; DROP TABLE …`, comment tricks, nested comments, `$$`/`E''` smuggling (unparseable → rejected) |
| **2. Statement type** | Only `SELECT`, `UNION [ALL]` and non-recursive `WITH` whose every binding is itself a SELECT. | DML/DDL, `WITH d AS (DELETE … RETURNING *)`, `SELECT … INTO`, `TRUNCATE`, `COPY` |
| **3. Fail-closed AST walk** | Unknown node types are rejected. Allow-lists for functions (aggregates, window, math, text, date), operators, casts and keywords. | `pg_sleep`, `set_config`, `dblink`, `pg_read_file`, `nextval`, `lo_import`, `::regclass`, `current_user`, `FOR UPDATE`, set-returning functions, `LATERAL`, bind parameters |
| **4. Scope-aware allow-list** | Every table must be an introspected table of the analytics schema; every column must exist (aliases, CTEs, subqueries and correlated refs resolved). Tables are pinned to the schema in the AST. | `public.users`, `pg_catalog.*`, `information_schema.*`, unknown or ambiguous columns |
| **5. PII rules** | Masked columns may only be selected *bare in the outer SELECT list*. | `WHERE email LIKE 'a%'`, `lower(email)`, subquery/CTE/UNION laundering, `ORDER BY email`, `count(DISTINCT phone)` |
| **6. Canonical execution** | The AST is re-serialised; the re-parse must equal the validated AST. That text — not the user's — runs, wrapped in `SELECT * FROM (…) LIMIT max+1`. | Parser-differential tricks; unbounded results |
| **7. Database** | `BEGIN … READ ONLY`, `SET LOCAL statement_timeout`, `lock_timeout`, `search_path = retail`, `SET LOCAL ROLE voicebi_reader` (NOLOGIN, SELECT on `retail` only), extended query protocol (one statement). Always rolled back. | Writes, other schemas, runaway queries, stacked statements — even if layers 1–6 had a bug |
| **8. Masking** | PostgreSQL reports each result column's origin table/column (`tableID`/`columnID`); values from masked columns are masked per policy (`email`, `partial`, `hash`, `full`) unless the role is exempt. | PII via `SELECT *`, aliases or wrapping subqueries |

LLM output never receives sampled values of masked columns, and the guard is exercised against
malicious model responses in the test-suite (fake OpenAI-compatible server).

## Quickstart

### Docker (one command)

```bash
cp .env.example .env        # set JWT_SECRET, POSTGRES_PASSWORD, SEED_PASSWORD
docker compose up --build   # postgres → migrate → api → web
docker compose --profile seed run --rm seed   # demo data + demo users (idempotent)
open http://localhost:3700  # admin@vox.dev / analyst@vox.dev / viewer@vox.dev, password = SEED_PASSWORD
```

### Local development

Requires Node 20+ and PostgreSQL 16.

```bash
npm ci
cp .env.example .env                  # point DATABASE_URL at an empty database
npm run db:migrate                    # schema + read-only role + default masking policies
SEED_PASSWORD='ChangeMe123!' npm run seed   # retail dataset (+ demo users); add -- --force to regenerate
npm run dev:api                       # http://localhost:4700
npm run dev:web                       # http://localhost:3700 (proxies /api)
```

Without `SEED_PASSWORD` no demo users are created — the first account you register becomes ADMIN.

### Checks

```bash
npm run lint && npm run typecheck && npm test && npm run build
DATABASE_URL=postgresql://…/voicebi_test npm run eval   # NL→SQL accuracy report
```

API tests use `TEST_DATABASE_URL` (default `postgresql://postgres:postgres@localhost:5432/voicebi_test`);
the database is recreated, migrated and seeded on every run.

## Testing

| Suite | What it covers |
| --- | --- |
| `apps/api/test/nl-eval.test.ts` | **60 NL questions**, each compared by *result rows* against hand-written SQL (time ranges, grains, rankings, HAVING, fan-out, negation, percentages, speech typos…) — 100% |
| `apps/api/test/guard.test.ts` | 38 table-driven rejection cases (`; DROP`, comments, DML in CTEs, `pg_sleep`, `set_config`, cross-schema, locking, casts…) plus PII-laundering cases, accepted complex queries, read-only role / READ ONLY / timeout / provenance at the database |
| `apps/api/test/nl-engine.test.ts` | Normalisation, periods, grain choice, joins, comparisons, synonyms, fuzzy matching, unknown words, escaping |
| `apps/api/test/api.test.ts` | Auth (cookie, first-user ADMIN race), RBAC, validation, PII masking per role, policies, synonyms, saved questions, dashboards, history, **real 429s for auth / query / default groups** |
| `apps/api/test/provider.test.ts` | OpenAI-compatible adapter against a local fake server: schema prompt, guard on malicious output, HTTP errors, timeouts |
| `apps/api/test/units.test.ts` | Chart selection from result shape, masking strategies, spoken summaries, LLM answer parsing |
| `apps/web/test/speech.test.tsx` | `useSpeechRecognition` with a mocked `SpeechRecognition` (interim → final, single submit, cancel, permission denied, errors, unsupported fallback, cleanup) and `useSpeechSynthesis` |
| `apps/web/test/components.test.tsx` | Chart data pivoting / editor adaptation, formatting, KPI and masked table rendering, mic button states |

## API

All endpoints are JSON under `/api`; errors are `{"error":{"code","message","details?"}}`.
Auth: httpOnly `vox_session` cookie (or `Authorization: Bearer <jwt>`).

| Method & path | Role | Description |
| --- | --- | --- |
| `GET /health` | – | DB connectivity and guard status (not rate limited) |
| `POST /api/auth/register` · `/login` · `/logout`, `GET /api/auth/me` | – | Sessions; first user becomes ADMIN *(auth rate-limit group)* |
| `GET /api/users`, `PATCH /api/users/:id/role` | ADMIN | Team management (last admin protected) |
| `POST /api/query/ask` `{question, provider?}` | any | NL → guarded SQL → answer *(query group)* |
| `POST /api/query/run` `{sql, question?, chart?}` | ANALYST | Run hand-written SQL through the guard *(query group)* |
| `POST /api/query/validate` `{sql}` | ANALYST | Guard + explanation without running |
| `GET /api/query/suggestions` | any | Example questions, providers, limits |
| `GET /api/schema`, `POST /api/schema/refresh` | any / ADMIN | Introspected schema (masked samples hidden), measures |
| `GET /api/history?page&pageSize&status`, `DELETE /api/history[/:id]` | owner | Private query history |
| `GET/POST /api/saved`, `GET/PATCH/DELETE /api/saved/:id`, `POST /api/saved/:id/run` | read: any · write: ANALYST (owner/admin) | Saved questions (SQL re-validated on save) |
| `GET/POST /api/dashboards`, `GET/PATCH/DELETE /api/dashboards/:id`, `POST /api/dashboards/:id/items`, `PATCH/DELETE /api/dashboards/:id/items/:itemId` | read: any · write: ANALYST (owner/admin) | Dashboards |
| `GET/POST /api/policies`, `PATCH/DELETE /api/policies/:id` | read: any · write: ADMIN | PII masking policies |
| `GET/POST /api/synonyms`, `DELETE /api/synonyms/:id` | read: any · write: ADMIN | Vocabulary (`table`, `table.column`, `table.column=value`, measure key) |

An answer looks like:

```json
{
  "question": "Revenue by month in 2025",
  "sql": "SELECT DATE_TRUNC('month', o.order_date)::date AS month, …",
  "executedSql": "SELECT * FROM (SELECT …) AS vox_result LIMIT 501",
  "provider": "semantic",
  "interpretation": [{ "kind": "measure", "text": "Revenue (SUM of orders.total_amount)" }],
  "explanation": ["Start from retail.orders …"],
  "sqlExplanation": ["Read rows from retail.orders (as o).", "Group rows by …"],
  "fields": [{ "name": "month", "kind": "date" }, { "name": "revenue", "kind": "number" }],
  "rows": [["2025-01-01", 108675.43]],
  "chart": { "type": "line", "x": "month", "y": ["revenue"] },
  "summary": "Revenue went from $109 thousand in January 2025 to $209 thousand in December 2025, up 92%.",
  "rowCount": 12, "truncated": false, "durationMs": 8, "confidence": 1
}
```

Error codes: `VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`,
`NOT_UNDERSTOOD` (422, with suggestions), `SQL_REJECTED` (400, with `rule`), `QUERY_TIMEOUT`,
`QUERY_FAILED`, `PROVIDER_ERROR` (502), `RATE_LIMITED` (429).

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | – (required) | PostgreSQL for app tables and the `retail` schema |
| `ANALYTICS_DATABASE_URL` | `DATABASE_URL` | Optional separate connection for analyst queries |
| `ANALYTICS_SCHEMA` | `retail` | Only tables of this schema are allow-listed |
| `ANALYTICS_ROLE` | `voicebi_reader` | Role assumed with `SET LOCAL ROLE` (empty disables) |
| `JWT_SECRET` | – (required, ≥ 32 chars) | Session signing secret |
| `PORT` / `HOST` | `4700` / `0.0.0.0` | API listen address |
| `CORS_ORIGINS` | `http://localhost:3700` | Allowed origins (comma-separated) |
| `COOKIE_SECURE` | `true` in production | Secure session cookie |
| `BCRYPT_ROUNDS` | `12` | Password hashing cost |
| `RATE_LIMIT_PER_MINUTE` | `300` | Default budget per user/IP |
| `AUTH_RATE_LIMIT_PER_MINUTE` | `10` | Login/register budget per IP |
| `QUERY_RATE_LIMIT_PER_MINUTE` | `30` | ask/run/validate/saved-run budget per user |
| `STATEMENT_TIMEOUT_MS` | `5000` | Per-query timeout |
| `MAX_RESULT_ROWS` | `500` | Rows returned (outer LIMIT, `truncated` flag) |
| `NL_PROVIDER` | `semantic` | `semantic` or `openai` |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` / `LLM_TIMEOUT_MS` | – / – / `gpt-4o-mini` / `15000` | OpenAI-compatible endpoint (both providers selectable in the UI when set) |
| `LOG_LEVEL` | `info` | pino log level |
| `SEED_PASSWORD` | – | Password for demo users created by the seed |
| web: `PORT` / `API_UPSTREAM` | `8080` / `http://api:4700` | nginx listen port and API upstream (runtime) |

## Deploying (Railway)

Three services from this repository: **Postgres** (plugin), **api** and **web**.

- **api** — Dockerfile `apps/api/Dockerfile` (`RAILWAY_DOCKERFILE_PATH=apps/api/Dockerfile`).
  Variables: `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `JWT_SECRET`, `CORS_ORIGINS=https://<web domain>`,
  optionally `SEED_PASSWORD`. Pre-deploy command: `node dist/db/migrate.js`; then once:
  `node dist/scripts/seed.js` (skips existing data; `--force` regenerates). Health check `/health`.
- **web** — Dockerfile `apps/web/Dockerfile`. Variables: `API_UPSTREAM=http://${{api.RAILWAY_PRIVATE_DOMAIN}}:${{api.PORT}}`
  (Railway injects `PORT`; nginx listens on it). Health check `/health`. Generate a public domain.

The migration creates the `voicebi_reader` role when the database user may create roles (Railway's
`postgres` user can); otherwise the API logs a warning and still runs every query in READ ONLY
transactions behind the guard.

## Project layout

```
apps/api            Fastify API
  src/guard         SQL guard (AST allow-lists) + SQL explainer
  src/nl            semantic model, lexicon, time parsing, engine, planner, providers, eval set
  src/services      catalog introspection, read-only executor, masking, charts, summaries
  src/routes        REST endpoints          drizzle/   migrations (incl. read-only role)
  src/scripts       seed (idempotent), retail data generator, eval runner
apps/web            React + Vite + Tailwind UI (speech hooks in src/lib/speech.ts)
docs/               screenshots and Mermaid sources
```

## License

MIT
