import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import app from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { createUser } from "../src/services/authService.js";

const integrationEnabled =
  process.env.DATABASE_TESTS === "1" && Boolean(process.env.DATABASE_URL);

test(
  "live Express app exposes auth/status safely and keeps generation gated",
  {
    skip: integrationEnabled
      ? false
      : "Set DATABASE_TESTS=1 and DATABASE_URL to run live API integration checks.",
  },
  async (context) => {
    const email = `live-session-${randomUUID()}@example.org`;
    let user;
    try {
      user = await createUser({ email, password: "live-app-auth-test-password" });
    } catch (error) {
      await prisma.$disconnect();
      throw error;
    }
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
    } catch (error) {
      await prisma.user.delete({ where: { id: user.id } });
      await prisma.$disconnect();
      throw error;
    }
    context.after(async () => {
      try {
        await new Promise((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        });
      } finally {
        await prisma.userSession.deleteMany({ where: { userId: user.id } });
        await prisma.user.delete({ where: { id: user.id } });
        await prisma.$disconnect();
      }
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}/api`;

    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).status, "ok");

    const databaseHealth = await fetch(`${baseUrl}/health/database`);
    assert.equal(databaseHealth.status, 200);

    const statusResponse = await fetch(`${baseUrl}/status`);
    assert.equal(statusResponse.status, 200);
    const status = await statusResponse.json();
    assert.equal(status.generationEnabled, false);
    assert.equal(status.registrationEnabled, process.env.ALLOW_USER_REGISTRATION === "true");

    const sessionResponse = await fetch(`${baseUrl}/auth/session`);
    assert.equal(sessionResponse.status, 200);
    assert.equal((await sessionResponse.json()).user, null);

    const unauthenticatedHistory = await fetch(`${baseUrl}/conversations`);
    assert.equal(unauthenticatedHistory.status, 401);

    const unauthenticatedAdmin = await fetch(`${baseUrl}/admin/configuration`);
    assert.equal(unauthenticatedAdmin.status, 401);

    const generation = await fetch(`${baseUrl}/articles/generate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
      },
      body: JSON.stringify({ keyword: "non-billable health verification" }),
    });
    assert.equal(generation.status, 401);
    assert.equal((await generation.json()).error.code, "AUTHENTICATION_REQUIRED");

    const registration = await fetch(`${baseUrl}/auth/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
      },
      body: JSON.stringify({
        email: "registration-disabled-check@example.org",
        password: "registration-test-password",
      }),
    });
    if (process.env.ALLOW_USER_REGISTRATION !== "true") {
      assert.equal(registration.status, 403);
      assert.equal((await registration.json()).error.code, "REGISTRATION_DISABLED");
    }

    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
      },
      body: JSON.stringify({
        email,
        password: "live-app-auth-test-password",
      }),
    });
    assert.equal(login.status, 200);
    const loginBody = await login.json();
    const cookie = login.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    const sessionCookie = cookie.split(";")[0];

    const authenticatedSession = await fetch(`${baseUrl}/auth/session`, {
      headers: { cookie: sessionCookie },
    });
    assert.equal((await authenticatedSession.json()).user.id, user.id);

    const missingCsrf = await fetch(`${baseUrl}/articles/generate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
        cookie: sessionCookie,
      },
      body: JSON.stringify({ keyword: "csrf boundary test" }),
    });
    assert.equal(missingCsrf.status, 403);
    assert.equal((await missingCsrf.json()).error.code, "CSRF_VALIDATION_FAILED");

    const generationWithSession = await fetch(`${baseUrl}/articles/generate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
        cookie: sessionCookie,
        "x-csrf-token": loginBody.csrfToken,
      },
      body: JSON.stringify({ keyword: "non-billable generation gate check" }),
    });
    assert.equal(generationWithSession.status, 503);
    assert.equal((await generationWithSession.json()).error.code, "ARTICLE_GENERATION_DISABLED");
  },
);
