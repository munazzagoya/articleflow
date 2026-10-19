import "dotenv/config";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { prisma } from "../src/db/prisma.js";
import {
  findDuplicateTopicCandidates,
  findExistingArticleLinkCandidates,
  findInventoryBySlug,
  importInventorySnapshot,
} from "../src/services/articleInventoryService.js";
import { importArticleRulesFile } from "../src/services/articleRulesImportService.js";
import {
  getActivePrompt,
  getPromptVersionByNumber,
} from "../src/services/promptService.js";

const integrationEnabled =
  process.env.DATABASE_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const seedDirectory = fileURLToPath(new URL("../seed-documents/", import.meta.url));
const rulesPath = `${seedDirectory}article-rules.json`;
const inventoryPath = `${seedDirectory}inventory.json`;

test(
  "Stage 3 imports preserve rules and inventory data transactionally",
  {
    skip: integrationEnabled
      ? false
      : "Set DATABASE_TESTS=1 and DATABASE_URL to run MySQL import integration tests.",
  },
  async () => {
    const [rulesBuffer, inventoryBuffer] = await Promise.all([
      readFile(rulesPath),
      readFile(inventoryPath),
    ]);
    const rulesText = rulesBuffer.toString("utf8");
    const rules = JSON.parse(rulesText);
    const snapshot = JSON.parse(inventoryBuffer.toString("utf8"));
    assert.equal(Buffer.from(rulesText, "utf8").compare(rulesBuffer), 0);
    assert.equal(snapshot.count, 236);
    assert.equal(snapshot.articles.length, snapshot.count);
    assert.equal(new Set(snapshot.articles.map(({ slug }) => slug)).size, snapshot.count);

    for (const article of snapshot.articles) {
      assert.equal(typeof article.title, "string");
      assert.ok(article.title.trim());
      assert.equal(typeof article.slug, "string");
      assert.match(article.slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      assert.equal(typeof article.url, "string");
      assert.match(article.url, /^https?:\/\//i);
      assert.ok(["published", "queued"].includes(article.status));
    }

    const sourceHash = createHash("sha256").update(rulesBuffer).digest("hex");
    const firstImport = await importArticleRulesFile(rulesPath, { activate: true });
    assert.equal(firstImport.promptName, rules.meta.name);
    assert.equal(firstImport.sourceVersion, rules.meta.version);
    assert.equal(firstImport.sourceSha256, sourceHash);
    assert.equal(firstImport.activated, true);

    const version = await getPromptVersionByNumber(
      firstImport.promptId,
      firstImport.promptVersion,
    );
    assert.ok(version);
    assert.equal(version.originalInstructions, rulesText);
    assert.equal(version.sourceDocumentSha256, sourceHash);
    assert.deepEqual(version.sourceDocumentMetadata.originalMetadata, rules.meta);
    assert.equal(version.sourceDocumentMetadata.sourceVersion, rules.meta.version);

    const activePrompt = await getActivePrompt();
    assert.equal(activePrompt.id, firstImport.promptId);
    assert.equal(activePrompt.currentActiveVersion.id, version.id);
    assert.equal(activePrompt.currentActiveVersion.originalInstructions, rulesText);

    const duplicateImport = await importArticleRulesFile(rulesPath, {
      activate: true,
    });
    assert.equal(duplicateImport.imported, false);
    assert.equal(duplicateImport.promptVersionId, firstImport.promptVersionId);
    assert.equal(
      await prisma.promptVersion.count({ where: { promptId: firstImport.promptId } }),
      1,
    );

    const initialInventory = await importInventorySnapshot(snapshot);
    assert.equal(initialInventory.declaredCount, 236);
    assert.equal(
      initialInventory.inserted + initialInventory.updated + initialInventory.unchanged,
      236,
    );
    assert.equal(initialInventory.conflictingCount, 0);
    assert.equal(initialInventory.invalidCount, 0);

    const storedRecords = await prisma.articleInventory.findMany({
      orderBy: { slug: "asc" },
    });
    assert.equal(storedRecords.length, 236);
    const storedBySlug = new Map(storedRecords.map((record) => [record.slug, record]));
    for (const source of snapshot.articles) {
      const stored = storedBySlug.get(source.slug);
      assert.ok(stored, `Missing inventory slug ${source.slug}.`);
      assert.equal(stored.title, source.title);
      assert.equal(stored.url, source.url);
      assert.equal(stored.status, source.status);
      assert.equal(stored.snapshotDate.toISOString().slice(0, 10), snapshot.as_of);
    }

    const repeatInventory = await importInventorySnapshot(snapshot);
    assert.equal(repeatInventory.inserted, 0);
    assert.equal(repeatInventory.updated, 0);
    assert.equal(repeatInventory.unchanged, 236);

    const firstArticle = snapshot.articles[0];
    const exactMatch = await findInventoryBySlug(firstArticle.slug);
    assert.equal(exactMatch.url, firstArticle.url);
    assert.equal(await findInventoryBySlug(firstArticle.slug.toUpperCase()), null);

    const duplicateCandidates = await findDuplicateTopicCandidates("outside counsel costs");
    assert.ok(
      duplicateCandidates.some(({ slug }) => slug === "reduce-outside-counsel-costs"),
    );
    const linkCandidates = await findExistingArticleLinkCandidates("contract");
    assert.ok(linkCandidates.length > 0);
    assert.ok(linkCandidates.every(({ url, slug }) => url.includes(slug)));

    const rollback = new Error("Rollback Stage 3 MySQL inventory test transaction.");
    const testSlug = `articleflow-stage3-test-${Date.now()}`;
    const testArticle = {
      title: "Temporary ArticleFlow import test record",
      slug: testSlug,
      url: `https://example.test/${testSlug}/`,
      status: "queued",
    };

    await assert.rejects(
      prisma.$transaction(
        async (transaction) => {
          const testSnapshot = {
            as_of: snapshot.as_of,
            count: 1,
            articles: [testArticle],
          };
          const inserted = await importInventorySnapshot(testSnapshot, transaction);
          assert.equal(inserted.inserted, 1);

          const unchanged = await importInventorySnapshot(testSnapshot, transaction);
          assert.equal(unchanged.unchanged, 1);

          const updated = await importInventorySnapshot(
            {
              as_of: "2026-10-11",
              count: 1,
              articles: [{ ...testArticle, title: "Updated temporary test record" }],
            },
            transaction,
          );
          assert.equal(updated.updated, 1);

          const conflict = await importInventorySnapshot(
            {
              as_of: snapshot.as_of,
              count: 1,
              articles: [
                { ...testArticle, url: `https://different.example/${testSlug}/` },
              ],
            },
            transaction,
          );
          assert.equal(conflict.conflictingCount, 1);

          const conflictingDuplicates = await importInventorySnapshot(
            {
              as_of: snapshot.as_of,
              count: 2,
              articles: [
                testArticle,
                { ...testArticle, title: "Conflicting duplicate" },
              ],
            },
            transaction,
          );
          assert.equal(conflictingDuplicates.conflictingCount, 1);
          throw rollback;
        },
        { isolationLevel: "Serializable" },
      ),
      (error) => error === rollback,
    );
  },
);

test.after(async () => {
  await prisma.$disconnect();
});
