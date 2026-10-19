import { prisma } from "../db/prisma.js";
import { requireJsonObject } from "../db/json.js";

function inTransaction(client, operation) {
  return typeof client.$transaction === "function"
    ? client.$transaction(operation)
    : operation(client);
}

export async function getDocumentConfigurationById(id, client = prisma) {
  return client.documentConfiguration.findUnique({
    where: { id },
    include: { currentVersion: true },
  });
}

export async function getActiveDocumentConfiguration(client = prisma) {
  return client.documentConfiguration.findFirst({
    where: {
      isActive: true,
      currentVersionId: { not: null },
    },
    include: { currentVersion: true },
    orderBy: { updatedAt: "desc" },
  });
}

export async function createDocumentConfigurationWithVersion(
  { name, isActive = false, formatting },
  client = prisma,
) {
  const validatedFormatting = requireJsonObject(formatting, "formatting");

  return inTransaction(client, async (transaction) => {
    const configuration = await transaction.documentConfiguration.create({
      data: { name, isActive },
    });
    const version = await transaction.documentConfigurationVersion.create({
      data: {
        configurationId: configuration.id,
        version: 1,
        formatting: validatedFormatting,
      },
    });

    return transaction.documentConfiguration.update({
      where: { id: configuration.id },
      data: { currentVersionId: version.id },
      include: { currentVersion: true },
    });
  });
}

export async function appendDocumentConfigurationVersion(
  { configurationId, formatting, activate = true },
  client = prisma,
) {
  const validatedFormatting = requireJsonObject(formatting, "formatting");

  return inTransaction(client, async (transaction) => {
    const configuration = await transaction.documentConfiguration.findUnique({
      where: { id: configurationId },
      select: { id: true },
    });
    if (!configuration) {
      throw new Error(`Document configuration ${configurationId} does not exist.`);
    }

    const latestVersion = await transaction.documentConfigurationVersion.findFirst({
      where: { configurationId },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const version = await transaction.documentConfigurationVersion.create({
      data: {
        configurationId,
        version: (latestVersion?.version ?? 0) + 1,
        formatting: validatedFormatting,
      },
    });

    if (!activate) {
      return version;
    }

    return transaction.documentConfiguration.update({
      where: { id: configurationId },
      data: { currentVersionId: version.id },
      include: { currentVersion: true },
    });
  });
}
