import "dotenv/config";
import { prisma } from "../src/db/prisma.js";

function readModelArgument(args) {
  const modelIndex = args.indexOf("--model");
  const model =
    modelIndex >= 0 ? args[modelIndex + 1] : process.env.GEMINI_MODEL_ID;
  if (typeof model !== "string" || !/^[A-Za-z0-9._/-]{1,191}$/.test(model)) {
    throw new TypeError(
      "Provide the current Gemini model ID with --model <model-id> or GEMINI_MODEL_ID. Select a model eligible for your account's free tier.",
    );
  }
  return model;
}

async function configure(modelId) {
  return prisma.$transaction(async (transaction) => {
    const provider = await transaction.aIProvider.upsert({
      where: { identifier: "gemini" },
      create: {
        identifier: "gemini",
        displayName: "Google Gemini",
        enabled: true,
        providerType: "generative-ai",
        modelConfigurationMetadata: {
          modelId,
          sdk: "@google/genai",
          automaticFallback: false,
        },
      },
      update: {
        enabled: true,
        modelConfigurationMetadata: {
          modelId,
          sdk: "@google/genai",
          automaticFallback: false,
        },
      },
    });
    const workflowName = "Default Gemini article workflow";
    const workflow = await transaction.generationWorkflow.findFirst({
      where: { name: workflowName },
      select: { id: true },
    });
    const workflowData = {
      name: workflowName,
      aiProviderId: provider.id,
      researchProviderId: null,
      researchEnabled: false,
      settings: {},
      generationLimits: {
        maxOutputTokens: 8192,
        timeoutMs: 180000,
      },
    };
    const savedWorkflow = workflow
      ? await transaction.generationWorkflow.update({
          where: { id: workflow.id },
          data: workflowData,
        })
      : await transaction.generationWorkflow.create({ data: workflowData });
    await transaction.applicationSettings.upsert({
      where: { id: "singleton" },
      create: {
        id: "singleton",
        defaultWorkflowId: savedWorkflow.id,
        defaultModel: modelId,
      },
      update: {
        defaultWorkflowId: savedWorkflow.id,
        defaultModel: modelId,
      },
    });
    return { provider, workflow: savedWorkflow };
  });
}

try {
  const modelId = readModelArgument(process.argv.slice(2));
  await configure(modelId);
  console.log(
    JSON.stringify({
      configured: true,
      provider: "gemini",
      modelId,
      workflow: "Default Gemini article workflow",
      researchEnabled: false,
      automaticFallback: false,
    }),
  );
} catch (error) {
  console.error("Gemini workflow configuration failed.", {
    name: error instanceof Error ? error.name : "UnknownError",
    code:
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : undefined,
    message:
      error instanceof TypeError
        ? error.message
        : "Database configuration failed; details were withheld to protect credentials.",
  });
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
