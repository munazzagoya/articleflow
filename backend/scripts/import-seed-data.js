import { fileURLToPath } from "node:url";
import { prisma } from "../src/db/prisma.js";
import { importArticleInventoryFile } from "../src/services/articleInventoryImportService.js";
import { importArticleRulesFile } from "../src/services/articleRulesImportService.js";

const seedDirectory = fileURLToPath(new URL("../seed-documents/", import.meta.url));
const activatePrompt = process.argv.includes("--activate-prompt");

try {
  const prompt = await importArticleRulesFile(
    `${seedDirectory}article-rules.json`,
    { activate: activatePrompt },
  );
  const inventory = await importArticleInventoryFile(
    `${seedDirectory}inventory.json`,
  );

  console.log(
    JSON.stringify({
      prompt,
      inventory: {
        declaredCount: inventory.declaredCount,
        inserted: inventory.inserted,
        updated: inventory.updated,
        unchanged: inventory.unchanged,
        conflictingCount: inventory.conflictingCount,
        invalidCount: inventory.invalidCount,
      },
    }),
  );
} catch (error) {
  console.error("Seed data import failed.", {
    name: error instanceof Error ? error.name : "UnknownError",
    message: error instanceof Error ? error.message : "Unexpected import failure.",
  });
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
