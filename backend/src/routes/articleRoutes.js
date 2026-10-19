import { Router } from "express";
import {
  requireCsrf,
  requireTrustedOrigin,
  requireUser,
} from "../middleware/userSession.js";
import { prisma } from "../db/prisma.js";
import {
  generateArticle,
  getArticleById,
  getArticleValidationReport,
  getConversationHistory,
  getGenerationStatus,
} from "../services/articleGenerationService.js";
import { GenerationError } from "../services/generationErrors.js";
import { createOneShotGenerationTestGate } from "../services/oneShotGenerationTest.js";
import {
  docxMimeType,
  DocumentExportError,
  exportSavedArticleDocx,
} from "../services/docxExportService.js";

function generationStatusCode(result) {
  switch (result.error?.code) {
    case "INVENTORY_STALE":
      return 409;
    case "VALIDATION_FAILED":
      return 422;
    case "QUOTA_EXHAUSTED":
      return 429;
    case "GENERATION_TIMEOUT":
      return 504;
    case "API_KEY_MISSING":
    case "MODEL_NOT_CONFIGURED":
    case "MODEL_UNAVAILABLE":
    case "GENERATION_WORKFLOW_UNAVAILABLE":
    case "ACTIVE_PROMPT_UNAVAILABLE":
      return 503;
    default:
      return 502;
  }
}

export function createArticleRouter({
  generationService = generateArticle,
  generationEnabled = process.env.ARTICLE_GENERATION_ENABLED === "true",
  oneShotGenerationTestEnabled = process.env.NODE_ENV === "development",
  oneShotGenerationTestEmail =
    process.env.NODE_ENV === "development"
      ? process.env.ARTICLEFLOW_ONE_SHOT_GENERATION_EMAIL ?? ""
      : "",
  oneShotGenerationTestGate = createOneShotGenerationTestGate(),
  client = prisma,
  sessionSecret = process.env.AUTH_SESSION_SECRET ?? "",
  allowedOrigins = (process.env.CORS_ORIGIN ?? "http://localhost:5173")
    .split(",").map((origin) => origin.trim()).filter(Boolean),
} = {}) {
  const router = Router();
  router.use("/articles", requireUser);
  router.use("/conversations", requireUser);

  router.get("/articles", async (request, response) => {
    const take = Math.min(Math.max(Number.parseInt(request.query.limit, 10) || 50, 1), 100);
    const articles = await client.article.findMany({
      where: { ownerId: request.user.id },
      select: { id: true, keyword: true, status: true, createdAt: true, updatedAt: true },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take,
    });
    response.json({ articles });
  });

  router.get("/conversations", async (request, response) => {
    const take = Math.min(Math.max(Number.parseInt(request.query.limit, 10) || 50, 1), 100);
    const conversations = await client.conversation.findMany({
      where: { ownerId: request.user.id },
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { messages: true } },
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take,
    });
    response.json({ conversations });
  });

  router.post(
    "/articles/generate",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    async (request, response) => {
      let usingOneShotTestPermit = false;
      if (!generationEnabled) {
        const testEmail = oneShotGenerationTestEmail.trim().toLowerCase();
        const submittedKeyword =
          typeof request.body?.keyword === "string"
            ? request.body.keyword.trim()
            : "";
        const allowedTestRequest =
          oneShotGenerationTestEnabled &&
          process.env.NODE_ENV === "development" &&
          testEmail &&
          request.user.email?.trim().toLowerCase() === testEmail &&
          submittedKeyword === "Legal Intake Software Implementation";

        if (!allowedTestRequest) {
          response.status(503).json({
            status: "error",
            error: {
              code: "ARTICLE_GENERATION_DISABLED",
              message: "Article generation is disabled until a provider is configured and verified.",
            },
          });
          return;
        }
        if (!oneShotGenerationTestGate.tryBegin()) {
          response.status(409).json({
            status: "error",
            error: {
              code: "ONE_SHOT_GENERATION_TEST_ALREADY_USED",
              message: "The one-shot local generation test has already been used.",
            },
          });
          return;
        }

        try {
          const existingArticle = await client.article.findFirst({
            where: {
              ownerId: request.user.id,
              keyword: "Legal Intake Software Implementation",
            },
            select: { id: true },
          });
          if (existingArticle) {
            oneShotGenerationTestGate.finish();
            response.status(409).json({
              status: "error",
              error: {
                code: "ONE_SHOT_GENERATION_TEST_ALREADY_USED",
                message: "An article for the one-shot test keyword already exists in your history.",
              },
            });
            return;
          }
          oneShotGenerationTestGate.consume();
          usingOneShotTestPermit = true;
        } catch (error) {
          oneShotGenerationTestGate.finish();
          throw error;
        }
      }
      try {
        const result = await generationService(request.body ?? {}, {
          ownerId: request.user.id,
        });
        const statusCode =
          result.status === "SUCCEEDED"
            ? 200
            : result.status === "FAILED"
              ? generationStatusCode(result)
              : 200;
        response.status(statusCode).json(result);
      } catch (error) {
        if (error instanceof GenerationError) {
          response.status(error.httpStatus).json({
            status: "error",
            error: { code: error.code, message: error.message },
          });
          return;
        }
        console.error("Article generation request failed.", {
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
        response.status(500).json({
          status: "error",
          error: { code: "INTERNAL_ERROR", message: "The generation request could not be completed." },
        });
      } finally {
        if (usingOneShotTestPermit) {
          oneShotGenerationTestGate.finish();
        }
      }
    },
  );

  router.get("/articles/:id/validation", async (request, response) => {
    const result = await getArticleValidationReport(request.params.id, client, request.user.id);
    if (!result) {
      response.status(404).json({ error: { code: "ARTICLE_NOT_FOUND" } });
      return;
    }
    if (!result.report) {
      response.status(409).json({
        error: { code: "VALIDATION_REPORT_UNAVAILABLE" },
        articleId: result.articleId,
        status: result.status,
      });
      return;
    }
    response.json(result);
  });

  router.get("/articles/:id/docx", async (request, response) => {
    try {
      const result = await exportSavedArticleDocx({
        articleId: request.params.id,
        ownerId: request.user.id,
      }, client);
      response.set({
        "Content-Type": docxMimeType,
        "Content-Disposition": `attachment; filename="${result.filename}"; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
        "Content-Length": String(result.buffer.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.status(200).send(result.buffer);
    } catch (error) {
      if (error instanceof DocumentExportError) {
        response.status(error.httpStatus).json({
          status: "error",
          error: { code: error.code, message: error.message },
        });
        return;
      }
      console.error("Word document export failed.", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      response.status(500).json({
        status: "error",
        error: {
          code: "DOCX_EXPORT_FAILED",
          message: "The Word document could not be created.",
        },
      });
    }
  });

  router.get("/articles/:id/status", async (request, response) => {
    const result = await getGenerationStatus(request.params.id, client, request.user.id);
    if (!result) {
      response.status(404).json({ error: { code: "ARTICLE_NOT_FOUND" } });
      return;
    }
    response.json(result);
  });

  router.get("/articles/:id", async (request, response) => {
    const result = await getArticleById(request.params.id, client, request.user.id);
    if (!result) {
      response.status(404).json({ error: { code: "ARTICLE_NOT_FOUND" } });
      return;
    }
    response.json(result);
  });

  router.get("/conversations/:id", async (request, response) => {
    const result = await getConversationHistory(request.params.id, client, request.user.id);
    if (!result) {
      response.status(404).json({ error: { code: "CONVERSATION_NOT_FOUND" } });
      return;
    }
    response.json(result);
  });

  return router;
}
