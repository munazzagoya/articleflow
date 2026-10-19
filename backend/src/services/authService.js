import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import { prisma } from "../db/prisma.js";

const bcryptRounds = 12;
const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const missingAccountPasswordHash = bcrypt.hashSync("articleflow-invalid-account-placeholder", bcryptRounds);

export function normalizeEmail(email) {
  if (typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) && normalized.length <= 191
    ? normalized
    : null;
}

export function validatePassword(password) {
  return typeof password === "string" &&
    Buffer.byteLength(password, "utf8") >= 12 &&
    Buffer.byteLength(password, "utf8") <= 72;
}

export function hashSessionToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function csrfTokenFor(sessionToken, secret) {
  return createHmac("sha256", secret).update(sessionToken).digest("hex");
}

export function verifyCsrfToken(candidate, sessionToken, secret) {
  if (
    typeof secret !== "string" ||
    Buffer.byteLength(secret) < 32 ||
    typeof candidate !== "string" ||
    !/^[a-f\d]{64}$/i.test(candidate)
  ) {
    return false;
  }
  const expected = csrfTokenFor(sessionToken, secret);
  return timingSafeEqual(Buffer.from(candidate, "hex"), Buffer.from(expected, "hex"));
}

export function createSessionToken() {
  return randomBytes(32).toString("hex");
}

export function createCsrfToken(sessionToken, secret) {
  if (typeof secret !== "string" || Buffer.byteLength(secret) < 32) {
    throw new Error("AUTH_SESSION_SECRET must contain at least 32 bytes.");
  }
  return csrfTokenFor(sessionToken, secret);
}

export async function createUser({ email, password, role = "USER" }, client = prisma) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || !validatePassword(password)) {
    throw new TypeError("A valid email and a 12-72 byte password are required.");
  }
  const passwordHash = await bcrypt.hash(password, bcryptRounds);
  return client.user.create({
    data: { email: normalizedEmail, passwordHash, role },
    select: { id: true, email: true, role: true, createdAt: true },
  });
}

export async function verifyPassword(password, passwordHash) {
  if (!validatePassword(password)) return false;
  const matches = await bcrypt.compare(
    password,
    typeof passwordHash === "string" ? passwordHash : missingAccountPasswordHash,
  );
  return typeof passwordHash === "string" && matches;
}

export async function createSession(userId, client = prisma) {
  const token = createSessionToken();
  const expiresAt = new Date(Date.now() + sessionLifetimeMs);
  await client.userSession.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await client.userSession.create({
    data: { userId, tokenHash: hashSessionToken(token), expiresAt },
  });
  return { token, expiresAt };
}

export function publicUser(user) {
  return { id: user.id, email: user.email, role: user.role };
}

export const authConstants = Object.freeze({
  sessionLifetimeMs,
});
