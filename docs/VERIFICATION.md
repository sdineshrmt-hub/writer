# RankMeTop Writer — Verification Record

Verification date: **2027-01-01** (UTC artifacts; local machine timezone displayed in UI).

Environment:

| Item | Value |
| --- | --- |
| OS | macOS (darwin); local single-process deployment and a hosted Cloudflare Workers deployment (see §6) |
| Node.js | v26.15.1 (`node:sqlite` built-in) |
| npm | 11.21.3 |
| Browser (E2E) | Google Chrome 159.0.8154.113, driven by `playwright-core` (installed Chrome channel, headless) |
| Database | Temporary SQLite file per run (`WRITER_DB_PATH` in a temp dir) for automated tests; Durable Object SQLite for the hosted deployment |
| AI provider used | Local OpenAI-compatible HTTP stub (`tests/e2e/stub-server.ts`, `tests/helpers/stub-ai-server.ts`) on loopback |

## 1. Automated commands

All commands were run from the repository root with Node on `PATH`:

```bash
export PATH="$HOME/.local/node/bin:$PATH"
npm run verify
```

`npm run verify` chains: `typecheck` → `vitest run` → `build` (Vite client + tsup Node server +
esbuild Worker bundle) → `test:e2e` (Playwright workflow against the production build).

### 1.1 Final results

| Stage | Result |
| --- | --- |
| `npm run typecheck` (`tsc --noEmit`) | Passed, 0 errors |
| `npm test` (`vitest run`) | **5 test files, 76 tests passed**, 0 failed (~1.7 s) |
| `npm run build` | Passed — `dist/client` (Vite 8), `dist/server/index.js` (ESM bundle, ~155 KB), `dist/worker/entry.js` (Worker bundle, ~1.1 MB / ~303 KB gzip) |
| `npm run test:e2e` | **Passed — 19 workflow steps**, 18 screenshots, 2 downloads (`export.md`, `export.html`), 9 stub AI chat requests, 0 uncaught page errors |

### 1.2 Unit & API integration coverage (76 tests)

| File | Focus |
| --- | --- |
| `tests/unit.shared.test.ts` | Banned-word matching (case-insensitivity, word endings, apostrophes, regex validation), word counting, plain-text extraction |
| `tests/unit.services.test.ts` | JSON extraction (fences, nested objects, arrays), HTML normalization/sanitization (scripts/events/links stripped, allowlist), fabricated-link removal, Markdown/HTML export builders |
| `tests/api.auth-projects.test.ts` | Register/login/logout/me, password hashing, session survival, CSRF header enforcement, auth redirects, rate limiting, project CRUD + seeded default rules/banned words, knowledge CRUD, rules/banned-word CRUD, ownership isolation (`404` for foreign resources), cascade deletes |
| `tests/api.providers.test.ts` | Provider CRUD, AES-256-GCM key storage, masked `last4` (key never returned), single default provider, key retention/clearing, loopback-without-key rule, connection test success/failure without key leakage, model listing, Anthropic and Gemini adapters (headers, body shape, thinking/thinkingConfig retry), redaction of echoed keys, content-block handling, cross-user `404` |
| `tests/api.content.test.ts` | Full content workflow through real HTTP against the stub server: `412 AI_NOT_CONFIGURED` with no provider and no simulated content; real connection test; brief generation grounded in knowledge/rules/banned words; brief edit preserving outline; manual outline add/insert/update/reorder/delete; section generation (sanitize + word count); previous-section + instructions in prompt; banned-word corrective retry and remaining issue reporting; rewrite with current HTML + rejection on empty text; fabricated-link stripping while keeping knowledge/project links; autosave sanitization + word count; Markdown/HTML export bytes and filenames; empty-section omission and `409 NOTHING_TO_EXPORT`; outline regeneration `409 OUTLINE_HAS_CONTENT` protection; restore outline from brief; honest provider failure preserving existing content; invalid-JSON failure and first-attempt schema repair; cross-user isolation; setup validation and cascading document delete |

### 1.3 Browser E2E workflow (`tests/e2e/workflow.mjs`)

Target: production build (`NODE_ENV=production node dist/server/index.js`) serving the SPA + API on
a free loopback port, with a fresh temp SQLite DB. The stub AI server runs as a separate process
behind its real HTTP endpoint; the app uses its ordinary OpenAI-compatible adapter (no test hooks
in application code).

Steps executed (all passed):

1. Register a new account → redirected to empty Projects state.
2. Create a client project (name, domain, industry, description, audience, tone) → overview shows
   `10 · 12` default rules/banned words and an empty content list.
3. Add two knowledge entries (one with source URL, one without) → enabled count and cards shown.
4. Review seeded writing rules; add a rule; switch to Banned words, confirm seeded list, add a
   banned word → visible in table.
5. Add a custom OpenAI-compatible provider pointing at the stub; confirm it becomes default with
   no key stored; **Test connection** shows `Connected in N ms` with model and reply; **Load
   models** lists the stub's 2 models.
6. Create a content piece from the form; confirm it routes to the Brief stage; edit Setup later
   and save → `Setup saved.` toast.
7. Brief empty state → **Generate brief with AI** → recommended title/meta/angle/plan filled,
   proposed outline card has 3 items, "Research notes — to verify, not live research" panel and
   "Approximate appearance only" SERP preview present.
8. Edit the brief angle and save → toast + "All changes saved"; reload page → both angle and
   recommended title persisted.
9. Outline: 3 sections created from the brief; edit heading and save one change; add a manual
   section; move it up (order persisted via API); generate one section from its card → "Generated"
   pill + content excerpt; click **Generate outline with AI** → confirmation dialog
   "Replace the outline and delete written text?" appears; Cancel keeps 4 sections and generated
   text; leave an unsaved edit on another card and click **Open in editor** → pending change is
   saved first, then workspace opens with the first section active.
10. Write: first section content visible; switch to section 2, **Generate this section** →
    content + provenance meta + `2/4 written`; **Generate 3 empty sections / Generate 2 empty
    sections** (after generating one manually) runs sequentially → toast `Generated 2 sections with
    AI.`, progress `4/4 written`, no empty indicators remain.
11. Checks tab: live checks show "No banned words in the current text.", word-range meter and the
    writing-rules checklist (including the custom "Use metric units" rule); typing `synergy`
    (the custom banned word) into the editor without saving makes it appear in Banned words with
    its replacement hint and increments the Checks badge.
12. Toggle stub to fail with HTTP 500 → **Rewrite with AI** shows an inline alert:
    `Generation failed (AI_PROVIDER_ERROR)` … "Your section text was not changed."; editor text is
    byte-identical before/after; error toast shown; panel scrolls to reveal the alert.
13. Restore stub → add extra instructions ("Emphasise what happens at the first visit.") →
    **Rewrite with AI** produces the stub's rewritten draft, provenance shows provider
    `Stub AI`, model `stub-model-a`, and autosave reaches "All changes saved".
14. Type ` E2E-LIVE-EDIT` at the end of the editor (footer shows "Unsaved changes") and
    immediately click **Export Markdown** → header flushes first, download `practical-guide.md`
    contains the new unsaved text, the recommended title as H1/front-matter, section `##`
    headings, and no writing rules; toast confirms download. Preview modal shows the recommended
    title and includes the just-saved edit; **Export HTML** downloads `practical-guide.html` with
    full document markup, `<title>`, and the same content.
15. Switch to section 4, type ` SWITCH-EDIT`, immediately switch sections → leaving section is
    flushed; returning to section 4 shows the edit; section 2 still has the earlier edit.
16. Reload the workspace → both edits and the rewritten text persist, autosave is clean.
17. Create a second, empty document and click **Export Markdown** → error toast
    "There is no written content to export yet. Generate or write at least one section first."
    (API `409 NOTHING_TO_EXPORT` surfaced helpfully).
18. Stop and restart the server on a new port against the same SQLite file; log in again → project,
    document word counts, all section edits (`E2E-LIVE-EDIT`, `SWITCH-EDIT`, rewritten text) and
    the Stub AI provider survive; Test connection succeeds again (key/URL persisted encrypted).
19. Assert zero uncaught page errors across the run.

**Evidence artifacts:** `tests/e2e/.artifacts/2027-01-01T12-23-35-089Z/` (git-ignored) contains
screenshots `01-projects-empty.png` … `18-restart-persistence.png` and the downloaded
`export.md` / `export.html`. The screenshots were reviewed to confirm layout, typography,
empty/loading/error states, the brief research-notes warning, banned-word checks, the rewrite
failure alert, the preview modal, and the export-409 error toast render correctly. Two UX issues
found during this review were fixed and re-verified: (a) dialogs no longer steal focus from a field
already focused inside them, and (b) the assistant panel now scrolls a generation error into view.

## 2. Actual provider calls — honesty note

No production AI credentials were available in the commissioning environment. Therefore:

- Every automated generation test and the E2E run exercise the **real** adapter code over real
  loopback HTTP against a protocol-compatible stub server. The stub is test-only, lives under
  `tests/`, and is never reachable or imported by the application.
- The adapter code paths for OpenAI-compatible, Anthropic and Gemini request/response shapes are
  covered by API tests (including error redaction and compatibility retries), but **no live
  vendor-hosted model was called during verification**.
- To verify with a real model, start the app, open **AI settings**, add a provider with your own
  key, run **Test connection**, then follow the same workflow manually or re-run
  `npm run test:e2e` (which intentionally targets the local stub).

## 3. MVP definition-of-done checklist (spec §10)

| # | Requirement | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Register, log in, log out; sessions survive reloads; protected routes enforce auth | Verified | API auth tests; E2E steps 1, 18; session cookie reload in E2E |
| 2 | Create/edit project; defaults seeded; knowledge/rules/banned words CRUD, toggle, delete | Verified | API projects/content tests; E2E steps 2–4; seeded `10 · 12` visible |
| 3 | Configure provider (encrypted key, never returned), test connection, list models; missing config is explicit, never simulated | Verified | API providers/content tests; E2E steps 5, 12, 18; UI `412` handling |
| 4 | Create content from form, generate validated brief via provider, edit brief, proposed sections populated | Verified | API content tests; E2E steps 6–8 |
| 5 | Edit/reorder outline, generate/regenerate with AI against brief, add/remove sections | Verified | API outline tests; E2E step 9 (edit, add, reorder, save, generate; destructive regeneration guarded) |
| 6 | Generate sections individually, rewrite with instructions, edit in 3-column editor, live word count/banned words/rules/brief, preview assembled document | Verified | API content tests; E2E steps 10–14; screenshot review |
| 7 | Autosave with visible status, survives reload and server restart, failed saves surfaced with retry | Verified | API autosave tests; E2E steps 14–16, 18; failure-state UI implemented and reviewed (save failure path unit-covered via validation/API; live rewrite failure verified). Manual simulated save-failure via DevTools was not separately scripted. |
| 8 | Markdown and HTML downloads with correct content, structure, front matter and filenames | Verified | API export tests; E2E step 14 downloads `practical-guide.md` / `.html` inspected for H1/title, headings, body, live edit |
| 9 | Automated tests cover unit, API (real HTTP stub), security isolation and browser E2E; results recorded here | Verified | 76 Vitest tests + 19-step Playwright E2E; this document |
| 10 | `AGENTS.md`, `README.md`, spec, architecture and verification docs accurate and up to date | Verified | Docs written/updated alongside the MVP; see `README.md`, `AGENTS.md`, `ARCHITECTURE.md` |

## 4. Explicitly out of scope / not verified

- **Phase 2 semantic SEO modules** (spec §9): SERP/competitor research, keyword clustering,
  semantic coverage maps, NLP term enrichment, scoring, internal link graph, schema/metadata
  generation beyond basic title/meta, refresh audits, publishing integrations, collaboration and
  localization. None are implemented, shown in the UI, or claimed.
- **Live third-party provider calls** (see §2).
- **Hosted/multi-user deployment hardening** beyond the single hosted Cloudflare Worker recorded
  in §6: there is no custom domain, WAF/rate-limit rule configuration, backup/export tooling for
  the Durable Object database, or multi-instance load testing. The auth rate limiter is per
  Durable Object instance.
- **PDF/DOCX export** — the spec limits MVP exports to Markdown and HTML.
- **Firefox/Safari browser passes** — E2E ran in Chrome; the UI uses standard APIs and responsive
  CSS but other browsers were not separately executed.

## 5. How to re-verify

```bash
export PATH="$HOME/.local/node/bin:$PATH"
npm ci                 # first time
npm run verify         # typecheck + 76 unit/API tests + production build + Chrome E2E
```

E2E leaves screenshots and the downloaded exports under `tests/e2e/.artifacts/<timestamp>/`
(git-ignored). Set `WRITER_E2E_DEBUG=1` to print the production server log at the end of the run.

## 6. Hosted deployment — Cloudflare Workers

The app is deployed as a single permanent Cloudflare Worker (no tunnel, no local process needed):

- **URL:** https://rankmetop-writer.s-dineshrmt.workers.dev
- **Topology:** Worker static Assets (`dist/client`, SPA fallback, security headers from
  `public/_headers`) + one Durable Object (`WriterDO`) using its SQLite storage as the database.
  The same `server/` route and service modules run inside the Durable Object through
  `worker/express-lite.ts` (Fetch router shim) and `worker/db-do.ts` (`DatabaseSync`-compatible
  adapter over `ctx.storage.sql`). Provider keys remain AES-256-GCM encrypted; the encryption key
  is either the `WRITER_ENCRYPTION_KEY` secret or a key generated once and stored in the Durable
  Object.
- **Deployment:** deployed 2027-01-01 with `npx wrangler deploy` from `wrangler.jsonc`; the checks
  below ran against version `32a3279a-fdfd-4030-a2ee-7fbb1e317bcb`, followed by a config-only
  redeploy (`workers_dev: true`, `preview_urls: false`) as version
  `3e2f9c4a-a3f1-49bd-a82b-3896c6bf957b` whose `/api/health` and `/` returned `200`.

Verification performed against the live URL (real HTTPS through Cloudflare's edge, real remote
Durable Object, no local server or tunnel involved):

1. **HTTP smoke script — 38/38 checks passed.** Health; CSRF rejection without the header
   (`403`); registration + session cookie (`HttpOnly; Secure; SameSite=Lax`); `/me`; wrong
   password `401`; project creation with seeded 10 rules / 12 banned words; knowledge, rule and
   banned-word creation; provider creation with key masked (`••••••••7890`) and raw key absent
   from every response; provider edit keeping the encrypted key; connection test to a fake key at
   `https://api.openai.com/v1` returning structured `ok:false` (`AI_AUTH_FAILED`); document
   creation; empty export `409 NOTHING_TO_EXPORT`; manual section + autosave; HTML sanitization on
   save (script/`javascript:` stripped); Markdown and HTML export downloads; brief generation
   failing honestly with `502 AI_AUTH_FAILED` and **no key prefix in the message**; failed
   generation leaving the brief empty; project/document delete cascade with `404` afterwards;
   logout invalidating the session. Also checked directly: invalid JSON body → `400`, unknown API
   route → `401` when unauthenticated.
2. **Live browser check in installed Chrome — 13/13 checks passed, 0 uncaught page errors.**
   SPA HTML/CSS/fonts load through the Assets binding under the CSP; registration and session
   cookie work and survive reload; project creation via the UI; adding an OpenAI-compatible
   provider via the modal shows only the masked key; **Test connection** reaches
   `api.openai.com`, fails with `AI_AUTH_FAILED`, and the error shows
   `Provider said: "Incorrect API key provided: [redacted] …"` with no key prefix; the Brief page
   shows "Brief generation failed (AI_AUTH_FAILED)" with no brief content; project deletion via
   the confirm dialog works. The only console messages were the expected `401`/`502` network
   responses from the deliberately failing provider calls.
3. **Honest live-provider call:** because the test used a knowingly fake key, the only live
   vendor interaction verified is the authentication error path against `api.openai.com`
   (real HTTP 401 through the production adapter). Successful generation with a valid vendor key
   was **not** re-run on the hosted deployment; the full happy path is covered by the automated
   stub-server tests in §1.

Hardening added during this deployment and covered by the new unit test: provider error messages
now redact partially masked key echoes such as OpenAI's `sk-…****1234` form, not only exact key
matches.

Test accounts created by the live checks use random `smoke-*` / `live-*` emails; all smoke
projects/documents were deleted by the checks. The live checks exercised real outbound network
calls from the Worker, deletion cascades and Durable Object persistence across redeployments.
