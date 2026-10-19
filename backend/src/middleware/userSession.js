import { hashSessionToken, verifyCsrfToken } from "../services/authService.js";
import { prisma } from "../db/prisma.js";

export const sessionCookieName = "articleflow.sid";

function cookieValue(request, name) {
  const cookieHeader = request.get("cookie") ?? "";
  for (const entry of cookieHeader.split(";")) {
    const separator = entry.indexOf("=");
    if (separator < 0) continue;
    if (entry.slice(0, separator).trim() === name) {
      return entry.slice(separator + 1).trim();
    }
  }
  return null;
}

export function sessionCookieOptions(isProduction) {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: "Lax",
    path: "/",
    maxAge: 8 * 60 * 60 * 1000,
  };
}

export function setSessionCookie(response, token, isProduction) {
  const options = sessionCookieOptions(isProduction);
  response.cookie(sessionCookieName, token, options);
}

export function clearSessionCookie(response, isProduction) {
  response.clearCookie(sessionCookieName, {
    ...sessionCookieOptions(isProduction),
    maxAge: undefined,
  });
}

export function createUserSessionMiddleware({
  client = prisma,
  cookieName = sessionCookieName,
} = {}) {
  return async (request, response, next) => {
    const token = cookieValue(request, cookieName);
    if (!token || !/^[a-f\d]{64}$/i.test(token)) {
      next();
      return;
    }
    try {
      const session = await client.userSession.findUnique({
        where: { tokenHash: hashSessionToken(token) },
        include: { user: { select: { id: true, email: true, role: true } } },
      });
      if (!session || session.expiresAt <= new Date()) {
        if (session) {
          await client.userSession.delete({ where: { id: session.id } });
        }
        next();
        return;
      }
      request.user = session.user;
      request.authSessionId = session.id;
      request.authSessionToken = token;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requireUser(request, response, next) {
  if (!request.user) {
    response.status(401).json({
      status: "error",
      error: { code: "AUTHENTICATION_REQUIRED", message: "Sign in to access this resource." },
    });
    return;
  }
  next();
}

export function requireAdministrator(request, response, next) {
  if (!request.user) {
    response.status(401).json({
      status: "error",
      error: { code: "AUTHENTICATION_REQUIRED", message: "Sign in to access this resource." },
    });
    return;
  }
  if (request.user.role !== "ADMIN") {
    response.status(403).json({
      status: "error",
      error: { code: "ADMINISTRATOR_REQUIRED", message: "Administrator access is required." },
    });
    return;
  }
  next();
}

export function requireTrustedOrigin(allowedOrigins) {
  const origins = new Set(allowedOrigins);
  return (request, response, next) => {
    const origin = request.get("origin");
    if (!origin || !origins.has(origin)) {
      response.status(403).json({
        status: "error",
        error: { code: "UNTRUSTED_ORIGIN", message: "The request origin is not allowed." },
      });
      return;
    }
    next();
  };
}

export function requireCsrf(secret) {
  return (request, response, next) => {
    if (!request.authSessionToken || !verifyCsrfToken(
      request.get("x-csrf-token"),
      request.authSessionToken,
      secret,
    )) {
      response.status(403).json({
        status: "error",
        error: { code: "CSRF_VALIDATION_FAILED", message: "The request could not be verified." },
      });
      return;
    }
    next();
  };
}
