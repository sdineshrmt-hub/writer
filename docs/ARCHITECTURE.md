# RankMeTop Writer — Architecture

This document explains how the MVP is built and why. The authoritative product requirements are
in [`MASTER_PRODUCT_SPEC.md`](./MASTER_PRODUCT_SPEC.md); operational rules for contributors are
in [`../AGENTS.md`](../AGENTS.md). Verification evidence is in [`VERIFICATION.md`](./VERIFICATION.md).

## 1. System shape

A single Node process serves both the REST API and the built React SPA:

```
Browser (React 19 SPA, React Router 7)
  │  fetch /api/*  (JSON, session cookie, X-Requested-With: writer on mutations)
  ▼
Express 5 (server/app.ts)
  ├─ /api/auth        sessions, scrypt hashes, CSRF guard, rate limit
  ├─ /api/projects    projects, knowledge, rules, banned words, documents
  ├─ /api/ai          provider CRUD, connection test, model listing
  ├─ /api/documents   brief, outline sections, section generation, export
  └─ static dist/client (SPA fallback in production)
  │
  ├─ SQLite via node:sqlite (WAL, foreign keys)   server/db.ts
  ├─ AES-256-GCM secret box for API keys           server/crypto.ts
  ├─ Prompt builders / generation use-cases        server/services/*
  └─ Provider adapters (OpenAI-compatible, Anthropic, Gemini) over native fetch
```

There is no external service, queue, or native addon. `npm run dev` runs the API (`tsx watch`,
port 8787) and Vite (port 5173, proxying `/api`) concurrently; `npm run build` produces
`dist/client` (Vite) and `dist/server/index.js` (tsup ESM bundle), and `npm start` serves both
from one port.

## 2. Data layer

- SQLite file at `WRITER_DB_PATH` (default `<dataDir>/writer.db`), opened with `DatabaseSync`.
- Migrations are append-only blocks in `server/db.ts` tracked by `PRAGMA user_version`.
  Never edit a shipped migration; add a new numbered block.
- Tables: `users`, `sessions`, `projects`, `knowledge_entries`, `writing_rules`, `banned_words`,
  `ai_providers`, `documents`, `sections`. Every child table cascades on project/document
  deletion. All list JSON columns (`brief_json`, `secondary_keywords`, `key_points`, `keywords`)
  are TEXT and parsed by row mappers in `server/models.ts`.
- IDs are `crypto.randomUUID()`, timestamps are ISO-8601 UTC. Multi-write operations use
  `transaction()` and prepared statements.
- **Runtime bundling note:** `node:sqlite` cannot be bundled by tsup as a bare import (esbuild
  rewrites it to `sqlite`). `server/db.ts` resolves it via `process.getBuiltinModule('node:sqlite')`
  so both `tsx` and the production bundle work.

## 3. Authentication & security

- Passwords hashed with `scrypt` (`server/auth.ts`). Sessions are server-side rows; the cookie
  `writer_session` holds a random token whose SHA-256 hash is stored. Cookie is `HttpOnly`,
  `SameSite=Lax`, `Path=/`, and `Secure` when `WRITER_COOKIE_SECURE=true`.
- A mutation guard requires `X-Requested-With: writer` on every non-GET/HEAD `/api` request,
  preventing cross-site form posts. The SPA's `src/lib/api.ts` adds the header automatically.
- In-memory rate limiter throttles repeated register/login attempts per IP+email.
- **Ownership:** `loadOwnedProject`, `loadOwnedDocument`, `loadOwnedSection` and
  `getOwnedProvider` join through `user_id`; foreign resources are indistinguishable from missing
  ones (`404`). Client-supplied parent IDs are never trusted without this join.
- **Secrets:** provider API keys are encrypted at rest with AES-256-GCM (`SecretBox`). The key
  comes from `WRITER_ENCRYPTION_KEY`, or a random key file created at `<dataDir>/secret.key`
  with mode `0600`. API responses return only `key_last4`; keys never appear in logs, errors, or
  exports. Upstream provider error bodies are truncated and scrubbed of the configured key.
- **XSS:** generated HTML is treated as untrusted. `normalizeGeneratedHtml` repairs common model
  shapes (inline-only output wrapped in `<p>`, code fences stripped), then `sanitizeHtml` applies
  an allowlist (`sanitize-html`): headings, paragraphs, lists, emphasis, blockquote, pre/code,
  tables, `a[href]` limited to `http/https/mailto`, and `rel="noopener noreferrer"`. Event
  handlers, `style`, scripts, iframes, images and unknown tags are dropped. Fabricated links that
  are not in the project knowledge base / project domain are unwrapped. The editor receives HTML
  only from our API; the one `dangerouslySetInnerHTML` use (preview) renders the server-sanitized
  saved HTML.

## 4. AI integration

### 4.1 Adapters (`server/services/ai/`)

One interface: `chat(config, request)` and `listModels(config)`.

| Kind | Endpoint | Notes |
| --- | --- | --- |
| `openai` | `POST {baseUrl}/chat/completions` | Any OpenAI-compatible server (OpenAI, OpenRouter, NVIDIA NIM, local). Requests JSON mode where supported; NVIDIA NIM calls send `chat_template_kwargs: { enable_thinking: false }` and retry once without it if rejected. |
| `anthropic` | `POST {baseUrl}/messages` | `x-api-key`, `anthropic-version`; system prompt as top-level field. |
| `gemini` | `POST {baseUrl}/models/{model}:generateContent` | `x-goog-api-key`; retries once without `thinkingConfig` when the model rejects it. |

Provider presets only prefill defaults; the user can edit every field. API keys are optional for
loopback base URLs (local model servers). A missing default provider yields `412 AI_NOT_CONFIGURED`
on every generation route — the UI never fabricates output.

Errors are mapped to honest codes: `AI_AUTH_FAILED` (401/403), `AI_RATE_LIMITED` (429),
`AI_PROVIDER_ERROR` (other upstream status, with a scrubbed message), `AI_TIMEOUT` (504),
`AI_CONTENT_BLOCKED`, `AI_EMPTY_RESPONSE`, `AI_INVALID_RESPONSE` (schema/JSON failures after one
repair retry). `testProvider` always returns a structured `{ ok, model?, reply?, latency_ms, error? }`
for the settings screen instead of throwing.

### 4.2 Prompts & context (`server/services/prompts.ts`, `context.ts`)

Every generation prompt is built from the project's enabled knowledge entries (category, title,
fact, source URL), enabled writing rules, enabled banned words, the document setup, the edited
brief, and — for sections — neighbouring section context, the target length and any writer
instructions. The system prompt forbids inventing facts, stats, quotes, certifications, links or
prices and requires using only the supplied knowledge. Brief `research_notes` are explicitly
labelled in prompts and UI as "items to verify, not live research".

### 4.3 Generation pipeline (`server/services/generation.ts`)

- **JSON outputs (brief, outline):** extract the first balanced JSON object (ignoring code fences
  and arrays), validate with zod, make one repair attempt with validation errors appended, then
  fail with `AI_INVALID_RESPONSE`. A failed generation never overwrites the stored brief/outline.
- **Brief:** creates/updates the document's brief fields and, if the document has no sections,
  creates sections from the proposed outline (3–8), returning provenance (provider, model,
  duration).
- **Outline regeneration:** refused with `409 OUTLINE_HAS_CONTENT` unless the client passes
  `force` after explicit confirmation in the UI.
- **Section generation:** modes `fresh` (empty section), `rewrite` (current editor HTML +
  instructions; empty text → `409 NOTHING_TO_REWRITE`), and `regenerate` (from outline spec,
  replacing existing text only after a valid response). After a valid draft, banned words are
  checked on plain text; if any match, one corrective retry is made and remaining issues are
  returned in `{ issues }` for the Checks panel. The HTML is normalized/sanitized, a duplicated
  leading heading is stripped, and the word count recomputed before saving.
- **No partial writes:** the DB update happens only after a valid response; any failure leaves the
  existing section/content untouched and returns the error to the client.

## 5. Export

`server/services/export.ts` builds:

- **Markdown:** YAML front matter (title, slug, meta description, primary/secondary keywords,
  language, date), `#` H1 from the brief's `recommended_title` (falling back to the working title),
  then each non-empty section (`##`/`###` heading + body converted with Turndown + GFM plugin).
- **HTML:** a standalone document with `<title>` from `meta_title` (or title), meta description,
  and the same heading hierarchy.

Empty sections are omitted. If nothing has been written, the route returns `409 NOTHING_TO_EXPORT`
with a helpful message; the client shows it as an error toast. Filenames come from the brief slug.

## 6. Frontend

- React 19 + React Router 7 SPA, no global state library. `AuthContext` holds the user;
  `ToastContext` renders transient notifications (max 4, 5.5 s success / 9 s error, click-through
  container so toasts never block controls).
- URLs encode workflow state: `/projects/:id`, `/projects/:id/knowledge|rules|settings`,
  `/documents/:id/setup|brief|outline|write?section=...`, `/settings/ai`.
- `DocumentLayout` loads the document + sections and provides an outlet context plus a
  `WorkspaceHandle` contract. The header's Export Markdown/HTML buttons flush pending editor edits
  via `flush()` before navigating to the export endpoint, so "export what I just typed" works.
- **Editor (`src/components/Editor.tsx`):** TipTap v3 StarterKit (includes link/underline),
  Placeholder, CharacterCount. Content is only remounted from outside via a key bump after
  generation/rewrite/discard/section switch — never on autosave responses.
- **Write workspace (`DocumentWritePage.tsx`):** 3 columns — section list (status/word counts,
  add, preview, edit outline, batch-generate empty sections sequentially), editor + toolbar +
  save footer (`saved | saving | dirty | error` with Save now/Retry/Discard), and assistant tabs
  (**Assist** generation/rewrite with instructions, **Checks** live word range, banned-word matches,
  writing rules checklist and server-reported issues, **Brief** summary). Autosave debounces
  900 ms, computes word count client-side for instant feedback, and flushes on section switch,
  header export and beforeunload when dirty. Client checks mirror server banned-word matching
  (`shared/banned.ts`) on unsaved text.
- **Outline (`DocumentOutlinePage.tsx`):** editable cards with heading/level, summary, key points,
  focus keywords, target words, reorder arrows, delete; pending edits are saved per card or all
  at once; "Open in editor" persists pending changes first; AI outline regeneration requires a
  confirmation dialog when content exists.
- **Brief (`DocumentBriefPage.tsx`):** generation empty state, editable title/meta/strategy/plan
  fields, live SERP preview, proposed outline card, dedicated "Research notes — to verify, not
  live research" panel, unsaved-change guard.
- Styling is hand-written CSS in `src/styles.css` (CSS variables, editorial paper/ink/forest
  theme, self-hosted Inter + Fraunces variable fonts, responsive breakpoints for tablet/mobile,
  focus-visible rings, dialogs with focus trap/Escape/overlay close, `prefers-reduced-motion`,
  print styles).

## 7. Testing architecture

- **Vitest (unit + API integration):** `tests/unit.*` cover banned-word matching, word counting,
  JSON extraction, HTML normalization/sanitization, export builders. `tests/api.*` run the real
  Express app on a temporary SQLite DB with `supertest` against a **local stub AI server**
  (`tests/helpers/stub-ai-server.ts`) that implements OpenAI-compatible, Anthropic-compatible and
  Gemini-compatible HTTP endpoints. It verifies the real HTTP adapters, prompt contents,
  corrective retries, error mapping, encryption/masking, isolation and export bytes.
- **Playwright E2E (`tests/e2e/workflow.mjs`):** drives installed Chrome via `playwright-core`
  against the production build (`dist/server/index.js` serving `dist/client`) with a temp DB and
  `tests/e2e/stub-server.ts` (the same stub plus `/__control` to simulate an upstream 500). Covers
  the complete MVP workflow, restart persistence, downloads and screenshots.
- `npm run verify` runs typecheck → unit/API tests → build → E2E.

The stub lives only under `tests/`, is never imported by application code, and requires loopback
binding; production generation always calls the user-configured provider over the network.

## 8. Deliberate limits of the MVP

- Non-streaming synchronous generation with a 120 s default timeout; long "generate all" runs are
  orchestrated sequentially from the client so partial progress survives and failures localize.
- No live SERP/competitor/keyword/scoring/schema/publishing features — those are Phase 2 in the
  spec and intentionally not represented in the UI.
- Single-process local deployment (SQLite + in-memory rate limiting); no multi-instance
  coordination.
- Export formats are Markdown and HTML only (no PDF/DOCX).
- The automated suite proves the provider integration over real HTTP against a protocol-compatible
  stub; no vendor-hosted model was called during verification because no production API key was
  available (see `VERIFICATION.md`).


## 9. Cloudflare Workers deployment (`worker/`, `wrangler.jsonc`)

The same API and SPA can be hosted as a single permanent Cloudflare Worker at
`https://rankmetop-writer.s-dineshrmt.workers.dev` without changing any route or service logic:

- **`worker/entry.ts`** — Worker entry. `/api/*` is forwarded to one Durable Object instance
  (`WRITER_DO.idFromName('global')`); everything else is served by the Assets binding
  (`dist/client`, SPA fallback via `not_found_handling: "single-page-application"`). Security
  headers for static assets come from `public/_headers` (CSP, nosniff, frame deny, immutable
  hashed assets).
- **`worker/db-do.ts`** — `WriterDO` owns the database. `DoDatabase` wraps `ctx.storage.sql` in
  a `DatabaseSync`-compatible `prepare().get/all/run` + `exec` facade; schema migrations reuse the
  exact `MIGRATIONS` array from `server/db.ts`, tracked in a `_writer_meta` table because
  workerd's SQL storage does not allow `PRAGMA user_version`. The shared `transaction()` helper
  switches to `storage.transactionSync()` when present (workerd rejects manual `BEGIN`/`COMMIT`).
  `server/db.ts` therefore no longer loads `node:sqlite` at module import time.
- **`worker/express-lite.ts`** — a compact Fetch-based router implementing the Express subset the
  routes use (`Router`, `use`, route methods, `:params`, `req.body/params/query/cookies/ip/get`,
  `res.status/json/send/setHeader/cookie/clearCookie`, error handlers with arity 4). The Worker
  bundle aliases `express` to this shim at build time; the Node build keeps real Express 5.
- **`worker/api.ts`** — mounts the identical middleware and routers in the same order as
  `server/app.ts` (`csrfGuard`, `/health`, auth router, `requireAuth`, projects/knowledge/rules/
  ai/documents/outline/export, 404 and error handlers). Cookies are always `Secure` because
  workers.dev is HTTPS-only.
- **Secrets:** provider keys are encrypted with the same `SecretBox`. If
  `WRITER_ENCRYPTION_KEY` is bound, it is used; otherwise a random 32-byte key is generated once
  and stored in the Durable Object's `_writer_meta` table, so encrypted provider keys survive
  restarts and redeployments.
- **Build:** `scripts/build-worker.mjs` bundles `worker/entry.ts` with esbuild
  (`platform: 'neutral'`, Node builtins external via `nodejs_compat`, CJS `require` shim via
  `createRequire`). `npm run build` produces both `dist/server/index.js` and
  `dist/worker/entry.js`; `npm run deploy:cf` builds and runs `wrangler deploy`.
- **Why Durable Object SQLite instead of D1:** the provided Cloudflare token has Workers,
  Durable Objects and Assets access but not D1 (`401 Authentication error` on the D1 API). DO
  SQLite keeps the synchronous `DatabaseSync` programming model and the single-writer semantics
  of the local SQLite design. The D1 API could be used instead by adding a remote binding, but
  it would require async route code.
