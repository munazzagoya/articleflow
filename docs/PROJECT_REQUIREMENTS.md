# Project Requirements

## Product purpose

The application will let a user submit a keyword in a chat interface, generate an article using the selected database-backed prompt and AI configuration, save the generated article, and export it as a Word document using database-defined formatting.

`backend/seed-documents/article-rules.json` is the supplied source of truth for article-generation requirements. Import and preserve the complete original JSON content and metadata without rewriting, summarizing, or hardcoding its instructions. Do not require an `article-instructions.docx` file.

## Architecture and boundaries

- **Frontend:** React and Vite provide the user interface and call the API using `VITE_API_BASE_URL`.
- **Backend:** Node.js and Express expose the API. Business rules, provider calls, document processing, and persistence belong on the backend, not in the browser.
- **Database:** MySQL accessed through Prisma ORM. Stage 2 introduces the schema, migrations, reusable database services, and a database health check.
- **AI and research providers:** use modular provider boundaries. Stage 4's initial generator uses Google's official `@google/genai` SDK and a MySQL-selected Gemini model. Check current free-tier eligibility and limits for the account before making calls. Browser article routes use authenticated server-side user sessions; no backend service token or provider credential is sent to the frontend. Perplexity API and MCP remain optional integrations; MCP does not make a paid API free. Do not add automatic paid-provider fallback.
- **Documents:** Stage 3 imports the supplied JSON article rules and inventory directly into MySQL; legacy PostgreSQL/Python reference files are not executed. Markdown remains the canonical publication format. Stage 6 adds a separate optional DOCX convenience copy, disabled in MySQL until an administrator explicitly approves the exception. The export omits the complete YAML front-matter block from the Word copy only; it never edits stored Markdown or changes the source rules.
- **Hosting:** target a compatible Hostinger managed Node.js plan without a VPS. Do not require Python backend services, Docker-only deployment, unsupported persistent workers, or permanent local filesystem storage.

## Eight implementation stages

1. **Project foundation (complete):** document requirements and hosting constraints; scaffold React/Vite and Node/Express; configure environment examples, scripts, API health check, and frontend-to-backend communication.
2. **Database foundation:** configure MySQL and Prisma; add versioned prompt and document-configuration records, configurable provider/workflow records, article and conversation persistence entities, generated-document metadata, application settings, migrations, database services, and a database health check. Credentials remain in backend environment variables. Historical versions are append-only.
3. **Database-driven article rules and inventory import:** validate and import the supplied `article-rules.json` as a complete immutable prompt version and import the 236-record `inventory.json` snapshot into MySQL with idempotency, slug uniqueness, transactional upsert, and conflict reporting. Preserve Markdown as the canonical publication format. Do not execute legacy PostgreSQL `schema.sql` or Python `load_to_db.py`.
4. **AI generation provider (backend complete):** use the official Gemini SDK, database-configured provider/model/workflow, exact active prompt version, inventory duplicate/link checks, explicit research limitations, prompt-driven validation, generation persistence/status, and API retrieval endpoints. Real account eligibility must be confirmed before making a provider call. No fallback provider is enabled.
5. **Article workflow, authentication, and chat UI:** provide email/password registration when explicitly enabled, maintained password hashing, server-side sessions in MySQL, secure HttpOnly cookies, CSRF and trusted-origin checks, login rate limiting, login/logout/status endpoints, and authentication persistence after refresh. Scope article and conversation lists, retrieval, validation reports, and generation to the authenticated owner; protect prompt and provider/workflow configuration changes with an administrator role. Registration defaults off. Show AI availability from a non-secret backend status endpoint and keep generation disabled until legitimate provider verification. Use mocked responses only in automated tests or clearly labeled, development-only previews; never persist previews as real articles.
6. **Optional Word document export (implemented):** generate authenticated owner-only DOCX downloads for saved successful articles using `docx` and versioned formatting in MySQL. The database export flag defaults off and can only be changed by an administrator; enabling requires an explicit acknowledgement that Markdown remains canonical and the Word file is a convenience copy, not the normal publication deliverable. Export must not require an AI provider, write permanent local files, modify canonical Markdown, or include YAML front matter in the Word copy.
7. **End-to-end testing, security, reliability, and production-readiness review:** verify authentication, authorization, database integrity, article generation behavior, optional DOCX export, error handling, secrets handling, dependency health, frontend/backend builds, and deployment assumptions. Keep unverified external-provider functions and database-controlled features disabled; record test results, known limitations, and blockers. Do not claim production readiness while live AI generation, required verification, or hosting-plan compatibility is unavailable.
8. **Deployment readiness:** only after explicit approval, verify the user's exact Hostinger plan's Node.js version, deployment method, database availability, environment-variable support, build/start commands, HTTPS/proxy behavior, and filesystem/process limitations. Complete a deployment-compatible build and document the verified deployment procedure. Do not deploy without approval.

Stage 7 audit work has been performed; its actual outcomes and unresolved release blockers are recorded in `docs/IMPLEMENTATION_STATUS.md`. Stage 8 has not started. Work in one stage does not authorize automatically starting the next stage or deploying.

## Stage 2 entity relationships

- A **Prompt** has an append-only history of **PromptVersions** and an optional current-version pointer. Articles reference both their prompt and the exact prompt version used.
- A **DocumentConfiguration** has an append-only history of **DocumentConfigurationVersions** and an optional current-version pointer. Generated documents reference both the configuration and the exact version used.
- **DocumentExportSettings** is a singleton database record controlling the optional DOCX exception and selecting the active formatting configuration. Its `enabled` value defaults to false. Each generated-document record stores metadata and exact formatting-version references; the DOCX bytes are streamed to the authenticated owner and are not kept on local disk.
- A **GenerationWorkflow** selects one **AIProvider**, may select one **ResearchProvider**, and records research enablement, workflow settings, and generation limits. Provider records hold configuration metadata, not credentials.
- An **Article** belongs to a prompt, prompt version, and workflow. It can have **Messages**, **ResearchSources**, and **GeneratedDocuments**.
- A **Conversation** owns ordered **Messages** and may carry an optional owner ID for a future authentication stage. No authentication/User table is introduced in Stage 2.
- **ApplicationSettings** optionally point to the active prompt and default workflow and store the default model, usage limits, and other non-secret settings.

The article and generated-document records retain both parent and exact-version references. Their workflow services must verify that each version belongs to its referenced parent. MySQL triggers reject updates and deletes to historical prompt and document-configuration versions; changes are recorded as new versions. Provider credentials must never be stored in provider metadata.

## Mandatory requirements

- Develop and test initially with free and open-source technologies; do not introduce mandatory paid APIs or subscriptions.
- Use a currently eligible Gemini free-tier model for the initial AI generation in Stage 4; verify eligibility when that stage is implemented.
- Keep Perplexity API and MCP integrations optional. MCP does not make paid API services free.
- Perplexity MCP calls use an API organization or API key and are billed at standard API pricing; never enable or call them without explicit approval for paid use.
- Do not enable automatic paid-provider fallback.
- Implement usage limits and safe API error handling in later stages.
- Keep frontend and backend responsibilities separate.
- Do not create sample articles, invent article requirements before receiving the instruction document, integrate AI providers in Stage 1, or create the full database schema before Stage 2.
- Avoid Python-dependent backend services, Docker-only deployment, unsupported persistent background workers, and permanent local filesystem storage.
- Verify the intended Hostinger plan before finalizing production deployment assumptions. The plan has not yet been supplied or verified; current hosting notes are provisional.
