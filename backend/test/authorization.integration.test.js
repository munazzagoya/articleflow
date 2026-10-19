import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import test from "node:test";
import { prisma } from "../src/db/prisma.js";
import { createAdminRouter } from "../src/routes/adminRoutes.js";
import { createArticleRouter } from "../src/routes/articleRoutes.js";
import { createUserSessionMiddleware, sessionCookieName } from "../src/middleware/userSession.js";
import {
  createCsrfToken,
  createSession,
  createUser,
} from "../src/services/authService.js";

const integrationEnabled =
  process.env.DATABASE_TESTS === "1" && Boolean(process.env.DATABASE_URL);

function cookie(token) {
  return `${sessionCookieName}=${token}`;
}

test(
  "MySQL-backed article and conversation routes enforce user ownership and admin roles",
  {
    skip: integrationEnabled
      ? false
      : "Set DATABASE_TESTS=1 and DATABASE_URL to run MySQL authorization integration tests.",
  },
  async (context) => {
    const emailPrefix = `authorization-${randomUUID()}`;
    let userOne;
    let userTwo;
    let administrator;
    let articleId;
    let conversationId;
    let originalDocxSetting;
    let originalDocumentConfigurationStates;
    try {
      userOne = await createUser({
        email: `${emailPrefix}-one@example.org`,
        password: "authorization-user-one-secret",
      });
      userTwo = await createUser({
        email: `${emailPrefix}-two@example.org`,
        password: "authorization-user-two-secret",
      });
      administrator = await createUser({
        email: `${emailPrefix}-admin@example.org`,
        password: "authorization-admin-secret",
        role: "ADMIN",
      });
      const [sessionOne, sessionTwo, adminSession] = await Promise.all([
        createSession(userOne.id),
        createSession(userTwo.id),
        createSession(administrator.id),
      ]);
      const prompt = await prisma.prompt.findFirst({
        where: { status: "ACTIVE" },
        include: { currentActiveVersion: true },
      });
      const settings = await prisma.applicationSettings.findUnique({
        where: { id: "singleton" },
        select: { defaultWorkflowId: true },
      });
      assert.ok(prompt?.currentActiveVersion);
      assert.ok(settings?.defaultWorkflowId);
      originalDocxSetting = await prisma.documentExportSettings.findUnique({
        where: { id: "singleton" },
      });
      assert.ok(originalDocxSetting);
      originalDocumentConfigurationStates = await prisma.documentConfiguration.findMany({
        select: { id: true, isActive: true, updatedAt: true },
      });
      await prisma.documentExportSettings.update({
        where: { id: "singleton" },
        data: { enabled: true },
      });
      const conversation = await prisma.conversation.create({
        data: { ownerId: userOne.id, title: "Private authorization fixture" },
      });
      conversationId = conversation.id;
      const article = await prisma.article.create({
        data: {
          ownerId: userOne.id,
          keyword: "private authorization fixture",
          promptId: prompt.id,
          promptVersionId: prompt.currentActiveVersion.id,
          workflowId: settings.defaultWorkflowId,
          generatedResponse: "# Private article fixture",
          status: "SUCCEEDED",
        },
      });
      articleId = article.id;
      await prisma.message.create({
        data: {
          conversationId: conversation.id,
          role: "assistant",
          content: article.generatedResponse,
          linkedArticleId: article.id,
        },
      });

      const app = express();
      app.use(express.json());
      app.use("/api", createUserSessionMiddleware({ client: prisma }));
      app.use("/api/admin", createAdminRouter({
        client: prisma,
        sessionSecret: "authorization-integration-secret",
        allowedOrigins: ["http://localhost:5173"],
      }));
      app.use("/api", createArticleRouter({
        client: prisma,
        generationEnabled: false,
        sessionSecret: "authorization-integration-secret",
        allowedOrigins: ["http://localhost:5173"],
      }));
      const server = app.listen(0, "127.0.0.1");
      await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      context.after(() => new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      }));
      const baseUrl = `http://127.0.0.1:${server.address().port}/api`;
      await prisma.documentExportSettings.update({
        where: { id: "singleton" },
        data: { enabled: false },
      });
      const adminCsrf = createCsrfToken(adminSession.token, "authorization-integration-secret");
      const unapprovedExport = await fetch(`${baseUrl}/admin/documents/export`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:5173",
          cookie: cookie(adminSession.token),
          "x-csrf-token": adminCsrf,
        },
        body: JSON.stringify({
          enabled: true,
          configurationId: originalDocxSetting.activeConfigurationId,
        }),
      });
      assert.equal(unapprovedExport.status, 400);
      assert.equal(
        (await prisma.documentExportSettings.findUnique({ where: { id: "singleton" } })).enabled,
        false,
      );
      const approvedExport = await fetch(`${baseUrl}/admin/documents/export`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:5173",
          cookie: cookie(adminSession.token),
          "x-csrf-token": adminCsrf,
        },
        body: JSON.stringify({
          enabled: true,
          configurationId: originalDocxSetting.activeConfigurationId,
          approveMarkdownCanonicalException: true,
        }),
      });
      assert.equal(approvedExport.status, 200);
      assert.equal((await approvedExport.json()).enabled, true);

      const ownConversations = await fetch(`${baseUrl}/conversations`, {
        headers: { cookie: cookie(sessionOne.token) },
      });
      assert.equal(ownConversations.status, 200);
      assert.equal((await ownConversations.json()).conversations.some(
        (entry) => entry.id === conversationId,
      ), true);

      const otherConversations = await fetch(`${baseUrl}/conversations`, {
        headers: { cookie: cookie(sessionTwo.token) },
      });
      assert.equal((await otherConversations.json()).conversations.some(
        (entry) => entry.id === conversationId,
      ), false);

      const ownArticle = await fetch(`${baseUrl}/articles/${articleId}`, {
        headers: { cookie: cookie(sessionOne.token) },
      });
      assert.equal(ownArticle.status, 200);
      assert.equal((await ownArticle.json()).id, articleId);

      const otherArticle = await fetch(`${baseUrl}/articles/${articleId}`, {
        headers: { cookie: cookie(sessionTwo.token) },
      });
      assert.equal(otherArticle.status, 404);
      assert.equal((await otherArticle.json()).error.code, "ARTICLE_NOT_FOUND");

      const ownDocx = await fetch(`${baseUrl}/articles/${articleId}/docx`, {
        headers: { cookie: cookie(sessionOne.token) },
      });
      assert.equal(ownDocx.status, 200);
      assert.equal(
        ownDocx.headers.get("content-type"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      );
      assert.match(ownDocx.headers.get("content-disposition"), /attachment; filename="private-authorization-fixture\.docx"/);
      const docxBytes = new Uint8Array(await ownDocx.arrayBuffer());
      assert.ok(docxBytes.length > 4);
      assert.equal(docxBytes[0], 0x50);
      assert.equal(docxBytes[1], 0x4b);
      const exportMetadata = await prisma.generatedDocument.findMany({
        where: { articleId },
      });
      assert.equal(exportMetadata.length, 1);
      assert.equal(exportMetadata[0].configurationId, originalDocxSetting.activeConfigurationId);
      assert.match(exportMetadata[0].checksum, /^[a-f0-9]{64}$/);
      assert.equal(exportMetadata[0].storageReference, null);

      const otherDocx = await fetch(`${baseUrl}/articles/${articleId}/docx`, {
        headers: { cookie: cookie(sessionTwo.token) },
      });
      assert.equal(otherDocx.status, 404);
      assert.equal((await otherDocx.json()).error.code, "ARTICLE_NOT_FOUND");

      const unauthenticatedDocx = await fetch(`${baseUrl}/articles/${articleId}/docx`);
      assert.equal(unauthenticatedDocx.status, 401);

      const otherConversation = await fetch(`${baseUrl}/conversations/${conversationId}`, {
        headers: { cookie: cookie(sessionTwo.token) },
      });
      assert.equal(otherConversation.status, 404);

      const userAdminAccess = await fetch(`${baseUrl}/admin/configuration`, {
        headers: { cookie: cookie(sessionOne.token) },
      });
      assert.equal(userAdminAccess.status, 403);
      assert.equal((await userAdminAccess.json()).error.code, "ADMINISTRATOR_REQUIRED");

      const adminAccess = await fetch(`${baseUrl}/admin/configuration`, {
        headers: { cookie: cookie(adminSession.token) },
      });
      assert.equal(adminAccess.status, 200);
      const configuration = await adminAccess.json();
      assert.ok(Array.isArray(configuration.prompts));
      assert.ok(Array.isArray(configuration.providers));
      assert.equal(
        configuration.providers.some((provider) => "modelConfigurationMetadata" in provider),
        false,
      );
      const userDocumentConfiguration = await fetch(`${baseUrl}/admin/documents`, {
        headers: { cookie: cookie(sessionOne.token) },
      });
      assert.equal(userDocumentConfiguration.status, 403);
      const adminDocumentConfiguration = await fetch(`${baseUrl}/admin/documents`, {
        headers: { cookie: cookie(adminSession.token) },
      });
      assert.equal(adminDocumentConfiguration.status, 200);
      assert.equal((await adminDocumentConfiguration.json()).exportSettings.enabled, true);
    } finally {
      if (originalDocxSetting) {
        await prisma.documentExportSettings.update({
          where: { id: "singleton" },
          data: {
            enabled: originalDocxSetting.enabled,
            activeConfigurationId: originalDocxSetting.activeConfigurationId,
            updatedAt: originalDocxSetting.updatedAt,
          },
        });
      }
      for (const configurationState of originalDocumentConfigurationStates ?? []) {
        await prisma.documentConfiguration.update({
          where: { id: configurationState.id },
          data: {
            isActive: configurationState.isActive,
            updatedAt: configurationState.updatedAt,
          },
        });
      }
      if (conversationId) {
        await prisma.message.deleteMany({ where: { conversationId } });
        await prisma.conversation.delete({ where: { id: conversationId } });
      }
      if (articleId) {
        await prisma.generatedDocument.deleteMany({ where: { articleId } });
        await prisma.article.delete({ where: { id: articleId } });
      }
      const ids = [userOne?.id, userTwo?.id, administrator?.id].filter(Boolean);
      if (ids.length) {
        await prisma.userSession.deleteMany({ where: { userId: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
      await prisma.$disconnect();
    }
  },
);
