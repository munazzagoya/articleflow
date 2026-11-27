import "dotenv/config";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "../src/generated/prisma-stage5/index.js";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { createArticleWorkflowRouter } from "../src/routes/articleWorkflowRoutes.js";
import { createAuthRouter } from "../src/routes/authRoutes.js";
import { createStatusRouter } from "../src/routes/statusRoutes.js";
import { createArticleRouter } from "../src/routes/articleRoutes.js";
import { createUserSessionMiddleware } from "../src/middleware/userSession.js";
import { createUser } from "../src/services/authService.js";

const projectRoot = path.resolve(process.cwd(), "..");
const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const prisma = new PrismaClient();
const originalFetch = globalThis.fetch;
let mockedProviderCalls = 0;
let browserClaimId;
let browserSourceKey;
let apiServer;
let viteProcess;
let chromeProcess;
let browserSocket;
let browserCommand;
let temporaryProfile;
let temporaryViteConfig;
let ownerId;

function reservePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function canBindPort(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

async function reserveFrontendPort() {
  for (const port of [5173, 5174, 5175]) {
    if (await canBindPort(port)) return port;
  }
  throw new Error("No unused frontend port is available in the configured CORS allowlist.");
}

function buildMockApiApp({ providerFactory, testOrigin }) {
  const app = express();
  const allowedOrigins = [
    ...(process.env.CORS_ORIGIN ?? "http://localhost:5173").split(",").map((value) => value.trim()),
    testOrigin,
  ];
  app.use(helmet({ strictTransportSecurity: false }));
  app.use(cors({ origin: allowedOrigins, credentials: true }));
  app.use(express.json({ limit: "1mb" }));
  app.use((request, _response, next) => {
    console.log(`Browser E2E API: ${request.method} ${request.originalUrl}`);
    next();
  });
  app.use("/api", createUserSessionMiddleware({ client: prisma }));
  app.use("/api/auth", createAuthRouter({
    client: prisma,
    sessionSecret: process.env.AUTH_SESSION_SECRET ?? "",
    registrationEnabled: false,
    isProduction: false,
    allowedOrigins,
    loginLimiter: (_request, _response, next) => next(),
  }));
  app.use("/api", createStatusRouter({
    client: prisma,
    generationEnabled: true,
    cloudflareAccountId: "mock-account-for-browser-test",
    cloudflareApiToken: "mock-token-for-browser-test",
    oneShotGenerationTestEnabled: false,
  }));
  app.use("/api", createArticleWorkflowRouter({
    enabled: true,
    workflowEnabled: true,
    client: prisma,
    providerFactory,
    sessionSecret: process.env.AUTH_SESSION_SECRET ?? "",
    allowedOrigins,
  }));
  app.use("/api", createArticleRouter({
    client: prisma,
    generationEnabled: false,
    oneShotGenerationTestEnabled: false,
    sessionSecret: process.env.AUTH_SESSION_SECRET ?? "",
    allowedOrigins,
  }));
  app.get("/api/health", (_request, response) => response.json({ status: "ok" }));
  return app;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttp(url, child, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null && child.exitCode !== undefined) throw new Error(`A test server exited with code ${child.exitCode}.`);
    try {
      const response = await originalFetch(url);
      if (response.ok && (child.exitCode === null || child.exitCode === undefined)) return;
    } catch {}
    await wait(250);
  }
  throw new Error(`Timed out waiting for ${new URL(url).origin}.`);
}

async function createBrowserPage(cdpPort, frontendOrigin, apiOrigin) {
  console.log("Browser E2E: opening a Chrome DevTools page.");
  const started = Date.now();
  let page;
  while (!page && Date.now() - started < 10000) {
    const response = await originalFetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(3000) });
    if (response.ok) {
      const targets = await response.json();
      page = targets.find((target) => target.type === "page" && target.url.startsWith(frontendOrigin));
    }
    if (!page) await wait(100);
  }
  if (!page) throw new Error("Chrome did not expose its ArticleFlow tab to DevTools.");
  console.log("Chrome DevTools target:", page.type, page.id, new URL(page.webSocketDebuggerUrl).pathname);
  browserSocket = new WebSocket(page.webSocketDebuggerUrl);
  browserSocket.addEventListener("close", (event) => console.error("Chrome DevTools socket closed:", event.code, event.reason));
  browserSocket.addEventListener("error", () => console.error("Chrome DevTools socket reported a transport error."));
  await Promise.race([new Promise((resolve, reject) => {
    browserSocket.addEventListener("open", resolve, { once: true });
    browserSocket.addEventListener("error", reject, { once: true });
  }), wait(5000).then(() => { throw new Error("Chrome DevTools WebSocket did not open."); })]);
  console.log("Browser E2E: connected to Chrome DevTools.");

  let nextId = 0;
  const pending = new Map();
  browserSocket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Network.loadingFailed") console.error("Browser network failure:", message.params.errorText, message.params.requestId);
    if (message.method === "Runtime.exceptionThrown") console.error("Browser JavaScript exception:", JSON.stringify(message.params.exceptionDetails));
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") console.error("Browser console error:", message.params.args?.map((arg) => arg.value ?? arg.description).join(" "));
    if (!message.id) return;
    const callbacks = pending.get(message.id);
    if (!callbacks) return;
    pending.delete(message.id);
    console.log(`Chrome DevTools response ${callbacks.method}: ${message.error ? message.error.message : "ok"}`);
    if (message.error) callbacks.reject(new Error(message.error.message));
    else callbacks.resolve(message.result);
  });
  const command = (method, params = {}) => Promise.race([new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject, method });
    console.log(`Chrome DevTools command ${method} on socket state ${browserSocket.readyState}.`);
    browserSocket.send(JSON.stringify({ id, method, params }));
  }), wait(8000).then(() => { throw new Error(`Chrome DevTools command timed out: ${method}`); })]);
  browserCommand = command;
  // Browser provider calls are impossible in this harness: all backend AI is injected through
  // providerFactory and backend fetch rejects every non-localhost URL.
  const evaluate = async (expression) => {
    const result = await command("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? "Browser evaluation failed.");
    }
    return result.result?.value;
  };
  const waitUntil = async (expression, description, timeout = 20000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await evaluate(expression)) return;
      await wait(150);
    }
    const visibleErrors = await evaluate("Array.from(document.querySelectorAll('[role=alert]')).map(x=>x.innerText).filter(Boolean).join(' | ')");
    const visibleState = await evaluate("document.body.innerText.slice(-900)");
    const pageMarkup = await evaluate("document.body.innerHTML.slice(0,1800)");
    const pageUrl = await evaluate("location.href");
    const resources = await evaluate("performance.getEntriesByType('resource').map(x=>x.name+' '+Math.round(x.duration)+'ms').slice(-15).join(' | ')");
    throw new Error(`Timed out waiting for ${description}${visibleErrors ? `; UI error: ${visibleErrors}` : ""}; page: ${visibleState}; URL: ${pageUrl}; DOM: ${pageMarkup}; resources: ${resources}`);
  };
  const click = async (selector) => {
    const found = await evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el || el.disabled) return false; el.click(); return true; })()`);
    assert.equal(found, true, `Expected enabled browser control ${selector}`);
  };
  const clickText = async (text) => {
    const found = await evaluate(`(() => { const el=Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes(${JSON.stringify(text)})); if(!el || el.disabled) return false; el.click(); return true; })()`);
    assert.equal(found, true, `Expected enabled button containing ${text}`);
  };
  const type = async (selector, value) => {
    const focused = await evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el || el.disabled) return false; el.focus(); return true; })()`);
    if (!focused) {
      const visible = await evaluate("document.body.innerText.slice(0,1200)");
      assert.fail(`Expected editable field ${selector}; visible page text: ${visible}`);
    }
    await command("Input.insertText", { text: value });
  };
  return { command, evaluate, waitUntil, click, clickText, type };
}

async function main() {
  console.log("Browser E2E: verifying safe test configuration.");
  assert.equal(process.env.ARTICLE_STAGED_WORKFLOW_ENABLED, "true", "The backend Stage 1 feature flag must be enabled for browser E2E.");
  assert.equal(process.env.ARTICLE_GENERATION_ENABLED, "true", "The app runtime configuration differs from the inspected backend settings.");
  assert.ok(process.env.CLOUDFLARE_ACCOUNT_ID, "Cloudflare account ID is missing from backend runtime configuration.");
  assert.ok(process.env.CLOUDFLARE_API_TOKEN, "Cloudflare API token is missing from backend runtime configuration.");
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      return originalFetch(input, init);
    }
    throw new Error("External network access is blocked during the mocked browser test.");
  };

  const settings = await prisma.applicationSettings.findUnique({
    where: { id: "singleton" },
    include: {
      defaultWorkflow: { include: { aiProvider: true } },
      activePrompt: { include: { currentActiveVersion: true } },
    },
  });
  assert.equal(settings?.defaultWorkflow?.aiProvider?.identifier, "cloudflare-workers-ai");
  assert.equal(settings?.defaultWorkflow?.aiProvider?.enabled, true);
  assert.ok(settings?.activePrompt?.currentActiveVersion);

  const email = `browser-stage1-${randomBytes(8).toString("hex")}@example.org`;
  const password = `Browser-E2E-${randomBytes(12).toString("hex")}`;
  const user = await createUser({ email, password }, prisma);
  ownerId = user.id;

  const providerFactory = () => ({
    generate: async () => {
      mockedProviderCalls += 1;
      if (mockedProviderCalls <= 2) return {
        text: `Browser end-to-end mocked research version ${mockedProviderCalls}.\n\nThis text was supplied by the local test provider.`,
        finishReason: "STOP",
      };
      if (mockedProviderCalls === 3 || mockedProviderCalls === 4) return {
        text: JSON.stringify({
          primaryKeyword: "Mock browser Stage 1 integration topic",
          secondaryKeywords: ["related test topic"], semanticKeywords: ["browser test"],
          searchIntent: "Informational", targetAudience: "ArticleFlow test readers",
          h1: mockedProviderCalls === 3 ? "A browser test outline" : "Revised browser test outline",
          metaTitle: mockedProviderCalls === 3 ? "Browser test outline" : "Revised browser SEO title",
          metaDescription: "A test outline generated by the injected mock provider.",
          introductionPlan: ["Introduce the tested workflow"],
          sections: [
            { h2: "What the provided material establishes", h3: ["Evidence review"], keyPoints: [], unverifiedSuggestions: [{ text: "An unsupported editorial suggestion" }] },
            { h2: "How to proceed", h3: [], keyPoints: [], unverifiedSuggestions: [] },
          ],
          faqs: [{ question: "Is this a live AI result?", answerPlan: "No, this is an automated test fixture.", evidenceClaimIds: [] }],
          conclusion: "Summarize the reviewed test material.", cta: "Review the saved outline.", unverifiedSuggestions: [],
        }),
        finishReason: "STOP",
      };
      if (mockedProviderCalls >= 5) {
        const factual = { text: `Browser mocked Stage 4 draft revision ${mockedProviderCalls - 4} uses the checked source excerpt.`, claimIds: [browserClaimId] };
        const nonfactual = { text: "The answer depends on the supplied, reviewed material.", claimIds: [] };
        return { text: JSON.stringify({
          title: "Revised browser test outline", metaTitle: "Revised browser SEO title",
          metaDescription: "A test article draft generated by a local mock provider.",
          introduction: [factual],
          sections: [
            { h2: "What the provided material establishes", lead: [factual], subsections: [{ h3: "Evidence review", paragraphs: [factual] }], closing: [] },
            { h2: "How to proceed", lead: [factual], subsections: [], closing: [] },
          ],
          faqs: [{ question: "Is this a live AI result?", answer: [nonfactual] }],
          conclusion: [factual], cta: "Review the saved test source.",
        }), finishReason: "STOP" };
      }
      throw new Error(`Unexpected mock provider call ${mockedProviderCalls}`);
    },
  });
  const frontendPort = await reserveFrontendPort();
  const frontendOrigin = `http://localhost:${frontendPort}`;
  const app = buildMockApiApp({ providerFactory, testOrigin: frontendOrigin });
  const apiPort = await reservePort();
  apiServer = app.listen(apiPort, "0.0.0.0");
  await new Promise((resolve, reject) => {
    apiServer.once("listening", resolve);
    apiServer.once("error", reject);
  });
  console.log("Browser E2E: isolated ArticleFlow API is listening with Cloudflare calls stubbed.");

  temporaryViteConfig = path.join(projectRoot, "frontend", ".stage1-browser-e2e.config.mjs");
  await writeFile(temporaryViteConfig, `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\nexport default defineConfig({ plugins: [react()], define: { "import.meta.env.VITE_API_BASE_URL": ${JSON.stringify(JSON.stringify(`http://localhost:${apiPort}/api`))} } });\n`, { flag: "wx" });
  viteProcess = spawn(process.execPath, [path.join(projectRoot, "node_modules", "vite", "bin", "vite.js"), "--config", temporaryViteConfig, "--configLoader", "runner", "--host", "localhost", "--port", String(frontendPort), "--strictPort"], {
    cwd: path.join(projectRoot, "frontend"),
    env: process.env,
    windowsHide: true,
    stdio: "inherit",
  });
  await waitForHttp(frontendOrigin, viteProcess);
  console.log("Browser E2E: frontend dev server is ready.");

  const cdpPort = await reservePort();
  temporaryProfile = await mkdtemp(path.join(os.tmpdir(), "articleflow-chrome-e2e-"));
  chromeProcess = spawn(chromePath, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-allow-origins=*",
    `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${temporaryProfile}`,
    frontendOrigin,
  ], { windowsHide: true, stdio: "ignore" });
  chromeProcess.once("error", (error) => console.error("Chrome launch failed:", error.message));
  await waitForHttp(`http://127.0.0.1:${cdpPort}/json/version`, chromeProcess);
  console.log("Browser E2E: headless Chrome is ready.");
  const browser = await createBrowserPage(cdpPort, frontendOrigin, `http://localhost:${apiPort}`);
  console.log("Browser E2E: page tab created; waiting for ArticleFlow.");
  await browser.waitUntil("document.readyState === 'complete'", "ArticleFlow to load");
  console.log("Browser E2E: page loaded.");

  await browser.waitUntil("!!document.querySelector('#auth-email')", "sign-in form after API initialization");
  await browser.type("#auth-email", email);
  await browser.type("#auth-password", password);
  await browser.click(".auth-form__submit");
  await browser.waitUntil("!!document.querySelector('.account-control__email')", "signed-in ArticleFlow workspace");
  console.log("Browser E2E: authenticated in the ArticleFlow UI.");

  await browser.type("#keyword-input", "Mock browser Stage 1 integration topic");
  await browser.type("#research-source-input", "Browser test notes: generated content must be saved as a versioned MySQL research artifact.");
  await browser.clickText("Generate Research Preview");
  await browser.waitUntil("document.body.innerText.includes('Research Draft — Version 1')", "first saved research version");
  console.log("Browser E2E: mocked research generated and saved.");

  await browser.type("#research-revision-input", "Add a clear note that the content came from provided test material.");
  await browser.clickText("Request Revision");
  await browser.waitUntil("document.body.innerText.includes('Research Draft — Version 2')", "revised research version");
  console.log("Browser E2E: revision saved as version 2.");
  await browser.clickText("Approve & Continue");
  await browser.waitUntil("document.body.innerText.includes('Stage 2 — Evidence Collection & Verification')", "Stage 2 evidence review screen");

  const workflowId = await browser.evaluate("localStorage.getItem('articleflow.researchWorkflowId')");
  assert.ok(workflowId, "The browser did not retain its workflow ID for refresh recovery.");
  const persisted = await prisma.articleWorkflowRun.findFirst({
    where: { id: workflowId, ownerId },
    include: { stages: true, researchArtifacts: true, researchApprovals: true },
  });
  assert.ok(persisted);
  assert.equal(persisted.currentStage, "EVIDENCE");
  assert.equal(persisted.researchArtifacts.length, 2);
  assert.equal(persisted.researchApprovals.length, 1);
  assert.equal(persisted.researchApprovals[0].researchVersion, 2);
  const latestResearchText = persisted.researchArtifacts.find((artifact) => artifact.version === 2)?.content;
  assert.match(latestResearchText ?? "", /local test provider/i, "Saved revision must come from the injected mock provider.");
  assert.equal(mockedProviderCalls, 2, "Expected mocked generation and revision only.");

  await browser.clickText("Add source");
  const sourceTextAreaId = await browser.evaluate("document.querySelector('.workflow-evidence textarea[id^=\"evidence-source-text-\"]')?.id");
  assert.ok(sourceTextAreaId, "Stage 2 source editor was not rendered.");
  const sourceKey = sourceTextAreaId.slice("evidence-source-text-".length);
  browserSourceKey = sourceKey;
  const evidenceQuote = "This text was supplied by the local test provider.";
  await browser.type(`#${sourceTextAreaId}`, evidenceQuote);
  const claimStatusId = await browser.evaluate("document.querySelector('.workflow-evidence select[id^=\"evidence-claim-status-\"]')?.id");
  assert.ok(claimStatusId, "Stage 2 did not extract any research claims for review.");
  const claimId = claimStatusId.slice("evidence-claim-status-".length);
  browserClaimId = claimId;
  const selected = await browser.evaluate(`(() => { const el=document.querySelector(${JSON.stringify(`#${claimStatusId}`)}); if(!el) return false; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,'VERIFIED'); el.dispatchEvent(new Event('change',{bubbles:true})); return el.value === 'VERIFIED'; })()`);
  assert.equal(selected, true, "Could not set claim review status in the browser.");
  await browser.click(".workflow-evidence fieldset:nth-of-type(2) input[type=checkbox]");
  await browser.type(`#evidence-quote-${claimId}-${sourceKey}`, evidenceQuote);
  await browser.type(`#evidence-claim-note-${claimId}`, "I checked this exact excerpt against the saved source.");
  await browser.clickText("Collect Evidence & Save Review");
  await browser.waitUntil("document.body.innerText.includes('Saved evidence version 1')", "saved Stage 2 evidence version");
  const claimStatusIds = await browser.evaluate("Array.from(document.querySelectorAll('.workflow-evidence select[id^=\"evidence-claim-status-\"]')).map((select)=>select.id)");
  assert.ok(claimStatusIds.length >= 2, "The test research should contain claims that require individual review.");
  const secondClaimId = claimStatusIds[1].slice("evidence-claim-status-".length);
  const markedUnsupported = await browser.evaluate(`(() => { const el=document.querySelector(${JSON.stringify(`#${claimStatusIds[1]}`)}); if(!el) return false; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,'UNSUPPORTED'); el.dispatchEvent(new Event('change',{bubbles:true})); return el.value === 'UNSUPPORTED'; })()`);
  assert.equal(markedUnsupported, true, "Could not classify the second claim as unsupported.");
  await browser.click(".workflow-evidence fieldset:nth-of-type(3) input[type=checkbox]");
  await browser.type(`#evidence-claim-note-${secondClaimId}`, "The checked source does not establish this separate claim.");
  await browser.clickText("Request Revision / Save New Version");
  await browser.waitUntil("document.body.innerText.includes('Saved evidence version 2')", "revised Stage 2 evidence version");
  console.log("Browser E2E: manual source, verified claim and unsupported claim saved in versions 1 and 2.");
  await new Promise((resolve, reject) => apiServer.close((error) => error ? reject(error) : resolve()));
  const restartedAppAfterEvidence = buildMockApiApp({ providerFactory, testOrigin: frontendOrigin });
  apiServer = restartedAppAfterEvidence.listen(apiPort, "0.0.0.0");
  await new Promise((resolve, reject) => {
    apiServer.once("listening", resolve);
    apiServer.once("error", reject);
  });
  await waitForHttp(`http://localhost:${apiPort}/api/health`, apiServer);
  console.log("Browser E2E: isolated API restarted with workflow state stored only in MySQL.");
  await browser.clickText("Reload Saved Evidence");
  await browser.waitUntil(`document.querySelector(${JSON.stringify(`#${sourceTextAreaId}`)})?.value.includes(${JSON.stringify(evidenceQuote)})`, "Stage 2 source restore from MySQL");
  await browser.waitUntil("document.body.innerText.includes('Evidence version history (2)')", "Stage 2 version history restore from MySQL");
  const approvalState = await browser.evaluate("({statuses:Array.from(document.querySelectorAll('.workflow-evidence select[id^=\\\"evidence-claim-status-\\\"]')).map((select)=>select.value),disabled:Array.from(document.querySelectorAll('.workflow-evidence button')).find((button)=>button.textContent.includes('Approve Evidence'))?.disabled})");
  console.log("Browser E2E evidence approval state:", JSON.stringify(approvalState));
  await browser.waitUntil("!Array.from(document.querySelectorAll('.workflow-evidence button')).find((button)=>button.textContent.includes('Approve Evidence'))?.disabled", "evidence approval readiness");
  await browser.clickText("Approve Evidence & Continue");
  await browser.waitUntil("document.body.innerText.includes('Current stage: OUTLINE')", "Stage 3 transition after evidence approval");

  await browser.waitUntil("!!document.querySelector('.workflow-outline')", "Stage 3 outline review screen");
  await browser.clickText("Generate SEO Outline");
  await browser.waitUntil("document.body.innerText.includes('Outline version 1')", "first saved Stage 3 outline");
  assert.equal(await browser.evaluate("document.body.innerText.includes('Unsupported suggestion: An unsupported editorial suggestion')"), true);
  await browser.evaluate(`(() => { const el=document.querySelector('#outline-json-editor'); const value=JSON.parse(el.value); value.metaTitle='Browser edited SEO title'; const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; setter.call(el,JSON.stringify(value,null,2)); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await browser.clickText("Save Edited Outline Version");
  await browser.waitUntil("document.body.innerText.includes('Outline version 2') && document.body.innerText.includes('Browser edited SEO title')", "saved edited outline version");
  await browser.type("#outline-revision-input", "Improve the H2 headings while keeping all unsupported content labeled.");
  await browser.clickText("Request AI Revision");
  await browser.waitUntil("document.body.innerText.includes('Outline version 3') && document.body.innerText.includes('Revised browser SEO title')", "AI revised outline version");
  await browser.clickText("Approve Outline & Continue");
  await browser.waitUntil("document.body.innerText.includes('Current stage: DRAFT')", "Stage 4 transition after latest outline approval");

  await browser.waitUntil("!!document.querySelector('.workflow-draft')", "Stage 4 article draft review screen");
  await browser.clickText("Generate Article Draft");
  await browser.waitUntil("document.body.innerText.includes('Draft version 1') && document.body.innerText.includes('Browser mocked Stage 4 draft revision 1')", "first saved article draft");
  const draftEditor = await browser.evaluate("document.querySelector('#draft-markdown-editor')?.value");
  assert.ok(draftEditor?.includes("[S1]"), "Factual Stage 4 draft text must cite the approved source.");
  assert.ok(draftEditor?.includes("https://docs.example.org/fact"), "The draft source list must come from the saved evidence record.");
  await browser.evaluate(`(() => { const el=document.querySelector('#draft-markdown-editor'); const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; setter.call(el,el.value+'\\n\\nBrowser editorial note.'); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await browser.clickText("Save Edited Version");
  await browser.waitUntil("document.body.innerText.includes('Draft version 2') && document.querySelector('#draft-markdown-editor')?.value.includes('Browser editorial note')", "saved edited Stage 4 article version");
  await browser.type("#draft-revision-input", "Clarify the explanation while retaining the checked source support.");
  await browser.clickText("Request AI Revision");
  await browser.waitUntil("document.body.innerText.includes('Draft version 3') && document.body.innerText.includes('Browser mocked Stage 4 draft revision 2')", "AI revised Stage 4 draft");
  await browser.clickText("Approve Draft & Continue");
  await browser.waitUntil("document.body.innerText.includes('Current stage: VALIDATION') && document.body.innerText.includes('Stage 5 — Article Quality')", "Stage 4 approval transition to Stage 5");
  await browser.clickText("Run Article Validation");
  await browser.waitUntil("document.body.innerText.includes('Validation report v1') && document.body.innerText.includes('UNVERIFIED')", "saved Stage 5 validation report with unverified checks");
  await browser.clickText("Record Review & Continue to Revision");
  await browser.waitUntil("document.body.innerText.includes('Current stage: REVISION') && document.body.innerText.includes('Workflow advanced to REVISION')", "Stage 5 hash-bound review decision transition");

  await new Promise((resolve, reject) => apiServer.close((error) => error ? reject(error) : resolve()));
  const restartedAppAfterValidation = buildMockApiApp({ providerFactory, testOrigin: frontendOrigin });
  apiServer = restartedAppAfterValidation.listen(apiPort, "0.0.0.0");
  await new Promise((resolve, reject) => { apiServer.once("listening", resolve); apiServer.once("error", reject); });
  await browser.command("Page.reload");
  await browser.waitUntil("document.body.innerText.includes('Current stage: REVISION') && document.body.innerText.includes('Validation report v1') && document.body.innerText.includes('Draft version 3')", "Stage 5 report and approved draft restore after refresh and API restart");

  const completed = await prisma.articleWorkflowRun.findFirst({
    where: { id: workflowId, ownerId },
    include: { stages: true, evidenceArtifacts: { include: { sources: true }, orderBy: { version: "asc" } }, evidenceApprovals: true, outlineArtifacts: { orderBy: { version: "asc" } }, outlineApprovals: true, draftArtifacts: { include: { sources: { include: { evidenceSource: true } } }, orderBy: { version: "asc" } }, draftApprovals: true, validationReports: { orderBy: { version: "asc" } }, validationDecisions: true },
  });
  assert.equal(completed.currentStage, "REVISION");
  assert.equal(completed.evidenceArtifacts.length, 2);
  assert.equal(completed.evidenceArtifacts[1].sources.length, 1);
  assert.equal(completed.evidenceArtifacts[1].sources[0].content, evidenceQuote);
  assert.equal(completed.evidenceArtifacts[1].claims[0].status, "VERIFIED");
  assert.equal(completed.evidenceArtifacts[1].claims[1].status, "UNSUPPORTED");
  assert.equal(completed.evidenceApprovals.length, 1);
  assert.equal(completed.evidenceApprovals[0].evidenceVersion, 2);
  assert.equal(completed.stages.find((stage) => stage.stage === "EVIDENCE").status, "COMPLETED");
  assert.equal(completed.outlineArtifacts.length, 3);
  assert.equal(completed.outlineArtifacts[1].outline.metaTitle, "Browser edited SEO title");
  assert.equal(completed.outlineArtifacts[2].outline.metaTitle, "Revised browser SEO title");
  assert.equal(completed.outlineApprovals.length, 1);
  assert.equal(completed.outlineApprovals[0].outlineVersion, 3);
  assert.equal(completed.stages.find((stage) => stage.stage === "OUTLINE").status, "COMPLETED");
  assert.equal(completed.draftArtifacts.length, 3);
  assert.equal(completed.draftArtifacts[0].inputOutlineVersion, 3);
  assert.equal(completed.draftArtifacts[2].sources.some((source) => source.evidenceSource.sourceKey === browserSourceKey), true);
  assert.equal(completed.draftApprovals.length, 1);
  assert.equal(completed.draftApprovals[0].draftVersion, 3);
  assert.equal(completed.stages.find((stage) => stage.stage === "DRAFT").status, "COMPLETED");
  assert.equal(completed.validationReports.length, 1);
  assert.equal(completed.validationReports[0].draftHash, completed.draftArtifacts[2].contentSha256);
  assert.ok(completed.validationReports[0].report.checks.some((item) => item.status === "UNVERIFIED"));
  assert.equal(completed.validationDecisions.length, 1);
  assert.equal(completed.validationDecisions[0].reportHash, completed.validationReports[0].reportHash);
  assert.equal(completed.stages.find((stage) => stage.stage === "VALIDATION").status, "COMPLETED");
  assert.equal(mockedProviderCalls, 6, "The browser workflow must use only two research, two outline, and two draft mock calls.");
  console.log("Browser E2E passed: Stage 1 through Stage 5 generation, MySQL persistence, manual evidence review, outline and draft editing/revisions, hash-bound approvals, saved validation review, REVISION transition, and API-restart/browser-refresh restoration; mocked AI calls=6; live provider calls=0.");
}

try {
  await main();
} catch (error) {
  console.error("Browser E2E failed:", error.message);
  process.exitCode = 1;
} finally {
  try { await browserCommand?.("Browser.close"); } catch {}
  browserSocket?.close();
  chromeProcess?.kill();
  viteProcess?.kill();
  if (apiServer) await new Promise((resolve) => apiServer.close(resolve));
  if (ownerId) await prisma.user.deleteMany({ where: { id: ownerId } });
  await prisma.$disconnect();
  if (temporaryProfile) {
    await wait(1000);
    try { await rm(temporaryProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {}
  }
  if (temporaryViteConfig) {
    try { await rm(temporaryViteConfig, { force: true }); } catch {}
  }
  globalThis.fetch = originalFetch;
}
