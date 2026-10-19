import "dotenv/config";
import { prisma } from "../src/db/prisma.js";

function readModelArgument(args) {
  const modelIndex = args.indexOf("--model");
  const model =
    modelIndex >= 0 ? args[modelIndex + 1] : process.env.CLOUDFLARE_MODEL;
  if (
    typeof model !== "string" ||
    !/^@cf\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(model)
  ) {
    throw new TypeError(
      "Provide a Cloudflare Workers AI model ID with --model <model-id> or CLOUDFLARE_MODEL.",
    );
  }
  return model;
}

async function configure(modelId) {
  return prisma.$transaction(async (transaction) => {
    const provider = await transaction.aIProvider.upsert({
      where: { identifier: "cloudflare-workers-ai" },
      create: {
        identifier: "cloudflare-workers-ai",
        displayName: "Cloudflare Workers AI",
        enabled: true,
        providerType: "generative-ai",
        modelConfigurationMetadata: {
          modelId,
          api: "Cloudflare Workers AI REST API",
          automaticFallback: false,
        },
      },
      update: {
        enabled: true,
        modelConfigurationMetadata: {
          modelId,
          api: "Cloudflare Workers AI REST API",
          automaticFallback: false,
        },
      },
    });
    const workflowName = "Default Cloudflare Workers AI article workflow";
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
  });
}

try {
  const modelId = readModelArgument(process.argv.slice(2));
  await configure(modelId);
  console.log(
    JSON.stringify({
      configured: true,
      provider: "cloudflare-workers-ai",
      modelId,
      workflow: "Default Cloudflare Workers AI article workflow",
      researchEnabled: false,
      automaticFallback: false,
    }),
  );
} catch (error) {
  console.error("Cloudflare Workers AI workflow configuration failed.", {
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
