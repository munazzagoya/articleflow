import assert from "node:assert/strict";
import test from "node:test";
import {
  createCsrfToken,
  hashSessionToken,
  normalizeEmail,
  validatePassword,
  verifyCsrfToken,
} from "../src/services/authService.js";
import {
  createUserSessionMiddleware,
  requireAdministrator,
  requireCsrf,
  requireTrustedOrigin,
  sessionCookieOptions,
} from "../src/middleware/userSession.js";

test("email normalization and password policy reject malformed account input", () => {
  assert.equal(normalizeEmail("  User@Example.org "), "user@example.org");
  assert.equal(normalizeEmail("not-an-email"), null);
  assert.equal(validatePassword("long-enough-secret"), true);
  assert.equal(validatePassword("short"), false);
  assert.equal(validatePassword("é".repeat(37)), false);
});

test("session tokens are stored as hashes and CSRF proofs are session-bound", () => {
  const token = "f".repeat(64);
  const secret = "a sufficiently long server-only session secret";
  const csrf = createCsrfToken(token, secret);

  assert.notEqual(hashSessionToken(token), token);
  assert.match(hashSessionToken(token), /^[a-f\d]{64}$/);
  assert.equal(verifyCsrfToken(csrf, token, secret), true);
  assert.equal(verifyCsrfToken(csrf, "e".repeat(64), secret), false);
  assert.equal(verifyCsrfToken("invalid", token, secret), false);
});

test("browser session cookie is HttpOnly, same-site, and secure in production", () => {
  assert.deepEqual(sessionCookieOptions(true), {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: 8 * 60 * 60 * 1000,
  });
  assert.equal(sessionCookieOptions(false).httpOnly, true);
  assert.equal(sessionCookieOptions(false).secure, false);
});

test("CSRF and origin middleware fail closed and administrator access checks role", () => {
  const responseProbe = () => ({
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  });

  const secret = "a sufficiently long server-only session secret";
  const sessionToken = "f".repeat(64);
  const validCsrf = createCsrfToken(sessionToken, secret);
  let nextCalled = false;

  const missingCsrf = responseProbe();
  requireCsrf(secret)(
    { authSessionToken: sessionToken, get: () => undefined },
    missingCsrf,
    () => { nextCalled = true; },
  );
  assert.equal(missingCsrf.statusCode, 403);
  assert.equal(nextCalled, false);

  const validOrigin = responseProbe();
  requireTrustedOrigin(["https://app.example.org"])(
    { get: () => "https://untrusted.example.org" },
    validOrigin,
    () => { nextCalled = true; },
  );
  assert.equal(validOrigin.statusCode, 403);

  const userResponse = responseProbe();
  requireAdministrator(
    { user: { id: "user", role: "USER" } },
    userResponse,
    () => { nextCalled = true; },
  );
  assert.equal(userResponse.statusCode, 403);

  const adminResponse = responseProbe();
  requireAdministrator(
    { user: { id: "admin", role: "ADMIN" } },
    adminResponse,
    () => { nextCalled = true; },
  );
  assert.equal(nextCalled, true);

  const acceptedCsrf = responseProbe();
  requireCsrf(secret)(
    { authSessionToken: sessionToken, get: () => validCsrf },
    acceptedCsrf,
    () => { nextCalled = true; },
  );
  assert.equal(acceptedCsrf.statusCode, null);
});

test("expired server sessions are deleted and do not authenticate requests", async () => {
  const deleted = [];
  const middleware = createUserSessionMiddleware({
    cookieName: "articleflow.sid",
    client: {
      userSession: {
        findUnique: async () => ({
          id: "expired-session",
          expiresAt: new Date(Date.now() - 1000),
          user: { id: "expired-user", email: "expired@example.org", role: "USER" },
        }),
        delete: async ({ where }) => deleted.push(where.id),
      },
    },
  });
  const request = {
    get: (name) => name === "cookie"
      ? `articleflow.sid=${"f".repeat(64)}`
      : undefined,
  };
  let nextCalled = false;
  await middleware(request, {}, () => { nextCalled = true; });

  assert.deepEqual(deleted, ["expired-session"]);
  assert.equal(request.user, undefined);
  assert.equal(nextCalled, true);
});
