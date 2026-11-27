import { prisma } from "../db/prisma.js";
import {
  transitionArticleWorkflowStage,
} from "./articleWorkflowService.js";
import { createCloudflareWorkersAiProvider } from "../providers/cloudflareWorkersAiProvider.js";
import { buildSourceDraftPrompt } from "./sourceDraftPrompt.js";
import {
  saveStage1Research,
  saveStage1ResearchRevision,
  getLatestStage1Research,
} from "./articleWorkflowResearchService.js";

export class Stage1ResearchError extends Error {
  constructor(code, message, httpStatus = 409) {
    super(message);
    this.name = "Stage1ResearchError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export async function generateStage1Research({
  workflowRunId,
  ownerId,
  sourceText,
  client = prisma,
  providerFactory = createCloudflareWorkersAiProvider,
  revision = false,
  revisionInstruction = "",
  workflowEnabled = process.env.ARTICLE_STAGED_WORKFLOW_ENABLED === "true",
}) {
  if (
    typeof workflowRunId !== "string" ||
    !workflowRunId.trim() ||
    typeof ownerId !== "string" ||
    !ownerId.trim()
  ) {
    throw new Stage1ResearchError("INVALID_WORKFLOW", "A workflow and signed-in owner are required.", 400);
  }

  if (!revision && (
    typeof sourceText !== "string" ||
    !sourceText.trim() ||
    sourceText.length > 80000
  )) {
    throw new Stage1ResearchError("INVALID_SOURCE_MATERIAL", "Provide source material of up to 80,000 characters.", 400);
  }

  if (!workflowEnabled) {
    throw new Stage1ResearchError("ARTICLE_WORKFLOW_DISABLED", "The staged workflow is disabled.", 404);
  }

  if (revision && (typeof revisionInstruction !== "string" || !revisionInstruction.trim() || revisionInstruction.length > 4000)) {
    throw new Stage1ResearchError("INVALID_REVISION_INSTRUCTION", "Give revision instructions of up to 4,000 characters.", 400);
  }

  const expectedStage = revision ? "RESEARCH_APPROVAL" : "RESEARCH";

  const run = await client.articleWorkflowRun.findFirst({
    where: {
      id: workflowRunId,
      ownerId,
      status: "ACTIVE",
      currentStage: expectedStage,
    },
    include: {
      workflow: {
        include: {
          aiProvider: true,
        },
      },
    },
  });

  if (!run) {
    throw new Stage1ResearchError("STAGE_1_NOT_READY", "The workflow is not at the research generation step.");
  }

  const existingResearch = await getLatestStage1Research({
    workflowRunId,
    ownerId,
  }, { client });

  if (!revision && existingResearch) {
    throw new Stage1ResearchError("RESEARCH_ALREADY_EXISTS", "Saved research already exists. Retrieve it and request a revision instead.");
  }
  if (revision && !existingResearch) {
    throw new Stage1ResearchError("RESEARCH_NOT_FOUND", "There is no saved research to revise.", 404);
  }

  const stagePrompt = await client.prompt.findFirst({
    where: {
      name: "article-stage-1-research",
      status: "DRAFT",
    },
    include: {
      versions: {
        where: { version: 1 },
        take: 1,
      },
    },
  });

  const instructions =
    stagePrompt?.versions?.[0]?.originalInstructions;

  if (!instructions) {
    throw new Stage1ResearchError("STAGE_1_PROMPT_UNAVAILABLE", "Stage 1 research instructions are not configured.", 503);
  }

  const providerRecord = run.workflow.aiProvider;

  if (
    !providerRecord?.enabled ||
    providerRecord.identifier !== "cloudflare-workers-ai"
  ) {
    throw new Stage1ResearchError("AI_PROVIDER_UNAVAILABLE", "Cloudflare Workers AI is not enabled for this workflow.", 503);
  }

  const appSettings = await client.applicationSettings.findUnique({
    where: { id: "singleton" },
  });

  const configuredModel =
    providerRecord.modelConfigurationMetadata?.modelId;

  const defaultModel = appSettings?.defaultModel;

  if (
    configuredModel &&
    defaultModel &&
    configuredModel !== defaultModel
  ) {
    throw new Stage1ResearchError("AI_MODEL_MISMATCH", "The configured Cloudflare model settings do not match.", 503);
  }

  const model = defaultModel || configuredModel;
  const limits = run.workflow.generationLimits;

  if (
    typeof model !== "string" ||
    !model.trim() ||
    !Number.isInteger(limits?.maxOutputTokens) ||
    limits.maxOutputTokens < 1 ||
    limits.maxOutputTokens > 32768 ||
    !Number.isInteger(limits?.timeoutMs) ||
    limits.timeoutMs < 1000 ||
    limits.timeoutMs > 300000
  ) {
    throw new Stage1ResearchError("AI_CONFIGURATION_INVALID", "The configured model or generation limits are invalid.", 503);
  }

  const prompt = revision
    ? {
        instructions,
        input: `Revise the approved-topic research for: ${run.keyword}\n\nCurrent research (version ${existingResearch.version}):\n${existingResearch.content}\n\nUser revision request:\n${revisionInstruction.trim()}\n\nPreserve supported facts, correct requested issues, and do not invent sources or claims. Return the complete revised research.`,
      }
    : buildSourceDraftPrompt({ keyword: run.keyword, stagePrompt: instructions, sourceText });

  // ATOMIC LOCK: only one request may change PENDING to RUNNING.
  const lock = await client.articleWorkflowStage.updateMany({
    where: {
      workflowRunId,
      stage: revision ? "RESEARCH_APPROVAL" : "RESEARCH",
      status: "PENDING",
      workflowRun: {
        ownerId,
        status: "ACTIVE",
        currentStage: expectedStage,
      },
    },
    data: {
      status: "RUNNING",
      startedAt: new Date(),
    },
  });

  if (lock.count !== 1) {
    throw new Stage1ResearchError("RESEARCH_REQUEST_CONFLICT", "Research generation or revision is already running, or the workflow is not ready.", 409);
  }

  let researchSaved = false;

  try {
    // Check again after acquiring the lock.
    const savedBeforeCall = await getLatestStage1Research({
      workflowRunId,
      ownerId,
    }, { client });

    if (revision && (savedBeforeCall?.version !== existingResearch.version || savedBeforeCall?.contentSha256 !== existingResearch.contentSha256)) {
      throw new Stage1ResearchError("RESEARCH_CHANGED", "Research changed before the revision started. Reload the saved version.");
    }
    if (!revision && savedBeforeCall) {
      researchSaved = true;
      throw new Stage1ResearchError("RESEARCH_ALREADY_EXISTS", "Saved research already exists. Retrieve it and request a revision instead.");
    }

    const provider = providerFactory();

    const result = await provider.generate({
      model,
      systemInstruction: prompt.instructions,
      contents: prompt.input,
      maxOutputTokens: limits.maxOutputTokens,
      timeoutMs: limits.timeoutMs,
      temperature: 0.2,
    });

    const text = result?.text?.trim();
    const finishReason = String(
      result?.finishReason ?? ""
    ).toUpperCase();

    if (
      !text ||
      finishReason.includes("MAX_TOKENS") ||
      finishReason.includes("SAFETY") ||
      finishReason.includes("PROHIBITED") ||
      finishReason.includes("BLOCKLIST") ||
      finishReason.includes("RECITATION")
    ) {
      throw new Stage1ResearchError("INCOMPLETE_RESEARCH", "The AI provider returned incomplete research. Retry the request.", 502);
    }

    const saved = revision
      ? await saveStage1ResearchRevision({
          workflowRunId, ownerId, content: text,
          inputVersion: existingResearch.version,
          inputHash: existingResearch.contentSha256,
        }, { client })
      : await saveStage1Research({
      workflowRunId,
      ownerId,
      content: text,
    }, { client });

    researchSaved = true;

    // Complete Stage 1 using the exact saved version and hash.
    const workflow = revision
      ? await client.articleWorkflowRun.findFirst({
          where: { id: workflowRunId, ownerId },
          include: { stages: true, researchApprovals: true },
        })
      : await transitionArticleWorkflowStage(
      {
        id: workflowRunId,
        stage: "RESEARCH",
        action: "complete",
        outputVersion: saved.version,
        artifactHash: saved.contentSha256,
        checkpointMetadata: {},
      },
      {
        client,
        ownerId,
      },
    );

    return {
      research: saved,
      workflow,
      requiresApproval: true,
      nextStageStarted: false,
    };
  } catch (error) {
    console.error("Stage 1 provider operation failed:", {
      operation: revision ? "research-revision" : "research-generation",
      errorCode: typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "UNCLASSIFIED",
      httpStatus: Number.isInteger(error?.httpStatus) ? error.httpStatus : undefined,
      upstreamStatus: Number.isInteger(error?.details?.upstreamStatus) ? error.details.upstreamStatus : undefined,
      providerErrorCodes: Array.isArray(error?.details?.providerCodes) ? error.details.providerCodes.slice(0, 5) : undefined,
      modelId: model,
      promptInputCharacters: prompt.input.length,
      promptInputBytes: Buffer.byteLength(prompt.input, "utf8"),
    });

    // On ordinary failures, release the lock for a future retry.
    // Never release it after research has already been saved.
    if (!researchSaved) {
      try {
        await client.articleWorkflowStage.updateMany({
          where: {
            workflowRunId,
            stage: revision ? "RESEARCH_APPROVAL" : "RESEARCH",
            status: "RUNNING",
            workflowRun: {
              ownerId,
              status: "ACTIVE",
              currentStage: expectedStage,
            },
          },
          data: {
            status: "PENDING",
            startedAt: null,
          },
        });
      } catch (unlockError) {
        console.error("Stage 1 lock release failed:", {
          name: unlockError?.name,
        });
      }
    }

    throw error;
  }
}

