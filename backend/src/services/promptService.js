import { prisma } from "../db/prisma.js";
import { requireJsonObject } from "../db/json.js";

function inTransaction(client, operation) {
  return typeof client.$transaction === "function"
    ? client.$transaction(operation, { isolationLevel: "Serializable" })
    : operation(client);
}

function validatePromptVersionInput({
  generationSettings,
  sourceDocumentMetadata,
  sourceDocumentSha256,
}) {
  if (!/^[a-f\d]{64}$/i.test(sourceDocumentSha256)) {
    throw new TypeError("sourceDocumentSha256 must be a 64-character SHA-256 hash.");
  }

  return {
    generationSettings: requireJsonObject(generationSettings, "generationSettings"),
    sourceDocumentMetadata: requireJsonObject(
      sourceDocumentMetadata,
      "sourceDocumentMetadata",
    ),
    sourceDocumentSha256: sourceDocumentSha256.toLowerCase(),
  };
}

export async function getPromptById(id, client = prisma) {
  return client.prompt.findUnique({
    where: { id },
    include: { currentActiveVersion: true },
  });
}

export async function getActivePrompt(client = prisma) {
  return client.prompt.findFirst({
    where: {
      status: "ACTIVE",
      currentActiveVersionId: { not: null },
    },
    include: { currentActiveVersion: true },
    orderBy: { updatedAt: "desc" },
  });
}

export async function getPromptVersionByNumber(promptId, version, client = prisma) {
  return client.promptVersion.findUnique({
    where: {
      promptId_version: { promptId, version },
    },
  });
}

export async function activatePromptVersion(
  { promptId, promptVersionId },
  client = prisma,
) {
  return inTransaction(client, async (transaction) => {
    const version = await transaction.promptVersion.findFirst({
      where: { id: promptVersionId, promptId },
      select: { id: true },
    });
    if (!version) {
      throw new Error("Prompt version does not belong to the specified prompt.");
    }

    await transaction.prompt.updateMany({
      where: { status: "ACTIVE", id: { not: promptId } },
      data: { status: "ARCHIVED" },
    });

    const prompt = await transaction.prompt.update({
      where: { id: promptId },
      data: {
        status: "ACTIVE",
        currentActiveVersionId: promptVersionId,
      },
      include: { currentActiveVersion: true },
    });

    await transaction.applicationSettings.upsert({
      where: { id: "singleton" },
      create: { id: "singleton", activePromptId: promptId },
      update: { activePromptId: promptId },
    });

    return prompt;
  });
}

export async function createPromptWithVersion(
  {
    name,
    description,
    status = "DRAFT",
    originalInstructions,
    generationSettings,
    sourceDocumentMetadata,
    sourceDocumentSha256,
  },
  client = prisma,
) {
  const versionInput = validatePromptVersionInput({
    generationSettings,
    sourceDocumentMetadata,
    sourceDocumentSha256,
  });

  return inTransaction(client, async (transaction) => {
    const prompt = await transaction.prompt.create({
      data: { name, description, status },
    });
    const version = await transaction.promptVersion.create({
      data: {
        promptId: prompt.id,
        version: 1,
        originalInstructions,
        ...versionInput,
      },
    });

    return transaction.prompt.update({
      where: { id: prompt.id },
      data: { currentActiveVersionId: version.id },
      include: { currentActiveVersion: true },
    });
  });
}

export async function appendPromptVersion(
  {
    promptId,
    originalInstructions,
    generationSettings,
    sourceDocumentMetadata,
    sourceDocumentSha256,
    activate = true,
  },
  client = prisma,
) {
  const versionInput = validatePromptVersionInput({
    generationSettings,
    sourceDocumentMetadata,
    sourceDocumentSha256,
  });

  return inTransaction(client, async (transaction) => {
    const prompt = await transaction.prompt.findUnique({
      where: { id: promptId },
      select: { id: true },
    });
    if (!prompt) {
      throw new Error(`Prompt ${promptId} does not exist.`);
    }

    const latestVersion = await transaction.promptVersion.findFirst({
      where: { promptId },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const version = await transaction.promptVersion.create({
      data: {
        promptId,
        version: (latestVersion?.version ?? 0) + 1,
        originalInstructions,
        ...versionInput,
      },
    });

    if (!activate) {
      return version;
    }

    return transaction.prompt.update({
      where: { id: promptId },
      data: { currentActiveVersionId: version.id },
      include: { currentActiveVersion: true },
    });
  });
}
