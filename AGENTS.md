# AGENTS.md — RankMeTop Writer

Persistent instructions for every engineer or AI agent working in this repository.
Read this file, `docs/MASTER_PRODUCT_SPEC.md` and `docs/VERIFICATION.md` before changing code.

## 1. Source of truth

- `docs/MASTER_PRODUCT_SPEC.md` is the authoritative product requirement. If the code and
  the spec disagree, the spec wins — or update the spec first with an explicit rationale.
- The original commissioning workspace contained no specification file, so the spec was
  reconstructed from the brief. Do not silently reinterpret it.
- **The MVP is the current scope.** Section 9 of the spec (advanced semantic SEO modules:
  SERP/competitor research, keyword clustering, semantic coverage maps, NLP term
  enrichment, scoring, internal linking, schema, refresh audits, publishing, collaboration,
  localization) is **deferred**. Do not start Phase 2 work until every item in the MVP
  definition of done is verified and recorded in `docs/VERIFICATION.md`.

## 2. Non-negotiable product rules

1. **Real AI only.** Generation code calls the user's configured provider over the network.
   Never add a mock/demo/fallback generator that returns fabricated briefs, outlines or
   article content. "Local analysis" substitutes are forbidden for generation.
2. **Never simulate research.** No invented stats, sources, URLs, quotes, certifications,
   rankings or traffic numbers may be presented as fact. Prompts must instruct the model
   accordingly, and UI copy must label brief `research_notes` as items to verify, not live
   research. Phase 2 research modules require real data providers.
3. **Fail honestly.** Missing provider config → `412 AI_NOT_CONFIGURED`. Provider errors,
   timeouts, invalid JSON/schema → explicit `502`/`504` errors. A failed generation must
   never overwrite existing content or appear successful.
4. **No silent data loss.** Every save failure is surfaced; failed generation leaves prior
   content intact; replacing an outline that has content requires explicit confirmation.
5. **User isolation.** Every project-scoped resource is authorized through project
   ownership and every document/section through its document. Return `404` for foreign
   resources. Never trust ids from the client without an ownership join.
6. **Secrets stay secret.** API keys are encrypted at rest (AES-256-GCM), never returned by
   the API (masked `last4` only), never logged, never placed in error messages or exports.
   Passwords use scrypt. Session tokens are stored hashed. `.env`, `data/` are git-ignored.
7. **Sanitize untrusted HTML.** AI output is untrusted input. Normalize + sanitize it
   server-side before storing (allowlist tags/attributes; http/https links only). The
   client only renders HTML that came from our sanitized API. Never use
   `dangerouslySetInnerHTML` on unsanitized data.
8. **Functional over decorative.** Build complete workflows first. No placeholder buttons
   that pretend to work, no fake charts, no fabricated metrics, no decorative dashboards.

## 3. Technology stack & architecture decisions

| Area | Decision | Rationale |
| --- | --- | --- |
| Runtime | Node.js ≥ 22.5 (developed on v26 LTS), ESM (`"type": "module"`) | Built-in `node:sqlite`, native `fetch`, no native addons to compile |
| Backend | Express 5 + TypeScript (`tsx` in dev, `tsup` bundle for production) | Small, explicit REST API; async errors auto-forwarded in Express 5 |
| Database | SQLite via `node:sqlite` (`DatabaseSync`), WAL, foreign keys, file `data/writer.db` | Zero external services, synchronous transactions, survives restarts |
| Frontend | React 19 + React Router 7 + Vite 8 + TypeScript | SPA served by Express in production, Vite dev proxy in development |
| Editor | TipTap v3 (StarterKit + Placeholder + CharacterCount) | Mature ProseMirror-based rich text, HTML/JSON round-trip |
| Validation | zod v4 schemas at API boundaries and for AI JSON | One validation layer, clear error messages |
| HTML/Markdown | `sanitize-html`, `marked` (Markdown→HTML fallback), `turndown` + `turndown-plugin-gfm` (HTML→Markdown export) | Deterministic, testable conversion |
| Styling | Hand-written CSS design system in `src/styles.css` with CSS variables; self-hosted fonts (`@fontsource-variable/inter`, `fraunces`) | Precise control, no runtime CDN, no utility-class sprawl |
| Tests | Vitest (unit + API integration with `supertest`), Playwright (`playwright-core` + installed Chrome) for E2E | Real HTTP/DB/browser coverage of the workflow |
| Auth | Server-side sessions in SQLite, `HttpOnly` + `SameSite=Lax` cookie, scrypt hashes, custom `X-Requested-With: writer` header on mutations | Simple, secure for single-process local deployment; no JWT footguns |

### Directory map

```
shared/            Types, banned-word matcher, word counter, AI response shapes (no Node/DOM-only APIs)
server/
  index.ts         Entry: load env, open DB, listen, graceful shutdown
  app.ts           createApp({ dbPath, dataDir, encryptionKey, aiTimeoutMs }) → Express app (testable)
  db.ts            SQLite open + versioned migrations + row helpers
  auth.ts          Password hashing, session create/verify, requireAuth, CSRF guard, auth routes
  crypto.ts        AES-256-GCM secret encryption + key file management
  errors.ts        ApiError + Express error handler
  validation.ts    Shared zod helpers (id params, JSON parsing)
  routes/          projects, knowledge, rules, ai, documents, brief, outline, sections, export
  services/
    ai/            Provider adapters (openai-compatible, anthropic, gemini), errors, chat/listModels/test
    prompts.ts     Prompt builders (brief, outline, section, corrective retry)
    generation.ts  High-level AI generation use-cases with validation, retries, persistence
    html.ts        normalizeGeneratedHtml, sanitizeHtml, htmlToText, countWords
    context.ts     Project context loader (profile, knowledge, rules, banned words)
    export.ts      Markdown + HTML builders
    defaults.ts    Seeded default rules/banned words
src/
  main.tsx, App.tsx, styles.css
  lib/api.ts       fetch wrapper (credentials, X-Requested-With, ApiError)
  lib/format.ts    Dates, labels, helpers
  context/         AuthContext, ToastContext
  components/      AppShell, Modal/Confirm, Editor (TipTap), forms, empty states, icons
  pages/           Login, Register, Projects, ProjectLayout/Overview/Knowledge/Rules/Settings,
                   DocumentLayout/Setup/Brief/Outline/Write, AiSettings; NotFound lives in App.tsx
tests/             Vitest unit + API suites, test AI stub server, Playwright E2E
                   (helpers/stub-ai-server.ts, helpers/test-app.ts, e2e/workflow.mjs,
                   e2e/stub-server.ts; artifacts are git-ignored)
worker/            Cloudflare Workers deployment: entry.ts, api.ts, db-do.ts (Durable Object
                   SQLite adapter), express-lite.ts (Fetch router shim), types.ts
scripts/build-worker.mjs  esbuild bundle of the Worker (dist/worker/entry.js)
wrangler.jsonc     Cloudflare Workers config (Assets + WriterDO Durable Object)
public/_headers    Static asset security headers (CSP etc.)
docs/              MASTER_PRODUCT_SPEC.md, ARCHITECTURE.md, VERIFICATION.md
scripts/           seed-demo.ts (optional local demo account + empty project; no fake content)
```

### Request flow conventions

- All API routes are mounted under `/api`. JSON request/response bodies only (except export
  downloads and errors). Snake_case in JSON payloads mirrors the DB/LLM-facing shape.
- API errors: `{ "error": { "code": "...", "message": "...", "details"?: ... } }`.
  Codes are `UPPER_SNAKE_CASE`. `message` is user-presentable.
- Auth middleware populates `req.user`; project access via `loadOwnedProject(req, id)`;
  document access via `loadOwnedDocument(req, id)` which joins projects on `user_id`.
  Section access via `loadOwnedSection(req, id)` joining through document → project.
- Mutation requests (non-GET/HEAD) must include header `X-Requested-With: writer`.
  The client `api.ts` adds it automatically; tests must include it.
- AI routes are synchronous JSON (no streaming in MVP). Default timeout 120 s
  (`WRITER_AI_TIMEOUT_MS`); model output length controlled by provider `max_tokens`.
- Long multi-step generation (generate-all) is orchestrated by the client through repeated
  single-section calls, so partial progress is preserved and failures are localized.

### Database conventions

- Migrations are append-only blocks in `server/db.ts`, tracked with `PRAGMA user_version`.
  Never edit a shipped migration; add a new numbered migration.
- IDs: `crypto.randomUUID()`. Timestamps: ISO-8601 UTC via `nowIso()`.
- JSON list columns (`secondary_keywords`, `key_points`, `keywords`, `brief_json`,
  `content_json`) are stored as TEXT and parsed in row mappers.
- Every child table uses `ON DELETE CASCADE`; deleting a project or document must clean up
  completely.
- Use prepared statements and transactions for multi-write operations (brief generation,
  outline replacement, project creation with seed data).

### AI integration rules

- Provider adapters expose one interface: `chat(config, request)` → `{ text, model, usage? }`,
  plus `listModels(config)`. `config = { kind, baseUrl, apiKey, model, temperature, maxTokens }`.
- Kinds: `openai` (any OpenAI-compatible endpoint, including presets for OpenAI, OpenRouter,
  NVIDIA NIM and custom), `anthropic`, `gemini`. Presets only prefill base URLs/defaults.
- JSON-returning calls: request provider JSON mode where supported; always extract the
  first balanced JSON object from text (strip code fences), validate with zod, retry once
  with validation errors appended if invalid, then throw `AiResponseError` (→ 502).
- Never store raw provider error bodies containing keys; map statuses to readable messages
  and truncate provider messages to ~400 chars.
- For NVIDIA NIM endpoints send `chat_template_kwargs: { enable_thinking: false }` and retry
  once without it if the provider rejects the parameter, so reasoning models return content.
- Section HTML goes through `normalizeGeneratedHtml` → `sanitizeHtml` → strip duplicate
  leading heading → word count. Banned words are checked on plain text; one corrective
  retry is allowed; remaining issues are returned to the client.
- Prompt builders live only in `server/services/prompts.ts`; tests assert prompts contain
  the knowledge, rules, banned words and section spec.
- Route/service code must stay compatible with both runtimes: use the `Db` helpers from
  `server/db.ts` (no direct `node:sqlite` imports in routes), Express `Router` only from
  `express`, and no Node-only APIs missing under the Workers `nodejs_compat` flag (e.g. avoid
  sync filesystem use at request time). Provider error redaction must remove both exact keys and
  partially masked echoes (see `redactSecrets`).

### Frontend conventions

- No global state library. `AuthContext` for the user; pages own their data fetching with
  small async helpers; `ToastContext` for transient notifications.
- The document editor autosaves through a single `useRef` payload + debounce timer; status
  is derived (`saved | saving | dirty | error`). Content is only replaced from outside via
  an explicit editor revision bump (remount), never on autosave responses.
- URLs encode workflow state: `/documents/:id/setup|brief|outline|write?section=...`.
- Every list has loading, empty, error and populated states. Every mutation disables its
  trigger while pending and reports the outcome.
- Use semantic HTML, labels on all inputs, `aria-*` for dialogs/tabs/toolbars, visible
  focus rings. Dialogs close on Escape and overlay click, and restore focus.
- Do not add a UI framework or utility CSS. Extend `src/styles.css` using the existing
  variables and component classes.

## 4. Commands

Node is not on the default PATH on the original machine; it was installed to
`~/.local/node/bin` (also appended to `~/.zshrc`). Prefix commands with
`export PATH="$HOME/.local/node/bin:$PATH"` if `node` is not found.

```bash
npm run dev          # API (tsx watch, :8787) + Vite (:5173, proxies /api) concurrently
npm run build        # typecheck → vite client → tsup server (dist/server) → Worker bundle (dist/worker)
npm run build:worker # Worker bundle only
npm run deploy:cf    # build then `wrangler deploy` (Cloudflare Workers + Durable Object SQLite)
npm start            # production: NODE_ENV=production node dist/server/index.js (:8787)
npm run typecheck    # tsc --noEmit
npm test             # vitest run (unit + API integration, uses temp DB and stub AI server)
npm run test:e2e     # Playwright E2E against a production build + stub AI server (real Chrome)
npm run verify       # typecheck + unit/integration + build + e2e
npm run seed:demo    # optional: create a local demo account (no fake content) — see README
```

Environment variables (see `.env.example`): `PORT` (8787), `WRITER_DB_PATH`
(`data/writer.db`), `WRITER_DATA_DIR` (`data`), `WRITER_ENCRYPTION_KEY`,
`WRITER_AI_TIMEOUT_MS` (120000), `WRITER_COOKIE_SECURE` (`false`), `WRITER_STUB_AI_PORT`
(tests/E2E only).

## 5. Quality requirements (definition of done for any change)

1. `npm run typecheck` passes with zero errors.
2. `npm test` passes; new behavior has tests (unit for pure logic, API integration for
   routes, E2E for user workflows).
3. `npm run build` succeeds and `npm start` serves the SPA + API from one port.
4. The affected workflow is exercised in the browser (Playwright E2E or equivalent) and
   the result recorded in `docs/VERIFICATION.md` when it affects the MVP checklist.
5. Authorization isolation and input validation are considered for every new route.
6. No secrets, no fake AI output, no dead buttons, no unhandled promise rejections.
7. Docs updated: spec first if scope changes, then README / AGENTS / VERIFICATION.
8. Keep dependencies minimal; justify any new runtime dependency in the commit/notes.

### Testing map

- `tests/unit.*.test.ts` — shared banned-word matcher, word counting, JSON extraction,
  HTML normalization/sanitization, export builders.
- `tests/api.*.test.ts` — auth, projects, knowledge, rules, providers (encryption, test,
  models), documents, brief/outline/section generation against a local stub
  OpenAI-compatible server, export, persistence, isolation, error paths.
- `tests/e2e/workflow.mjs` — Playwright (Chrome channel) against a production build and the
  stub AI server; covers register → project → knowledge → rules → provider → setup → brief
  → outline → workspace generation → editing → autosave/reload → export.
- The stub AI server exists **only** under `tests/` to verify the HTTP integration. It is
  never imported by application code and never reachable in production.

## 6. Working agreement for agents

- Inspect before editing; prefer small, focused changes consistent with existing patterns.
- Do not weaken or skip tests to make them pass. Fix the cause.
- Do not delete user data or reset `data/writer.db` as part of normal work.
- When a requirement is ambiguous, choose the interpretation that keeps the workflow
  honest and record the decision in the spec or `docs/ARCHITECTURE.md`.
- Before declaring the MVP done: run `npm run verify`, confirm the manual/E2E checklist in
  `docs/VERIFICATION.md`, and only then consider Phase 2.
