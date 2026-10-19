# Article Generator Agent

React/Vite frontend and Node.js/Express API with MySQL/Prisma persistence. Stages 1–6 are implemented; the Stage 7 audit is complete with production blockers recorded in [docs/IMPLEMENTATION_STATUS.md](./docs/IMPLEMENTATION_STATUS.md). User authentication, private history, and optional authenticated DOCX downloads are implemented. Real Gemini inference remains unverified, so production article generation stays disabled.

See [docs/PROJECT_REQUIREMENTS.md](./docs/PROJECT_REQUIREMENTS.md) for architecture, mandatory requirements, and stage scope. See [docs/IMPLEMENTATION_STATUS.md](./docs/IMPLEMENTATION_STATUS.md) for progress and test results.

## Prerequisites

- Node.js 20.19+ or 22.12+ (Node.js 24 is also supported by Vite 7)
- npm

Check versions in PowerShell:

```powershell
node --version
npm --version
```

## Setup on Windows PowerShell

From the project root, configure the backend and frontend environments. Set `DATABASE_URL` in `backend\.env` to a MySQL database you control:

```powershell
Copy-Item backend\.env.example backend\.env
Copy-Item frontend\.env.example frontend\.env.local
npm install
```

Start both applications:

```powershell
npm run dev
```

Open the Vite URL printed in the terminal (normally `http://localhost:5173`). The backend health endpoint is `http://localhost:4000/api/health`.

To use separate terminals instead:

```powershell
npm run dev --workspace backend
```

```powershell
npm run dev --workspace frontend
```

The frontend reads its API base URL from `VITE_API_BASE_URL` in `frontend/.env.local`. The backend reads `HOST`, `PORT`, and the comma-separated allowed browser origins from `backend/.env`. Restart the corresponding development server after changing environment files.

## Database setup

Create the MySQL database and account using your local MySQL installation, then set `DATABASE_URL` in `backend\.env`. For example, the URL shape is `mysql://USER:PASSWORD@HOST:3306/DATABASE`; keep real credentials out of source control and do not use the example password in a real environment.

From the project root, validate the schema, generate the Prisma client, and apply local development migrations:

```powershell
npm run db:validate
npm run db:generate
npm run db:migrate --workspace backend -- --name initial_database
```

Use `npm run db:deploy` to apply already-created migrations in a deployment environment. `GET /api/health/database` checks database connectivity and returns HTTP 503 without exposing connection details when MySQL is unavailable.

MySQL integration tests use a rollback transaction. Enable them only against a disposable test database by setting `DATABASE_TESTS=1` and `DATABASE_URL` in the backend test environment; otherwise they are reported as skipped.

## Article rules and inventory import

After applying migrations, import the supplied source files without editing them:

```powershell
npm run data:import --workspace backend -- --activate-prompt
```

The complete `article-rules.json` text, source metadata, and SHA-256 hash are stored in an immutable prompt version. Activation is explicit and database-controlled. The inventory import is transactional and repeatable; it reports inserted, updated, unchanged, conflicting, and invalid records without deleting existing rows. The declared inventory count is checked against the actual JSON records. `schema.sql` and `load_to_db.py` are PostgreSQL/Python references and must not be executed.

The article rules define Markdown as the canonical deliverable and forbid DOCX as a normal article format. ArticleFlow's optional Word export is only a convenience copy and never replaces Markdown as the publication deliverable. An administrator must explicitly approve this exception in MySQL before the UI exposes a download. The complete YAML front-matter block is deliberately omitted from the Word copy as SEO metadata; the canonical Markdown, including its front matter, remains unchanged.

The additive migration `20261014120000_add_optional_docx_export` seeds a default, versioned Word formatting preset and the singleton `DocumentExportSettings` record with `enabled=false`. Formatting values are stored in `DocumentConfigurationVersion.formatting` JSON: page size (`LETTER` or `A4`), four margins in inches, body/heading font families, body font size, six heading sizes, paragraph-after spacing, and line spacing. Administrators can inspect and edit configurations through:

- `GET /api/admin/documents`
- `POST /api/admin/documents/configurations`
- `POST /api/admin/documents/configurations/:configurationId/versions`
- `PUT /api/admin/documents/export`

The enable request requires `{ "enabled": true, "configurationId": "...", "approveMarkdownCanonicalException": true }`. Only an authenticated administrator with the normal CSRF proof and trusted Origin can make these changes. Set `enabled` to `false` to disable exports. Exported DOCX bytes are generated in memory, streamed only to the article owner, and not stored on local disk; MySQL stores file metadata, checksum, and the exact formatting version used.

## Gemini article generation

The backend uses Google's official `@google/genai` JavaScript SDK. The default workflow and selected model are stored in MySQL; model IDs are supplied explicitly when configuring the workflow rather than compiled into application code. The database-selected candidate is `gemini-3.8-flash`. Earlier account verification found it in the model-list response, but the inference request failed with HTTP 403; an alternate `gemini-2.5-flash` inference probe failed with HTTP 404. These historical probes do not establish current account access or free-tier eligibility. Check Google's [model documentation](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash), [pricing page](https://ai.google.dev/gemini-api/docs/pricing), and account rate limits before use.

Keep `GEMINI_API_KEY`, `AUTH_SESSION_SECRET`, and any remaining server-side API tokens only in `backend\.env`; never put them in frontend environment files or source control. The session secret must contain at least 32 random bytes. Browser article and conversation requests authenticate with a MySQL-backed user session, not `ARTICLEFLOW_API_TOKEN`. The session cookie is HttpOnly, SameSite=Lax, and Secure in production; unsafe cookie-authenticated actions also require a CSRF proof and an allowed Origin. The database stores only a SHA-256 hash of each opaque session token. Set `CORS_ORIGIN` to the exact frontend origin.

For a new local setup, if `AUTH_SESSION_SECRET` is not already set, add a 48-byte random value without printing it:

```powershell
$randomBytes = New-Object byte[] 48
$randomGenerator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$randomGenerator.GetBytes($randomBytes)
$sessionSecret = [Convert]::ToBase64String($randomBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
Add-Content backend\.env "AUTH_SESSION_SECRET=$sessionSecret"
[Array]::Clear($randomBytes, 0, $randomBytes.Length)
$sessionSecret = $null
$randomGenerator.Dispose()
```

Registration defaults to disabled. For local multi-user development, set `ALLOW_USER_REGISTRATION=true` in `backend\.env` and restart the backend; keep it false in production unless public signup is an explicit deployment decision. Registered users always receive the `USER` role. The current local development configuration has registration enabled.

To create the first administrator, use the existing one-time bootstrap command with a dedicated email that is not already registered. It creates a separate account, retains all existing users, and refuses to run once an administrator exists. Enter the email and password only in the local PowerShell prompt; never paste them into chat. `Read-Host -AsSecureString` avoids echoing the password:

```powershell
$env:BOOTSTRAP_ADMIN_EMAIL = Read-Host "Administrator email"
$securePassword = Read-Host "Administrator password" -AsSecureString
$passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
try {
    $env:BOOTSTRAP_ADMIN_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
    npm run auth:bootstrap-admin --workspace backend
}
finally {
    Remove-Item Env:BOOTSTRAP_ADMIN_EMAIL -ErrorAction SilentlyContinue
    Remove-Item Env:BOOTSTRAP_ADMIN_PASSWORD -ErrorAction SilentlyContinue
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
}
```

The bootstrap command refuses to run after an administrator already exists. It stores only a bcrypt password hash. Login attempts are rate-limited in the Node process; if deploying multiple backend instances, configure a shared rate-limit store before scaling. Article generation remains disabled unless `ARTICLE_GENERATION_ENABLED=true` is explicitly set after a legitimate provider and model have passed a real connectivity test. Keep it false while Gemini inference is failing. Configure or change the MySQL model/workflow only with an explicitly selected, currently free-tier-eligible model ID:

```powershell
npm run ai:configure --workspace backend -- --model gemini-3.8-flash
```

The command stores the model selection and generation limits in MySQL. It does not store credentials, enable research, or configure a fallback provider. Current verification found the configured Gemini model through authenticated model listing, but the user's project reports that its API access is restricted; no inference test was made after that restriction was reported. Keep article generation disabled until a permitted provider has passed an explicitly approved real connectivity test. Quota/model errors are surfaced without switching providers.

Cloudflare Workers AI is an additional provider adapter using Cloudflare's official REST API. Keep `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` only in `backend\.env`; these credentials are never sent to the browser. `CLOUDFLARE_MODEL` is only the suggested model input for the configuration command: the active provider and model remain selected in MySQL. The current candidate is `@cf/meta/llama-3.3-70b-instruct-fp8-fast`.

To select Cloudflare as the default database workflow, first verify the model and account eligibility in Cloudflare, then run this command locally:

```powershell
npm run ai:configure-cloudflare --workspace backend
```

This command adds or updates the Cloudflare provider/workflow and selects it in `ApplicationSettings`; it does not send an inference request or enable `ARTICLE_GENERATION_ENABLED`. It preserves prompt versions, inventory, accounts, conversations, and articles. The Cloudflare Workers AI Free plan documents 10,000 Neurons per day at no charge; calls consume that daily allowance, and further calls fail on the Free plan rather than transparently switching providers. Usage above the allowance requires a Paid plan and is chargeable. Model availability and account permission must still be confirmed for the user's Cloudflare account. No automatic Gemini fallback is configured.

The current local MySQL default workflow selects `cloudflare-workers-ai` with `@cf/meta/llama-3.3-70b-instruct-fp8-fast`. This only changes the selected provider/model; article generation remains disabled until `ARTICLE_GENERATION_ENABLED=true` is explicitly approved after a successful real-provider test.

### One-shot local article-generation test while the global flag is off

For the specifically approved local test keyword `Legal Intake Software Implementation`, a development-only exception is available without enabling generation for other users. It requires an exact signed-in account email in the backend process environment, exact keyword matching, a valid session, trusted Origin, and CSRF proof. It permits one request only, rejects concurrent or repeated requests, and refuses to start if an article for that account and keyword is already present. The backend and status endpoint require `NODE_ENV=development`; the global `ARTICLE_GENERATION_ENABLED` setting remains `false`.

To start the backend with the local allowlist, enter the email used by your ArticleFlow account only into your local PowerShell prompt. This value is not stored in the project or sent to the frontend. Restart the existing backend in its terminal first so it inherits the new process-local setting:

```powershell
$env:ARTICLEFLOW_ONE_SHOT_GENERATION_EMAIL = Read-Host "Email used to sign in to ArticleFlow"
npm run dev --workspace backend
```

In the same signed-in browser, wait for the composer to show **LOCAL TEST MODE**. Enter exactly `Legal Intake Software Implementation`, then click **Generate approved test article** once. Do not click again while the request is running. The server atomically consumes the one-shot permit before calling the provider; it is not restored after an inference attempt, including a provider or validation failure. The Markdown remains canonical, and the saved draft plus validation report appear in the account history. Research and other unverifiable requirements still need human review. After the test, stop the backend with Ctrl+C and clear the process setting with `Remove-Item Env:ARTICLEFLOW_ONE_SHOT_GENERATION_EMAIL`. Never enable this mechanism in production or change the global generation flag for this test.

The backend exposes `POST /api/articles/generate` and the retrieval routes below. Browser requests require an authenticated session cookie; no static service token is sent by the browser. Conversations and articles are filtered by owner, and unowned legacy rows remain inaccessible to users.

- `GET /api/articles/:id`
- `GET /api/articles/:id/docx` (optional owner-only Word download; unavailable while export is disabled)
- `GET /api/articles`
- `GET /api/articles/:id/status`
- `GET /api/articles/:id/validation`
- `GET /api/conversations`
- `GET /api/conversations/:id`
- `GET /api/auth/session`
- `POST /api/auth/login`
- `POST /api/auth/register` (only when enabled)
- `POST /api/auth/logout`
- `GET /api/status` (non-secret generation and DOCX export availability)
- `/api/admin/*` prompt activation and provider/workflow configuration routes (administrator only)

Generation returns the original Markdown unmodified, a prompt-driven objective validation report, inventory-based internal-link candidates, and an explicit report of unavailable research capabilities. For generation only, an application-level exception appended after the immutable active prompt overrides its duplicate-topic stop rule; inventory titles do not block or warn on generation. The validator marks that original prompt rule as unverified rather than claiming compliance. Inventory URLs remain required for generated internal links, and neither `article-rules.json` nor its immutable database versions are changed.

The React chat UI renders Markdown safely, restores server-side sessions after refresh, loads only the signed-in user's article and conversation history, and follows the backend's live generation/export status. Download controls appear only for saved successful articles when the database-controlled export flag is enabled. Login and registration errors remain visible; no AI response is fabricated. When `ARTICLE_GENERATION_ENABLED=false`, the signed-in user can review history but the keyword composer and submit action are intentionally disabled, and the UI says “AI generation is disabled.” This is the fail-closed behavior, not a login failure; do not enable it or show a mock response until a legitimate provider is verified and enabling generation is explicitly approved.

Perplexity MCP is not a free API substitute. Its remote server requires Perplexity OAuth (which selects a billable API organization) or an API key; calls are billed at standard API rates. Keep research disabled unless a paid organization/provider is deliberately approved and configured. The optional adapter is not implemented.

## Checks

```powershell
npm test
npm run build
Invoke-RestMethod http://localhost:4000/api/health
```

## Hosting status

Hostinger managed Node.js hosting is a target, not yet a verified production assumption. The exact intended plan is not known. Before deployment, confirm that plan's Node.js version, supported application deployment workflow, MySQL availability/connectivity, environment-variable configuration, build/start commands, and process/filesystem constraints. No VPS, Python service, Docker-only deployment, unsupported persistent worker, or permanent local file storage is assumed.

The project currently targets Node.js 20.19+ or 22.12+ (Node.js 24 is supported by the frontend toolchain). The repository scripts are `npm run build --workspace frontend` for the Vite bundle and `npm run start --workspace backend` for the API; run `npm run db:deploy --workspace backend` to apply checked-in additive migrations. The frontend build output must be served by a hosting-supported static web root or compatible frontend host; the Express app does not currently serve the Vite build. Keep MySQL-backed sessions persistent, store all secrets in the backend environment, use HTTPS in production, and verify reverse-proxy/trusted-proxy behavior before relying on Secure cookies. These commands and assumptions still require confirmation against the exact Hostinger plan.

## Stage boundary

AI generation and DOCX export remain disabled by configuration. The interface does not send secrets to the browser or create mock articles. DOCX is a separately controlled optional exception; it never modifies Stage 3's supplied `article-rules.json`, canonical Markdown, or inventory. Stage 7 audit findings and outstanding production blockers are documented in `docs/IMPLEMENTATION_STATUS.md`; Stage 8 has not started and deployment has not been authorized. Never import the legacy PostgreSQL/Python reference files.
