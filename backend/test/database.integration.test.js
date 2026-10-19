import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { prisma } from "../src/db/prisma.js";
import {
  appendPromptVersion,
  createPromptWithVersion,
  getPromptById,
} from "../src/services/promptService.js";
import {
  appendDocumentConfigurationVersion,
  createDocumentConfigurationWithVersion,
  getDocumentConfigurationById,
} from "../src/services/documentConfigurationService.js";

const databaseTestsEnabled =
  process.env.DATABASE_TESTS === "1" && Boolean(process.env.DATABASE_URL);

test(
  "prompt and document configuration services preserve append-only versions",
  {
    skip: databaseTestsEnabled
      ? false
      : "Set DATABASE_TESTS=1 and DATABASE_URL for MySQL integration tests.",
  },
  async () => {
    const rollback = new Error("Rollback database integration test transaction.");

    await assert.rejects(
      prisma.$transaction(async (transaction) => {
        const prompt = await createPromptWithVersion(
          {
            name: "Stage 2 test prompt",
            originalInstructions: "Test-only instructions; not an application prompt.",
            generationSettings: {},
            sourceDocumentMetadata: { filename: "test-fixture.docx" },
            sourceDocumentSha256: "a".repeat(64),
          },
          transaction,
        );
        assert.equal(prompt.currentActiveVersion.version, 1);

        const firstPromptVersionId = prompt.currentActiveVersion.id;
        const updatedPrompt = await appendPromptVersion(
          {
            promptId: prompt.id,
            originalInstructions: "Second test-only instruction version.",
            generationSettings: { temperature: 0.2 },
            sourceDocumentMetadata: { filename: "test-fixture-v2.docx" },
            sourceDocumentSha256: "b".repeat(64),
          },
          transaction,
        );
        assert.equal(updatedPrompt.currentActiveVersion.version, 2);
        assert.equal(
          updatedPrompt.currentActiveVersion.originalInstructions,
          "Second test-only instruction version.",
        );

        const storedPrompt = await getPromptById(prompt.id, transaction);
        assert.equal(storedPrompt.currentActiveVersion.version, 2);
        const promptVersions = await transaction.promptVersion.findMany({
          where: { promptId: prompt.id },
        });
        assert.deepEqual(
          promptVersions.map(({ version }) => version).sort(),
          [1, 2],
        );
        assert.equal(
          promptVersions.find(({ id }) => id === firstPromptVersionId)
            .originalInstructions,
          "Test-only instructions; not an application prompt.",
        );
        await assert.rejects(
          transaction.promptVersion.update({
            where: { id: firstPromptVersionId },
            data: { originalInstructions: "Mutation must be rejected." },
          }),
          /Prompt versions are immutable/i,
        );
        await assert.rejects(
          transaction.promptVersion.delete({ where: { id: firstPromptVersionId } }),
          /Prompt versions are immutable/i,
        );

        const configuration = await createDocumentConfigurationWithVersion(
          { name: "Stage 2 test configuration", formatting: { testValue: true } },
          transaction,
        );
        assert.equal(configuration.currentVersion.version, 1);

        const updatedConfiguration = await appendDocumentConfigurationVersion(
          {
            configurationId: configuration.id,
            formatting: { testValue: false },
          },
          transaction,
        );
        assert.equal(updatedConfiguration.currentVersion.version, 2);
        assert.deepEqual(updatedConfiguration.currentVersion.formatting, {
          testValue: false,
        });

        const storedConfiguration = await getDocumentConfigurationById(
          configuration.id,
          transaction,
        );
        assert.equal(storedConfiguration.currentVersion.version, 2);
        const configurationVersions =
          await transaction.documentConfigurationVersion.findMany({
            where: { configurationId: configuration.id },
          });
        assert.deepEqual(
          configurationVersions.map(({ version }) => version).sort(),
          [1, 2],
        );
        await assert.rejects(
          transaction.documentConfigurationVersion.update({
            where: { id: configurationVersions[0].id },
            data: { formatting: { mutation: true } },
          }),
          /Document configuration versions are immutable/i,
        );
        await assert.rejects(
          transaction.documentConfigurationVersion.delete({
            where: { id: configurationVersions[0].id },
          }),
          /Document configuration versions are immutable/i,
        );

        throw rollback;
      }),
      (error) => error === rollback,
    );
  },
);

test.after(async () => {
  await prisma.$disconnect();
});
