import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import test from "node:test";
import { prisma } from "../src/db/prisma.js";
import { createAuthRouter } from "../src/routes/authRoutes.js";
import { createUserSessionMiddleware } from "../src/middleware/userSession.js";
import { hashSessionToken } from "../src/services/authService.js";

const integrationEnabled =
  process.env.DATABASE_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const testSecret = "articleflow-integration-session-secret";
const testOrigin = "http://localhost:5173";
const testPassword = "local-test-password-2026";

function testApplication(registrationEnabled) {
  const app = express();
  app.use(express.json());
  app.use("/api", createUserSessionMiddleware({ client: prisma }));
  app.use("/api/auth", createAuthRouter({
    client: prisma,
    sessionSecret: testSecret,
    registrationEnabled,
    isProduction: true,
    allowedOrigins: [testOrigin],
    loginLimiter: (_request, _response, next) => next(),
    registrationLimiter: (_request, _response, next) => next(),
  }));
  return app;
}

async function startServer(app, context) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return `http://127.0.0.1:${server.address().port}/api/auth`;
}

function cookieFrom(response) {
  const setCookie = response.headers.get("set-cookie");
  assert.ok(setCookie, "authentication response should set a session cookie");
  return setCookie.split(";")[0];
}

test(
  "MySQL-backed registration, password login, persisted HttpOnly session, and logout work",
  {
    skip: integrationEnabled
      ? false
      : "Set DATABASE_TESTS=1 and DATABASE_URL to run MySQL authentication integration tests.",
  },
  async (context) => {
    const email = `auth-${randomUUID()}@example.org`;
    let createdUserId;
    try {
      const baseUrl = await startServer(testApplication(true), context);
      const registration = await fetch(`${baseUrl}/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: testOrigin,
        },
        body: JSON.stringify({ email, password: testPassword }),
      });
      assert.equal(registration.status, 201);
      const registrationBody = await registration.json();
      createdUserId = registrationBody.user.id;
      const registrationCookie = cookieFrom(registration);
      assert.match(registration.headers.get("set-cookie"), /HttpOnly/i);
      assert.match(registration.headers.get("set-cookie"), /Secure/i);
      assert.match(registration.headers.get("set-cookie"), /SameSite=Lax/i);
      assert.equal(registrationBody.user.role, "USER");
      assert.equal("passwordHash" in registrationBody.user, false);
      assert.match(registrationBody.csrfToken, /^[a-f\d]{64}$/);

      const storedUser = await prisma.user.findUnique({ where: { id: createdUserId } });
      assert.notEqual(storedUser.passwordHash, testPassword);
      assert.match(storedUser.passwordHash, /^\$2[aby]\$12\$/);
      const sessionCount = await prisma.userSession.count({ where: { userId: createdUserId } });
      assert.equal(sessionCount, 1);
      const sessionToken = registrationCookie.split("=")[1];
      const storedSession = await prisma.userSession.findFirst({
        where: { userId: createdUserId },
        select: { tokenHash: true },
      });
      assert.equal(storedSession.tokenHash, hashSessionToken(sessionToken));
      assert.notEqual(storedSession.tokenHash, sessionToken);

      const refreshedSession = await fetch(`${baseUrl}/session`, {
        headers: { cookie: registrationCookie },
      });
      assert.equal(refreshedSession.status, 200);
      const refreshedBody = await refreshedSession.json();
      assert.equal(refreshedBody.user.id, createdUserId);
      assert.match(refreshedBody.csrfToken, /^[a-f\d]{64}$/);

      const failedLogin = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: testOrigin },
        body: JSON.stringify({ email, password: "wrong-password-value" }),
      });
      assert.equal(failedLogin.status, 401);

      const login = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: testOrigin,
          cookie: registrationCookie,
        },
        body: JSON.stringify({ email, password: testPassword }),
      });
      assert.equal(login.status, 200);
      const loginBody = await login.json();
      const loginCookie = cookieFrom(login);
      const persistedLogin = await fetch(`${baseUrl}/session`, {
        headers: { cookie: loginCookie },
      });
      assert.equal((await persistedLogin.json()).user.email, email);

      const csrfRejectedLogout = await fetch(`${baseUrl}/logout`, {
        method: "POST",
        headers: { origin: testOrigin, cookie: loginCookie },
      });
      assert.equal(csrfRejectedLogout.status, 403);
      assert.equal((await prisma.userSession.count({ where: { userId: createdUserId } })), 1);

      const logout = await fetch(`${baseUrl}/logout`, {
        method: "POST",
        headers: {
          origin: testOrigin,
          cookie: loginCookie,
          "x-csrf-token": loginBody.csrfToken,
        },
      });
      assert.equal(logout.status, 204);
      assert.equal(logout.headers.get("content-type"), null);
      assert.equal(await logout.text(), "");
      assert.match(logout.headers.get("set-cookie"), /Expires=Thu, 01 Jan 1970/i);
      assert.equal(await prisma.userSession.count({ where: { userId: createdUserId } }), 0);
      const loggedOutSession = await fetch(`${baseUrl}/session`, {
        headers: { cookie: loginCookie },
      });
      assert.equal((await loggedOutSession.json()).user, null);

      const relogin = await fetch(`${baseUrl}/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: testOrigin,
        },
        body: JSON.stringify({ email, password: testPassword }),
      });
      assert.equal(relogin.status, 200);
      const reloginCookie = cookieFrom(relogin);
      assert.notEqual(reloginCookie, loginCookie);
      const restoredRelogin = await fetch(`${baseUrl}/session`, {
        headers: { cookie: reloginCookie },
      });
      assert.equal((await restoredRelogin.json()).user.email, email);
      assert.equal(await prisma.userSession.count({ where: { userId: createdUserId } }), 1);
    } finally {
      if (createdUserId) {
        await prisma.userSession.deleteMany({ where: { userId: createdUserId } });
        await prisma.user.delete({ where: { id: createdUserId } });
      }
      await prisma.$disconnect();
    }
  },
);

test("account registration is closed when application configuration disables it", async (context) => {
  const baseUrl = await startServer(testApplication(false), context);
  const response = await fetch(`${baseUrl}/register`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: testOrigin,
    },
    body: JSON.stringify({ email: "disabled@example.org", password: testPassword }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "REGISTRATION_DISABLED");
});

test("login route applies its configured in-memory rate limit", async (context) => {
  const app = express();
  app.use(express.json());
  app.use("/api/auth", createAuthRouter({
    client: { user: { findUnique: async () => null } },
    sessionSecret: testSecret,
    registrationEnabled: false,
    allowedOrigins: [testOrigin],
  }));
  const baseUrl = await startServer(app, context);
  let lastResponse;
  for (let attempt = 0; attempt < 11; attempt += 1) {
    lastResponse = await fetch(`${baseUrl}/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: testOrigin },
      body: JSON.stringify({ email: "invalid", password: "invalid" }),
    });
  }
  assert.equal(lastResponse.status, 429);
  assert.equal((await lastResponse.json()).error.code, "LOGIN_RATE_LIMITED");
});
