import { Router } from "express";
import { prisma } from "../db/prisma.js";
import { createOneShotGenerationTestGate } from "../services/oneShotGenerationTest.js";

export function createStatusRouter({
  client = prisma,
  generationEnabled = process.env.ARTICLE_GENERATION_ENABLED === "true",
  registrationEnabled = process.env.ALLOW_USER_REGISTRATION === "true",
  geminiApiKey = process.env.GEMINI_API_KEY ?? "",
  cloudflareAccountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
  cloudflareApiToken = process.env.CLOUDFLARE_API_TOKEN ?? "",
  oneShotGenerationTestEnabled = process.env.NODE_ENV === "development",
  oneShotGenerationTestEmail =
    process.env.NODE_ENV === "development"
      ? process.env.ARTICLEFLOW_ONE_SHOT_GENERATION_EMAIL ?? ""
      : "",
  oneShotGenerationTestGate = createOneShotGenerationTestGate(),
} = {}) {
  const router = Router();

  router.get("/status", async (request, response) => {
    const documentExportSettings = await client.documentExportSettings.findUnique({
      where: { id: "singleton" },
      select: {
        enabled: true,
        activeConfiguration: { select: { currentVersionId: true } },
      },
    });
    const docxExportEnabled =
      documentExportSettings?.enabled === true &&
      Boolean(documentExportSettings.activeConfiguration?.currentVersionId);
    const settings = await client.applicationSettings.findUnique({
      where: { id: "singleton" },
      include: {
        defaultWorkflow: { include: { aiProvider: true } },
        activePrompt: { include: { currentActiveVersion: true } },
      },
    });
    const provider = settings?.defaultWorkflow?.aiProvider;
    const modelId = provider?.modelConfigurationMetadata?.modelId;
    const providerCredentialsPresent =
      provider?.identifier === "gemini"
        ? typeof geminiApiKey === "string" && Boolean(geminiApiKey.trim())
        : provider?.identifier === "cloudflare-workers-ai"
          ? typeof cloudflareAccountId === "string" &&
            Boolean(cloudflareAccountId.trim()) &&
            typeof cloudflareApiToken === "string" &&
            Boolean(cloudflareApiToken.trim())
          : false;
    const configured = Boolean(
      providerCredentialsPresent &&
      settings?.activePrompt?.currentActiveVersion &&
      settings.activePrompt.status === "ACTIVE" &&
      settings.activePromptId === settings.activePrompt.id &&
      settings.defaultModel === modelId &&
      provider?.enabled &&
      typeof modelId === "string" &&
      modelId.trim(),
    );
    const testEmail = oneShotGenerationTestEmail.trim().toLowerCase();
    const isAuthorizedTestUser = Boolean(
      oneShotGenerationTestEnabled &&
      process.env.NODE_ENV === "development" &&
      testEmail &&
      request.user?.email?.trim().toLowerCase() === testEmail,
    );
    let oneShotGenerationTest;
    if (!generationEnabled && isAuthorizedTestUser) {
      const ownsExistingTestArticle = await client.article.findFirst({
        where: {
          ownerId: request.user.id,
          keyword: "Legal Intake Software Implementation",
        },
        select: { id: true },
      });
      const providerReady =
        provider?.identifier === "cloudflare-workers-ai" &&
        providerCredentialsPresent &&
        settings?.activePrompt?.currentActiveVersion &&
        settings.activePrompt.status === "ACTIVE" &&
        settings.activePromptId === settings.activePrompt.id &&
        settings.defaultModel === modelId &&
        provider.enabled === true &&
        typeof modelId === "string" &&
        modelId.trim().length > 0;
      oneShotGenerationTest = {
        available:
          providerReady &&
          oneShotGenerationTestGate.isAvailable() &&
          !ownsExistingTestArticle,
        keyword: "Legal Intake Software Implementation",
        label: "Local one-shot test mode",
        reason: ownsExistingTestArticle
          ? "An article for the approved test keyword already exists in your history."
          : !providerReady
            ? "The configured Cloudflare provider is not ready for the local test."
            : !oneShotGenerationTestGate.isAvailable()
              ? "The one-shot local test has already been used."
              : undefined,
      };
    }
    const generationAvailable = generationEnabled && configured;
    response.json({
      generationEnabled: generationAvailable,
      registrationEnabled,
      docxExportEnabled,
      ...(oneShotGenerationTest ? { oneShotGenerationTest } : {}),
      generationMessage: generationAvailable
        ? "Cloudflare is configured. Token permissions, model access, quota, and availability are checked when a request runs."
        : oneShotGenerationTest?.available
          ? "Local one-shot test mode is available for the approved keyword only."
          : "AI generation is disabled until provider access is configured and verified.",
    });
  });

  return router;
}
