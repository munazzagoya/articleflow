
import { Router } from "express";

import {
  requireCsrf,
  requireTrustedOrigin,
  requireUser,
} from "../middleware/userSession.js";

import { prisma } from "../db/prisma.js";

import {
  getLatestStage1Research,
} from "../services/articleWorkflowResearchService.js";

import {
  generateStage1Research,
} from "../services/articleStage1GenerationService.js";

import {
  approveArticleWorkflowResearch,
  ArticleWorkflowError,
  createArticleWorkflowRun,
  getArticleWorkflowRun,
  resumeArticleWorkflowRun,
  transitionArticleWorkflowStage,
} from "../services/articleWorkflowService.js";

// COMMON WORKFLOW ERROR HANDLER
function sendWorkflowError(response, error) {
  if (error instanceof ArticleWorkflowError) {
    response.status(error.httpStatus).json({
      status: "error",
      error: {
        code: error.code,
        message: error.message,
      },
    });
    return;
  }

  console.error("Article workflow request failed.", {
    errorName:
      error instanceof Error ? error.name : "UnknownError",
  });

  response.status(500).json({
    status: "error",
    error: {
      code: "ARTICLE_WORKFLOW_FAILED",
      message: "The workflow request could not be completed.",
    },
  });
}

export function createArticleWorkflowRouter({
  enabled =
    process.env.ARTICLE_STAGED_WORKFLOW_ENABLED === "true",

  client = prisma,

  sessionSecret =
    process.env.AUTH_SESSION_SECRET ?? "",

  allowedOrigins = (
    process.env.CORS_ORIGIN ?? "http://localhost:5173"
  )
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
} = {}) {
  const router = Router();

  // AUTHENTICATION
  router.use("/workflows", requireUser);

  // FEATURE FLAG PROTECTION
  function requireEnabled(_request, response, next) {
    if (!enabled) {
      response.status(404).json({
        status: "error",
        error: {
          code: "ARTICLE_WORKFLOW_DISABLED",
          message:
            "The staged article workflow is not enabled.",
        },
      });
      return;
    }

    next();
  }

  // 1. CREATE WORKFLOW
  router.post(
    "/workflows",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    requireEnabled,
    async (request, response) => {
      try {
        const result = await createArticleWorkflowRun(
          {
            keyword: request.body?.keyword,
            idempotencyKey:
              request.get("idempotency-key"),
          },
          {
            client,
            ownerId: request.user.id,
          },
        );

        response.status(result.created ? 201 : 200).json({
          workflow: result.workflow,
          reused: !result.created,
        });
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  // 2. GET WORKFLOW
  router.get(
    "/workflows/:id",
    requireEnabled,
    async (request, response) => {
      try {
        const workflow = await getArticleWorkflowRun(
          request.params.id,
          {
            client,
            ownerId: request.user.id,
          },
        );

        response.json({ workflow });
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  // 3. RESUME WORKFLOW
  router.post(
    "/workflows/:id/resume",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    requireEnabled,
    async (request, response) => {
      try {
        const workflow = await resumeArticleWorkflowRun(
          request.params.id,
          {
            client,
            ownerId: request.user.id,
          },
        );

        response.json({ workflow });
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  // 4. START WORKFLOW STAGE
  router.post(
    "/workflows/:id/stages/:stage/start",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    requireEnabled,
    async (request, response) => {
      try {
        const workflow =
          await transitionArticleWorkflowStage(
            {
              id: request.params.id,
              stage: request.params.stage,
              action: "start",
              inputVersion:
                request.body?.inputVersion,
            },
            {
              client,
              ownerId: request.user.id,
            },
          );

        response.json({ workflow });
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  // 5. COMPLETE WORKFLOW STAGE
  router.post(
    "/workflows/:id/stages/:stage/complete",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    requireEnabled,
    async (request, response) => {
      try {
        const workflow =
          await transitionArticleWorkflowStage(
            {
              id: request.params.id,
              stage: request.params.stage,
              action: "complete",
              inputVersion:
                request.body?.inputVersion,
              outputVersion:
                request.body?.outputVersion,
              artifactHash:
                request.body?.artifactHash,
              checkpointMetadata:
                request.body?.checkpointMetadata,
            },
            {
              client,
              ownerId: request.user.id,
            },
          );

        response.json({ workflow });
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  // 6. FAIL WORKFLOW STAGE
  router.post(
    "/workflows/:id/stages/:stage/fail",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    requireEnabled,
    async (request, response) => {
      try {
        const workflow =
          await transitionArticleWorkflowStage(
            {
              id: request.params.id,
              stage: request.params.stage,
              action: "fail",
            },
            {
              client,
              ownerId: request.user.id,
            },
          );

        response.json({ workflow });
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  // 7. APPROVE STAGE 1 RESEARCH
  router.post(
    "/workflows/:id/research-approval",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    requireEnabled,
    async (request, response) => {
      try {
        const workflow =
          await approveArticleWorkflowResearch(
            {
              id: request.params.id,
              researchVersion:
                request.body?.researchVersion,
              researchHash:
                request.body?.researchHash,
            },
            {
              client,
              ownerId: request.user.id,
            },
          );

        response.json({ workflow });
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  // 8. GET SAVED STAGE 1 RESEARCH
  router.get(
    "/workflows/:id/research",
    requireEnabled,
    async (request, response) => {
      try {
        const research =
          await getLatestStage1Research({
            workflowRunId: request.params.id,
            ownerId: request.user.id,
          });

        response.json({ research });
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  // 9. GENERATE STAGE 1 RESEARCH WITH CLOUDFLARE
  router.post(
    "/workflows/:id/research/generate",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    requireEnabled,
    async (request, response) => {
      try {
        const result =
          await generateStage1Research({
            workflowRunId: request.params.id,
            ownerId: request.user.id,
            sourceText: request.body?.sourceText,
          });

        response.json(result);
      } catch (error) {
        console.error(
          "Stage 1 research generation failed:",
          {
            errorName:
              error instanceof Error
                ? error.name
                : "UnknownError",
          },
        );

        response.status(500).json({
          status: "error",
          error: {
            code: "STAGE_1_RESEARCH_FAILED",
            message:
              "Stage 1 research could not be generated. Please check the workflow state and source material.",
          },
        });
      }
    },
  );

  return router;
}
