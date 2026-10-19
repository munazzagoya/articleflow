import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import app from "../src/app.js";

test("GET /api/health returns the API health payload", async () => {
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");

    const response = await fetch(`http://127.0.0.1:${address.port}/api/health`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(response.headers.get("x-powered-by"), null);
    assert.deepEqual(await response.json(), {
      status: "ok",
      service: "article-generator-api",
    });
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("malformed JSON requests receive a safe JSON client error", async (context) => {
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const response = await fetch(`http://127.0.0.1:${address.port}/api/articles/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{invalid",
  });
  assert.equal(response.status, 400);
  assert.match(response.headers.get("content-type"), /application\/json/i);
  assert.deepEqual(await response.json(), {
    status: "error",
    error: {
      code: "INVALID_REQUEST_BODY",
      message: "The request body is not valid JSON.",
    },
  });
});

test(
  "GET /api/health/database reports unavailable without exposing connection details",
  { skip: Boolean(process.env.DATABASE_URL) ? "DATABASE_URL is configured." : false },
  async () => {
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const originalConsoleError = console.error;
    const loggedErrors = [];
    console.error = (...args) => loggedErrors.push(args);

    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");

      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/health/database`,
      );
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), {
        status: "error",
        service: "article-generator-database",
      });
      assert.equal(loggedErrors[0][0], "Database health check failed.");
      assert.equal(typeof loggedErrors[0][1].errorName, "string");
      assert.doesNotMatch(JSON.stringify(loggedErrors), /mysql:\/\//i);
    } finally {
      console.error = originalConsoleError;
      server.close();
      await once(server, "close");
    }
  },
);
