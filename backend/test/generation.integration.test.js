import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { prisma } from "../src/db/prisma.js";
import { createGeminiProvider } from "../src/providers/geminiProvider.js";
import { GenerationError } from "../src/services/generationErrors.js";
import {
  generateArticle,
  getArticleById,
  getArticleValidationReport,
  getConversationHistory,
  getGenerationStatus,
} from "../src/services/articleGenerationService.js";
import { getActivePrompt } from "../src/services/promptService.js";

const integrationEnabled =
  process.env.DATABASE_TESTS === "1" && Boolean(process.env.DATABASE_URL);

test(
  "article generation uses the active MySQL prompt and persists successes and provider failures",
  {
    skip: integrationEnabled
      ? false
      : "Set DATABASE_TESTS=1 and DATABASE_URL to run MySQL generation integration tests.",
  },
  async () => {
    const rollback = new Error("Rollback Stage 4 generation integration test.");
    await assert.rejects(
      prisma.$transaction(
        async (transaction) => {
          const activePrompt = await getActivePrompt(transaction);
          assert.equal(activePrompt?.name, "basla-article-rules");
          assert.ok(activePrompt.currentActiveVersion.originalInstructions.includes('"format": "markdown"'));

          const provider = await transaction.aIProvider.upsert({
            where: { identifier: "gemini" },
            create: {
              identifier: "gemini",
              displayName: "Gemini integration test",
              enabled: true,
              providerType: "generative-ai",
              modelConfigurationMetadata: {
                modelId: "test-model-configured-in-database",
                sdk: "@google/genai",
                automaticFallback: false,
              },
            },
            update: {
              displayName: "Gemini integration test",
              enabled: true,
              providerType: "generative-ai",
              modelConfigurationMetadata: {
                modelId: "test-model-configured-in-database",
                sdk: "@google/genai",
                automaticFallback: false,
              },
            },
          });
          const workflow = await transaction.generationWorkflow.create({
            data: {
              name: `Stage 4 test workflow ${Date.now()}`,
              aiProviderId: provider.id,
              researchEnabled: false,
              settings: {},
              generationLimits: { maxOutputTokens: 1000, timeoutMs: 10000 },
            },
          });
          await transaction.applicationSettings.upsert({
            where: { id: "singleton" },
            create: {
              id: "singleton",
              activePromptId: activePrompt.id,
              defaultWorkflowId: workflow.id,
              defaultModel: "test-model-configured-in-database",
            },
            update: {
              activePromptId: activePrompt.id,
              defaultWorkflowId: workflow.id,
              defaultModel: "test-model-configured-in-database",
            },
          });

          let called = false;
          const providerAdapter = {
            generate: async (request) => {
              called = true;
              assert.ok(
                request.systemInstruction.startsWith(
                  activePrompt.currentActiveVersion.originalInstructions,
                ),
              );
              assert.match(request.systemInstruction, /APPLICATION-LEVEL EXCEPTION/i);
              assert.equal(request.model, "test-model-configured-in-database");
              assert.match(request.contents, /No external research/);
              return {
                text: "---\nfocus: test\n---\n# Mocked Markdown article",
                finishReason: "STOP",
                usage: { totalTokenCount: 30 },
                responseId: "mock-response",
              };
            },
          };
          const keyword = `unique generation check ${Date.now()}`;
          const successful = await generateArticle(
            { keyword },
            {
              client: transaction,
              provider: providerAdapter,
              validator: () => ({
                valid: true,
                summary: { passed: 1, failed: 0, unverified: 1 },
                checks: [{ requirement: "mocked test check", status: "passed" }],
              }),
            },
          );
          assert.equal(called, true);
          assert.equal(successful.status, "SUCCEEDED");
          assert.equal(successful.markdown, "---\nfocus: test\n---\n# Mocked Markdown article");
          assert.equal(successful.researchReport.available, false);
          assert.equal(
            successful.researchReport.keywordPhrase.submitted,
            keyword,
          );
          assert.equal(
            successful.researchReport.keywordPhrase.status,
            "unverified",
          );
          const article = await getArticleById(successful.articleId, transaction);
          assert.equal(article.status, "SUCCEEDED");
          assert.equal(article.generatedResponse, successful.markdown);
          assert.equal(article.promptId, activePrompt.id);
          assert.equal(article.promptVersionId, activePrompt.currentActiveVersion.id);
          assert.equal(article.modelMetadata.model, "test-model-configured-in-database");
          assert.equal((await getGenerationStatus(successful.articleId, transaction)).status, "SUCCEEDED");
          assert.equal((await getArticleValidationReport(successful.articleId, transaction)).report.valid, true);
          const conversation = await getConversationHistory(successful.conversationId, transaction);
          assert.deepEqual(conversation.messages.map(({ role }) => role), ["user", "assistant"]);
          assert.equal(conversation.messages[1].linkedArticle.id, successful.articleId);

          const missingKey = await generateArticle(
            { keyword: `missing api key check ${Date.now()}` },
            {
              client: transaction,
              provider: createGeminiProvider({ apiKey: "" }),
              validator: () => ({ valid: true, summary: {}, checks: [] }),
            },
          );
          assert.equal(missingKey.status, "FAILED");
          assert.equal(missingKey.error.code, "API_KEY_MISSING");
          assert.equal(
            (await getGenerationStatus(missingKey.articleId, transaction)).status,
            "FAILED",
          );

          const quotaFailure = await generateArticle(
            { keyword: `quota limit check ${Date.now()}` },
            {
              client: transaction,
              provider: {
                generate: async () => {
                  throw new GenerationError(
                    "QUOTA_EXHAUSTED",
                    "The configured Gemini quota or rate limit was reached. No alternate provider was used.",
                    { httpStatus: 429 },
                  );
                },
              },
            },
          );
          assert.equal(quotaFailure.status, "FAILED");
          assert.equal(quotaFailure.error.code, "QUOTA_EXHAUSTED");

          const incomplete = await generateArticle(
            { keyword: `truncated response check ${Date.now()}` },
            {
              client: transaction,
              provider: {
                generate: async () => ({
                  text: "# Partial Markdown",
                  finishReason: "MAX_TOKENS",
                  usage: null,
                  responseId: "partial-test",
                }),
              },
            },
          );
          assert.equal(incomplete.status, "FAILED");
          assert.equal(incomplete.error.code, "INCOMPLETE_GENERATION");

          const existing = await transaction.articleInventory.findFirst();
          assert.ok(existing);
          let duplicateProviderCalled = false;
          const duplicate = await generateArticle(
            { keyword: existing.title },
            {
              client: transaction,
              provider: {
                generate: async () => {
                  duplicateProviderCalled = true;
                  return {
                    text: `---\ntitle: "${existing.title}"\n---\n# ${existing.title}\n\nNew article draft.`,
                    finishReason: "STOP",
                  };
                },
              },
              validator: () => ({
                valid: true,
                summary: { passed: 1, failed: 0, unverified: 1 },
                checks: [{
                  requirement: "Original prompt duplicate-topic restriction",
                  status: "unverified",
                }],
              }),
            },
          );
          assert.equal(duplicate.status, "SUCCEEDED");
          assert.equal(duplicateProviderCalled, true);
          assert.equal(duplicate.markdown.includes(existing.title), true);
          assert.equal("exactMatches" in duplicate.inventoryAssessment, false);
          assert.equal("nearDuplicateCandidates" in duplicate.inventoryAssessment, false);

          throw rollback;
        },
        { isolationLevel: "Serializable", timeout: 30000 },
      ),
      (error) => error === rollback,
    );
  },
);

test.after(async () => {
  await prisma.$disconnect();
});
