# Implementation Status

## Stage 1 — Project foundation

**Status:** Complete; setup and local checks passed.

| Requirement | Status |
| --- | --- |
| Architecture and eight-stage requirements documented | Done |
| Hostinger managed-hosting constraints documented provisionally | Done; exact plan not supplied or verified |
| React/Vite and Node/Express project scaffolded | Done |
| Initial dependencies and development scripts configured | Done |
| Backend and frontend environment examples added | Done |
| Secret-safe `.gitignore` added | Done |
| Express API and `GET /api/health` implemented | Done |
| Frontend API URL configured with `VITE_API_BASE_URL` | Done |
| `backend/seed-documents/` directory created | Done |
| Windows PowerShell setup instructions added | Done |
| Backend health test and frontend production build | Passed |

## Stage 1 verification record

| Check | Result |
| --- | --- |
| Node.js/npm availability | Node.js v24.19.0 and npm 11.17.0 available before setup |
| Dependency installation | Passed; `npm install` completed with 0 reported vulnerabilities |
| Backend test | Passed; 1 test, 1 pass |
| Frontend production build | Passed; Vite production build completed with the React plugin enabled |
| Live API health check | Passed; returned `{"status":"ok","service":"article-generator-api"}` |
| Frontend-to-backend browser check | Passed; UI displayed “Backend is connected.” |

`npm install` reported that the `esbuild` install script is pending npm's `allowScripts` approval. The frontend production build still completed successfully.

Stages 2–8 are tracked below. The supplied JSON article rules and inventory are the Stage 3 sources of truth; the intended Hostinger plan remains unverified.

## Stage 2 — Database architecture

**Status:** Complete; local MySQL is connected using the database-scoped `articleflow_app` account, the initial migration is resolved and up to date, immutable-version triggers are installed and tested, and the live MySQL read/write integration test passes.

| Requirement | Status |
| --- | --- |
| MySQL Prisma schema for all requested entities and relationships | Done |
| Append-only prompt and document-configuration version services | Done |
| Provider metadata separated from environment-held API credentials | Done |
| Database client, reusable prompt/configuration services, and health check | Done |
| Stage 3 instruction-import persistence interface (no DOCX parsing yet) | Done |
| Initial MySQL migration generated from the Prisma schema with immutable-version triggers | Done |
| MySQL Server installation and service status | Installed; Windows service `MySQL80` is running and local port 3306 is reachable |
| MySQL administrator connection | Passed; authenticated to the `articleflow` database; credentials not displayed |
| Dedicated local application user | Configured as `articleflow_app`, scoped to the `articleflow` schema; generated password is in ignored `backend/.env` |
| `backend/.env.admin` existence and ignore policy | Present; covered by `.env.*` in `.gitignore`. The workspace has no Git metadata, so Git index-level verification is unavailable |
| MySQL administrator access and effective privileges | Passed; local administrator authenticated to `articleflow` and has `SUPER` and `TRIGGER` privileges; credentials were not displayed |
| Binary logging settings changed | No; trigger creation succeeded with binary logging enabled and `log_bin_trust_function_creators` disabled |
| Failed migration inspected and recovered | Passed; confirmed the 13 schema tables and all 17 foreign keys had applied, and all application tables were empty; created only the four missing triggers with the administrator and used `prisma migrate resolve --applied` |
| MySQL migration status | Passed; Prisma reports schema up to date and no pending migrations |
| Database tables and Prisma migration history verified | Passed; all 13 expected application tables, all 17 foreign keys, and the resolved migration history verified |
| Prompt and document-configuration immutability triggers | Passed; all four update/delete triggers exist with rejecting actions |
| MySQL read/write and immutable-history integration test | Passed against local MySQL; exercised version creation, retrieval, append, and update/delete rejection, with test data rolled back |
| Prisma schema validation and client generation | Passed |
| Backend tests with MySQL integration enabled | Passed; latest full run: 10 pass, 1 database-unavailable-only health test skipped, 0 failures |
| Database health endpoint using `articleflow_app` | Passed; live HTTP 200 `{"status":"ok","service":"article-generator-database"}` |
| Original Stage 1 API health and frontend production build regression checks | Passed; live API health HTTP 200 and Vite production build succeeded |
| Dependency audit | Passed; `npm audit` reported 0 vulnerabilities after pinning Prisma 6.12.0 |

Stage 2 completed before Stage 3 seed data was imported. The database now also contains the Stage 3 article-rules prompt and inventory snapshot described below.

## Stage 3 — Database-driven article rules and inventory import

**Status:** Complete; the source rules are active in MySQL and all 236 inventory records are persisted and verified. No AI provider integration or article generation was added.

| Requirement | Status |
| --- | --- |
| Verify all four supplied source files, validate JSON/count/fields/duplicates, and calculate hashes | Passed; rules and inventory JSON validated; 236 inventory entries, all required fields, unique slugs, and expected statuses verified. Legacy PostgreSQL/Python references were inspected only |
| Preserve original files | Passed; all four files remain unchanged. SHA-256: `article-rules.json` `4BC16600949BB98CEBC8C412D4FC85E097F0DE1236433CF0A5F7837FB4EB4092`; `inventory.json` `F5FE28A87E92A6DEA4AA35CCE5349446B2D3866C4358604D75F154F5E3A7B9EC`; `schema.sql` `63DB2D5048A2AC09EA66ADB75EABE049CA878D3CFCC8E92C5B938A876B5B35D0`; `load_to_db.py` `43D579AFD28EEEEBC63CA671AE809177F211AFF5F2C190F3EAC2B3C596618224` |
| Lossless immutable prompt import and active-prompt retrieval | Passed; prompt `basla-article-rules`, ID `cmv52lc6f0000vlwo36vg55g9`, active database version 1 (source version `2026-10-10`). Full original JSON text, original metadata, and SHA-256 `4BC16600949BB98CEBC8C412D4FC85E097F0DE1236433CF0A5F7837FB4EB4092` verified against the source file |
| Prompt activation and duplicate-import handling | Passed; database-controlled active pointer verified. Repeat import reused the same prompt/version without creating a duplicate |
| Article inventory schema and migration | Passed; additive migration `20261012160000_add_article_inventory` created `ArticleInventory`; no existing table was dropped or rewritten |
| Inventory transactional import, integrity, idempotency, and conflict handling | Passed; 236 records match source title, slug, URL, status, and snapshot date exactly; 236 unique slugs; 67 `published`, 169 `queued`. First import inserted 236; repeat inserted/updated 0 and left all 236 unchanged. MySQL tests also cover updates and conflicts using a rolled-back temporary record |
| Reusable prompt/inventory services | Done; active prompt and version retrieval, activation, inventory listing, exact slug lookup, duplicate-topic candidates, and existing-link candidates are implemented |
| Publication format conflict | Resolved without changing source rules; Markdown remains canonical. Optional DOCX export is a separate pending Stage 6 configuration decision; DOCX export is not implemented |
| Prisma migrations and database health | Passed; both migrations are applied with no pending migrations. Database health endpoint returned HTTP 200 |
| Backend tests with real MySQL | Passed; `DATABASE_TESTS=1 npm test`: 10 passed, 1 skipped (the database-unavailable response test is skipped while `DATABASE_URL` is configured), 0 failed |
| API and frontend regression checks | Passed; `/api/health` and `/api/health/database` both returned HTTP 200; frontend production build succeeded |

**Stage 3 readiness:** Complete. The source rules are active in MySQL; the inventory has 236 verified records. `schema.sql` was not executed, `load_to_db.py` was not executed, and none of the four source files was modified.

**Database readiness:** Ready. `backend/.env` uses the dedicated `articleflow_app` account with privileges scoped to the `articleflow` database. Administrator access was used only to finish the already-failed Stage 2 migration's missing trigger statements; no global MySQL settings were changed.

## Stage 4 — Functional Gemini article generation and research workflow

**Status:** Backend implementation is complete and verified with mocked Gemini responses and live MySQL persistence. Real account authentication/model discovery and API-token authentication are verified. Model-list metadata is available, but inference failed for both the configured model and one free-tier candidate; full article generation is blocked pending Gemini API access/model resolution.

| Requirement | Status |
| --- | --- |
| Official Gemini SDK | Passed; `@google/genai` 2.28.0 installed and used through its `GoogleGenAI` client |
| Free-tier eligibility | User confirmed that the Google AI Studio project is on Free Tier. Official [pricing](https://ai.google.dev/gemini-api/docs/pricing) lists free input/output for the relevant Standard model tier, but the API cannot independently verify the project's billing tier |
| Authenticated model discovery | Passed; the local backend environment has a configured `GEMINI_API_KEY`; authenticated `models.list` returned 45 models supporting `generateContent`. The configured `gemini-3.8-flash` is among them. Listing confirms model metadata access, but did not guarantee inference authorization |
| Account request limits | Exact account/project RPM, TPM, and RPD values are not exposed by `models.list`. Google's [rate-limit documentation](https://ai.google.dev/gemini-api/docs/rate-limits) directs users to the signed-in [AI Studio rate-limit page](https://aistudio.google.com/rate-limit?timeRange=last-28-days); limits vary by model, tier, and project |
| MySQL provider/model/workflow selection | Passed; enabled provider `gemini`, model ID `gemini-3.8-flash`, default workflow `Default Gemini article workflow`, configured output/timeout limits, research disabled, and `automaticFallback: false`. No model change was needed |
| Credential handling | Passed; no API key is stored in provider metadata; `GEMINI_API_KEY` and `ARTICLEFLOW_API_TOKEN` presence checks succeeded without displaying or logging values |
| Stage 4 article API access control (historical) | Passed against the local running app at Stage 4 using the service bearer token. The Stage 5 extension replaces browser-route authorization with user sessions and owner-scoped access; the bearer token is not used by the browser |
| Active prompt and version | Passed; active `basla-article-rules` PromptVersion 1 is loaded from MySQL and passed unchanged as the Gemini system instruction |
| Inventory integration | Passed; exact slug/title and near-duplicate candidates are checked; exact/near duplicate topics stop generation; prompt-permitted inventory links are supplied from stored records only; stale inventory prompts a refresh |
| Research adapter | Implemented modular adapter registry for future authorized providers. No research provider is configured; live fact/source verification and keyword-volume checks are explicitly reported as unavailable/unverified. The submitted keyword is returned only as a provisional phrase, not as a verified shortest natural phrase. No Perplexity/MCP or paid research service was called |
| Prompt-driven validation | Passed unit tests for config-derived front matter, character limits/computed lengths, heading/FAQ structure, word/bullet/figure requirements, keyword placement/density, configured banned patterns, link count/inventory URL validation, disclaimer, and inventory freshness. Semantic quality, truth, exact source support, and search volume are reported unverified where not measurable |
| Generation and persistence APIs | Implemented `POST /api/articles/generate`, article lookup, generation status, conversation history, and validation report routes. Markdown is stored and returned without rewriting; Article, Conversation, Messages, prompt/version references, model metadata, error state, and validation report use the existing MySQL schema |
| Provider failure handling | Passed mocked coverage for absent key, quota exhaustion, unavailable model, timeout, and incomplete/truncated response; no raw provider errors or credentials are returned, and no alternate provider is selected |
| Live database integration | Passed using mocked generation responses; tests exercised active prompt loading, inventory duplicate blocking, mocked successful persistence, conversation history, validation report retrieval, missing-key and quota failures, and incomplete response status. Test fixture rows were rolled back; no real generated article has been saved |
| Backend suite with live MySQL | Passed; latest run `DATABASE_TESTS=1 npm test --workspace backend`: 21 passed, 1 unavailable-database-only test skipped, 0 failed |
| API/database health | Passed; `GET /api/health` and `GET /api/health/database` returned HTTP 200 |
| Frontend regression build | Passed; Vite production build completed |
| Prisma migration state | Passed; no Stage 4 schema migration required and no pending migrations |
| Dependency audit | Passed; `npm audit` found 0 vulnerabilities |
| Real Gemini API connectivity | Authenticated model-list request succeeded and confirmed the configured model is listed with `generateContent` support. Inference availability is unverified/blocked (see below) |
| Minimal Gemini inference | Configured `gemini-3.8-flash` request was rejected with HTTP 403. With approval, an isolated `gemini-2.5-flash` probe (without a database configuration change) was rejected with HTTP 404. Neither request produced a response; credential values and raw provider text were withheld. No successful inference or charge was reported |
| Production generation kill switch | Added a fail-closed `ARTICLE_GENERATION_ENABLED` gate to `POST /api/articles/generate`; it defaults off and returns 503 without invoking the generation service. Set it true only after a legitimate provider/model passes a real connectivity check. The MySQL provider/model configuration and Gemini adapter are unchanged |
| Real article generation API | Not attempted because minimal inference is unavailable. No real article, conversation messages, prompt-version-linked generated response, or live validation report was created |
| Full compliance with saved article rules | Not established; no real article was generated. The missing research adapter would leave source/factual verification and keyword-volume requirements unverified even if generation succeeds |
| Chat UI and DOCX at the Stage 4 boundary | Not implemented at Stage 4, as required |

### Optional Perplexity MCP integration plan (not implemented)

Official Perplexity documentation confirms that its remote MCP server (`https://api.perplexity.ai/mcp`) uses Streamable HTTP and authenticates either with Perplexity OAuth or an API key. OAuth selects an API organization; API-key calls are charged to that key. Perplexity states tool calls are billed at standard API pricing. Its local stdio server explicitly requires `PERPLEXITY_API_KEY`. MCP changes the tool protocol, not the service's cost; it is not a zero-cost workaround. No MCP package was installed, provider was configured, or Perplexity request made.

If separately approved in the future, add an optional backend research adapter keyed by the existing database-selected `ResearchProvider.identifier` and invoked through the existing adapter registry. Prefer the hosted Streamable HTTP transport from the Node.js backend over spawning a persistent local stdio process, subject to Hostinger plan compatibility. Use the official Node MCP client transport, keep OAuth/API credentials only in backend environment or a managed secret store (never MySQL metadata or frontend code), and normalize only explicitly allowed research-tool results into source URLs, titles, retrieval metadata, provenance, and verification status. Keep the database workflow's research-provider selection authoritative; disabled or unavailable providers must remain explicit in the research report. Require explicit billing approval, opt-in configuration, bounded tool access/timeouts, and a successful non-production verification before enabling any calls. Do not scrape sites outside authorized providers or bypass authentication.

### Stage 5 development preview boundary

Stage 5 frontend work may proceed independently of real provider access. Mock responses may be used in automated tests, or in a clearly labeled development-only preview kept separate from production routes and persistence. Preview content must be visibly marked as mock data and must never be represented as generated, researched, or saved output. Do not add a production mock fallback.

**Stage 4 verification:** Backend credentials are configured locally and were checked only for presence. Authenticated `models.list` returned generation model metadata, including `gemini-3.8-flash` and `gemini-2.5-flash`, but inference returned HTTP 403 and HTTP 404 respectively. The list endpoint alone does not establish inference access. No database model change was made. The exact rate limits remain visible only in signed-in [AI Studio](https://aistudio.google.com/rate-limit?timeRange=last-28-days). The protected API token was verified without displaying it. Production article generation is disabled by default and returns 503 unless `ARTICLE_GENERATION_ENABLED=true` is explicitly set after a provider is verified. Do not claim real article generation or full rule compliance until inference and endpoint persistence succeed. No research provider is active, so facts, sources, and keyword volume remain unverified.

## Stage 5 — Professional chat interface and conversation history

**Status: Implemented and live-MySQL verified.** User registration is closed by default, an initial administrator must be provisioned with the one-time bootstrap command, and production article generation remains disabled because real Gemini inference is still unverified. Stage 6 export work is tracked separately below.

| Requirement | Status |
| --- | --- |
| Authentication audit before implementation | Confirmed no User/Session model, password login, registration, user identity, login/logout, or role authorization existed. `ARTICLEFLOW_API_TOKEN` was only a shared service bearer check and did not identify users. `Conversation.ownerId` existed but was not populated or enforced; `Article` had no owner field |
| User and session persistence | Added Prisma `User`/`UserSession` models and additive migration `20261013120000_add_user_authentication`. Existing conversation owner IDs remain nullable; article owner column is nullable to preserve legacy rows. Session identifiers are random opaque values held in HttpOnly cookies; only SHA-256 token hashes are stored in MySQL. Live checks found 17 tables including `_prisma_migrations`, 3 successful migrations, all 4 prompt/document immutability triggers, 236 inventory rows, and active `basla-article-rules` version 1 |
| Password registration and login | Implemented email normalization, 12-72 UTF-8 byte password bounds, bcryptjs cost 12 hashes, generic login failure responses, configured registration defaulting off, login/logout, and auth state retrieval after refresh. No password is returned or stored in frontend storage |
| Secure session and request protections | Implemented HttpOnly, SameSite=Lax cookies; Secure cookies in production; eight-hour expiration; HMAC-derived CSRF proofs; exact allowed-Origin checks on authentication and state-changing routes; CORS credentials; and login/registration IP rate limits. `AUTH_SESSION_SECRET` presence/length was verified without printing it; runtime registration and generation flags are false. `.gitignore` covers `.env` and `.env.*` except `.env.example`; this workspace has no Git metadata, so tracked-index status could not be checked. Memory rate limits are single-process; a shared store is needed before multi-instance scaling |
| Administrator configuration | Added a first-admin-only bootstrap script that refuses after an admin exists. `/api/admin/*` requires a database-backed `ADMIN` role and CSRF/origin validation for changes. Admin routes allow prompt-version activation, default-workflow selection, and provider model/enabled settings without returning provider metadata or credentials |
| User-specific authorization | Generation associates new articles and conversations with the authenticated owner. Reused conversation IDs are checked against that owner. Article list/retrieval/status/validation and conversation list/retrieval all filter by owner; cross-user IDs return 404. Existing null-owner records remain inaccessible rather than being assigned to a new user |
| Conversation and article history | Added `GET /api/conversations` and `GET /api/articles`, both owner-scoped. Frontend reloads them from MySQL after cookie-session restoration; no conversation IDs, passwords, server tokens, or session secrets are saved in localStorage |
| Generation state and original welcome message | Replaced the static “verified generation becomes available” tagline with concise sign-in copy and the non-secret `GET /api/status` result. The composer is disabled unless the server status reports generation enabled. Current kill switch remains false; no Gemini or Perplexity calls were made |
| Chat, errors, Markdown, and export boundary | Responsive chat, Markdown rendering, authenticated request client, login/registration UI, loading/errors, history navigation, and validation report display remain in place. Stage 6 adds a real opt-in DOCX download for saved successful articles; no fake downloads or generated responses |
| Live authentication/database integration | Passed; tests exercised registration, bcrypt hash/no plaintext response, login, hashed session token storage, cookie flags, refresh session retrieval, logout/revocation, cross-user article/conversation denial, and regular-user denial of administrator configuration access. A live app test used the actual server environment and MySQL, confirmed the disabled generation response after authenticated+CSRF validation, and checked unauthenticated denial. Test users, sessions, articles, and conversations were removed; final MySQL user count is 0 |
| Login rate limiting and CSRF/origin protections | Passed; HTTP rate-limit test received 429 at the configured threshold; unit and live API checks rejected missing CSRF proofs and untrusted access without reaching generation |
| Prisma migration behavior | Initial `migrate dev` attempt was blocked because `articleflow_app` cannot create a Prisma shadow database (P3014/P1010). No database or global MySQL settings were changed. Generated the additive schema diff from the live datasource and applied the checked-in migration with `prisma migrate deploy`; the migration succeeded without reset/drop |
| Frontend API tests | Passed; `npm test --workspace frontend`: 5 passed, including credentialed cookies, no Authorization token, CSRF header, and auth/history/status routes |
| React component tests | Passed; `npm run test:ui --workspace frontend`: 7 passed, covering accurate disabled state, login/registration visibility, session/history refresh, navigation, provider errors, Markdown, no browser storage, and sign-out |
| Backend suite with live MySQL | Passed; `DATABASE_TESTS=1 npm test --workspace backend`: 31 passed, 1 expected database-unavailable-only test skipped, 0 failed |
| Prisma migration and schema verification | Passed; schema validation and client generation succeeded; migration status reports schema up to date after `20261013120000_add_user_authentication`. `migrate dev` was blocked by the application user's lack of shadow-database creation rights (P3014/P1010); generated the live datasource diff and applied it using `prisma migrate deploy`. No reset, drop, global MySQL setting change, or existing data rewrite was performed |
| Frontend production build and dependency audit | Passed; `npm run build --workspace frontend` and `npm audit --workspaces` (0 vulnerabilities) |

**Remaining prerequisites:** Provision the first administrator with the documented `auth:bootstrap-admin` PowerShell process-environment workflow, or explicitly set `ALLOW_USER_REGISTRATION=true` if open registration is intended. Real Gemini inference, permitted research verification, and therefore production generation remain unverified and disabled. Hostinger plan compatibility remains unverified. The original article rules/inventory and all historic prompt versions were not changed.

**Stage boundary:** Stage 6 is implemented below. Stage 7 audit results are recorded after Stage 6; Stage 8 has not started.

## Stage 6 — Optional Word document export

**Status: Implemented and MySQL integration-tested.** DOCX is an explicit optional convenience copy, not the normal article publication deliverable. Markdown remains canonical, and `article-rules.json` and `inventory.json` were not modified.

| Requirement | Actual result |
| --- | --- |
| Policy exception and front matter | Documented that the complete YAML front-matter block is omitted from the Word copy as SEO metadata; only the export omits it. The stored and displayed canonical Markdown is never modified |
| Database-controlled approval | Added additive migration `20261014120000_add_optional_docx_export`; it seeds a versioned default formatting preset and singleton `DocumentExportSettings.enabled=false`. Only `/api/admin/documents/export` can change the setting. Enabling requires authenticated administrator authorization, trusted Origin, CSRF proof, a valid active configuration, and `approveMarkdownCanonicalException: true` |
| Editable formatting | Reuses append-only `DocumentConfigurationVersion.formatting` JSON for page size, four margins, body/heading fonts, body size, all six heading sizes, paragraph spacing, and line spacing. Admin endpoints list, create, and append versions; ranges/enums are validated before database writes and before export |
| Owner-only DOCX endpoint | `GET /api/articles/:id/docx` is behind the existing user-session middleware. The database query requires matching article ID, signed-in owner, and `SUCCEEDED`; unknown and foreign-owned articles both return 404. Successful responses stream actual DOCX bytes with the Office MIME type, safe attachment filename, no-store cache policy, and nosniff header |
| Markdown rendering | Uses maintained `docx`, `unified`, `remark-parse`, and `remark-gfm` packages. Exports headings, paragraphs, emphasis, hyperlinks limited to HTTP(S)/mailto, bullet lists, and numbered lists in source order. DOCX bytes are generated in memory; MySQL stores checksum/size/filename and exact configuration/version metadata, not a local file |
| Frontend availability | `GET /api/status` exposes only a boolean availability state. Chat and article history show download controls only when export is enabled and an article is saved with `SUCCEEDED` status. The client uses the authenticated HttpOnly session and downloads the server-returned blob; it never receives a service token |
| DOCX unit coverage | Passed 3 focused tests for DOCX ZIP validity, text/order, front-matter omission, headings/lists/bold/italic/hyperlinks, URL safety, validation errors, owner-filter query, disable gate, and metadata persistence |
| MySQL authentication/authorization integration | Passed through the existing live authorization suite: authenticated owner download succeeds with DOCX MIME/attachment, an unauthenticated request receives 401, another user receives 404, and generated-document metadata/checksum is persisted. The admin enable path rejects missing exception acknowledgement and accepts the explicit acknowledgement. All temporary test rows/settings are cleaned/restored |
| Backend regression suite | Passed after migration; `DATABASE_TESTS=1 npm test --workspace backend`: 34 passed, 1 expected database-unavailable-only test skipped, 0 failed |
| Frontend API tests | Passed; `npm test --workspace frontend`: 6 passed, including binary download and unsafe filename rejection |
| Frontend component tests | Passed; `npm run test:ui --workspace frontend`: 8 passed, including showing a download only when the backend reports enabled and invoking the authenticated download route |
| Frontend production build | Passed; `npm run build --workspace frontend` |
| Prisma/migration checks | `prisma validate` passed; `prisma migrate deploy` applied the additive migration without reset/drop; a subsequent deploy reported no pending migrations. `prisma generate` updated generated model types but exited with Windows `EPERM` while renaming the locked query-engine DLL because the existing local backend process is running. MySQL integration tests exercised the new generated model successfully; rerun `npm run db:generate --workspace backend` after stopping/restarting the local backend to clear this Windows file lock |
| Provider and secret boundary | `ARTICLE_GENERATION_ENABLED=false`, `ALLOW_USER_REGISTRATION=false`, and the database DOCX flag are confirmed false in live status. The local backend `.env` had registration set true; only that non-secret flag was corrected to false and the documented dev stack was restarted. No Gemini/Perplexity calls were made. No API key, user password, session secret, or service token is included in the frontend export path |

**Stage 6 follow-up:** Prisma client regeneration subsequently completed successfully after stopping the local backend to release the Windows query-engine DLL lock. Live Gemini inference and research/source verification remain outstanding from Stage 4 and do not block export tests.

**Stage boundary:** Stage 6 is complete. Stage 7 audit results are recorded below; Stage 8 has not started.

## Stage 7 — End-to-end testing, security, reliability, and production readiness

**Status: Audit and focused fixes complete; production readiness is BLOCKED.** The development application remains available locally. No deployment, database reset, account change, article generation, paid API request, or source rules/inventory edit was performed.

### Audit results and feature classification

| Feature | Classification | Evidence / limitation |
| --- | --- | --- |
| React/Vite, Express, Prisma/MySQL, authenticated UI and production build | VERIFIED WORKING | Frontend tests/build passed; API and database health returned `ok`; frontend returned HTTP 200 |
| Session login/logout, refresh restoration, bcrypt password hashing, HttpOnly cookies, CSRF and trusted-Origin checks | VERIFIED WORKING | Live-MySQL integration and unit coverage passed, including successful logout, cookie/session revocation, login restoration, and subsequent authentication |
| Registration | DISABLED BY CONFIGURATION | `ALLOW_USER_REGISTRATION=false`; integration coverage exercises enabled registration and verifies new accounts get `USER`, not `ADMIN` |
| New article generation and chat submission | DISABLED BY CONFIGURATION | Live `/api/status` reports `generationEnabled=false`; generation returns the existing safe disabled response without calling the provider. The frontend correctly disables the keyword composer and submit action. This is intentional, not an authentication failure; a signed-in user can still review history |
| Gemini provider and configured model | BLOCKED | MySQL still selects `gemini-3.8-flash`; the key is present in the backend environment, but its value was not displayed. No Stage 7 provider request was made. The prior Stage 4 `gemini-3.8-flash` inference probe returned HTTP 403 and a `gemini-2.5-flash` probe returned HTTP 404. Current account access, free-tier eligibility, quotas, and successful inference are unverified |
| External research/source and keyword-volume verification | NOT IMPLEMENTED | Research is disabled, no provider is selected, Perplexity/MCP is not implemented, and factual/source/search-volume verification cannot be claimed |
| Article rule compliance for generated output | BLOCKED | No real article exists to assess. Automated validator coverage tests rule-derived checks, but factual accuracy, semantic quality, source support, and keyword volume remain unverified |
| Saved article/conversation history | VERIFIED WORKING | Owner-scoped retrieval and cross-user denial passed integration coverage. Current database has 0 articles and 0 conversations, so there is no existing history to display |
| DOCX export | DISABLED BY CONFIGURATION | Live database flag remains false and no administrator can enable it currently. Isolated tests verify valid DOCX output, content/order, formatting, ownership, error handling, and enable-flag enforcement |
| Administrator configuration endpoints | BLOCKED | Authorization checks pass, but live MySQL currently has 3 `USER` accounts and 0 `ADMIN` accounts. No identities were read or exposed. Administrator-only operations cannot be used until an authorized first admin is provisioned |
| Database-driven prompt and immutable versions | VERIFIED WORKING | MySQL connection succeeds; active `basla-article-rules` version 1 has the expected source hash; all four immutable-version triggers exist; Prisma reports no pending migrations |
| Imported article inventory | VERIFIED WORKING | 236 MySQL records and 236 unique slugs; previous direct source comparison found 0 missing, extra, mismatched, or duplicate records |
| Existing user/database records | VERIFIED WORKING | Aggregate live counts: 3 users (all `USER`), 2 sessions, 0 articles, 0 conversations. No accounts, sessions, prompts, or inventory records were modified by this audit |
| API error handling and security headers | VERIFIED WORKING | Malformed JSON returns HTTP 400 JSON with a safe client error; Helmet headers include `nosniff`, `SAMEORIGIN`, and `no-referrer`, and `X-Powered-By` is absent. HSTS is production-only and was not live-tested in production mode |
| Request/usage reliability limits | IMPLEMENTED BUT NOT LIVE-VERIFIED | Workflow output/time limits and login/registration IP rate limits exist. Rate limiting uses process-local memory and needs a shared store before multi-instance deployment; no per-user generation quota or idempotency key was identified |
| Hostinger deployment compatibility | BLOCKED | No exact managed Node.js plan was supplied. Static frontend hosting, MySQL connectivity, env configuration, proxy/HTTPS behavior, process lifecycle, and scaling support must be confirmed with Hostinger |

The “AI generation is disabled” status shown after sign-in is accurate: the server status endpoint reports the fail-closed gate as false, and the frontend follows that value. Login does not itself enable generation. The application deliberately does not accept article submissions or show fabricated AI output while the provider is unverified. The signed-in UI remains useful for reading saved history, although this database currently has no saved conversations or articles.

### Database, migration, and source verification

| Check | Result |
| --- | --- |
| MySQL health | Passed; `GET /api/health/database` returned HTTP 200/`ok` |
| Prisma schema | Passed; `npm run db:validate --workspace backend` |
| Migration status | Passed; `npm run db:deploy --workspace backend` reported 4 migrations found and no pending migrations; no reset/drop was run |
| Prisma client generation | Passed; after stopping the running backend to release its Windows DLL lock, `npm run db:generate --workspace backend` completed successfully; documented development stack was restarted and verified responsive |
| Database structure | 18 base tables and 21 foreign keys; four update/delete rejection triggers protect prompt and document-configuration versions |
| Active source rules | Passed; source document hash `4bc16600949bb98cebc8c412d4fc85e097f0de1236433cf0a5f7837fb4eb4092` matches the active source version |
| Inventory | Passed; 236 rows, 236 unique slugs; exact source comparison had no missing, extra, duplicate, or mismatched records |
| Word formatting | Default versioned formatting preset exists; database DOCX enable flag remains false |
| Sensitive values | No credential value or user identity is included in this status record. `GEMINI_API_KEY` presence had been verified in Stage 4; no live provider request was made during this audit |

### Security/reliability changes and remaining gaps

- Added Helmet middleware in `backend/src/app.js`, including standard response hardening and removal of Express's `X-Powered-By` header. HSTS is enabled only when `NODE_ENV=production`.
- Added regression coverage for security headers, safe malformed-JSON errors, and deletion/rejection of expired sessions.
- Authentication continues to use server-side MySQL sessions, hashed opaque session tokens, HttpOnly cookies, CSRF proofs, trusted-Origin checks, and owner-scoped records. Service/provider secrets are not sent by the frontend.
- No confirmed authorization bypass was found in the reviewed and tested routes. Live tests cover unauthenticated access, CSRF/origin denial, normal-user administrator denial, and cross-user article/conversation denial.
- A database-outage HTTP response could not be exercised in this run because `DATABASE_URL` is configured and the database is healthy; the dedicated no-database health test is the one expected skip. External Gemini timeout/quota/model behavior is covered with isolated mocks, not live calls.
- No per-user generation usage quota or generation idempotency mechanism was identified. Rate-limit storage is process-local; use a shared store before multiple app instances. These are production hardening items, not grounds to enable generation now.
- The database currently has no administrator account. Do not create one automatically or change the existing accounts as part of this audit.

### Stage 7 checks run

| Check | Result |
| --- | --- |
| Backend suite with MySQL integration | Passed: 36 passed, 1 expected skip (database-outage-only test skipped while `DATABASE_URL` is configured), 0 failed |
| Focused auth-expiry and health/error regressions after test cleanup | Passed: 7 passed, 1 same expected skip, 0 failed |
| Frontend API tests | Passed: 8 passed |
| React UI tests | Passed: 8 passed. jsdom emitted its expected “navigation to another Document” diagnostic for download navigation; the test suite passed |
| Frontend production build | Passed: Vite build completed |
| Prisma validation / migration / client generation | Passed; no pending migrations |
| Workspace dependency audit | Passed: `npm audit --workspaces` reported 0 vulnerabilities |
| Live frontend/backend/database health and config | Passed: frontend HTTP 200; API/database health `ok`; generation, registration, and DOCX export all false |

### Production readiness verdict and next prerequisites

**NOT PRODUCTION READY.** Keep `ARTICLE_GENERATION_ENABLED=false`; keep production registration closed unless explicitly approved; keep DOCX export disabled. Do not claim successful real AI generation, free-tier account eligibility, or full compliance with the saved article rules.

Before production approval, the owner must separately authorize a fresh, minimal real-provider connectivity test with an eligible model; approve generation enablement only after success; decide whether/when to provision an administrator and open registration; configure required usage limits/idempotency and shared rate-limit storage if scaling; and confirm the exact Hostinger plan supports the chosen Node.js process, static frontend delivery, MySQL, environment secrets, HTTPS/proxy configuration, and persistent database sessions. Research/factual/keyword-volume verification remains unavailable until a legitimate provider is implemented and approved. No Stage 8 work or deployment was started.

## Stage 7.1 — Operational readiness and blocker resolution

**Status: In progress; local registration is enabled; administrator bootstrap awaits the owner; Gemini model metadata listing is verified but inference still awaits separate approval.** No live-database test users were created, no provider inference was made, and no configuration change to generation, DOCX, prompts, inventory, or migrations was made.

| Priority | Verified result |
| --- | --- |
| First administrator | Live MySQL has 3 existing users, all `USER`, and 0 `ADMIN`. The documented `npm run auth:bootstrap-admin --workspace backend` creates a separate first admin, keeps existing users, and refuses if an admin already exists. The script was hardened to execute check-and-create in a serializable MySQL transaction, preventing competing first-admin bootstrap attempts from both passing a non-atomic count check. Owner must run it locally with a unique admin email and secure terminal password; account creation is not yet verified |
| Local multi-user registration | Changed only local `backend/.env` `ALLOW_USER_REGISTRATION` to `true`; after backend restart `/api/status` reports `registrationEnabled=true`. `ALLOW_USER_REGISTRATION` remains false in the example template; set production false unless separately approved. The route calls `createUser` without a caller-provided role, so signup creates only `USER`. No actual signup account was created in the live database because mock/test user records there were prohibited |
| Authentication regression evidence | Focused auth tests ran without database fixtures: 21 passed, 1 MySQL registration integration test skipped, 0 failed. Existing prior MySQL integration evidence covers signup returning `USER`, bcrypt hash storage, login, session restore, logout, and owner-scoped access. After reload, the local UI displayed “Create an account”; the registration configuration endpoint returned HTTP 200 with registration enabled. A fresh end-to-end signup/login/history run awaits a user-driven signup; no disposable account was created |
| Backend `.env` and dotenv | Passed; parsed `backend/.env` without printing values. `GEMINI_API_KEY` is present, non-empty, and loaded into the Node process with the same parsed value. `NODE_ENV=development`, `ARTICLE_GENERATION_ENABLED=false`, and local `ALLOW_USER_REGISTRATION=true`. No malformed assignments or trailing-backslash lines were found |
| Gemini SDK/configuration | Installed official SDK is `@google/genai` 2.28.0. `GoogleGenAI({ apiKey })` and `models.generateContent({ model, contents, config })` use the expected SDK surface. SDK default Developer API version is `v1beta`; MySQL's default model and provider metadata both select bare `gemini-3.8-flash`. The model-list SDK wrapper returned no `models` array, but direct inspection shows its generated parser extracts `_self` whereas the REST response field is `models`; that is a list-response parsing discrepancy, not evidence the credential failed authentication. The generator adapter still has no verified inference result |
| Official Gemini model list | Owner authorized metadata-only checks. The official `GET https://generativelanguage.googleapis.com/v1beta/models?pageSize=100` endpoint using the configured key returned HTTP 200, 63 models, and 46 entries advertising `generateContent`. `gemini-3.8-flash` is present with `generateContent`; `gemini-2.5-flash` is also present. Other general-purpose text candidates listed include `gemini-2.5-flash-lite`, `gemini-2.5-pro`, `gemini-flash-latest`, `gemini-flash-lite-latest`, `gemini-pro-latest`, `gemini-3-flash-preview`, `gemini-3.1-pro-preview`, `gemini-3.1-flash-lite`, `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.6-flash`, and `gemini-3.7-flash`. Listing means metadata/API method visibility only, not verified successful inference, quota, regional service, or account billing status |
| Free-tier possibility | Google's current [pricing page](https://ai.google.dev/gemini-api/docs/pricing) lists free input/output for Gemini 3.8 Flash Standard, so a documented free-tier path exists for the currently configured model, subject to account/project eligibility and quotas. The model-list response confirms this key can see the model, but no inference was made; the user's actual tier/quota and any account restrictions remain unverified. Google's [rate-limit documentation](https://ai.google.dev/gemini-api/docs/rate-limits) directs users to AI Studio for project-specific current limits |
| Prior HTTP 403/404 root cause | Exact provider reasons cannot be reconstructed: the application deliberately normalizes errors and did not preserve the provider response body, reason, or request metadata. The old 403 for `gemini-3.8-flash` is consistent with permission/key/API restriction, account policy, or region restriction; it is not explained by current model-list absence because the model is listed now. Quota exhaustion is normally surfaced as 429 by the provider and should not be asserted as the cause of 403. The old 404 for `gemini-2.5-flash` is not explained by a currently invalid model ID, since it is now listed with `generateContent`; historical endpoint/model spelling/version or transient availability cannot be distinguished without the original body/request. Current v1beta model listing itself succeeds |
| Generation safety | `ARTICLE_GENERATION_ENABLED=false` remains unchanged and live status reports false. No inference request was made, no paid path was configured, and no Gemini model selection was changed |
| DOCX approval | Live MySQL flag remains false. Existing admin endpoint requires authenticated `ADMIN`, CSRF, trusted Origin, active configuration and explicit `approveMarkdownCanonicalException: true`; source rules and canonical Markdown remain unchanged. No export was enabled |
| Shared rate limiting | Login/registration currently use `express-rate-limit`'s default process-local memory store. It is suitable only for a single local process; counters reset at restart and do not coordinate multiple instances. Deployment-compatible no-new-infrastructure proposal: implement a MySQL-backed shared rate-limit/usage ledger with atomic counter updates and transactional windows. No paid Redis/service is required; Hostinger plan still needs database connection limits confirmed |
| Per-user quotas and duplicate submissions | Workflow has `maxOutputTokens` and `timeoutMs`, but no per-user request quota was found. UI prevents ordinary concurrent clicks, but the API has no idempotency key or duplicate-request record. Before enabling generation, define an owner-level daily/monthly request/token budget, then use a unique `(ownerId, idempotencyKey)` record and transactional reservation in MySQL to reject replayed/in-flight duplicate submissions. Limit values are a product/cost decision and remain unconfigured; generation stays disabled |
| Error/session reliability | Safe external error normalization, HTTP 429/502/503/504 mapping, request body validation, CSRF/origin checks, hashed database session tokens, HttpOnly/SameSite cookies, expiry deletion, and logout revocation are covered by focused tests. Production Secure-cookie and proxy behavior remains to be verified against the hosting proxy |
| Data/migration preservation | No live writes in Stage 7.1. Three existing users remain; no migrations were added or applied. Rules, inventory, prompt versions, and DOCX state remain unchanged |

Focused test run for bootstrap transaction safety, authentication, generation gating/provider-error normalization, and DOCX: **21 passed, 1 skipped, 0 failed**. The skip is the MySQL-backed signup/login test, intentionally not run because it creates temporary live database user data. Live `/api/status` reports registration enabled, generation disabled, and DOCX disabled; API and database health remain `ok`.

### Owner actions still required

1. Run the documented first-admin bootstrap locally. Use a dedicated email not already associated with one of the existing accounts; enter the password only at the hidden PowerShell prompt. Do not send either value in chat. Then ask for a read-only role-count verification.
2. If desired, approve one minimal inference request using the listed `gemini-3.8-flash` model. Public pricing documents a free Standard tier, but current project eligibility/limits are not confirmed and no request can be guaranteed charge-free solely from the model list; do not proceed unless the owner confirms the project is on Free Tier with billing disabled and explicitly approves the test. Keep the generation kill switch false during the isolated test; any future production enablement needs separate approval.
3. If registration should not remain open locally, set `ALLOW_USER_REGISTRATION=false` in local `backend/.env` after signup needs are met. Production stays closed by default.

No Stage 8 activity or deployment has started.

### 2026-10-14 Gemini credential verification follow-up

- Parsed `backend/.env` with dotenv without logging any values. `GEMINI_API_KEY` is configured and non-empty in the fresh Node process, matches dotenv's parsed file value, and has no malformed/trailing-backslash lines. The running backend child process started after the `.env` modification timestamp; `/api/health` is healthy.
- The live `/api/status` confirms `generationEnabled=false`, `registrationEnabled=true`, and `docxExportEnabled=false`. The database's `defaultModel` and provider `modelId` both remain `gemini-3.8-flash`.
- An official metadata-only request to Gemini Developer API `v1beta/models` with the configured key returned HTTP 200, 63 models, and 46 model entries advertising `generateContent`; the configured `gemini-3.8-flash` is listed. No inference endpoint was called.
- Google's model-list endpoint does not return the project billing tier or current generation quota. A key's successful metadata listing does not establish free inference eligibility, remaining request/token quota, regional availability, or billing state. Although the user reports the project is labelled Free tier, available free quota was not independently confirmed. No real `generateContent` request was made because the user's condition to verify available free-tier quota could not be satisfied from this API.
- No settings, credentials, database data, prompts, inventory, sessions, or migrations were changed during this check.

**Decision:** Stop before inference. In Google AI Studio, confirm the ArticleFlow project is on the Free tier, billing is not enabled/linked for the test, and the model's current rate-limit/quota page reports usable remaining capacity. Only after that confirmation and explicit approval should one minimal `generateContent` request be attempted. Do not enable `ARTICLE_GENERATION_ENABLED` without successful inference and separate approval.

### 2026-10-14 Cloudflare Workers AI adapter

- Verified `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, and `CLOUDFLARE_MODEL` are present and non-empty in local `backend/.env` using a redacted presence-only check. Credential values were not printed, logged, or added to source code. `ARTICLE_GENERATION_ENABLED=false` remains set.
- Added a Cloudflare Workers AI REST adapter. It sends the exact active database prompt as the system message and the generation input as the user message, uses server-side bearer credentials, enforces a configured timeout, validates the response, and maps auth, model, rate/quota, timeout, and malformed-response errors without exposing upstream response text.
- Generation now selects the adapter strictly from the active MySQL provider identifier (`gemini` or `cloudflare-workers-ai`). No automatic fallback exists; provider/model mismatch checks remain. Article model metadata records the selected provider's API identifier.
- Added `npm run ai:configure-cloudflare --workspace backend`. Executed it successfully: it added/updated the Cloudflare provider and named workflow, then selected that workflow/model in the singleton application settings. Existing provider/workflow history was retained; no users, conversations, articles, prompts, inventory, migrations, or DOCX settings were changed.
- The live MySQL selection is now `cloudflare-workers-ai` with `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, and the provider is enabled in configuration. Cloudflare's official model documentation lists it as text generation with a 24,000-token context window. Cloudflare documents a shared Workers AI Free allocation of 10,000 Neurons/day, after which inference fails unless the account upgrades to the chargeable Paid plan. Model unit consumption means this is a capped free allowance, not unlimited generation. No authenticated model-list/API permission check was made, so account eligibility is not live-verified.
- Added mocked adapter coverage for exact prompt/model payload, missing credentials, invalid model IDs, auth, quota, unavailable model, timeout, and invalid responses, plus status checks that credentials are not returned to clients. No Cloudflare request, billing change, migration, prompt/inventory change, deployment, or Stage 8 work was performed. `ARTICLE_GENERATION_ENABLED=false` remains unchanged.
- Regression verification: backend `node --test` passed 44, failed 0, skipped 7 MySQL-gated tests; frontend API tests passed 8/8; React UI tests passed 8/8; frontend production build passed; Prisma schema validation passed; changed-file diagnostics reported no errors. The skipped DB integration tests require `DATABASE_TESTS=1`; an independent read-only Prisma query confirmed the selected provider/model.
- **Readiness:** Provider and model are selected in MySQL and code-level verification passed. The model is documented for Workers AI, and the Free plan has a capped 10,000-Neuron daily allocation; account-specific API authorization and remaining allowance have not been verified. No inference request has been made. The code is ready for one explicitly approved test once the owner confirms free allowance/access; keep `ARTICLE_GENERATION_ENABLED=false` until that request succeeds and enabling generation is separately authorized.

### 2026-10-15 controlled local article test preparation

- Re-read the current MySQL-selected active prompt/workflow and verified the complete prompt is passed unchanged as Cloudflare's system instruction; keyword, inventory, and research context are provided separately.
- The active prompt requires 1,700–1,900 body words, 8–9 sections, 4–7 inventory-only internal links, and checked search volume. The live inventory has 236 records; its oldest snapshot was 2026-10-10 (five days old at check time). Workflow limits are 8,192 output tokens and 180,000 ms. Cloudflare documents a 24,000-token context for the selected model. A 1,700–1,900-word article is likely about 2,400–3,200 output tokens; adequate headroom exists, though tokenization varies and output is not guaranteed.
- Research is disabled. Application reporting tells the model and user that search volume, factual verification, and external research are unavailable/unverified and prohibits invented sources, figures, and URLs. Deterministic prompt checks (including word count, front matter, headings, keyword placement/density, inventory URLs, and link counts) run after the model response. Semantic quality and factual accuracy remain for human review.
- Added a development-only one-shot path for the exact approved keyword and a single exact account email supplied only in the backend process environment. Both the status and generation routes require `NODE_ENV=development`; the route retains the existing authentication, trusted Origin, and CSRF checks and rejects other users/topics, concurrent/repeated submissions, and an already-saved matching owner article. The global `ARTICLE_GENERATION_ENABLED` flag stays false.
- Added a clearly labeled local test-mode composer for the authorized signed-in account. It enables submission only for the exact approved keyword, returns the saved article and validation report (including failed validation drafts), and refreshes owner history. The result is explicitly identified as a draft requiring human review; no inference occurs merely by loading the UI.
- Added mocked route/status/UI/API tests for local eligibility, allowlist protection, exact keyword gating, failure payload retention, and result reporting. No real full-article request was made. The shared browser session is not the user's authenticated browser; no authenticated UI status can be confirmed from the shared browser. The local process allowlist is currently unset. To activate the button, the owner must restart the local backend with the sign-in email entered only in the local PowerShell prompt, then sign in using their own browser. No live database, accounts, prompts, inventory, provider settings, or billing configuration were changed for this test path.
- Verification: backend regression suite passed (52 passed, 0 failed; 7 database-gated tests skipped); frontend API tests passed (9/9); React UI tests passed (10/10); frontend production build passed; changed-file diagnostics reported no errors. All provider calls in these checks were mocked.

### 2026-10-16 application-level duplicate-topic exception

- Removed exact/near-duplicate lookup results and duplicate-based blocking from generation. Inventory remains available for internal-link candidates, inventory URL validation, and the existing freshness validation; stale inventory no longer stops the service before the provider is called.
- Kept the immutable active prompt text intact and append a narrowly scoped application-level system-instruction exception for its duplicate-topic stop rule. All other prompt requirements remain in force.
- Validation now marks the original duplicate-topic restriction **unverified** for every article because the application explicitly waives that rule; it does not claim full compliance with the unchanged original prompt.
- Added mocked generation regressions for exact duplicate, similar duplicate, and unrelated inventory topics. No real Cloudflare inference request, prompt/inventory/data change, or deployment was performed. Local generation was already enabled in the existing development configuration; this change did not alter that setting.
- Verification: full backend suite passed (56 passed, 0 failed; 7 MySQL-gated skips). The shared browser shows the API online and generation enabled after reload, but is signed out; no inference was triggered.

### 2026-10-16 article reading view metadata separation

- Added a display-only parser for leading YAML front matter. ArticleFlow uses the `h1` metadata value as the visible article title (falling back to other title fields or the first Markdown H1) and renders the Markdown body separately. A matching body H1 is promoted to the title rather than duplicated; unrelated headings and formatted content are retained.
- Stored `generatedResponse` and its SEO metadata are not transformed or updated. The saved-article view uses the same renderer, so existing articles and future generations are covered.
- Verified read-only against the existing saved `Onit Matter Module` Markdown: the parser extracts the clean `h1`, hides SEO fields from the displayed body, and leaves article body content available. No AI call or database write was made. The matching saved rows currently have `FAILED` validation status; this presentation-only fix does not alter their status or validation.
- Frontend UI tests passed (11/11), API tests passed (9/9), frontend build passed, and changed-file diagnostics reported no errors.

### 2026-10-16 validation audit follow-up

- Read the saved validation reports and recomputed them in memory against each response-bearing article's linked immutable prompt version. The `Automated Matter Numbering Protocols` report reproduces its 18 failures; the `Onit Matter Module` report loses only the persona sentence-count failure after the fix below. No stored article, prompt, report, or status was changed.
- Fixed two prompt/validator mismatches: sentence counting now includes a non-empty final text span without terminal punctuation (the source prompt's own persona example has no period), and front-matter fields configured with `no_em_dash: true` now fail validation when they contain an em dash.
- Added offline mocked regressions for `Automated Matter Numbering Protocols` and `Onit Matter Module`, plus a negative em-dash case. Focused backend generation/validation tests passed (12/12); no AI provider was called.
- Remaining failures are output-specific rather than universal validator failures. The two generated articles are far below the 1,700-word minimum (691 and 762 words), and have other independent output defects including incorrect computed metadata lengths, missing or malformed required structure, keyword-placement/density violations, missing links, and absent exact disclaimers. Research and search-volume checks remain unverified without an authorized research source.
- A separate `The Onit Matter Module` record has no generated Markdown or validation report and carries the pre-generation `DUPLICATE_TOPIC_RISK` error; it is not a validation failure. All database inspection and recomputation were read-only; no inference, migration, or deployment was performed.

### 2026-10-16 Phase 1 durable workflow foundation

- Added an additive Prisma design for owner-scoped workflow runs, ordered stage checkpoints, and research approvals bound to the exact research version and SHA-256 hash. Runs retain references to the immutable prompt version and configured generation workflow. Checkpoints accept only bounded counters/flags plus version/hash references; arbitrary text or credentials are rejected.
- Added a separate authenticated workflow API with trusted-Origin and CSRF protections on mutations, per-owner idempotency keys, owner-scoped reads/transitions, sequential stage enforcement, and resume reads that preserve completed stage state. The API remains unavailable unless `ARTICLE_STAGED_WORKFLOW_ENABLED=true`; the example configuration sets it to false.
- Prepared additive migration `20261016150000_add_durable_article_workflows`; it creates only the three new workflow tables and foreign keys/indexes. **Not applied.** No live database access or mutation was performed.
- Existing article generation, prompt versions, inventory, articles, credentials, provider settings, frontend behavior, and DOCX behavior were not changed. No AI/search calls, package installation, server restart, or deployment occurred.
- Verification: mocked workflow plus existing mocked generation/API regressions passed (26/26); Prisma schema validation passed; changed-file diagnostics reported no errors. MySQL-dependent tests were not run because Phase 1 must not apply the pending migration to the populated database.
