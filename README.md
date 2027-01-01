# RankMeTop Writer

An AI-assisted SEO content workspace: keep each client's facts, writing rules and banned words in
one project, turn a content brief into an editable outline, and draft section by section in a
three-column rich-text editor with live checks, autosave and Markdown/HTML export.

The application is honest about what it does: **nothing is generated without your own configured
AI provider**, research notes from the model are labelled as items to verify rather than live
research, and failed generations never overwrite existing text.

> The original brief did not include a written specification, so
> [`docs/MASTER_PRODUCT_SPEC.md`](./docs/MASTER_PRODUCT_SPEC.md) was authored from that brief and is
> the authoritative requirement document. The MVP scope is sections M1–M12; advanced semantic SEO
> modules (spec §9) are deferred and not represented as working.

## Quick start

Requirements: **Node.js ≥ 22.5** (developed and verified on v26 using the built-in
`node:sqlite` module; no native addons to compile) and npm. On the original machine Node lives in
`~/.local/node/bin` — prepend it to `PATH` if `node` is not found:

```bash
export PATH="$HOME/.local/node/bin:$PATH"
npm install
cp .env.example .env        # optional; all values have safe local defaults
npm run dev                 # API on http://127.0.0.1:8787, Vite UI on http://localhost:5173
```

Open http://localhost:5173, create an account, and follow the workflow below. For a
production-style single-port run:

```bash
npm run build
npm start                   # serves SPA + API on http://127.0.0.1:8787
```

Data lives in `data/writer.db` (SQLite). `data/`, `.env` and build output are git-ignored.

## Deploy on Cloudflare Workers (single hosted deployment)

The app also ships as a Cloudflare Worker with the same API and SPA:

- **Live:** https://rankmetop-writer.s-dineshrmt.workers.dev
- Static SPA assets are served by Cloudflare Assets with an SPA fallback; `/api/*` is handled by
  a **Durable Object** (`WriterDO`) whose SQLite storage replaces `data/writer.db`. The Durable
  Object runs the unchanged route/service code from `server/` through a small Fetch-based router
  shim (`worker/express-lite.ts`) and a `DatabaseSync`-compatible adapter (`worker/db-do.ts`).
- Provider keys are still encrypted with AES-256-GCM. If `WRITER_ENCRYPTION_KEY` is not bound as
  a secret, a random 32-byte key is generated once and stored inside the Durable Object.
- `public/_headers` sets security headers (CSP, nosniff, frame deny) on the static assets.

```bash
npx wrangler login                          # or export CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID
npx wrangler secret put WRITER_ENCRYPTION_KEY   # optional: pin the encryption key
npm run build                               # client + Node server + Worker bundle (dist/worker/entry.js)
npx wrangler deploy                         # or: npm run deploy:cf (build + deploy)
```

Wrangler configuration lives in `wrangler.jsonc`; the Worker bundle is built by
`scripts/build-worker.mjs` (esbuild, aliasing `express` to the Fetch router shim and keeping Node
builtins external via the `nodejs_compat` flag).

## Using the app

1. **Account** — register with name, email and password. Sessions are server-side, stored in an
   `HttpOnly`, `SameSite=Lax` cookie.
2. **AI settings** — add a provider before generating anything. Presets exist for OpenAI,
   OpenRouter, NVIDIA NIM, Anthropic and Google Gemini, plus a custom entry for any
   OpenAI-compatible server (including local model servers on `localhost`/`127.0.0.1`, which do
   not require a key). Use **Test connection** and **Load models** to verify. Keys are encrypted at
   rest with AES-256-GCM and only the last four characters are ever shown again.
3. **Project** — create a client project. Every project is seeded with editable default writing
   rules and banned words. Add **Knowledge** entries (facts the AI may use, with optional source
   URLs); only enabled entries are sent to the model. Adjust **Rules & banned words** in
   **Settings** as needed.
4. **Content setup** — create a piece with working title, content type, primary/secondary keywords,
   search intent, audience, tone, language, target word count, CTA and notes. The setup stays
   editable later.
5. **Brief** — generate a brief with AI: recommended title, meta title/description, slug, angle,
   hook, key points, questions, items to verify and a proposed outline. Edit anything and save;
   the **Research notes — to verify, not live research** panel lists claims to check before
   publishing.
6. **Outline** — edit headings (H2/H3), summaries, key points, focus keywords and target words;
   add, reorder or delete sections; generate sections with AI (regenerating an outline with content
   requires explicit confirmation, or restore the brief's proposed outline).
7. **Write** — three-column workspace:
   - **Left:** section list with status/word counts, add section, preview, edit outline, and
     sequential generation of all empty sections.
   - **Center:** rich-text editor (headings, lists, bold/italic/underline, links, quote, code,
     horizontal rule) with autosave status, Save now / Retry / Discard, and inline generation.
   - **Right:** **Assist** (generate or rewrite with extra instructions; regenerate from scratch),
     **Checks** (live target-length meter, banned-word matches with suggestions, writing-rules
     checklist, server-reported issues), and **Brief** (read-only brief summary for the piece).
8. **Export** — the workspace header downloads Markdown (front matter + Markdown body) or a
   standalone HTML document. Pending edits are flushed before exporting. An empty document returns
   `409 NOTHING_TO_EXPORT` and shows a helpful message instead of an empty file.

Every generation failure shows the underlying error code explained in plain language (missing
provider, upstream auth/rate/provider error, timeout, invalid response, empty response, content
blocked). Existing content is not changed by a failed call.

## Environment variables

See `.env.example`. All are optional for local use.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | API / production server port |
| `HOST` | `127.0.0.1` | Interface to bind |
| `WRITER_DATA_DIR` | `data` | Directory for SQLite DB and auto-generated `secret.key` |
| `WRITER_DB_PATH` | `<dataDir>/writer.db` | Explicit SQLite file path |
| `WRITER_ENCRYPTION_KEY` | auto-generated key file | Explicit AES-256-GCM master key for provider keys (key file is mode `0600`) |
| `WRITER_AI_TIMEOUT_MS` | `120000` | Per-request provider timeout |
| `WRITER_COOKIE_SECURE` | `false` | Set `true` when serving over HTTPS |

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | API via `tsx watch` on :8787 + Vite dev server on :5173 (proxies `/api`) |
| `npm run build` | Typecheck → Vite client build → tsup Node server bundle → esbuild Worker bundle (`dist/`) |
| `npm start` | Production server serving SPA + API from one port |
| `npm run build:worker` | Bundle only the Cloudflare Worker entry (`dist/worker/entry.js`) |
| `npm run deploy:cf` | `npm run build` then `wrangler deploy` to Cloudflare |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest unit + API integration tests (temp DB + local stub AI server) |
| `npm run test:e2e` | Playwright workflow against the production build, installed Chrome and the test-only stub AI server |
| `npm run verify` | typecheck → unit/API tests → build → E2E |
| `npm run seed:demo` | Optional local helper: create a demo account + empty project (with default rules/banned words). No fake content. Override with `npm run seed:demo -- "Name" email password` |

`npm run test:e2e` expects `npm run build` to have run (use `npm run verify` for the full chain).
E2E artifacts (screenshots and downloaded exports) are written to `tests/e2e/.artifacts/<timestamp>/`
and are git-ignored.

## Testing and verification

- **Unit + API (76 tests):** banned-word matcher, word count, JSON extraction, HTML
  normalization/sanitization, export builders; auth, CSRF, sessions, project/knowledge/rules/
  banned-words CRUD, provider encryption/masking/adapters, brief/outline/section generation,
  corrective retry, rewrite, autosave, export, honest failure paths, cross-user isolation.
- **Browser E2E (19 steps):** register → project → knowledge → rules → provider test/load models →
  document setup → brief generation/edit/reload → outline edit/add/reorder/generate/confirm →
  section generation and sequential generate-all → live checks and banned word → simulated
  upstream failure → rewrite with instructions → autosave, flush-before-export, preview, Markdown +
  HTML downloads → section-switch flush → reload → export `409` UI → server restart persistence →
  zero page errors.

Results and evidence are recorded in [`docs/VERIFICATION.md`](./docs/VERIFICATION.md).

## Project structure

```
shared/        Types, banned-word matcher, word counter (no Node/DOM APIs)
server/        Express 5 API, SQLite migrations, auth/CSRF, encryption, AI adapters,
               prompt builders, generation pipeline, sanitization, export
src/           React 19 + React Router 7 SPA (pages, components, contexts, styles.css)
tests/         Vitest unit + API suites, test-only stub AI server, Playwright E2E
docs/          MASTER_PRODUCT_SPEC.md, ARCHITECTURE.md, VERIFICATION.md
scripts/       seed-demo.ts (optional local account helper), build-worker.mjs (Worker bundle)
worker/        Cloudflare Worker entry, Durable Object SQLite adapter, Fetch router shim
wrangler.jsonc Cloudflare Workers deployment config (Assets + Durable Object)
public/        Static files copied into the client build (`_headers` security policy)
```

Further detail: [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) and
[`AGENTS.md`](./AGENTS.md) (development rules and conventions).

## Honest limitations

- **No production AI credentials were available when this MVP was verified.** Generation and
  adapters were exercised over real loopback HTTP against a protocol-compatible stub under
  `tests/` (OpenAI-compatible, Anthropic- and Gemini-shaped). No vendor-hosted model was called
  during verification; configure your own key and use **Test connection** to verify a live
  provider. The stub is never imported by application code.
- **MVP only.** SERP/competitor research, keyword clustering, semantic coverage maps, NLP term
  enrichment, content scoring, internal linking, JSON-LD schema generation, refresh audits,
  publishing connectors, collaboration/version history and localization are Phase 2 and not
  implemented.
- Generation is synchronous (no streaming), with a 120 s default timeout per request. "Generate
  empty sections" runs sequentially from the browser so partial progress is kept.
- Local single-process deployment: SQLite, in-memory auth rate limiting, no multi-instance
  coordination. Set `WRITER_COOKIE_SECURE=true` behind HTTPS.
- Exports are Markdown and HTML only.
- Browser automation covers Chrome; other browsers are not part of the automated E2E run.
