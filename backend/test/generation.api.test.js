import assert from "node:assert/strict";
import express from "express";
import test from "node:test";
import { createArticleRouter } from "../src/routes/articleRoutes.js";
import { createCsrfToken } from "../src/services/authService.js";

const testSessionToken = "a".repeat(64);
const testSessionSecret = "articleflow-test-session-secret-which-is-long-enough";
const testOrigin = "http://localhost:5173";
const originalNodeEnvironment = process.env.NODE_ENV;
process.env.NODE_ENV = "development";

function addTestIdentity(app, user = {
  id: "test-user",
  email: "test@example.org",
  role: "USER",
}) {
  app.use("/api", (request, _response, next) => {
    request.user = user;
    request.authSessionToken = testSessionToken;
    next();
  });
}

function requestHeaders() {
  return {
    "content-type": "application/json",
    origin: testOrigin,
    "x-csrf-token": createCsrfToken(testSessionToken, testSessionSecret),
  };
}

test("article generation API returns the service result and safe provider status codes", async (context) => {
  const app = express();
  app.use(express.json());
  addTestIdentity(app);
  app.use(
    "/api",
    createArticleRouter({
      generationService: async ({ keyword }) => ({
        status: "SUCCEEDED",
        articleId: "test-article-id",
        keyword,
        markdown: "# Preserved Markdown",
      }),
      generationEnabled: true,
      sessionSecret: testSessionSecret,
      allowedOrigins: [testOrigin],
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  context.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/api/articles/generate`, {
    method: "POST",
    headers: requestHeaders(),
    body: JSON.stringify({ keyword: "workflow audit" }),
  });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.markdown, "# Preserved Markdown");
  assert.equal(result.keyword, "workflow audit");
});

test("article generation remains disabled by default and does not call the generation service", async (context) => {
  const app = express();
  app.use(express.json());
  addTestIdentity(app);
  const configuredEnablement = process.env.ARTICLE_GENERATION_ENABLED;
  delete process.env.ARTICLE_GENERATION_ENABLED;
  let router;
  try {
    router = createArticleRouter({
      generationService: async () => {
        assert.fail("The disabled generation route must not call its service.");
      },
      sessionSecret: testSessionSecret,
      allowedOrigins: [testOrigin],
    });
  } finally {
    if (configuredEnablement !== undefined) {
      process.env.ARTICLE_GENERATION_ENABLED = configuredEnablement;
    }
  }
  app.use(
    "/api",
    router,
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  context.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );

  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/articles/generate`,
    {
      method: "POST",
      headers: requestHeaders(),
      body: JSON.stringify({ keyword: "non-billable development test" }),
    },
  );
  const result = await response.json();
  assert.equal(response.status, 503);
  assert.equal(result.error.code, "ARTICLE_GENERATION_DISABLED");
});

test("development one-shot test permit runs only once for its account and exact keyword", async (context) => {
  const app = express();
  app.use(express.json());
  addTestIdentity(app);
  let persistedTestArticle = false;
  let generationCalls = 0;
  app.use(
    "/api",
    createArticleRouter({
      client: {
        article: {
          findFirst: async () => persistedTestArticle ? { id: "existing-test-article" } : null,
        },
      },
      generationService: async ({ keyword }, { ownerId }) => {
        generationCalls += 1;
        assert.equal(ownerId, "test-user");
        assert.equal(keyword, "Legal Intake Software Implementation");
        persistedTestArticle = true;
        return {
          status: "SUCCEEDED",
          articleId: "one-shot-article",
          keyword,
          markdown: "# Saved mocked article",
        };
      },
      generationEnabled: false,
      oneShotGenerationTestEnabled: true,
      oneShotGenerationTestEmail: "test@example.org",
      sessionSecret: testSessionSecret,
      allowedOrigins: [testOrigin],
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  context.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );

  const url = `http://127.0.0.1:${server.address().port}/api/articles/generate`;
  const missingCsrfHeaders = requestHeaders();
  delete missingCsrfHeaders["x-csrf-token"];
  const missingCsrfResponse = await fetch(url, {
    method: "POST",
    headers: missingCsrfHeaders,
    body: JSON.stringify({ keyword: "Legal Intake Software Implementation" }),
  });
  assert.equal(missingCsrfResponse.status, 403);
  assert.equal(
    (await missingCsrfResponse.json()).error.code,
    "CSRF_VALIDATION_FAILED",
  );

  const firstResponse = await fetch(url, {
    method: "POST",
    headers: requestHeaders(),
    body: JSON.stringify({ keyword: "Legal Intake Software Implementation" }),
  });
  const firstResult = await firstResponse.json();
  assert.equal(firstResponse.status, 200);
  assert.equal(firstResult.status, "SUCCEEDED");
  assert.equal(generationCalls, 1);

  const secondResponse = await fetch(url, {
    method: "POST",
    headers: requestHeaders(),
    body: JSON.stringify({ keyword: "Legal Intake Software Implementation" }),
  });
  assert.equal(secondResponse.status, 409);
  assert.equal(
    (await secondResponse.json()).error.code,
    "ONE_SHOT_GENERATION_TEST_ALREADY_USED",
  );
  assert.equal(generationCalls, 1);
});

test("development one-shot test permit refuses a matching article already in owner history", async (context) => {
  const app = express();
  app.use(express.json());
  addTestIdentity(app);
  app.use(
    "/api",
    createArticleRouter({
      client: {
        article: {
          findFirst: async ({ where }) => {
            assert.equal(where.ownerId, "test-user");
            assert.equal(where.keyword, "Legal Intake Software Implementation");
            return { id: "previously-saved-test-article" };
          },
        },
      },
      generationService: async () => {
        assert.fail("A saved test article must prevent another inference.");
      },
      generationEnabled: false,
      oneShotGenerationTestEnabled: true,
      oneShotGenerationTestEmail: "test@example.org",
      sessionSecret: testSessionSecret,
      allowedOrigins: [testOrigin],
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  context.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/articles/generate`,
    {
      method: "POST",
      headers: requestHeaders(),
      body: JSON.stringify({ keyword: "Legal Intake Software Implementation" }),
    },
  );

  assert.equal(response.status, 409);
  assert.equal(
    (await response.json()).error.code,
    "ONE_SHOT_GENERATION_TEST_ALREADY_USED",
  );
});

test("development one-shot test permit rejects concurrent submissions", async (context) => {
  const app = express();
  app.use(express.json());
  addTestIdentity(app);
  let releaseGeneration;
  let generationCalls = 0;
  app.use(
    "/api",
    createArticleRouter({
      client: { article: { findFirst: async () => null } },
      generationService: async () => {
        generationCalls += 1;
        return new Promise((resolve) => {
          releaseGeneration = () => resolve({
            status: "SUCCEEDED",
            articleId: "one-shot-article",
            markdown: "# Saved mocked article",
          });
        });
      },
      generationEnabled: false,
      oneShotGenerationTestEnabled: true,
      oneShotGenerationTestEmail: "test@example.org",
      sessionSecret: testSessionSecret,
      allowedOrigins: [testOrigin],
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  context.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );

  const url = `http://127.0.0.1:${server.address().port}/api/articles/generate`;
  const firstRequest = fetch(url, {
    method: "POST",
    headers: requestHeaders(),
    body: JSON.stringify({ keyword: "Legal Intake Software Implementation" }),
  });
  while (!releaseGeneration) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  const secondResponse = await fetch(url, {
    method: "POST",
    headers: requestHeaders(),
    body: JSON.stringify({ keyword: "Legal Intake Software Implementation" }),
  });
  assert.equal(secondResponse.status, 409);
  assert.equal(
    (await secondResponse.json()).error.code,
    "ONE_SHOT_GENERATION_TEST_ALREADY_USED",
  );
  assert.equal(generationCalls, 1);

  releaseGeneration();
  const firstResponse = await firstRequest;
  assert.equal(firstResponse.status, 200);
  assert.equal(generationCalls, 1);
});

test("development one-shot test permit denies other accounts and keywords", async (context) => {
  const app = express();
  app.use(express.json());
  const identity = {
    id: "other-user",
    email: "other@example.org",
    role: "USER",
  };
  addTestIdentity(app, identity);
  let lookupCount = 0;
  app.use(
    "/api",
    createArticleRouter({
      client: {
        article: {
          findFirst: async () => {
            lookupCount += 1;
            return null;
          },
        },
      },
      generationService: async () => {
        assert.fail("Unauthorized one-shot requests must not call the generator.");
      },
      generationEnabled: false,
      oneShotGenerationTestEnabled: true,
      oneShotGenerationTestEmail: "test@example.org",
      sessionSecret: testSessionSecret,
      allowedOrigins: [testOrigin],
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  context.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  const url = `http://127.0.0.1:${server.address().port}/api/articles/generate`;

  for (const { email, keyword } of [
    { email: "test@example.org", keyword: "a different topic" },
    { email: "test@example.org", keyword: "legal intake software implementation" },
    { email: "other@example.org", keyword: "Legal Intake Software Implementation" },
  ]) {
    identity.email = email;
    const response = await fetch(url, {
      method: "POST",
      headers: requestHeaders(),
      body: JSON.stringify({ keyword }),
    });
    assert.equal(response.status, 503);
    assert.equal(
      (await response.json()).error.code,
      "ARTICLE_GENERATION_DISABLED",
    );
  }
  assert.equal(lookupCount, 0);
});

test("one-shot test mode is unavailable outside development", async (context) => {
  const app = express();
  app.use(express.json());
  addTestIdentity(app);
  const originalEnvironment = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    app.use(
      "/api",
      createArticleRouter({
        client: { article: { findFirst: async () => null } },
        generationService: async () => {
          assert.fail("The local test permit must not run outside development.");
        },
        generationEnabled: false,
        oneShotGenerationTestEnabled: true,
        oneShotGenerationTestEmail: "test@example.org",
        sessionSecret: testSessionSecret,
        allowedOrigins: [testOrigin],
      }),
    );
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    context.after(
      () =>
        new Promise((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
    );
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/articles/generate`,
      {
        method: "POST",
        headers: requestHeaders(),
        body: JSON.stringify({ keyword: "Legal Intake Software Implementation" }),
      },
    );
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, "ARTICLE_GENERATION_DISABLED");
  } finally {
    process.env.NODE_ENV = originalEnvironment;
  }
});

test.after(() => {
  if (originalNodeEnvironment === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = originalNodeEnvironment;
  }
});
