import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { validateInventorySnapshot } from "../src/services/articleInventoryService.js";

const inventoryPath = fileURLToPath(
  new URL("../seed-documents/inventory.json", import.meta.url),
);

test("provided inventory JSON is valid and its declared count matches the records", async () => {
  const source = await readFile(inventoryPath, "utf8");
  const snapshot = JSON.parse(source);
  assert.equal(snapshot.count, 236);
  assert.equal(snapshot.articles.length, 236);

  const result = validateInventorySnapshot(snapshot);
  assert.equal(result.records.length, 236);
  assert.equal(result.invalidRecords.length, 0);
  assert.equal(result.conflictingRecords.length, 0);
  assert.equal(result.duplicateRecordCount, 0);
});

test("inventory validation reports invalid records and conflicting duplicate slugs", () => {
  const snapshot = {
    as_of: "2026-10-10",
    count: 3,
    articles: [
      {
        title: "One record",
        slug: "one-record",
        url: "https://example.com/one-record/",
        status: "published",
      },
      {
        title: "Conflicting title",
        slug: "one-record",
        url: "https://example.com/one-record/",
        status: "published",
      },
      { title: "", slug: "bad slug", url: "not-a-url", status: "draft" },
    ],
  };

  const result = validateInventorySnapshot(snapshot);
  assert.equal(result.records.length, 0);
  assert.equal(result.invalidRecords.length, 1);
  assert.equal(result.conflictingRecords.length, 1);
  assert.equal(result.conflictingRecords[0].slug, "one-record");
});

test("inventory validation rejects a declared count that differs from the file", () => {
  assert.throws(
    () =>
      validateInventorySnapshot({
        as_of: "2026-10-10",
        count: 2,
        articles: [],
      }),
    /declared record count is invalid/,
  );
});
