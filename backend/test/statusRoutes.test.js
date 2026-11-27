import assert from "node:assert/strict";
import express from "express";
import test from "node:test";
import { createStatusRouter } from "../src/routes/statusRoutes.js";
import { createOneShotGenerationTestGate } from "../src/services/oneShotGenerationTest.js";

const originalNodeEnvironment = process.env.NODE_ENV;
process.env.NODE_ENV = "development";

async function requestStatus(options) {
  const app = express();
  app.use("/api", createStatusRouter(options));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  try {
    const { port } = server.address();
    return await fetch(`http://127.0.0.1:${port}/api/status`);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

function cloudflareStatusClient() {
  const provider = {
    identifier: "cloudflare-workers-ai",
    enabled: true,
    modelConfigurationMetadata: {
      modelId: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    },
  };
  const prompt = {
    id: "active-prompt",
    status: "ACTIVE",
    currentActiveVersion: { id: "version" },
  };
  return {
    documentExportSettings: {
      findUnique: async () => ({
        enabled: false,
        activeConfiguration: { currentVersionId: null },
      }),
    },
    article: {
      findFirst: async () => null,
    },
    applicationSettings: {
      findUnique: async () => ({
        activePromptId: prompt.id,
        activePrompt: prompt,
        defaultModel: provider.modelConfigurationMetadata.modelId,
        defaultWorkflow: { aiProvider: provider },
      }),
    },
  };
}

test("status recognizes configured Cloudflare credentials without exposing them", async () => {
  const response = await requestStatus({
    client: cloudflareStatusClient(),
    generationEnabled: true,
    cloudflareAccountId: "private-test-account",
    cloudflareApiToken: "private-test-token",
  });
  const bodyText = await response.text();
  const body = JSON.parse(bodyText);

  assert.equal(response.status, 200);
  assert.equal(body.generationEnabled, true);
  assert.equal(body.generationMessage, "Cloudflare is configured. Token permissions, model access, quota, and availability are checked when a request runs.");
  assert.doesNotMatch(bodyText, /private-test-account|private-test-token/);
});

test("status remains disabled when the selected Cloudflare provider lacks credentials", async () => {
  const response = await requestStatus({
    client: cloudflareStatusClient(),
    generationEnabled: true,
    cloudflareAccountId: "",
    cloudflareApiToken: "",
  });
  const body = await response.json();

  assert.equal(body.generationEnabled, false);
  assert.equal(
    body.generationMessage,
    "AI generation is disabled until provider access is configured and verified.",
  );
});

test("status exposes local one-shot mode only to the allowlisted account", async () => {
  const app = express();
  app.use("/api", (request, _response, next) => {
    request.user = { id: "authorized-user", email: "writer@example.org", role: "USER" };
    next();
  });
  app.use(
    "/api",
    createStatusRouter({
      client: cloudflareStatusClient(),
      generationEnabled: false,
      cloudflareAccountId: "private-test-account",
      cloudflareApiToken: "private-test-token",
      oneShotGenerationTestEnabled: true,
      oneShotGenerationTestEmail: "writer@example.org",
      oneShotGenerationTestGate: createOneShotGenerationTestGate(),
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/status`);
    const responseText = await response.text();
    const body = JSON.parse(responseText);
    assert.equal(body.generationEnabled, false);
    assert.deepEqual(body.oneShotGenerationTest, {
      available: true,
      keyword: "Legal Intake Software Implementation",
      label: "Local one-shot test mode",
    });
    assert.equal(body.generationMessage, "Local one-shot test mode is available for the approved keyword only.");
    assert.doesNotMatch(responseText, /private-test-account|private-test-token|writer@example.org/);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("status withholds one-shot mode from a non-allowlisted account", async () => {
  const app = express();
  app.use("/api", (request, _response, next) => {
    request.user = { id: "another-user", email: "other@example.org", role: "USER" };
    next();
  });
  app.use(
    "/api",
    createStatusRouter({
      client: cloudflareStatusClient(),
      generationEnabled: false,
      cloudflareAccountId: "account",
      cloudflareApiToken: "token",
      oneShotGenerationTestEnabled: true,
      oneShotGenerationTestEmail: "writer@example.org",
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/status`);
    const body = await response.json();
    assert.equal(body.generationEnabled, false);
    assert.equal("oneShotGenerationTest" in body, false);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("status does not expose one-shot eligibility without an authenticated user", async () => {
  const response = await requestStatus({
    client: cloudflareStatusClient(),
    generationEnabled: false,
    cloudflareAccountId: "account",
    cloudflareApiToken: "token",
    oneShotGenerationTestEnabled: true,
    oneShotGenerationTestEmail: "writer@example.org",
    oneShotGenerationTestGate: createOneShotGenerationTestGate(),
  });
  const body = await response.json();
  assert.equal(body.generationEnabled, false);
  assert.equal("oneShotGenerationTest" in body, false);
});

test.after(() => {
  if (originalNodeEnvironment === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = originalNodeEnvironment;
  }
});
