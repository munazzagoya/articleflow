import { prisma } from "../db/prisma.js";
import {
  transitionArticleWorkflowStage,
} from "./articleWorkflowService.js";
import { createCloudflareWorkersAiProvider } from "../providers/cloudflareWorkersAiProvider.js";
import { buildSourceDraftPrompt } from "./sourceDraftPrompt.js";
import {
  saveStage1Research,
  getLatestStage1Research,
} from "./articleWorkflowResearchService.js";

export async function generateStage1Research({
  workflowRunId,
  ownerId,
  sourceText,
}) {
  if (
    typeof workflowRunId !== "string" ||
    !workflowRunId.trim() ||
    typeof ownerId !== "string" ||
    !ownerId.trim()
  ) {
    throw new Error("Workflow and owner are required.");
  }

  if (
    typeof sourceText !== "string" ||
    !sourceText.trim() ||
    sourceText.length > 80000
  ) {
    throw new Error("Valid source material is required.");
  }

  if (process.env.ARTICLE_STAGED_WORKFLOW_ENABLED !== "true") {
    throw new Error("Staged workflow is disabled.");
  }

  const run = await prisma.articleWorkflowRun.findFirst({
    where: {
      id: workflowRunId,
      ownerId,
      status: "ACTIVE",
      currentStage: "RESEARCH",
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
    throw new Error("Active Stage 1 workflow not found.");
  }

  const existingResearch = await getLatestStage1Research({
    workflowRunId,
    ownerId,
  });

  if (existingResearch) {
    throw new Error(
      "Research already exists. Please review the saved research."
    );
  }

  const stagePrompt = await prisma.prompt.findFirst({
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
    throw new Error("Stage 1 prompt version 1 is unavailable.");
  }

  const providerRecord = run.workflow.aiProvider;

  if (
    !providerRecord?.enabled ||
    providerRecord.identifier !== "cloudflare-workers-ai"
  ) {
    throw new Error("Cloudflare AI is not enabled for this workflow.");
  }

  const appSettings = await prisma.applicationSettings.findUnique({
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
    throw new Error("Configured AI models do not match.");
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
    throw new Error("AI model or generation limits are invalid.");
  }

  const prompt = buildSourceDraftPrompt({
    keyword: run.keyword,
    stagePrompt: instructions,
    sourceText,
  });

  // ATOMIC LOCK: only one request may change PENDING to RUNNING.
  const lock = await prisma.articleWorkflowStage.updateMany({
    where: {
      workflowRunId,
      stage: "RESEARCH",
      status: "PENDING",
      workflowRun: {
        ownerId,
        status: "ACTIVE",
        currentStage: "RESEARCH",
      },
    },
    data: {
      status: "RUNNING",
      startedAt: new Date(),
    },
  });

  if (lock.count !== 1) {
    throw new Error(
      "Research is already running or is not ready for generation."
    );
  }

  let researchSaved = false;

  try {
    // Check again after acquiring the lock.
    const savedBeforeCall = await getLatestStage1Research({
      workflowRunId,
      ownerId,
    });

    if (savedBeforeCall) {
      researchSaved = true;
      throw new Error("Research already exists. Review it first.");
    }

    const provider = createCloudflareWorkersAiProvider();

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
      throw new Error("Cloudflare returned incomplete research.");
    }

    const saved = await saveStage1Research({
      workflowRunId,
      ownerId,
      content: text,
    });

    researchSaved = true;

    // Complete Stage 1 using the exact saved version and hash.
    const workflow = await transitionArticleWorkflowStage(
      {
        id: workflowRunId,
        stage: "RESEARCH",
        action: "complete",
        outputVersion: saved.version,
        artifactHash: saved.contentSha256,
        checkpointMetadata: {},
      },
      {
        client: prisma,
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
    // On ordinary failures, release the lock for a future retry.
    // Never release it after research has already been saved.
    if (!researchSaved) {
      try {
        await prisma.articleWorkflowStage.updateMany({
          where: {
            workflowRunId,
            stage: "RESEARCH",
            status: "RUNNING",
            workflowRun: {
              ownerId,
              status: "ACTIVE",
              currentStage: "RESEARCH",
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

