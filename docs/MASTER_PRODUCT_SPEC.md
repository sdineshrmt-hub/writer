# RankMeTop Writer — Master Product Specification

> **Status:** Authoritative requirement document for RankMeTop Writer.
> **Version:** 1.0 (MVP baseline)
> **Provenance:** The workspace was delivered empty and no separate specification file
> existed on disk or in project memory. This document was therefore reconstructed from
> the commissioning brief and is the single source of truth from this point forward.
> Any future change to product scope must update this file first.

---

## 1. Product overview

**RankMeTop Writer** is an AI-assisted content production workspace for SEO agencies and
in-house content teams. It turns a client brief into a publish-ready draft through a
controlled, reviewable workflow:

```
Project (client / website)
   └── Business knowledge base, writing rules, banned words
          └── Content setup form
                 └── AI content brief
                        └── Editable outline
                               └── Section-by-section AI drafting in a 3-column editor
                                      └── Autosaved document
                                             └── Markdown / HTML export
```

The product is deliberately **human-in-the-loop**: AI proposes, the writer reviews and
edits. Nothing is published automatically. Every AI call uses the user's own configured
provider credentials, and the product never fakes, simulates, or silently substitutes a
"successful" AI response.

### 1.1 Goals (MVP)

1. Let a writer go from a new client project to an exported, edited draft without leaving
   the application.
2. Make every AI generation grounded in the project's own knowledge base, writing rules
   and banned-word list.
3. Never lose work: every edit is autosaved to persistent storage.
4. Be honest: show real errors when AI is not configured or fails; never fabricate content,
   research, statistics, sources or success states.
5. Be operable locally on a single machine (single Node process + SQLite file) and easy to
   deploy behind a reverse proxy.

### 1.2 Non-goals for the MVP

- Multi-tenant organizations, billing, subscriptions, SSO.
- Live SERP/competitor research, keyword-volume APIs, backlink or rank data.
- Direct publishing to a CMS.
- Real-time multi-user co-editing.
- The advanced semantic SEO modules listed in §9 — these are explicitly **deferred** until
  the MVP workflow has been built, tested and verified end to end.

---

## 2. Personas

| Persona | Need |
| --- | --- |
| **SEO writer / content editor** | Turn a keyword and client context into an outline and polished draft quickly, without violating client style rules. |
| **SEO strategist** | Encode the client's positioning, audience and offers once, then reuse it across many pieces. |
| **Agency owner / reviewer** | Trust that drafts respect banned words and business facts, and that work is saved and exportable. |

---

## 3. Guiding principles

1. **Real AI only.** Generation endpoints call the configured provider over the network.
   There is no mock mode, no deterministic "demo" content, and no fallback that pretends a
   generation succeeded.
2. **Grounded in the project.** Briefs, outlines and section drafts receive the project's
   knowledge base, enabled writing rules and banned words. Prompts forbid inventing
   statistics, prices, certifications, client names, quotes or URLs.
3. **The writer is in control.** Briefs are editable, the outline is fully editable before
   and after generation, and generated section content can be rewritten, regenerated or
   hand-edited at any time.
4. **Persistent by default.** Projects, knowledge, rules, documents, outlines, section
   content and AI settings survive server restarts and browser reloads.
5. **Functional over decorative.** Every screen exists to complete a workflow step.
   Interface chrome stays quiet and consistent.
6. **Fail loudly and helpfully.** Missing provider credentials, invalid keys, rate limits,
   timeouts and malformed model output produce explicit, actionable errors. A failed
   request never overwrites existing content.
7. **Phased delivery.** Finish and verify the MVP before starting Phase 2 modules.

---

## 4. Glossary

| Term | Meaning |
| --- | --- |
| **User** | An authenticated account (email + password). Owns projects and AI provider settings. |
| **Project** | A client brand or website. Container for knowledge, rules, banned words and documents. |
| **Knowledge entry** | One atomic fact or guidance item in a project's business knowledge base, with category, title, content and optional source URL. |
| **Writing rule** | A configurable instruction the AI must follow (e.g. "Prefer active voice"). Categorized and toggleable. |
| **Banned word** | A term or phrase (or regex) the draft must avoid, with an optional preferred replacement and severity. |
| **AI provider** | A saved provider configuration: name, adapter kind, base URL, encrypted API key, default model, temperature and max output tokens. Exactly one provider per user is the default. |
| **Document** | A piece of content being produced. Holds the setup form data, the generated brief and the ordered sections. |
| **Setup form** | The content creation form: working title, content type, keywords, intent, audience, tone, target length, CTA and notes. |
| **Brief** | Structured strategy produced by AI (titles, meta, angle, key points, questions, entities, research notes, proposed outline) and editable by the user. |
| **Outline / Section** | An ordered list of sections (H2 or H3) with heading, summary, key points, keywords, target word count and generated body content. |
| **Workspace (writing)** | The three-column editor: outline navigator (left), rich-text editor for the active section (center), AI assistance + checks + brief (right). |

---

## 5. MVP functional requirements

Each requirement is numbered for traceability to tests (`tests/` and `docs/VERIFICATION.md`).

### M1 — Authentication and accounts

- **M1.1** Register with name, email and password. Email is normalized (trimmed, lowercase)
  and unique. Password minimum 8 characters. Stored as a salted `scrypt` hash; never logged
  or returned.
- **M1.2** Log in with email + password; receive an `HttpOnly`, `SameSite=Lax` session
  cookie. Sessions are stored server-side (hashed token) with a 30-day expiry.
- **M1.3** Log out invalidates the server session and clears the cookie.
- **M1.4** `GET /api/auth/me` returns the current user or `401`. All project, knowledge,
  rule, document, AI-provider and export endpoints require authentication.
- **M1.5** Strict ownership isolation: a user can never read or mutate another user's
  projects, documents, sections, rules or providers (respond `404` to avoid leaking
  existence).
- **M1.6** State-changing API requests require a custom `X-Requested-With: writer` header
  (CSRF hardening) in addition to `SameSite=Lax` cookies. Login/register attempts are
  rate-limited in memory.
- **M1.7** The UI redirects unauthenticated visitors to `/login` and remembers the
  intended path.

### M2 — Project management

- **M2.1** Create, list, view, edit and delete projects. Fields: name (required), domain,
  industry, description, default audience, default tone, primary language, extra notes.
- **M2.2** Project list shows document count, last activity and creation date. Projects
  are searchable by name/domain.
- **M2.3** Creating a project seeds the default writing rules and default banned words
  (§M5.4, §M5.5) so the project is usable immediately. Defaults are ordinary records:
  editable, toggleable, deletable.
- **M2.4** Deleting a project permanently removes its knowledge, rules, banned words,
  documents and sections after an explicit confirmation.
- **M2.5** Project navigation exposes: Overview, Knowledge base, Writing rules, AI
  settings (global), and documents.

### M3 — Configurable AI provider integration

- **M3.1** Users can save one or more providers. Supported adapter kinds:
  - **OpenAI-compatible** (`/chat/completions`): OpenAI, OpenRouter, NVIDIA NIM, and any
    custom OpenAI-compatible endpoint (e.g. local Ollama / LM Studio / vLLM).
  - **Anthropic** Messages API.
  - **Google Gemini** `generateContent` API.
- **M3.2** Provider fields: display name, kind, base URL, API key, model, temperature
  (0–2 for OpenAI-compatible, clamped to provider limits), max output tokens.
  Presets prefill base URL and sensible defaults for OpenAI, OpenRouter, NVIDIA NIM,
  Anthropic, Google Gemini and Custom.
- **M3.3** API keys are encrypted at rest with AES-256-GCM. The key-encryption secret comes
  from `WRITER_ENCRYPTION_KEY` or an auto-generated `data/secret.key` (mode 0600). Keys are
  never returned by the API (only a masked `••••last4`) and never written to logs.
- **M3.4** "Test connection" performs a real, minimal completion with the saved credentials
  and model and reports success with latency or the provider's error message.
- **M3.5** "Fetch models" lists available model IDs from the provider for selection.
  Failure is reported without blocking manual model entry.
- **M3.6** Exactly one provider per user is the default and is used for all generations.
  A user may switch the default at any time. Deleting the default promotes another
  provider if one exists.
- **M3.7** Custom base URLs must be `https://` (plain `http://` is allowed only for
  loopback hosts to support local model servers). Credentials embedded in URLs are
  rejected.
- **M3.8** When no default provider exists, or it has no key/model, generation endpoints
  return `412 Precondition Failed` with code `AI_NOT_CONFIGURED` and an actionable message.
  The UI links to AI settings. No content is generated or simulated.
- **M3.9** Provider failures (401/403 auth, 404 model, 402 credits, 429 rate limit, 5xx,
  timeout, network, empty or reasoning-only response) are translated into clear API errors
  (`502`/`504`) with the provider's message; existing content is left untouched.

### M4 — Business knowledge base

- **M4.1** Full CRUD for knowledge entries scoped to a project. Fields: category, title
  (required), content (required), optional source URL, enabled flag.
- **M4.2** Categories: Brand, Audience, Product/Service, Offer/Pricing, Differentiator,
  Proof/Trust, Process, FAQ, Tone & Style, Restriction, Other.
- **M4.3** Entries can be filtered by category, searched by text and toggled enabled/disabled.
  Disabled entries are excluded from AI prompts.
- **M4.4** The knowledge base is injected into brief, outline and section prompts, grouped
  by category and bounded to a safe character budget. The UI shows how many enabled entries
  will be used.
- **M4.5** Empty state explains what to add and why; no sample/fake business facts are
  pre-filled.

### M5 — Writing rules and banned words

- **M5.1** Full CRUD for writing rules scoped to a project. Fields: title, instruction
  (required), category (Style, Structure, SEO, Tone, Compliance, Other), enabled flag,
  order.
- **M5.2** Full CRUD for banned words/phrases scoped to a project. Fields: term (required),
  optional suggested replacement, severity (`warn` or `error`), `is_regex` flag, enabled
  flag. Regex entries are validated on save.
- **M5.3** Enabled rules and banned words are injected into every generation prompt.
  Section generation additionally runs a deterministic banned-word check and retries the
  model **once** with the exact violations if any are found. Remaining violations are
  reported as issues, never hidden.
- **M5.4** Default seeded writing rules: clear direct sentences; active voice; front-load
  key information; no filler introductions; specific examples over vague claims; define
  jargon on first use; vary sentence length; address the reader directly; no fabricated
  statistics, quotes, certifications or URLs; match the requested word count within ±10%.
- **M5.5** Default seeded banned words: "delve", "unlock", "game-changer", "in today's
  fast-paced world", "it goes without saying", "elevate", "seamless", "leverage",
  "cutting-edge", "revolutionary", "world-class", "look no further". Each ships with a
  replacement hint.
- **M5.6** Non-regex single-word terms match common inflections (e.g. "unlock" matches
  "unlocks/unlocked/unlocking"; "elevate" matches "elevating"). Multi-word phrases match as
  case-insensitive whole phrases. All matching is case-insensitive. The same matcher is
  used on client and server (`shared/banned.ts`).

### M6 — Content creation form

- **M6.1** Accessible from a project ("New content") with fields:
  - Working title (required)
  - Content type (Blog post, Listicle, How-to guide, Comparison, Pillar guide, Landing
    page, Product/service page, FAQ, Other)
  - Primary keyword (required)
  - Secondary keywords (comma or newline separated)
  - Search intent (Informational, Commercial, Transactional, Navigational, Comparison)
  - Target audience (defaults to project's default audience)
  - Tone of voice (defaults to project's default tone)
  - Language (defaults to project language, default "English")
  - Target word count (integer, 300–10,000, default 1500)
  - Primary CTA / conversion goal
  - Additional instructions / notes
- **M6.2** Submitting creates a document and navigates to its Setup tab. Setup stays
  editable; saving updates the document form data.
- **M6.3** Validation errors are shown inline per field.

### M7 — Content brief generator

- **M7.1** "Generate brief" calls the default AI provider with a structured prompt
  containing: setup form data, project profile, enabled knowledge entries, enabled writing
  rules and enabled banned words.
- **M7.2** The model must return JSON validated by a zod schema. The brief contains:
  `recommended_title`, `meta_title` (≤ 70 chars), `meta_description` (≤ 170 chars), `slug`,
  `search_intent_summary`, `audience_summary`, `angle`, `hook`, `tone_guidance`,
  `primary_keyword`, `secondary_keywords[]`, `entities_or_terms[]`, `key_points[]`,
  `questions_to_answer[]`, `cta_suggestion`, `research_notes[]` (things the writer should
  verify; explicitly model knowledge, not live research), and `outline[]` (proposed
  sections with heading, level 2|3, summary, key_points, keywords, target_words).
- **M7.3** Prompts forbid inventing statistics, prices, certifications, named clients,
  quotes, studies or URLs. `research_notes` must be phrased as items to verify, not as
  asserted citations. The UI labels them "to verify — not live research".
- **M7.4** The brief is persisted on the document with the provider/model name and
  timestamp. The brief is fully editable field-by-field (lists edited as one-per-line
  text) and saved via `PUT /api/documents/:id/brief`.
- **M7.5** On first brief generation, if the document has no sections, the brief's proposed
  outline is materialized as editable sections. Regenerating a brief never deletes or
  modifies existing sections or content.
- **M7.6** Malformed model output is repaired with at most one schema-aware retry; if it
  still fails, return `502 AI_INVALID_RESPONSE` and save nothing. Previous briefs are not
  overwritten on failure.

### M8 — Editable outline builder

- **M8.1** The Outline tab lists sections in order. Each section shows and edits: heading,
  level (H2 / H3), summary/brief, key points (one per line), focus keywords (comma
  separated), target word count. Content status (Not written / Generated / Edited) and
  word count are visible.
- **M8.2** Reorder sections (move up/down), add a section, delete a section, set H2/H3.
  H3 sections render indented under their preceding H2.
- **M8.3** "Generate outline with AI" produces a validated outline from the setup + brief
  + knowledge + rules. If any section already contains content, replacement requires an
  explicit confirmation flag and is never silent. "Use proposed outline from brief"
  restores the brief's proposed sections (with the same protection).
- **M8.4** The document header shows workflow progress (Setup → Brief → Outline → Write).
  The UI warns before leaving the outline with unsaved field edits.
- **M8.5** Section-level generation can be launched from the outline ("Generate" /
  "Open in editor").

### M9 — Section-by-section AI content generation

- **M9.1** `POST /api/sections/:id/generate` with `{mode: "generate" | "rewrite", instructions?: string, current_html?: string}`.
  - `generate`: writes the section from scratch using its outline spec.
  - `rewrite`: rewrites existing content (prefers `current_html` sent by the editor so
    unsaved edits are respected) with optional custom instructions.
- **M9.2** Prompt inputs: document setup, brief, enabled knowledge, enabled rules, banned
  words with suggestions, full outline as a table of contents (current section marked),
  the previous section's closing text for continuity, the next section's heading, and the
  target section's heading/level/summary/key points/keywords/target words. Output length
  should be within ±10% of the target.
- **M9.3** Model output is normalized: code fences stripped; Markdown converted to HTML
  when the model returns Markdown; limited to safe rich-text tags (`p`, `h3`, `h4`, `ul`,
  `ol`, `li`, `strong`, `em`, `u`, `s`, `blockquote`, `a`, `code`, `pre`, `hr`, `br`, plus
  basic tables); scripts, styles, event handlers and non-http(s) links are stripped; a
  leading duplicate of the section heading is removed.
- **M9.4** The stored content is sanitized HTML plus plain-text word count. Section stores
  `generated_at`, `generated_by_model` and generation mode for provenance. A failed
  generation never overwrites existing content.
- **M9.5** After writing, banned words are checked; if present, one corrective retry is
  made listing the violations. If violations remain, the response includes `issues` and
  the UI surfaces them in the Checks panel.
- **M9.6** Generating one section never triggers generation of other sections. "Generate
  all empty sections" runs sequential single-section calls from the client, stops at the
  first failure and reports which sections completed.

### M10 — Three-column rich-text writing workspace

- **M10.1** Layout: left = outline navigator; center = section heading + rich-text
  editor; right = tabbed panel (Assist, Checks, Brief). Collapses gracefully on narrow
  screens.
- **M10.2** Left column: every section with level indentation, status dot, word count,
  active highlight; click to switch section (URL `?section=` persists selection);
  "Add section" shortcut; link to full outline builder; progress (sections written,
  words vs. target).
- **M10.3** Center column: active section heading and level badge; rich-text toolbar
  (undo, redo, bold, italic, underline, strikethrough, H3, H4, paragraph, bullet list,
  ordered list, blockquote, link add/remove, horizontal rule, clear formatting);
  editor surface with placeholder; empty state with "Generate this section"; footer with
  live word count vs. target and save status.
- **M10.4** Right column — Assist tab: section spec (summary, key points, keywords),
  optional instructions textarea, "Generate section" (when empty) or "Regenerate" /
  "Rewrite with AI" (when content exists, using current editor content), and a
  "Fix banned words" shortcut when violations exist. Generation is disabled with a link
  to AI settings when no provider is configured.
- **M10.5** Right column — Checks tab: word count vs. target (with tolerance), live banned
  word matches (term, suggestion, severity, surrounding snippet), and the enabled writing
  rules as a reference checklist.
- **M10.6** Right column — Brief tab: read-only key brief fields (angle, meta, key points,
  questions) with a link to edit the brief.
- **M10.7** Preview: a read-through modal renders the assembled document (title + all
  sections in order, including unsaved editor text for the active section). Export
  actions (Markdown, HTML) live in the workspace header. Exports use the latest saved
  content.

### M11 — Autosave and persistent document storage

- **M11.1** Editor edits are autosaved (debounced ~900 ms) via `PATCH /api/sections/:id`
  with `content_html` and `content_json`. Switching sections, opening preview, or leaving
  the page flushes pending changes immediately.
- **M11.2** Save status is visible at all times: "All changes saved", "Saving…",
  "Unsaved changes", or "Save failed — Retry". Failures keep the pending payload and offer
  retry; they are never silently swallowed.
- **M11.3** Section status becomes `edited` after a manual save that follows a generation
  (or `edited` for any non-empty manual content); word count is recomputed server-side on
  every content save.
- **M11.4** `beforeunload` warns when a save is pending or failed and attempts a keepalive
  flush.
- **M11.5** All data is stored in SQLite (`data/writer.db` by default, override with
  `WRITER_DB_PATH`). WAL mode and foreign keys enabled. Restarting the server and
  reloading the browser restores the document, active section and content exactly.
- **M11.6** Saving a section only updates that section and the document's `updated_at`;
  concurrent saves from the same user are last-write-wins per section and never corrupt
  ordering.

### M12 — Markdown and HTML export

- **M12.1** `GET /api/documents/:id/export?format=md` returns a Markdown attachment:
  YAML front matter (title, description/meta description, slug, primary keyword, secondary
  keywords, language, generated date), H1 title, then each section as `##`/`###` heading
  with body converted from HTML to Markdown (ATX headings, `-` bullets, fenced code,
  GFM tables). The filename is `<slug>.md`.
- **M12.2** `GET /api/documents/:id/export?format=html` returns a standalone HTML5
  document with `<title>`, meta description, embedded print-friendly CSS, `<article>` with
  H1 and sections (`<section>` with H2/H3 and body). Filename `<slug>.html`.
- **M12.3** Exports contain only saved content in outline order. Empty sections are omitted
  from Markdown and HTML body output. Both formats leave the brief out of the article body.
- **M12.4** The UI triggers authenticated downloads from the workspace header and shows a
  helpful error if the document has no content to export (still allowing an empty draft
  export? No — return `409 NOTHING_TO_EXPORT` with a clear message).

---

## 6. Non-functional requirements

### 6.1 Security & privacy
- Passwords hashed with `scrypt` (per-user salt, timing-safe comparison).
- Session tokens random 256-bit, stored hashed, `HttpOnly` + `SameSite=Lax` cookies;
  `WRITER_COOKIE_SECURE=true` enables `Secure` for HTTPS deployments.
- API keys encrypted at rest (AES-256-GCM); secrets (`data/secret.key`, `.env`, `data/`) are
  git-ignored and never returned unmasked.
- All inputs validated with zod at API boundaries; HTML sanitized on write and on render
  paths that accept generated HTML; exported HTML is generated from sanitized stored HTML.
- SQL uses prepared statements only.
- AI provider calls are made server-side only; keys never reach the browser.
- Startup logs must not print secrets. No third-party analytics or CDNs; fonts self-hosted.

### 6.2 Reliability
- A failing AI request never deletes or overwrites existing content.
- Brief/outline JSON is validated; malformed output becomes an explicit error.
- Database writes for multi-step operations (e.g. brief + sections) run in a transaction.
- Server handles graceful shutdown (`SIGINT`/`SIGTERM`) closing the HTTP server and DB.

### 6.3 Performance
- Interactive UI responses < 200 ms locally; autosave round-trip < 150 ms locally.
- Default AI request timeout 120 s (configurable via `WRITER_AI_TIMEOUT_MS`); provider
  `max_tokens` respected.
- Client bundle built with Vite; route-level code splitting is optional for MVP.

### 6.4 Accessibility & UX
- Semantic HTML, labelled form controls, visible focus styles, keyboard-operable controls,
  adequate color contrast, meaningful empty/loading/error states.
- Every async action shows progress and an explicit success or failure outcome.

### 6.5 Browser support
- Current evergreen desktop browsers (Chrome, Safari, Firefox, Edge). Responsive down to
  tablet width; the 3-column workspace stacks on narrow screens.

---

## 7. Data model (SQLite)

| Table | Purpose | Key columns |
| --- | --- | --- |
| `users` | Accounts | id, email (unique), name, password_hash, created_at |
| `sessions` | Server sessions | id (token hash), user_id, expires_at, created_at |
| `projects` | Client/website workspaces | id, user_id, name, domain, industry, description, audience, tone, language, notes, timestamps |
| `knowledge_entries` | Business knowledge base | id, project_id, category, title, content, source_url, enabled, timestamps |
| `writing_rules` | Custom writing rules | id, project_id, title, instruction, category, enabled, position, timestamps |
| `banned_words` | Banned terms | id, project_id, term, suggestion, severity, is_regex, enabled, timestamps |
| `ai_providers` | Provider configs | id, user_id, name, kind, base_url, api_key_enc, api_key_last4, model, temperature, max_tokens, is_default, timestamps |
| `documents` | Content pieces | id, project_id, user_id, title, content_type, primary_keyword, secondary_keywords (JSON), search_intent, audience, tone, language, target_words, cta, notes, brief_json, brief_generated_at, brief_provider, brief_model, timestamps |
| `sections` | Outline + content | id, document_id, position, level, heading, summary, key_points (JSON), keywords (JSON), target_words, content_html, content_json, word_count, status, generation_mode, generated_at, generated_model, timestamps |

All ids are UUIDs. All timestamps are ISO-8601 UTC strings. Foreign keys cascade on
delete. Schema migrations are versioned in `server/db.ts` (`PRAGMA user_version`).

---

## 8. API surface (MVP)

Base path `/api`. JSON bodies. Errors use `{ "error": { "code", "message", "details"? } }`.

| Method & path | Purpose |
| --- | --- |
| `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | Accounts and sessions |
| `GET/POST /projects`, `GET/PATCH/DELETE /projects/:id` | Project management |
| `GET/POST /projects/:id/knowledge`, `PATCH/DELETE /knowledge/:id` | Knowledge base |
| `GET/POST /projects/:id/rules`, `PATCH/DELETE /rules/:id` | Writing rules |
| `GET/POST /projects/:id/banned-words`, `PATCH/DELETE /banned-words/:id` | Banned words |
| `GET/POST /ai/providers`, `PATCH/DELETE /ai/providers/:id`, `POST /ai/providers/:id/default`, `POST /ai/providers/:id/test`, `GET /ai/providers/:id/models` | AI providers |
| `GET/POST /projects/:id/documents`, `GET/PATCH/DELETE /documents/:id` | Documents and setup form |
| `POST /documents/:id/brief/generate`, `PUT /documents/:id/brief` | Brief generation and editing |
| `POST /documents/:id/sections`, `POST /documents/:id/sections/reorder`, `POST /documents/:id/sections/generate`, `POST /documents/:id/sections/from-brief` | Outline operations |
| `PATCH/DELETE /sections/:id`, `POST /sections/:id/generate` | Section edit, autosave, AI generation |
| `GET /documents/:id/export?format=md|html` | Export |
| `GET /health` | Liveness |

---

## 9. Phase 2+ — Advanced semantic SEO modules (deferred, not in MVP)

These modules are planned and **must not be started** until the MVP workflow is verified.
They must never be represented as working until implemented with real data sources.

1. **SERP & competitor research** — connect to real search/data providers (e.g. Google
   Custom Search, SerpAPI, DataForSEO) with user-supplied keys; capture top-ranking pages,
   headings and coverage; store research snapshots per document. Requires real API calls
   and clear "source: provider, date" provenance.
2. **Keyword research & clustering** — import keyword lists with real search volume and
   difficulty from a configured data provider; cluster by semantic similarity; map clusters
   to sections and documents.
3. **Semantic coverage / entity map** — extract entities and subtopics from research
   snapshots, compute coverage against the outline, and flag gaps.
4. **NLP term enrichment** — derive relevant terms from actual corpus/research data (not
   model guesses) and track which are used in the draft.
5. **Content scoring & brief compliance** — score drafts on coverage, term usage, length,
   readability, rule adherence and banned-word compliance, with per-section breakdown.
6. **Internal link graph** — model a site's pages/URLs, suggest contextual internal links
   from real project data, and track placed links.
7. **On-page metadata & schema generation** — JSON-LD (Article, FAQPage, HowTo), Open
   Graph tags, canonical and image alt suggestions, validated before export.
8. **Content refresh / decay audit** — import real performance data (GSC or analytics) to
   prioritize updates; never invent traffic or ranking numbers.
9. **Publishing integrations** — WordPress/Webflow/Shopify connectors with authenticated
   publishing and status sync.
10. **Collaboration & history** — teams/roles, comments, section version history and
    diffing, approval workflow.
11. **Localization** — multi-language variants using the same project knowledge and rules.

---

## 10. Definition of done for the MVP

The MVP is complete when, in a fresh environment:

1. A new user can register, log in and log out; sessions survive reloads; protected routes
   enforce authentication.
2. A user can create a project, edit it, and seed defaults appear; knowledge entries,
   writing rules and banned words can be created, edited, toggled and deleted.
3. A user can configure an AI provider (key stored encrypted, never returned), test it,
   and list models. Missing configuration yields an explicit error, never simulated content.
4. A user can create a content piece from the form, generate a validated brief using a real
   provider call, edit the brief, and have proposed sections populated.
5. A user can edit and reorder the outline, generate/regenerate an outline with AI against
   the brief, and add/remove sections.
6. A user can generate sections one by one, rewrite them with instructions, edit them in
   the three-column editor, see live word count / banned-word checks / rules / brief, and
   preview the assembled document.
7. Edits autosave with visible status, survive page reload and server restart, and failed
   saves are surfaced with retry.
8. Markdown and HTML exports download with the correct content, structure, front matter
   and filenames.
9. Automated tests cover unit logic, API workflows (including a real HTTP round-trip to a
   locally stubbed OpenAI-compatible server), security isolation, and a browser E2E run of
   the full workflow. Results are recorded in `docs/VERIFICATION.md`.
10. `AGENTS.md`, `README.md` and this specification are accurate and up to date.
