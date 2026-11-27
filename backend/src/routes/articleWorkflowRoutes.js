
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
import { recoverStage1Research } from "../services/articleStage1RecoveryService.js";
import {
  approveEvidenceReview,
  getEvidenceReview,
  saveEvidenceReview,
} from "../services/articleWorkflowEvidenceService.js";
import { approveStage3Outline, generateStage3Outline, getStage3Outline, recoverStage3Outline, saveStage3Outline } from "../services/articleWorkflowOutlineService.js";
import { approveStage4Draft, generateStage4Draft, getStage4Draft, recoverStage4Draft, saveStage4DraftEdit } from "../services/articleWorkflowDraftService.js";
import { decideStage5Validation, getStage5Validation, recoverStage5Validation, runStage5Validation } from "../services/articleWorkflowValidationService.js";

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
  if (error instanceof ArticleWorkflowError || (error?.code && error?.httpStatus)) {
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
  providerFactory,
  sourceFetcher,
  workflowEnabled = process.env.ARTICLE_STAGED_WORKFLOW_ENABLED === "true",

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
          }, { client });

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
            client,
            workflowEnabled,
            ...(providerFactory ? { providerFactory } : {}),
          });

        response.json(result);
      } catch (error) {
        console.error(
          "Stage 1 research generation failed:",
          {
            errorName: error instanceof Error ? error.name : "UnknownError",
            errorCode: typeof error?.code === "string" ? error.code : "UNCLASSIFIED",
            httpStatus: Number.isInteger(error?.httpStatus) ? error.httpStatus : undefined,
            upstreamStatus: Number.isInteger(error?.details?.upstreamStatus) ? error.details.upstreamStatus : undefined,
            providerErrorCodes: Array.isArray(error?.details?.providerCodes) ? error.details.providerCodes.slice(0, 5) : undefined,
          },
        );

        const safe = error?.code && error?.httpStatus;
        response.status(safe ? error.httpStatus : 500).json({
          status: "error",
          error: {
            code: safe ? error.code : "STAGE_1_RESEARCH_FAILED",
            message: safe ? error.message : "Research could not be generated. The request can be retried after checking workflow status.",
          },
        });
      }
    },
  );

  router.post(
    "/workflows/:id/research/revise",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    requireEnabled,
    async (request, response) => {
      try {
        const result = await generateStage1Research({
          workflowRunId: request.params.id,
          ownerId: request.user.id,
          revision: true,
          revisionInstruction: request.body?.revisionInstruction,
          client,
          workflowEnabled,
          ...(providerFactory ? { providerFactory } : {}),
        });
        response.json(result);
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  router.post(
    "/workflows/:id/research/recover",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    requireEnabled,
    async (request, response) => {
      try {
        const result = await recoverStage1Research({
          workflowRunId: request.params.id,
          ownerId: request.user.id,
          generationStopped: request.body?.generationStopped === true,
          client,
        });
        response.json(result);
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  router.get(
    "/workflows/:id/evidence",
    requireEnabled,
    async (request, response) => {
      try {
        response.json(await getEvidenceReview({
          workflowRunId: request.params.id,
          ownerId: request.user.id,
        }, { client }));
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  router.post(
    "/workflows/:id/evidence",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    requireEnabled,
    async (request, response) => {
      try {
        const result = await saveEvidenceReview({
          workflowRunId: request.params.id,
          ownerId: request.user.id,
          expectedVersion: request.body?.expectedVersion,
          expectedHash: request.body?.expectedHash ?? null,
          idempotencyKey: request.get("idempotency-key"),
          sources: request.body?.sources,
          claims: request.body?.claims,
        }, {
          client,
          ...(sourceFetcher ? { sourceFetcher } : {}),
        });
        response.status(201).json(result);
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  router.post(
    "/workflows/:id/evidence/approval",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    requireEnabled,
    async (request, response) => {
      try {
        const workflow = await approveEvidenceReview({
          workflowRunId: request.params.id,
          ownerId: request.user.id,
          evidenceVersion: request.body?.evidenceVersion,
          evidenceHash: request.body?.evidenceHash,
        }, { client });
        response.json({ workflow });
      } catch (error) {
        sendWorkflowError(response, error);
      }
    },
  );

  router.get("/workflows/:id/outline", requireEnabled, async (request, response) => {
    try { response.json(await getStage3Outline({ workflowRunId: request.params.id, ownerId: request.user.id }, { client })); }
    catch (error) { sendWorkflowError(response, error); }
  });
  router.post("/workflows/:id/outline/generate", requireTrustedOrigin(allowedOrigins), requireCsrf(sessionSecret), requireEnabled, async (request, response) => {
    try {
      response.json(await generateStage3Outline({ workflowRunId: request.params.id, ownerId: request.user.id, expectedVersion: request.body?.expectedVersion, expectedHash: request.body?.expectedHash ?? null, idempotencyKey: request.get("idempotency-key"), revisionInstruction: request.body?.revisionInstruction ?? "", ...(providerFactory ? { providerFactory } : {}) }, { client }));
    } catch (error) { sendWorkflowError(response, error); }
  });
  router.post("/workflows/:id/outline", requireTrustedOrigin(allowedOrigins), requireCsrf(sessionSecret), requireEnabled, async (request, response) => {
    try {
      response.status(201).json(await saveStage3Outline({ workflowRunId: request.params.id, ownerId: request.user.id, expectedVersion: request.body?.expectedVersion, expectedHash: request.body?.expectedHash ?? null, idempotencyKey: request.get("idempotency-key"), outline: request.body?.outline }, { client }));
    } catch (error) { sendWorkflowError(response, error); }
  });
  router.post("/workflows/:id/outline/recover", requireTrustedOrigin(allowedOrigins), requireCsrf(sessionSecret), requireEnabled, async (request, response) => {
    try { response.json(await recoverStage3Outline({ workflowRunId: request.params.id, ownerId: request.user.id, generationStopped: request.body?.generationStopped }, { client })); }
    catch (error) { sendWorkflowError(response, error); }
  });
  router.post("/workflows/:id/outline/approval", requireTrustedOrigin(allowedOrigins), requireCsrf(sessionSecret), requireEnabled, async (request, response) => {
    try { response.json({ workflow: await approveStage3Outline({ workflowRunId: request.params.id, ownerId: request.user.id, outlineVersion: request.body?.outlineVersion, outlineHash: request.body?.outlineHash }, { client }) }); }
    catch (error) { sendWorkflowError(response, error); }
  });

  router.get("/workflows/:id/draft", requireEnabled, async (request, response) => {
    try { response.json(await getStage4Draft({ workflowRunId: request.params.id, ownerId: request.user.id }, { client })); }
    catch (error) { sendWorkflowError(response, error); }
  });
  router.post("/workflows/:id/draft/generate", requireTrustedOrigin(allowedOrigins), requireCsrf(sessionSecret), requireEnabled, async (request, response) => {
    try {
      response.status(201).json(await generateStage4Draft({ workflowRunId: request.params.id, ownerId: request.user.id, expectedVersion: request.body?.expectedVersion, expectedHash: request.body?.expectedHash ?? null, revisionInstruction: request.body?.revisionInstruction ?? "", idempotencyKey: request.get("idempotency-key") }, { client, ...(providerFactory ? { providerFactory } : {}) }));
    } catch (error) { sendWorkflowError(response, error); }
  });
  router.post("/workflows/:id/draft", requireTrustedOrigin(allowedOrigins), requireCsrf(sessionSecret), requireEnabled, async (request, response) => {
    try {
      response.status(201).json(await saveStage4DraftEdit({ workflowRunId: request.params.id, ownerId: request.user.id, expectedVersion: request.body?.expectedVersion, expectedHash: request.body?.expectedHash, markdown: request.body?.markdown, idempotencyKey: request.get("idempotency-key") }, { client }));
    } catch (error) { sendWorkflowError(response, error); }
  });
  router.post("/workflows/:id/draft/recover", requireTrustedOrigin(allowedOrigins), requireCsrf(sessionSecret), requireEnabled, async (request, response) => {
    try { response.json(await recoverStage4Draft({ workflowRunId: request.params.id, ownerId: request.user.id, generationStopped: request.body?.generationStopped }, { client })); }
    catch (error) { sendWorkflowError(response, error); }
  });
  router.post("/workflows/:id/draft/approval", requireTrustedOrigin(allowedOrigins), requireCsrf(sessionSecret), requireEnabled, async (request, response) => {
    try { response.json({ workflow: await approveStage4Draft({ workflowRunId: request.params.id, ownerId: request.user.id, draftVersion: request.body?.draftVersion, draftHash: request.body?.draftHash }, { client }) }); }
    catch (error) { sendWorkflowError(response, error); }
  });

  router.get("/workflows/:id/validation", requireEnabled, async (request, response) => {
    try { response.json(await getStage5Validation({ workflowRunId: request.params.id, ownerId: request.user.id }, { client })); }
    catch (error) { sendWorkflowError(response, error); }
  });
  router.post("/workflows/:id/validation/run", requireTrustedOrigin(allowedOrigins), requireCsrf(sessionSecret), requireEnabled, async (request, response) => {
    try { response.status(201).json(await runStage5Validation({ workflowRunId: request.params.id, ownerId: request.user.id, idempotencyKey: request.get("idempotency-key") }, { client })); }
    catch (error) { sendWorkflowError(response, error); }
  });
  router.post("/workflows/:id/validation/recover", requireTrustedOrigin(allowedOrigins), requireCsrf(sessionSecret), requireEnabled, async (request, response) => {
    try { response.json(await recoverStage5Validation({ workflowRunId: request.params.id, ownerId: request.user.id, validationStopped: request.body?.validationStopped }, { client })); }
    catch (error) { sendWorkflowError(response, error); }
  });
  router.post("/workflows/:id/validation/decision", requireTrustedOrigin(allowedOrigins), requireCsrf(sessionSecret), requireEnabled, async (request, response) => {
    try { response.json({ workflow: await decideStage5Validation({ workflowRunId: request.params.id, ownerId: request.user.id, reportVersion: request.body?.reportVersion, reportHash: request.body?.reportHash }, { client }) }); }
    catch (error) { sendWorkflowError(response, error); }
  });

  return router;
}
