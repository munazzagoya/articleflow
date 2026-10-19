import { prisma } from "../db/prisma.js";
import {
  findArticleTopicCandidates,
} from "./articleInventoryService.js";
import { validateGeneratedArticle } from "./articleValidationService.js";
import { GenerationError, normalizeProviderError } from "./generationErrors.js";
import { getActivePrompt } from "./promptService.js";
import { createCloudflareWorkersAiProvider } from "../providers/cloudflareWorkersAiProvider.js";
import { createGeminiProvider } from "../providers/geminiProvider.js";
import { formatResearchContext, getResearchReport } from "../research/researchService.js";

const maxKeywordLength = 200;

function createConfiguredProvider(identifier) {
  switch (identifier) {
    case "gemini":
      return createGeminiProvider();
    case "cloudflare-workers-ai":
      return createCloudflareWorkersAiProvider();
    default:
      throw new GenerationError(
        "AI_PROVIDER_UNSUPPORTED",
        "The configured AI provider has no installed adapter. No fallback provider was selected.",
        { httpStatus: 503 },
      );
  }
}

function providerSdk(identifier) {
  return identifier === "cloudflare-workers-ai"
    ? "Cloudflare Workers AI REST API"
    : "@google/genai";
}

function inTransaction(client, operation) {
  return typeof client.$transaction === "function"
    ? client.$transaction(operation)
    : operation(client);
}

function normalizeKeyword(keyword) {
  if (typeof keyword !== "string") {
    throw new GenerationError("INVALID_KEYWORD", "keyword must be a string.", {
      httpStatus: 400,
    });
  }
  const normalized = keyword.trim().replace(/\s+/g, " ");
  if (!normalized || normalized.length > maxKeywordLength) {
    throw new GenerationError(
      "INVALID_KEYWORD",
      `keyword must contain 1-${maxKeywordLength} characters.`,
      { httpStatus: 400 },
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new GenerationError(
      "INVALID_KEYWORD",
      "keyword must not contain control characters.",
      { httpStatus: 400 },
    );
  }
  return normalized;
}

async function getGenerationConfiguration(client) {
  const settings = await client.applicationSettings.findUnique({
    where: { id: "singleton" },
    include: {
      activePrompt: { include: { currentActiveVersion: true } },
      defaultWorkflow: {
        include: { aiProvider: true, researchProvider: true },
      },
    },
  });
  const activePrompt = await getActivePrompt(client);
  if (!activePrompt?.currentActiveVersion) {
    throw new GenerationError(
      "ACTIVE_PROMPT_UNAVAILABLE",
      "No active prompt version is configured in MySQL.",
      { httpStatus: 503 },
    );
  }
  if (settings?.activePromptId && settings.activePromptId !== activePrompt.id) {
    throw new GenerationError(
      "ACTIVE_PROMPT_CONFIGURATION_MISMATCH",
      "Application settings and the active prompt pointer do not match.",
      { httpStatus: 503 },
    );
  }
  const workflow = settings?.defaultWorkflow;
  if (!workflow || !workflow.aiProvider?.enabled) {
    throw new GenerationError(
      "GENERATION_WORKFLOW_UNAVAILABLE",
      "No enabled AI provider is selected by the default generation workflow.",
      { httpStatus: 503 },
    );
  }
  if (!["gemini", "cloudflare-workers-ai"].includes(workflow.aiProvider.identifier)) {
    throw new GenerationError(
      "AI_PROVIDER_UNSUPPORTED",
      "The configured AI provider has no installed adapter. No fallback provider was selected.",
      { httpStatus: 503 },
    );
  }

  const providerConfiguration = workflow.aiProvider.modelConfigurationMetadata;
  const configuredProviderModel =
    typeof providerConfiguration?.modelId === "string"
      ? providerConfiguration.modelId.trim()
      : "";
  const configuredDefaultModel =
    typeof settings?.defaultModel === "string" ? settings.defaultModel.trim() : "";
  if (
    configuredProviderModel &&
    configuredDefaultModel &&
    configuredProviderModel !== configuredDefaultModel
  ) {
    throw new GenerationError(
      "MODEL_CONFIGURATION_MISMATCH",
      "The default model and selected AI provider model metadata do not match.",
      { httpStatus: 503 },
    );
  }
  const model = configuredDefaultModel || configuredProviderModel;
  if (!model) {
    throw new GenerationError(
      "MODEL_NOT_CONFIGURED",
      "Select a model for the configured AI provider in MySQL before generating articles.",
      { httpStatus: 503 },
    );
  }
  const limits = workflow.generationLimits;
  if (
    !Number.isInteger(limits?.maxOutputTokens) ||
    limits.maxOutputTokens < 1 ||
    limits.maxOutputTokens > 32768
  ) {
    throw new GenerationError(
      "GENERATION_LIMITS_INVALID",
      "The workflow must configure maxOutputTokens between 1 and 32768.",
      { httpStatus: 503 },
    );
  }
  const timeoutMs = limits.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 300000) {
    throw new GenerationError(
      "GENERATION_LIMITS_INVALID",
      "The workflow must configure timeoutMs between 1000 and 300000.",
      { httpStatus: 503 },
    );
  }

  return {
    settings,
    activePrompt,
    promptVersion: activePrompt.currentActiveVersion,
    workflow,
    model,
    maxOutputTokens: limits.maxOutputTokens,
    timeoutMs,
  };
}

function parsePromptRules(originalInstructions) {
  try {
    return JSON.parse(originalInstructions);
  } catch (error) {
    throw new GenerationError(
      "ACTIVE_PROMPT_INVALID",
      "The active prompt content is not valid JSON and cannot drive this workflow.",
      { httpStatus: 503, details: { cause: error.message } },
    );
  }
}

async function assessInventory(keyword, rules, client) {
  const checks = rules?.deliverable?.pre_write_checks;
  const linkRequirementsConfigured =
    Number.isInteger(rules?.links?.internal?.min) &&
    rules.links.internal.min > 0;
  const freshnessRequired =
    Array.isArray(checks) &&
    checks.some((check) => typeof check === "string" && /refreshed inventory|inventory.*weeks/i.test(check));
  if (!linkRequirementsConfigured && !freshnessRequired) {
    return {
      internalLinkCandidates: [],
      inventoryRecords: [],
      freshness: null,
    };
  }

  const [candidates, inventoryRecords] = await Promise.all([
    findArticleTopicCandidates(keyword, { limit: 10, client }),
    client.articleInventory.findMany({
      select: { title: true, slug: true, url: true, status: true, snapshotDate: true },
      orderBy: { slug: "asc" },
    }),
  ]);
  const snapshotDate = inventoryRecords.reduce(
    (oldest, record) =>
      !oldest || record.snapshotDate < oldest ? record.snapshotDate : oldest,
    null,
  );
  const ageDays = snapshotDate
    ? Math.max(
        0,
        Math.floor(
          (Date.now() - Date.UTC(
            snapshotDate.getUTCFullYear(),
            snapshotDate.getUTCMonth(),
            snapshotDate.getUTCDate(),
          )) /
            86400000,
        ),
      )
    : null;
  return {
    internalLinkCandidates: candidates.map(
      ({ id, title, slug: articleSlug, url, status }) => ({
        title,
        slug: articleSlug,
        url,
        status,
      }),
    ),
    inventoryRecords,
    freshness: {
      snapshotDate: snapshotDate?.toISOString().slice(0, 10) ?? null,
      ageDays,
      refreshedWithinTwoWeeks: ageDays !== null && ageDays <= 14,
    },
  };
}

function publicInventoryAssessment(assessment) {
  const { inventoryRecords, ...publicAssessment } = assessment;
  return publicAssessment;
}

function buildGenerationInput({ keyword, inventoryAssessment, researchReport }) {
  const context = {
    keyword,
    inventory: {
      internalLinkCandidates: inventoryAssessment.internalLinkCandidates,
      freshness: inventoryAssessment.freshness,
    },
  };
  return [
    "Generate the requested deliverable according to the complete active system instructions.",
    "Return only the canonical Markdown deliverable; preserve its front matter and do not add explanatory prose outside it.",
    "Use only the provided inventory URLs for internal links. Do not invent URLs.",
    "Operational context (does not amend or replace the active prompt):",
    JSON.stringify(context),
    formatResearchContext(researchReport),
  ].join("\n\n");
}

function providerResponseIsIncomplete(response) {
  const reason = String(response.finishReason ?? "").toUpperCase();
  return (
    !response.text.trim() ||
    reason.includes("MAX_TOKENS") ||
    reason.includes("SAFETY") ||
    reason.includes("RECITATION") ||
    reason.includes("BLOCKLIST") ||
    reason.includes("PROHIBITED")
  );
}

async function createRunningArticle(client, { keyword, configuration, conversationId, ownerId }) {
  return inTransaction(client, async (transaction) => {
    let conversation;
    if (conversationId) {
      conversation = await transaction.conversation.findUnique({
        where: { id: conversationId },
      });
      if (!conversation) {
        throw new GenerationError(
          "CONVERSATION_NOT_FOUND",
          "The requested conversation does not exist.",
          { httpStatus: 404 },
        );
      }
      if (ownerId !== undefined && conversation.ownerId !== ownerId) {
        throw new GenerationError(
          "CONVERSATION_NOT_FOUND",
          "The requested conversation does not exist.",
          { httpStatus: 404 },
        );
      }
    } else {
      conversation = await transaction.conversation.create({
        data: {
          title: keyword.slice(0, 255),
          ...(ownerId === undefined ? {} : { ownerId }),
        },
      });
    }
    const article = await transaction.article.create({
      data: {
        ...(ownerId === undefined ? {} : { ownerId }),
        keyword,
        promptId: configuration.activePrompt.id,
        promptVersionId: configuration.promptVersion.id,
        workflowId: configuration.workflow.id,
        aiProviderIdentifier: configuration.workflow.aiProvider.identifier,
        modelMetadata: {
          model: configuration.model || null,
          sdk: providerSdk(configuration.workflow.aiProvider.identifier),
        },
        status: "RUNNING",
      },
    });
    await transaction.message.create({
      data: {
        conversationId: conversation.id,
        role: "user",
        content: keyword,
        linkedArticleId: article.id,
      },
    });
    return { conversation, article };
  });
}

async function markFailed(client, { articleId, conversationId, error, context }) {
  const failure =
    error instanceof GenerationError ? error : normalizeProviderError(error);
  await inTransaction(client, async (transaction) => {
    await transaction.article.update({
      where: { id: articleId },
      data: {
        status: "FAILED",
        errorMetadata: {
          code: failure.code,
          message: failure.message,
          failedAt: new Date().toISOString(),
        },
        ...(context
          ? {
              structuredContent: {
                inventoryAssessment: context.inventoryAssessment,
                researchReport: context.researchReport,
              },
            }
          : {}),
      },
    });
    await transaction.message.create({
      data: {
        conversationId,
        role: "assistant",
        content: failure.message,
        linkedArticleId: articleId,
      },
    });
  });
  return {
    status: "FAILED",
    articleId,
    conversationId,
    error: { code: failure.code, message: failure.message },
  };
}

export async function generateArticle(
  {
    keyword: rawKeyword,
    conversationId,
  },
  {
    client = prisma,
    provider,
    validator = validateGeneratedArticle,
    ownerId,
  } = {},
) {
  const keyword = normalizeKeyword(rawKeyword);
  if (
    conversationId !== undefined &&
    (typeof conversationId !== "string" || !conversationId.trim())
  ) {
    throw new GenerationError(
      "INVALID_CONVERSATION_ID",
      "conversationId must be a non-empty string when provided.",
      { httpStatus: 400 },
    );
  }
  if (conversationId && ownerId !== undefined) {
    const conversation = await client.conversation.findUnique({
      where: { id: conversationId },
      select: { ownerId: true },
    });
    if (!conversation || conversation.ownerId !== ownerId) {
      throw new GenerationError(
        "CONVERSATION_NOT_FOUND",
        "The requested conversation does not exist.",
        { httpStatus: 404 },
      );
    }
  }

  const configuration = await getGenerationConfiguration(client);
  const promptRules = parsePromptRules(configuration.promptVersion.originalInstructions);
  const inventoryAssessment = await assessInventory(keyword, promptRules, client);
  const researchReport = await getResearchReport({
    workflow: configuration.workflow,
    keyword,
    promptInstructions: configuration.promptVersion.originalInstructions,
  });
  const { article, conversation } = await createRunningArticle(client, {
    keyword,
    configuration,
    conversationId,
    ownerId,
  });
  const context = {
    inventoryAssessment: publicInventoryAssessment(inventoryAssessment),
    researchReport,
  };

  try {
    const promptSettings = configuration.promptVersion.generationSettings;
    const workflowSettings = configuration.workflow.settings;
    const selectedProvider =
      provider ?? createConfiguredProvider(configuration.workflow.aiProvider.identifier);
    const generation = await selectedProvider.generate({
      model: configuration.model,
      systemInstruction: [
        configuration.promptVersion.originalInstructions,
        "APPLICATION-LEVEL EXCEPTION, EXPLICITLY APPROVED BY THE USER: Override only the original prompt's instruction to stop when the requested keyword matches or nearly duplicates an inventory title. Always generate a new article for a valid keyword. The inventory is for internal-link suggestions only. Keep every other original writing instruction unchanged. The original prompt's duplicate-topic restriction is not evaluated and must be reported as unverified.",
      ].join("\n\n"),
      contents: buildGenerationInput({
        keyword,
        inventoryAssessment,
        researchReport,
      }),
      maxOutputTokens: configuration.maxOutputTokens,
      timeoutMs: configuration.timeoutMs,
      temperature:
        typeof promptSettings?.temperature === "number"
          ? promptSettings.temperature
          : typeof workflowSettings?.temperature === "number"
            ? workflowSettings.temperature
            : undefined,
    });

    if (providerResponseIsIncomplete(generation)) {
      throw new GenerationError(
        "INCOMPLETE_GENERATION",
        "The configured AI provider did not return a complete article. The partial response was not marked successful.",
        { httpStatus: 502 },
      );
    }

    const validationReport = validator({
      markdown: generation.text,
      promptInstructions: configuration.promptVersion.originalInstructions,
      inventory: inventoryAssessment.inventoryRecords,
      inventoryFreshness: inventoryAssessment.freshness,
      researchReport,
    });
    const successful = validationReport.valid;
    const errorMetadata = successful
      ? null
      : {
          code: "VALIDATION_FAILED",
          message: "Generated Markdown failed one or more objective active-prompt checks.",
          failedChecks: validationReport.checks
            .filter(({ status }) => status === "failed")
            .map(({ requirement }) => requirement),
        };
    await inTransaction(client, async (transaction) => {
      await transaction.article.update({
        where: { id: article.id },
        data: {
          generatedResponse: generation.text,
          structuredContent: {
            validationReport,
            inventoryAssessment: publicInventoryAssessment(inventoryAssessment),
            researchReport,
          },
          modelMetadata: {
            model: configuration.model,
            sdk: providerSdk(configuration.workflow.aiProvider.identifier),
            finishReason: generation.finishReason,
            responseId: generation.responseId,
            usage: generation.usage,
          },
          status: successful ? "SUCCEEDED" : "FAILED",
          errorMetadata,
        },
      });
      await transaction.message.create({
        data: {
          conversationId: conversation.id,
          role: "assistant",
          content: generation.text,
          linkedArticleId: article.id,
        },
      });
      for (const source of researchReport.sources) {
        await transaction.researchSource.create({
          data: {
            articleId: article.id,
            sourceUrl: source.url,
            title: source.title ?? null,
            providerIdentifier: researchReport.provider ?? "unknown",
            retrievalMetadata: source.metadata ?? undefined,
            verificationStatus: source.verificationStatus ?? "unverified",
          },
        });
      }
    });

    return {
      status: successful ? "SUCCEEDED" : "FAILED",
      articleId: article.id,
      conversationId: conversation.id,
      markdown: generation.text,
      validationReport,
      inventoryAssessment: publicInventoryAssessment(inventoryAssessment),
      researchReport,
      error: errorMetadata,
    };
  } catch (error) {
    const failed = await markFailed(client, {
      articleId: article.id,
      conversationId: conversation.id,
      error,
      context,
    });
    return {
      ...failed,
      inventoryAssessment: publicInventoryAssessment(inventoryAssessment),
      researchReport,
    };
  }
}

export async function getArticleById(id, client = prisma, ownerId) {
  return client.article.findFirst({
    where: { id, ...(ownerId === undefined ? {} : { ownerId }) },
    include: {
      prompt: { select: { id: true, name: true } },
      promptVersion: { select: { id: true, version: true } },
      workflow: { select: { id: true, name: true } },
    },
  });
}

export async function getGenerationStatus(id, client = prisma, ownerId) {
  const article = await client.article.findFirst({
    where: { id, ...(ownerId === undefined ? {} : { ownerId }) },
    select: {
      id: true,
      keyword: true,
      status: true,
      errorMetadata: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return article;
}

export async function getConversationHistory(id, client = prisma, ownerId) {
  const conversation = await client.conversation.findFirst({
    where: { id, ...(ownerId === undefined ? {} : { ownerId }) },
    include: {
      messages: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: {
          linkedArticle: {
            select: { id: true, keyword: true, status: true },
          },
        },
      },
    },
  });
  return conversation;
}

export async function getArticleValidationReport(id, client = prisma, ownerId) {
  const article = await client.article.findFirst({
    where: { id, ...(ownerId === undefined ? {} : { ownerId }) },
    select: { id: true, status: true, structuredContent: true },
  });
  if (!article) return null;
  return {
    articleId: article.id,
    status: article.status,
    report: article.structuredContent?.validationReport ?? null,
  };
}
