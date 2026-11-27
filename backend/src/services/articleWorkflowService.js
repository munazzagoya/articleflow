import { prisma } from "../db/prisma.js";

export const articleWorkflowStages = Object.freeze([
  "RESEARCH",
  "RESEARCH_APPROVAL",
  "EVIDENCE",
  "OUTLINE",
  "DRAFT",
  "VALIDATION",
  "REVISION",
  "FINALIZATION",
]);

const maxKeywordLength = 200;
const validHashPattern = /^[a-f\d]{64}$/i;
const checkpointKeys = new Set([
  "recordCount",
  "sourceCount",
  "claimCount",
  "manualImport",
]);

export class ArticleWorkflowError extends Error {
  constructor(code, message, httpStatus = 409) {
    super(message);
    this.name = "ArticleWorkflowError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function inTransaction(client, operation) {
  return typeof client.$transaction === "function"
    ? client.$transaction(operation)
    : operation(client);
}

function normalizeKeyword(value) {
  if (typeof value !== "string") {
    throw new ArticleWorkflowError("INVALID_KEYWORD", "keyword must be a string.", 400);
  }
  const keyword = value.trim().replace(/\s+/g, " ");
  if (
    !keyword ||
    keyword.length > maxKeywordLength ||
    /[\u0000-\u001f\u007f]/.test(keyword)
  ) {
    throw new ArticleWorkflowError(
      "INVALID_KEYWORD",
      `keyword must contain 1-${maxKeywordLength} printable characters.`,
      400,
    );
  }
  return keyword;
}

function normalizeIdempotencyKey(value) {
  if (
    typeof value !== "string" ||
    value.length < 8 ||
    value.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/.test(value)
  ) {
    throw new ArticleWorkflowError(
      "INVALID_IDEMPOTENCY_KEY",
      "Provide an Idempotency-Key header containing 8-128 safe characters.",
      400,
    );
  }
  return value;
}

function validateVersion(value, fieldName, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) {
      throw new ArticleWorkflowError("INVALID_VERSION", `${fieldName} is required.`, 400);
    }
    return null;
  }
  if (!Number.isSafeInteger(value) || value < 1 || value > 2147483647) {
    throw new ArticleWorkflowError(
      "INVALID_VERSION",
      `${fieldName} must be a positive integer.`,
      400,
    );
  }
  return value;
}

function validateArtifactHash(value) {
  if (typeof value !== "string" || !validHashPattern.test(value)) {
    throw new ArticleWorkflowError(
      "INVALID_ARTIFACT_HASH",
      "artifactHash must be a SHA-256 hex digest.",
      400,
    );
  }
  return value.toLowerCase();
}

function normalizeCheckpointMetadata(value) {
  if (value === undefined || value === null) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ArticleWorkflowError(
      "INVALID_CHECKPOINT",
      "checkpointMetadata must be an object containing only safe counters or flags.",
      400,
    );
  }
  const metadata = {};
  for (const [key, item] of Object.entries(value)) {
    if (!checkpointKeys.has(key)) {
      throw new ArticleWorkflowError(
        "INVALID_CHECKPOINT",
        `checkpointMetadata field "${key}" is not allowed.`,
        400,
      );
    }
    if (key === "manualImport") {
      if (typeof item !== "boolean") {
        throw new ArticleWorkflowError(
          "INVALID_CHECKPOINT",
          "checkpointMetadata.manualImport must be a boolean.",
          400,
        );
      }
      metadata[key] = item;
      continue;
    }
    if (!Number.isSafeInteger(item) || item < 0 || item > 1000000) {
      throw new ArticleWorkflowError(
        "INVALID_CHECKPOINT",
        `checkpointMetadata.${key} must be an integer between 0 and 1000000.`,
        400,
      );
    }
    metadata[key] = item;
  }
  return metadata;
}

function workflowError(code, message, status = 409) {
  return new ArticleWorkflowError(code, message, status);
}

function orderedWorkflow(run) {
  if (!run) return run;
  const stageOrder = new Map(articleWorkflowStages.map((stage, index) => [stage, index]));
  return {
    ...run,
    stages: [...(run.stages ?? [])].sort(
      (left, right) => stageOrder.get(left.stage) - stageOrder.get(right.stage),
    ),
    researchApprovals: [...(run.researchApprovals ?? [])].sort(
      (left, right) => left.approvedAt - right.approvedAt,
    ),
  };
}

async function findOwnedRun(client, id, ownerId) {
  if (typeof ownerId !== "string" || !ownerId) {
    throw workflowError("AUTHENTICATION_REQUIRED", "Sign in to access this workflow.", 401);
  }
  const run = await client.articleWorkflowRun.findFirst({
    where: { id, ownerId },
    include: { stages: true, researchApprovals: true },
  });
  if (!run) {
    throw workflowError("WORKFLOW_NOT_FOUND", "The workflow run was not found.", 404);
  }
  return orderedWorkflow(run);
}

export async function createArticleWorkflowRun(
  { keyword: rawKeyword, idempotencyKey: rawIdempotencyKey },
  { client = prisma, ownerId } = {},
) {
  if (typeof ownerId !== "string" || !ownerId) {
    throw workflowError("AUTHENTICATION_REQUIRED", "Sign in to create a workflow.", 401);
  }
  const keyword = normalizeKeyword(rawKeyword);
  const idempotencyKey = normalizeIdempotencyKey(rawIdempotencyKey);
  const where = {
    ownerId_idempotencyKey: { ownerId, idempotencyKey },
  };
  const existing = await client.articleWorkflowRun.findUnique({
    where,
    include: { stages: true, researchApprovals: true },
  });
  if (existing) {
    if (existing.keyword !== keyword) {
      throw workflowError(
        "IDEMPOTENCY_KEY_REUSED",
        "This Idempotency-Key was already used for a different keyword.",
        409,
      );
    }
    return { workflow: orderedWorkflow(existing), created: false };
  }

  try {
    const workflow = await inTransaction(client, async (transaction) => {
      const settings = await transaction.applicationSettings.findUnique({
        where: { id: "singleton" },
        include: {
          activePrompt: { include: { currentActiveVersion: true } },
          defaultWorkflow: true,
        },
      });
      const promptVersion = settings?.activePrompt?.currentActiveVersion;
      if (!promptVersion) {
        throw workflowError(
          "ACTIVE_PROMPT_UNAVAILABLE",
          "No active immutable prompt version is configured.",
          503,
        );
      }
      if (!settings?.defaultWorkflow) {
        throw workflowError(
          "GENERATION_WORKFLOW_UNAVAILABLE",
          "No default generation workflow is configured.",
          503,
        );
      }

      return transaction.articleWorkflowRun.create({
        data: {
          ownerId,
          keyword,
          idempotencyKey,
          promptVersionId: promptVersion.id,
          workflowId: settings.defaultWorkflow.id,
          currentStage: articleWorkflowStages[0],
          stages: {
            create: articleWorkflowStages.map((stage) => ({
              stage,
              status: "PENDING",
            })),
          },
        },
        include: { stages: true, researchApprovals: true },
      });
    });
    return { workflow: orderedWorkflow(workflow), created: true };
  } catch (error) {
    if (error?.code === "P2002") {
      const raced = await client.articleWorkflowRun.findUnique({
        where,
        include: { stages: true, researchApprovals: true },
      });
      if (raced?.keyword === keyword) {
        return { workflow: orderedWorkflow(raced), created: false };
      }
      if (raced) {
        throw workflowError(
          "IDEMPOTENCY_KEY_REUSED",
          "This Idempotency-Key was already used for a different keyword.",
          409,
        );
      }
    }
    throw error;
  }
}

export async function getArticleWorkflowRun(
  id,
  { client = prisma, ownerId } = {},
) {
  if (typeof ownerId !== "string" || !ownerId) {
    throw workflowError("AUTHENTICATION_REQUIRED", "Sign in to access this workflow.", 401);
  }
  return findOwnedRun(client, id, ownerId);
}

export async function resumeArticleWorkflowRun(
  id,
  { client = prisma, ownerId } = {},
) {
  const workflow = await getArticleWorkflowRun(id, { client, ownerId });
  if (workflow.status !== "ACTIVE") {
    throw workflowError(
      "WORKFLOW_NOT_RESUMABLE",
      "Only an active workflow can be resumed.",
      409,
    );
  }
  return workflow;
}

export async function transitionArticleWorkflowStage(
  { id, stage, action, inputVersion, outputVersion, artifactHash, checkpointMetadata },
  { client = prisma, ownerId } = {},
) {
  if (!articleWorkflowStages.includes(stage)) {
    throw workflowError("INVALID_WORKFLOW_STAGE", "The requested workflow stage is invalid.", 400);
  }
  if (!["start", "complete", "fail"].includes(action)) {
    throw workflowError("INVALID_STAGE_ACTION", "The requested stage action is invalid.", 400);
  }
  if (stage === "RESEARCH_APPROVAL") {
    throw workflowError(
      "RESEARCH_APPROVAL_REQUIRED",
      "Complete the research approval stage through its dedicated approval endpoint.",
      409,
    );
  }
  if (stage === "EVIDENCE") {
    throw workflowError(
      "EVIDENCE_APPROVAL_REQUIRED",
      "Evidence stages can only be completed through the hash-bound evidence approval endpoint.",
      409,
    );
  }
  if (stage === "OUTLINE") {
    throw workflowError(
      "OUTLINE_APPROVAL_REQUIRED",
      "Outline stages can only be completed through the latest version and hash-bound approval endpoint.",
      409,
    );
  }
  if (stage === "DRAFT" && action === "complete") {
    throw workflowError(
      "DRAFT_APPROVAL_REQUIRED",
      "Draft stages can only be completed through the latest version and hash-bound approval endpoint.",
      409,
    );
  }
  if (stage === "VALIDATION") {
    throw workflowError(
      "VALIDATION_DECISION_REQUIRED",
      "Validation can only be run, recovered, or advanced through its dedicated report and hash-bound decision endpoints.",
      409,
    );
  }
  if (stage === "REVISION") {
    throw workflowError("REVISION_STAGE_UNAVAILABLE", "Stage 6 is not implemented and cannot be started through a generic transition.", 409);
  }

  const normalizedInputVersion = validateVersion(inputVersion, "inputVersion");
  if (action === "complete") {
    validateVersion(outputVersion, "outputVersion", { required: true });
    validateArtifactHash(artifactHash);
    normalizeCheckpointMetadata(checkpointMetadata);
  }

  return inTransaction(client, async (transaction) => {
    const workflow = await findOwnedRun(transaction, id, ownerId);
    const stageRecord = await transaction.articleWorkflowStage.findFirst({
      where: { workflowRunId: id, stage },
    });
    if (!stageRecord) {
      throw workflowError("WORKFLOW_STAGE_NOT_FOUND", "The workflow stage was not found.", 404);
    }
    if (action === "complete" && stageRecord.status === "COMPLETED") {
      const normalizedOutputVersion = validateVersion(outputVersion, "outputVersion", {
        required: true,
      });
      const normalizedArtifactHash = validateArtifactHash(artifactHash);
      if (
        stageRecord.outputVersion === normalizedOutputVersion &&
        stageRecord.artifactHash === normalizedArtifactHash
      ) {
        return workflow;
      }
      throw workflowError(
        "STAGE_ALREADY_COMPLETED",
        "The completed stage cannot be overwritten with a different artifact.",
      );
    }
    if (action === "start" && stageRecord.status === "RUNNING") {
      if (
        normalizedInputVersion !== null &&
        stageRecord.inputVersion !== normalizedInputVersion
      ) {
        throw workflowError(
          "STAGE_INPUT_VERSION_CONFLICT",
          "A running stage cannot be resumed with a different input version.",
        );
      }
      if (workflow.status === "ACTIVE") return workflow;
    }
    if (workflow.status !== "ACTIVE") {
      throw workflowError("WORKFLOW_NOT_ACTIVE", "The workflow is not active.");
    }
    if (workflow.currentStage !== stage) {
      throw workflowError(
        "WORKFLOW_STAGE_OUT_OF_ORDER",
        "Only the current workflow stage can be changed.",
      );
    }

    if (action === "start") {
      if (stageRecord.status !== "PENDING") {
        throw workflowError("INVALID_STAGE_TRANSITION", "Only a pending stage can be started.");
      }
      const update = await transaction.articleWorkflowStage.updateMany({
        where: { workflowRunId: id, stage, status: "PENDING" },
        data: {
          status: "RUNNING",
          startedAt: new Date(),
          ...(normalizedInputVersion === null ? {} : { inputVersion: normalizedInputVersion }),
        },
      });
      if (update.count !== 1) {
        throw workflowError("STAGE_TRANSITION_CONFLICT", "The workflow stage changed concurrently.");
      }
      return findOwnedRun(transaction, id, ownerId);
    }

    if (action === "fail") {
      if (stageRecord.status !== "RUNNING") {
        throw workflowError("INVALID_STAGE_TRANSITION", "Only a running stage can be failed.");
      }
      const now = new Date();
      const update = await transaction.articleWorkflowStage.updateMany({
        where: { workflowRunId: id, stage, status: "RUNNING" },
        data: { status: "FAILED", completedAt: now },
      });
      if (update.count !== 1) {
        throw workflowError("STAGE_TRANSITION_CONFLICT", "The workflow stage changed concurrently.");
      }
      await transaction.articleWorkflowRun.update({
        where: { id },
        data: { status: "FAILED" },
      });
      return findOwnedRun(transaction, id, ownerId);
    }

    if (stageRecord.status !== "RUNNING") {
      throw workflowError("INVALID_STAGE_TRANSITION", "Only a running stage can be completed.");
    }

    const normalizedOutputVersion = validateVersion(outputVersion, "outputVersion", {
      required: true,
    });
    const normalizedArtifactHash = validateArtifactHash(artifactHash);
    const metadata = normalizeCheckpointMetadata(checkpointMetadata);

    if (stage === "RESEARCH") {
      const savedResearch =
        await transaction.articleWorkflowResearchArtifact.findFirst({
          where: { workflowRunId: id },
          orderBy: { version: "desc" },
          select: {
            version: true,
            contentSha256: true,
          },
        });

      if (
        !savedResearch ||
        savedResearch.version !== normalizedOutputVersion ||
        savedResearch.contentSha256 !== normalizedArtifactHash
      ) {
        throw workflowError(
          "RESEARCH_ARTIFACT_MISMATCH",
          "Research completion must match the latest saved research.",
          409,
        );
      }
    }

    const now = new Date();
    const update = await transaction.articleWorkflowStage.updateMany({
      where: { workflowRunId: id, stage, status: "RUNNING" },
      data: {
        status: "COMPLETED",
        completedAt: now,
        ...(normalizedInputVersion === null ? {} : { inputVersion: normalizedInputVersion }),
        outputVersion: normalizedOutputVersion,
        artifactHash: normalizedArtifactHash,
        checkpointMetadata: metadata,
      },
    });
    if (update.count !== 1) {
      throw workflowError("STAGE_TRANSITION_CONFLICT", "The workflow stage changed concurrently.");
    }

    const isLastStage = stage === articleWorkflowStages.at(-1);
    const nextStage = isLastStage
      ? stage
      : articleWorkflowStages[articleWorkflowStages.indexOf(stage) + 1];
    await transaction.articleWorkflowRun.update({
      where: { id },
      data: {
        currentStage: nextStage,
        ...(isLastStage ? { status: "COMPLETED" } : {}),
      },
    });
    return findOwnedRun(transaction, id, ownerId);
  });
}

export async function approveArticleWorkflowResearch(
  { id, researchVersion, researchHash },
  { client = prisma, ownerId } = {},
) {
  const version = validateVersion(researchVersion, "researchVersion", { required: true });
  const hash = validateArtifactHash(researchHash);
  if (typeof ownerId !== "string" || !ownerId) {
    throw workflowError("AUTHENTICATION_REQUIRED", "Sign in to approve research.", 401);
  }

  const approvalWhere = {
    workflowRunId_researchVersion_researchHash: {
      workflowRunId: id,
      researchVersion: version,
      researchHash: hash,
    },
  };

  try {
    return await inTransaction(client, async (transaction) => {
      const workflow = await findOwnedRun(transaction, id, ownerId);
      const researchStage = await transaction.articleWorkflowStage.findFirst({
        where: { workflowRunId: id, stage: "RESEARCH" },
      });
      if (
        !researchStage ||
        researchStage.status !== "COMPLETED" ||
        researchStage.outputVersion !== version ||
        researchStage.artifactHash !== hash
      ) {
        throw workflowError(
          "RESEARCH_VERSION_MISMATCH",
          "Approval must match the exact completed research version and hash.",
          409,
        );
      }
      const savedResearch =
        await transaction.articleWorkflowResearchArtifact.findFirst({
          where: { workflowRunId: id },
          orderBy: { version: "desc" },
          select: {
            version: true,
            contentSha256: true,
          },
        });

      if (
        !savedResearch ||
        savedResearch.version !== version ||
        savedResearch.contentSha256 !== hash
      ) {
        throw workflowError(
          "RESEARCH_ARTIFACT_MISMATCH",
          "Approval must match the latest research saved in MySQL.",
          409,
        );
      }

      const existing = await transaction.workflowResearchApproval.findUnique({
        where: approvalWhere,
      });
      if (existing) return workflow;
      if (
        workflow.status !== "ACTIVE" ||
        workflow.currentStage !== "RESEARCH_APPROVAL"
      ) {
        throw workflowError(
          "RESEARCH_APPROVAL_NOT_CURRENT",
          "Research approval is only accepted at the current approval stage.",
          409,
        );
      }
      const approvalStage = await transaction.articleWorkflowStage.findFirst({
        where: { workflowRunId: id, stage: "RESEARCH_APPROVAL" },
      });
      if (!approvalStage || approvalStage.status !== "PENDING") {
        throw workflowError(
          "INVALID_STAGE_TRANSITION",
          "The research approval stage is not pending.",
          409,
        );
      }

      const now = new Date();
      await transaction.workflowResearchApproval.create({
        data: {
          workflowRunId: id,
          approverId: ownerId,
          researchVersion: version,
          researchHash: hash,
          approvedAt: now,
        },
      });
      const stageUpdate = await transaction.articleWorkflowStage.updateMany({
        where: {
          workflowRunId: id,
          stage: "RESEARCH_APPROVAL",
          status: "PENDING",
        },
        data: {
          status: "COMPLETED",
          startedAt: now,
          completedAt: now,
          inputVersion: version,
          outputVersion: version,
          artifactHash: hash,
          checkpointMetadata: {},
        },
      });
      if (stageUpdate.count !== 1) {
        throw workflowError(
          "STAGE_TRANSITION_CONFLICT",
          "The research approval stage changed concurrently.",
        );
      }
      await transaction.articleWorkflowRun.update({
        where: { id },
        data: { currentStage: "EVIDENCE" },
      });
      return findOwnedRun(transaction, id, ownerId);
    });
  } catch (error) {
    if (error?.code === "P2002") {
      const approval = await client.workflowResearchApproval.findUnique({
        where: approvalWhere,
      });
      if (approval) return findOwnedRun(client, id, ownerId);
    }
    throw error;
  }
}

