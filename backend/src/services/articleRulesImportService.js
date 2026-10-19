import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { prisma } from "../db/prisma.js";
import { activatePromptVersion } from "./promptService.js";

function inTransaction(client, operation) {
  return typeof client.$transaction === "function"
    ? client.$transaction(operation, { isolationLevel: "Serializable" })
    : operation(client);
}

function parseArticleRules(buffer) {
  const content = buffer.toString("utf8");
  if (!Buffer.from(content, "utf8").equals(buffer)) {
    throw new TypeError("Article rules must be valid UTF-8.");
  }

  let rules;
  try {
    rules = JSON.parse(content);
  } catch (error) {
    throw new TypeError("Article rules file must contain valid JSON.", {
      cause: error,
    });
  }

  if (
    rules === null ||
    Array.isArray(rules) ||
    typeof rules !== "object" ||
    rules.meta === null ||
    Array.isArray(rules.meta) ||
    typeof rules.meta !== "object" ||
    typeof rules.meta.name !== "string" ||
    !rules.meta.name.trim() ||
    typeof rules.meta.version !== "string" ||
    !rules.meta.version.trim()
  ) {
    throw new TypeError("Article rules must include meta.name and meta.version.");
  }

  return { content, rules };
}

export async function importArticleRulesContent(
  buffer,
  {
    activate = false,
    client = prisma,
    sourceFileName = "article-rules.json",
  } = {},
) {
  const { content, rules } = parseArticleRules(buffer);
  const sourceSha256 = createHash("sha256").update(buffer).digest("hex");
  const originalMetadata = structuredClone(rules.meta);
  const sourceDocumentMetadata = {
    format: "application/json",
    fileName: sourceFileName,
    byteLength: buffer.length,
    sourceName: rules.meta.name,
    sourceVersion: rules.meta.version,
    originalMetadata,
  };

  return inTransaction(client, async (transaction) => {
    let prompt = await transaction.prompt.findFirst({
      where: { name: rules.meta.name },
      orderBy: { createdAt: "asc" },
    });
    let createdPrompt = false;
    if (!prompt) {
      prompt = await transaction.prompt.create({
        data: { name: rules.meta.name, status: "DRAFT" },
      });
      createdPrompt = true;
    }

    const versions = await transaction.promptVersion.findMany({
      where: { promptId: prompt.id },
      orderBy: { version: "asc" },
    });
    const existingSourceVersion = versions.find(
      (version) =>
        version.sourceDocumentMetadata?.sourceVersion === rules.meta.version,
    );

    if (
      existingSourceVersion &&
      (existingSourceVersion.sourceDocumentSha256 !== sourceSha256 ||
        existingSourceVersion.originalInstructions !== content)
    ) {
      throw new Error(
        `Article rules ${rules.meta.name} version ${rules.meta.version} already exists with different source content.`,
      );
    }

    const version = existingSourceVersion
      ? existingSourceVersion
      : await transaction.promptVersion.create({
          data: {
            promptId: prompt.id,
            version: (versions.at(-1)?.version ?? 0) + 1,
            originalInstructions: content,
            generationSettings: {},
            sourceDocumentMetadata: {
              ...sourceDocumentMetadata,
              sourceSha256,
            },
            sourceDocumentSha256: sourceSha256,
          },
        });

    let activePrompt = null;
    if (activate) {
      activePrompt = await activatePromptVersion(
        { promptId: prompt.id, promptVersionId: version.id },
        transaction,
      );
    }

    return {
      promptId: prompt.id,
      promptName: prompt.name,
      promptVersionId: version.id,
      promptVersion: version.version,
      sourceName: rules.meta.name,
      sourceVersion: rules.meta.version,
      sourceSha256,
      imported: !existingSourceVersion,
      createdPrompt,
      activated: Boolean(activePrompt),
    };
  });
}

export async function importArticleRulesFile(
  filePath,
  { activate = false, client = prisma } = {},
) {
  const buffer = await readFile(filePath);
  return importArticleRulesContent(buffer, {
    activate,
    client,
  });
}
