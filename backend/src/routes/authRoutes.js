import { Router } from "express";
import rateLimit from "express-rate-limit";
import { prisma } from "../db/prisma.js";
import {
  createCsrfToken,
  createSession,
  createUser,
  normalizeEmail,
  publicUser,
  validatePassword,
  verifyPassword,
} from "../services/authService.js";
import {
  clearSessionCookie,
  requireCsrf,
  requireTrustedOrigin,
  setSessionCookie,
} from "../middleware/userSession.js";

function createLimiter({ windowMs, limit, code, message }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_request, response) => response.status(429).json({
      status: "error",
      error: { code, message },
    }),
  });
}

async function createUserAndSession(client, { email, password, previousSessionId }) {
  const operation = async (transaction) => {
    if (previousSessionId) {
      await transaction.userSession.deleteMany({ where: { id: previousSessionId } });
    }
    const user = await createUser({ email, password }, transaction);
    const session = await createSession(user.id, transaction);
    return { user, session };
  };
  return typeof client.$transaction === "function"
    ? client.$transaction(operation)
    : operation(client);
}

async function replaceUserSession(client, userId, previousSessionId) {
  const operation = async (transaction) => {
    if (previousSessionId) {
      await transaction.userSession.deleteMany({ where: { id: previousSessionId } });
    }
    return createSession(userId, transaction);
  };
  return typeof client.$transaction === "function"
    ? client.$transaction(operation)
    : operation(client);
}

export function createAuthRouter({
  client = prisma,
  sessionSecret = process.env.AUTH_SESSION_SECRET ?? "",
  registrationEnabled = process.env.ALLOW_USER_REGISTRATION === "true",
  isProduction = process.env.NODE_ENV === "production",
  allowedOrigins = (process.env.CORS_ORIGIN ?? "http://localhost:5173")
    .split(",").map((origin) => origin.trim()).filter(Boolean),
  loginLimiter = createLimiter({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    code: "LOGIN_RATE_LIMITED",
    message: "Too many sign-in attempts. Try again later.",
  }),
  registrationLimiter = createLimiter({
    windowMs: 60 * 60 * 1000,
    limit: 5,
    code: "REGISTRATION_RATE_LIMITED",
    message: "Too many account creation attempts. Try again later.",
  }),
} = {}) {
  const router = Router();
  const requireOrigin = requireTrustedOrigin(allowedOrigins);

  function requireConfiguredSessionSecret(response) {
    if (Buffer.byteLength(sessionSecret, "utf8") >= 32) return true;
    response.status(503).json({
      status: "error",
      error: {
        code: "AUTH_SESSION_NOT_CONFIGURED",
        message: "Secure sign-in is not configured on the server.",
      },
    });
    return false;
  }

  router.get("/configuration", (_request, response) => {
    response.json({ registrationEnabled });
  });

  router.get("/session", (request, response) => {
    if (!request.user) {
      response.json({ user: null, csrfToken: null });
      return;
    }
    if (!requireConfiguredSessionSecret(response)) return;
    response.json({
      user: publicUser(request.user),
      csrfToken: createCsrfToken(request.authSessionToken, sessionSecret),
    });
  });

  router.post("/register", registrationLimiter, requireOrigin, async (request, response) => {
    if (!registrationEnabled) {
      response.status(403).json({
        status: "error",
        error: { code: "REGISTRATION_DISABLED", message: "New account registration is disabled." },
      });
      return;
    }
    if (!requireConfiguredSessionSecret(response)) return;
    const { email, password } = request.body ?? {};
    if (!normalizeEmail(email) || !validatePassword(password)) {
      response.status(400).json({
        status: "error",
        error: {
          code: "INVALID_REGISTRATION",
          message: "Enter a valid email and a password between 12 and 72 UTF-8 bytes.",
        },
      });
      return;
    }
    try {
      const { user, session } = await createUserAndSession(client, {
        email,
        password,
        previousSessionId: request.authSessionId,
      });
      setSessionCookie(response, session.token, isProduction);
      response.status(201).json({
        user: publicUser(user),
        csrfToken: createCsrfToken(session.token, sessionSecret),
      });
    } catch (error) {
      if (error?.code === "P2002") {
        response.status(409).json({
          status: "error",
          error: { code: "ACCOUNT_UNAVAILABLE", message: "An account could not be created with those details." },
        });
        return;
      }
      throw error;
    }
  });

  router.post("/login", loginLimiter, requireOrigin, async (request, response) => {
    if (!requireConfiguredSessionSecret(response)) return;
    const email = normalizeEmail(request.body?.email);
    const password = request.body?.password;
    if (!email || typeof password !== "string" || Buffer.byteLength(password, "utf8") > 72) {
      response.status(400).json({
        status: "error",
        error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." },
      });
      return;
    }
    const user = await client.user.findUnique({ where: { email } });
    const passwordMatches = await verifyPassword(password, user?.passwordHash);
    if (!user || !passwordMatches) {
      response.status(401).json({
        status: "error",
        error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." },
      });
      return;
    }
    const session = await replaceUserSession(client, user.id, request.authSessionId);
    setSessionCookie(response, session.token, isProduction);
    response.json({
      user: publicUser(user),
      csrfToken: createCsrfToken(session.token, sessionSecret),
    });
  });

  router.post("/logout", requireOrigin, requireCsrf(sessionSecret), async (request, response) => {
    if (request.authSessionId) {
      await client.userSession.deleteMany({ where: { id: request.authSessionId } });
    }
    clearSessionCookie(response, isProduction);
    response.status(204).end();
  });

  return router;
}
