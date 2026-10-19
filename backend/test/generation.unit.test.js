import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createGeminiProvider } from "../src/providers/geminiProvider.js";
import { normalizeProviderError } from "../src/services/generationErrors.js";
import { generateArticle } from "../src/services/articleGenerationService.js";
import { validateGeneratedArticle } from "../src/services/articleValidationService.js";

test("Gemini adapter sends the exact active prompt and configured model through the official SDK", async () => {
  let request;
  const exactInstructions = '{"complete":"prompt instructions"}';
  const provider = createGeminiProvider({
    apiKey: "test-only-key",
    clientFactory: () => ({
      models: {
        generateContent: async (params) => {
          request = params;
          return {
            text: "# Generated Markdown",
            candidates: [{ finishReason: "STOP" }],
            usageMetadata: { totalTokenCount: 10 },
            responseId: "test-response",
          };
        },
      },
    }),
  });

  const response = await provider.generate({
    model: "current-model-configured-in-mysql",
    systemInstruction: exactInstructions,
    contents: "Keyword and inventory context",
    maxOutputTokens: 6000,
    temperature: 0.2,
    timeoutMs: 10000,
  });

  assert.equal(request.model, "current-model-configured-in-mysql");
  assert.equal(request.config.systemInstruction, exactInstructions);
  assert.equal(request.config.maxOutputTokens, 6000);
  assert.equal(request.config.temperature, 0.2);
  assert.ok(request.config.abortSignal instanceof AbortSignal);
  assert.equal(response.text, "# Generated Markdown");
  assert.equal(response.finishReason, "STOP");
  assert.equal(response.usage.totalTokenCount, 10);
});

test("Gemini adapter refuses to construct a client when the key is missing", async () => {
  let clientConstructed = false;
  const provider = createGeminiProvider({
    apiKey: "",
    clientFactory: () => {
      clientConstructed = true;
      throw new Error("The SDK must not be called.");
    },
  });

  await assert.rejects(
    provider.generate({
      model: "configured-model",
      systemInstruction: "Instructions",
      contents: "Input",
      maxOutputTokens: 1000,
    }),
    (error) => error.code === "API_KEY_MISSING" && error.httpStatus === 503,
  );
  assert.equal(clientConstructed, false);
});

test("Gemini provider errors are classified without exposing provider response text", () => {
  assert.equal(normalizeProviderError({ status: 429 }).code, "QUOTA_EXHAUSTED");
  assert.equal(normalizeProviderError({ status: 404 }).code, "MODEL_UNAVAILABLE");
  assert.equal(normalizeProviderError({ name: "TimeoutError" }).code, "GENERATION_TIMEOUT");
  const error = normalizeProviderError({
    status: 403,
    message: "sensitive provider response",
  });

  assert.equal(error.code, "PROVIDER_AUTHENTICATION_FAILED");
  assert.doesNotMatch(error.message, /sensitive provider response/);
});

test("generation rejects a foreign conversation before configuration or provider work", async () => {
  let providerCalled = false;
  const client = {
    conversation: {
      findUnique: async () => ({ ownerId: "another-user" }),
    },
  };
  await assert.rejects(
    generateArticle(
      { keyword: "private topic", conversationId: "foreign-conversation" },
      {
        client,
        ownerId: "current-user",
        provider: {
          generate: async () => {
            providerCalled = true;
            return { text: "# Should not run", finishReason: "STOP" };
          },
        },
      },
    ),
    (error) => error.code === "CONVERSATION_NOT_FOUND" && error.httpStatus === 404,
  );
  assert.equal(providerCalled, false);
});

test("generation proceeds for exact, similar, and non-duplicate inventory topics", async (context) => {
  const originalInstructions = JSON.stringify({
    deliverable: {
      pre_write_checks: [
        "Check the topic against inventory. If it matches or nearly duplicates an existing title, stop.",
      ],
    },
    links: {
      internal: { min: 1, max: 1 },
      external: { max: 0 },
    },
  });
  const promptVersion = {
    id: "active-version",
    originalInstructions,
    generationSettings: {},
  };
  const activePrompt = {
    id: "active-prompt",
    status: "ACTIVE",
    currentActiveVersion: promptVersion,
  };
  const keywords = [
    {
      name: "exact duplicate",
      keyword: "Onit Matter Module",
      inventory: [{
        id: "inventory-exact",
        title: "Onit Matter Module",
        slug: "onit-matter-module",
        url: "https://example.org/onit-matter-module/",
        status: "published",
        snapshotDate: new Date(),
      }],
    },
    {
      name: "similar duplicate",
      keyword: "Onit Matter Module",
      inventory: [{
        id: "inventory-similar",
        title: "Onit Matter Module Setup Guide",
        slug: "onit-matter-module-setup-guide",
        url: "https://example.org/onit-matter-module-setup-guide/",
        status: "published",
        snapshotDate: new Date(),
      }],
    },
    {
      name: "non-duplicate",
      keyword: "Legal Intake Software",
      inventory: [{
        id: "inventory-unrelated",
        title: "Contract Lifecycle Management",
        slug: "contract-lifecycle-management",
        url: "https://example.org/contract-lifecycle-management/",
        status: "published",
        snapshotDate: new Date(),
      }],
    },
  ];

  for (const scenario of keywords) {
    await context.test(scenario.name, async () => {
      let providerCalled = false;
      let storedArticle;
      let storedUpdate;
      const client = {
        applicationSettings: {
          findUnique: async () => ({
            activePromptId: activePrompt.id,
            activePrompt,
            defaultModel: "@cf/test-model",
            defaultWorkflow: {
              id: "workflow",
              aiProvider: {
                identifier: "cloudflare-workers-ai",
                enabled: true,
                modelConfigurationMetadata: { modelId: "@cf/test-model" },
              },
              researchEnabled: false,
              generationLimits: { maxOutputTokens: 1000, timeoutMs: 10000 },
              settings: {},
            },
          }),
        },
        prompt: { findFirst: async () => activePrompt },
        articleInventory: {
          findMany: async () => scenario.inventory,
        },
        conversation: {
          create: async () => ({ id: "conversation" }),
        },
        article: {
          create: async ({ data }) => {
            storedArticle = data;
            return { id: "article" };
          },
          update: async ({ data }) => {
            storedUpdate = data;
          },
        },
        message: { create: async () => ({}) },
      };
      let providerRequest;
      const result = await generateArticle(
        { keyword: scenario.keyword },
        {
          client,
          ownerId: "signed-in-user",
          provider: {
            generate: async (request) => {
              providerCalled = true;
              providerRequest = request;
              return {
                text: `---\ntitle: "${scenario.keyword}"\n---\n# ${scenario.keyword}\n\nDraft article.\n\n[Related guide](${scenario.inventory[0].url})`,
                finishReason: "STOP",
              };
            },
          },
        },
      );

      assert.equal(providerCalled, true);
      assert.ok(providerRequest.systemInstruction.startsWith(originalInstructions));
      assert.match(providerRequest.systemInstruction, /APPLICATION-LEVEL EXCEPTION, EXPLICITLY APPROVED/i);
      assert.doesNotMatch(providerRequest.contents, /exactMatches|nearDuplicateCandidates/);
      assert.equal(result.status, "SUCCEEDED");
      assert.equal(storedArticle.ownerId, "signed-in-user");
      assert.equal(storedUpdate.status, "SUCCEEDED");
      assert.equal(storedUpdate.generatedResponse, result.markdown);
      assert.equal("exactMatches" in result.inventoryAssessment, false);
      assert.equal("nearDuplicateCandidates" in result.inventoryAssessment, false);
      assert.equal(
        result.inventoryAssessment.internalLinkCandidates.length > 0,
        scenario.name !== "non-duplicate",
      );
      assert.ok(result.validationReport.checks.some(
        ({ requirement, status }) =>
          requirement === "Original prompt duplicate-topic restriction" &&
          status === "unverified",
      ));
    });
  }
});

test("prompt-driven validation checks configured front matter, headings, and keyword rules", () => {
  const promptInstructions = JSON.stringify({
    meta: { name: "test-prompt", version: "1" },
    frontmatter: {
      allow_additional_fields: false,
      fields: [
        {
          name: "focus_phrase",
          type: "string",
          required: true,
          must_have_search_volume: true,
        },
      ],
      field_order: ["focus_phrase"],
    },
    body: {
      word_count: { min: 1, max: 80 },
      content_sections_before_conclusion: { min: 1, max: 1 },
    },
    keyword: {
      frontmatter_field: "focus_phrase",
      must_appear_in: [
        "h1",
        "first sentence of the intro",
        "section heading and that section's opener",
        "conclusion opener",
        "first FAQ question and answer",
      ],
      exact_phrase_count_in_body: { min: 2, max: 10 },
      density_percent: { min: 1, max: 50 },
    },
    ending: {
      conclusion: { heading: "## Conclusion" },
      faq: { heading: "## Questions", question_count: 1 },
    },
    links: {
      internal: { min: 0, max: 0 },
      external: { max: 0 },
    },
  });
  const markdown = [
    "---",
    'focus_phrase: "workflow safety"',
    "---",
    "# Workflow safety guide",
    "",
    "Workflow safety starts with clear checks for the intended process.",
    "",
    "## How does workflow safety work?",
    "Workflow safety gives teams a direct way to test a configured process.",
    "",
    "## Conclusion",
    "Workflow safety improves when teams check each configured step.",
    "",
    "## Questions",
    "### What does workflow safety change?",
    "Workflow safety makes each review step easier to trace.",
  ].join("\n");

  const report = validateGeneratedArticle({
    markdown,
    promptInstructions,
    inventory: [],
    researchReport: { available: false },
  });
  assert.equal(
    report.valid,
    true,
    JSON.stringify(report.checks.filter(({ status }) => status === "failed")),
  );
  assert.equal(report.summary.failed, 0);
  assert.ok(report.checks.some(({ requirement, status }) =>
    requirement === "Keyword in conclusion opener" && status === "passed",
  ));
  assert.ok(report.checks.some(({ requirement, status }) =>
    requirement === "Search volume" && status === "unverified",
  ), JSON.stringify(report.checks));
});

test("the imported prompt JSON itself drives the supported validation rules", async () => {
  const rulesPath = fileURLToPath(
    new URL("../seed-documents/article-rules.json", import.meta.url),
  );
  const promptInstructions = await readFile(rulesPath, "utf8");
  const report = validateGeneratedArticle({
    markdown: "---\ntitle: incomplete\n---\n# Draft\n\nShort body.",
    promptInstructions,
    inventory: [],
    inventoryFreshness: {
      snapshotDate: "2026-10-10",
      ageDays: 2,
      refreshedWithinTwoWeeks: true,
    },
    researchReport: { available: false },
  });

  assert.equal(report.valid, false);
  assert.ok(report.checks.some(({ requirement, status }) =>
    requirement === "Body word count" && status === "failed",
  ));
  assert.ok(report.checks.some(({ requirement, status }) =>
    requirement === "Search volume" && status === "unverified",
  ));
  assert.ok(report.checks.some(({ requirement, status }) =>
    requirement === "Internal URLs come from inventory" && status === "passed",
  ));
  assert.ok(report.checks.some(({ requirement, status }) =>
    requirement === "Inventory snapshot freshness" && status === "passed",
  ));
});

test("front matter sentence counting and em-dash rules work across article topics", async () => {
  const rulesPath = fileURLToPath(
    new URL("../seed-documents/article-rules.json", import.meta.url),
  );
  const promptInstructions = await readFile(rulesPath, "utf8");
  const topics = [
    "Automated Matter Numbering Protocols",
    "Onit Matter Module",
  ];

  for (const topic of topics) {
    const persona = `A legal operations lead evaluating ${topic} who needs a practical implementation guide`;
    const excerpt = `If you are assessing ${topic}, you need a clear view of the work involved. This guide explains the implementation decisions and checks to consider.`;
    const markdown = [
      "---",
      `persona: ${JSON.stringify(persona)}`,
      `excerpt: ${JSON.stringify(excerpt)}`,
      "---",
      `# ${topic}`,
      "",
      `${topic} implementation depends on clear records and review steps.`,
    ].join("\n");
    const report = validateGeneratedArticle({
      markdown,
      promptInstructions,
      inventory: [],
      researchReport: { available: false },
    });
    const personaCheck = report.checks.find(
      ({ requirement }) => requirement === "Front matter persona sentence count",
    );
    const emDashCheck = report.checks.find(
      ({ requirement }) => requirement === "Front matter excerpt em dash",
    );

    assert.equal(personaCheck?.status, "passed", topic);
    assert.match(personaCheck?.details ?? "", /Found 1; expected 1/);
    assert.equal(emDashCheck?.status, "passed", topic);
  }

  const emDashReport = validateGeneratedArticle({
    markdown: [
      "---",
      'persona: "A legal operations lead evaluating a workflow"',
      'excerpt: "A team reviews its workflow — then documents the decisions. This guide explains the review steps and records."',
      "---",
      "# Workflow Review",
      "",
      "A workflow review needs clear records.",
    ].join("\n"),
    promptInstructions,
    inventory: [],
    researchReport: { available: false },
  });
  const emDashCheck = emDashReport.checks.find(
    ({ requirement }) => requirement === "Front matter excerpt em dash",
  );
  assert.equal(emDashCheck?.status, "failed");
});

test("internal article links must match a stored inventory URL exactly", async () => {
  const inventoryPath = fileURLToPath(
    new URL("../seed-documents/inventory.json", import.meta.url),
  );
  const inventorySnapshot = JSON.parse(await readFile(inventoryPath, "utf8"));
  const inventoryRecord = inventorySnapshot.articles[0];
  const inventedSameSiteUrl = new URL(
    "/not-in-inventory/",
    inventoryRecord.url,
  ).href;
  const promptInstructions = JSON.stringify({
    frontmatter: { fields: [], allow_additional_fields: false },
    body: {},
    links: { internal: { min: 1, max: 1 }, external: { max: 0 } },
  });
  const report = validateGeneratedArticle({
    markdown: `# Link check\n\n[Known article](${inventoryRecord.url})\n\n[Unlisted URL](${inventedSameSiteUrl})`,
    promptInstructions,
    inventory: inventorySnapshot.articles,
  });
  const inventoryLinkCheck = report.checks.find(
    ({ requirement }) => requirement === "Internal URLs come from inventory",
  );
  assert.equal(inventoryLinkCheck.status, "failed");
  assert.equal(report.inventoryLinkSummary.validInternal, 1);
  assert.equal(report.inventoryLinkSummary.invalidInternal, 1);
});
