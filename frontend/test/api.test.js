import assert from "node:assert/strict";
import test from "node:test";
import { ApiError, createArticleApi } from "../src/api.js";

function jsonResponse(payload, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

test("API client uses configured URLs, HttpOnly-cookie credentials, and never sends a server token", async () => {
  const requests = [];
  const api = createArticleApi({
    baseUrl: "http://localhost:4000/api/",
    fetchImplementation: async (url, options) => {
      requests.push({ url, options });
      return jsonResponse({ status: "ok" });
    },
  });

  await api.health();
  await api.generate({ keyword: "studio furniture" });

  assert.equal(requests[0].url, "http://localhost:4000/api/health");
  assert.equal(requests[1].url, "http://localhost:4000/api/articles/generate");
  assert.equal(requests[1].options.credentials, "include");
  assert.equal(requests[1].options.headers.authorization, undefined);
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    keyword: "studio furniture",
  });
});

test("API client connects to persisted conversation and article endpoints", async () => {
  const requestedUrls = [];
  const api = createArticleApi({
    baseUrl: "https://articleflow.example/api",
    fetchImplementation: async (url) => {
      requestedUrls.push(url);
      return jsonResponse({ id: "saved-id" });
    },
  });

  await api.getConversation("conversation / one");
  await api.getArticle("article/one");
  await api.getGenerationStatus("article/one");
  await api.getValidationReport("article/one");
  await api.listConversations();
  await api.listArticles();

  assert.deepEqual(requestedUrls, [
    "https://articleflow.example/api/conversations/conversation%20%2F%20one",
    "https://articleflow.example/api/articles/article%2Fone",
    "https://articleflow.example/api/articles/article%2Fone/status",
    "https://articleflow.example/api/articles/article%2Fone/validation",
    "https://articleflow.example/api/conversations",
    "https://articleflow.example/api/articles",
  ]);
});

test("Stage 3 API methods preserve hash/version inputs, CSRF and idempotency headers", async () => {
  const requests = [];
  const api = createArticleApi({
    baseUrl: "http://localhost:4000/api",
    fetchImplementation: async (url, options) => { requests.push({ url, options }); return jsonResponse({ outline: {} }); },
  });
  await api.getStage3Outline("workflow/1");
  await api.generateStage3Outline("workflow/1", { expectedVersion: 2, expectedHash: "a".repeat(64), revisionInstruction: "Add an FAQ" }, "csrf", "request-key-123");
  await api.saveStage3Outline("workflow/1", { expectedVersion: 2, expectedHash: "a".repeat(64), outline: { h1: "Edited" } }, "csrf", "edit-key-123");
  await api.approveStage3Outline("workflow/1", 3, "b".repeat(64), "csrf");
  assert.match(requests[0].url, /\/workflows\/workflow%2F1\/outline$/);
  assert.equal(requests[1].options.headers["x-csrf-token"], "csrf");
  assert.equal(requests[1].options.headers["idempotency-key"], "request-key-123");
  assert.equal(JSON.parse(requests[1].options.body).expectedVersion, 2);
  assert.equal(requests[2].options.headers["idempotency-key"], "edit-key-123");
  assert.deepEqual(JSON.parse(requests[3].options.body), { outlineVersion: 3, outlineHash: "b".repeat(64) });
});

test("Stage 2 API saves evidence with CSRF and idempotency and exposes persisted approval", async () => {
  const requests = [];
  const api = createArticleApi({
    baseUrl: "https://articleflow.example/api",
    fetchImplementation: async (url, options) => {
      requests.push({ url, options });
      return jsonResponse({ workflow: { currentStage: "OUTLINE" }, evidence: { version: 1 } });
    },
  });
  await api.getStage2Evidence("run-1");
  await api.saveStage2Evidence("run-1", { expectedVersion: 0, sources: [], claims: [] }, "csrf-proof", "evidence-key-123");
  await api.approveStage2Evidence("run-1", 1, "a".repeat(64), "csrf-proof");
  assert.equal(requests[0].url, "https://articleflow.example/api/workflows/run-1/evidence");
  assert.equal(requests[1].options.headers["x-csrf-token"], "csrf-proof");
  assert.equal(requests[1].options.headers["idempotency-key"], "evidence-key-123");
  assert.equal(requests[2].options.headers["x-csrf-token"], "csrf-proof");
  assert.deepEqual(JSON.parse(requests[2].options.body), { evidenceVersion: 1, evidenceHash: "a".repeat(64) });
});

test("Stage 4 API preserves draft version/hash, CSRF, recovery and idempotency contracts", async () => {
  const requests = [];
  const api = createArticleApi({ baseUrl: "https://articleflow.example/api", fetchImplementation: async (url, options) => { requests.push({ url, options }); return jsonResponse({ draft: { version: 2 } }); } });
  await api.getStage4Draft("run-4");
  await api.generateStage4Draft("run-4", { expectedVersion: 1, expectedHash: "a".repeat(64), revisionInstruction: "Improve clarity" }, "csrf", "draft-key-123");
  await api.saveStage4Draft("run-4", { expectedVersion: 2, expectedHash: "b".repeat(64), markdown: "# Article" }, "csrf", "edit-key-123");
  await api.recoverStage4Draft("run-4", true, "csrf");
  await api.approveStage4Draft("run-4", 3, "c".repeat(64), "csrf");
  assert.match(requests[0].url, /\/workflows\/run-4\/draft$/);
  assert.equal(requests[1].options.headers["x-csrf-token"], "csrf");
  assert.equal(requests[1].options.headers["idempotency-key"], "draft-key-123");
  assert.equal(JSON.parse(requests[1].options.body).expectedVersion, 1);
  assert.equal(requests[2].options.headers["idempotency-key"], "edit-key-123");
  assert.equal(JSON.parse(requests[4].options.body).draftHash, "c".repeat(64));
});

test("Stage 5 API preserves CSRF, idempotency, report hashes, and recovery confirmation", async () => {
  const requests = [];
  const api = createArticleApi({ baseUrl: "https://articleflow.example/api", fetchImplementation: async (url, options) => { requests.push({ url, options }); return jsonResponse({ report: { version: 2 } }); } });
  await api.getStage5Validation("run-5");
  await api.runStage5Validation("run-5", "csrf", "validation-key-123");
  await api.recoverStage5Validation("run-5", true, "csrf");
  await api.decideStage5Validation("run-5", 2, "d".repeat(64), "csrf");
  assert.match(requests[0].url, /\/workflows\/run-5\/validation$/);
  assert.equal(requests[1].options.headers["idempotency-key"], "validation-key-123");
  assert.equal(requests[1].options.headers["x-csrf-token"], "csrf");
  assert.deepEqual(JSON.parse(requests[2].options.body), { validationStopped: true });
  assert.deepEqual(JSON.parse(requests[3].options.body), { reportVersion: 2, reportHash: "d".repeat(64) });
});

test("API client returns a real DOCX blob and rejects unsafe download filenames", async () => {
  const blob = new Blob(["docx-bytes"]);
  const api = createArticleApi({
    baseUrl: "https://articleflow.example/api",
    fetchImplementation: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "attachment; filename*=UTF-8''spring-garden.docx" },
      blob: async () => blob,
    }),
  });

  const result = await api.downloadDocx("article-id");
  assert.equal(result.blob, blob);
  assert.equal(result.filename, "spring-garden.docx");
  const unsafe = createArticleApi({
    baseUrl: "https://articleflow.example/api",
    fetchImplementation: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'attachment; filename="../secret.docx"' },
      blob: async () => blob,
    }),
  });
  await assert.rejects(unsafe.downloadDocx("article-id"), /invalid download filename/i);
});

test("API client supports session authentication and sends CSRF proofs only on protected writes", async () => {
  const requests = [];
  const api = createArticleApi({
    baseUrl: "https://articleflow.example/api",
    fetchImplementation: async (url, options) => {
      requests.push({ url, options });
      return jsonResponse({ user: { id: "u1" }, csrfToken: "csrf-proof" });
    },
  });

  await api.session();
  await api.login({ email: "user@example.org", password: "browser-test-password" });
  await api.generate({ keyword: "topic" }, "csrf-proof");

  assert.equal(requests[0].options.credentials, "include");
  assert.equal(requests[1].options.headers.authorization, undefined);
  assert.equal(requests[2].options.headers["x-csrf-token"], "csrf-proof");
  assert.equal(requests[2].options.headers.authorization, undefined);
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    email: "user@example.org",
    password: "browser-test-password",
  });
  assert.equal(requests[0].options.body, undefined);
});

test("logout accepts the backend's empty HTTP 204 response without attempting JSON parsing", async () => {
  const requests = [];
  let jsonCallCount = 0;
  const api = createArticleApi({
    baseUrl: "http://localhost:4000/api",
    fetchImplementation: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true,
        status: 204,
        headers: { get: () => null },
        json: async () => {
          jsonCallCount += 1;
          throw new SyntaxError("Unexpected end of JSON input");
        },
      };
    },
  });

  const result = await api.logout("csrf-session-proof");
  assert.equal(result, undefined);
  assert.equal(jsonCallCount, 0);
  assert.equal(requests[0].url, "http://localhost:4000/api/auth/logout");
  assert.equal(requests[0].options.method, "POST");
  assert.equal(requests[0].options.credentials, "include");
  assert.equal(requests[0].options.headers["x-csrf-token"], "csrf-session-proof");
});

test("logout still surfaces JSON CSRF errors from non-success responses", async () => {
  const api = createArticleApi({
    baseUrl: "http://localhost:4000/api",
    fetchImplementation: async () => ({
      ok: false,
      status: 403,
      json: async () => ({
        status: "error",
        error: { code: "CSRF_VALIDATION_FAILED", message: "The request could not be verified." },
      }),
    }),
  });

  await assert.rejects(api.logout("invalid-proof"), (error) => {
    assert.equal(error.status, 403);
    assert.equal(error.code, "CSRF_VALIDATION_FAILED");
    assert.match(error.message, /request could not be verified/i);
    return true;
  });
});

test("API client surfaces auth and disabled-generation errors without storing credentials", async () => {
  const responses = [
    jsonResponse({
      status: "error",
      error: { code: "ARTICLE_API_UNAUTHORIZED", message: "Generic auth failure." },
    }, { status: 401 }),
    jsonResponse({
      status: "error",
      error: { code: "ARTICLE_GENERATION_DISABLED", message: "Disabled." },
    }, { status: 503 }),
  ];
  const api = createArticleApi({
    baseUrl: "http://localhost/api",
    fetchImplementation: async () => responses.shift(),
  });

  await assert.rejects(api.getConversation("private"), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 401);
    assert.match(error.message, /Sign in to access/);
    return true;
  });
  await assert.rejects(api.generate({ keyword: "topic" }), (error) => {
    assert.equal(error.status, 503);
    assert.match(error.message, /AI generation is disabled/);
    return true;
  });
});

test("API client retains safe failed-generation article and validation details", async () => {
  const payload = {
    status: "FAILED",
    articleId: "saved-draft",
    conversationId: "saved-conversation",
    markdown: "# Draft requiring review",
    validationReport: {
      valid: false,
      summary: { passed: 3, failed: 1, unverified: 2 },
      checks: [{ requirement: "Body word count", status: "failed" }],
    },
    error: { code: "VALIDATION_FAILED", message: "The article failed validation." },
  };
  const api = createArticleApi({
    baseUrl: "http://localhost/api",
    fetchImplementation: async () => jsonResponse(payload, { status: 422 }),
  });

  await assert.rejects(api.generate({ keyword: "topic" }), (error) => {
    assert.equal(error.status, 422);
    assert.equal(error.code, "VALIDATION_FAILED");
    assert.deepEqual(error.payload, payload);
    return true;
  });
});

test("API client reports missing base URL and network failures explicitly", async () => {
  const missingBase = createArticleApi({ baseUrl: "" });
  await assert.rejects(missingBase.health(), /VITE_API_BASE_URL/);

  const offline = createArticleApi({
    baseUrl: "http://localhost/api",
    fetchImplementation: async () => {
      throw new TypeError("private network error");
    },
  });
  await assert.rejects(offline.health(), /Could not reach the ArticleFlow API/);
});
