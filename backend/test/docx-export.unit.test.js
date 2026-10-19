import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import test from "node:test";
import {
  DocumentExportError,
  exportSavedArticleDocx,
  renderMarkdownToDocx,
} from "../src/services/docxExportService.js";

const formatting = {
  pageSize: "LETTER",
  marginsInches: { top: 1, bottom: 1, left: 1, right: 1 },
  fontFamily: "Arial",
  headingFontFamily: "Arial",
  bodyFontSizePt: 11,
  headingSizesPt: { 1: 20, 2: 16, 3: 14, 4: 12, 5: 11, 6: 11 },
  paragraphSpacingAfterPt: 8,
  lineSpacing: 1.15,
};

function zipEntries(buffer) {
  const entries = new Map();
  let offset = 0;
  while (offset + 30 < buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const filenameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const filenameStart = offset + 30;
    const filename = buffer.toString("utf8", filenameStart, filenameStart + filenameLength);
    const contentStart = filenameStart + filenameLength + extraLength;
    const compressed = buffer.subarray(contentStart, contentStart + compressedSize);
    entries.set(filename, method === 8 ? inflateRawSync(compressed).toString("utf8") : compressed.toString("utf8"));
    offset = contentStart + compressedSize;
  }
  return entries;
}

test("DOCX is a valid package and preserves Markdown content, order, formatting, and safe links", async () => {
  const markdown = [
    "---",
    "title: Secret SEO title",
    "description: SEO metadata",
    "---",
    "# Main heading",
    "",
    "A **bold** and *italic* paragraph.",
    "",
    "- First bullet",
    "- Second bullet with [a source](https://example.org/source)",
    "",
    "An [unsafe link](javascript:alert(1)) stays plain text.",
    "",
    "1. First numbered item",
    "2. Second numbered item",
  ].join("\n");
  const buffer = await renderMarkdownToDocx(markdown, formatting);
  const entries = zipEntries(buffer);
  const documentXml = entries.get("word/document.xml");
  const relationshipsXml = entries.get("word/_rels/document.xml.rels");

  assert.equal(buffer.toString("ascii", 0, 2), "PK");
  assert.ok(documentXml);
  assert.match(documentXml, /Main heading/);
  assert.match(documentXml, /A /);
  assert.match(documentXml, /bold/);
  assert.match(documentXml, /italic/);
  assert.match(documentXml, /First bullet/);
  assert.match(documentXml, /Second bullet/);
  assert.match(documentXml, /First numbered item/);
  assert.ok(documentXml.indexOf("First bullet") < documentXml.indexOf("Second bullet"));
  assert.ok(documentXml.indexOf("First numbered item") < documentXml.indexOf("Second numbered item"));
  assert.doesNotMatch(documentXml, /Secret SEO title|SEO metadata/);
  assert.match(documentXml, /<w:b\/>/);
  assert.match(documentXml, /<w:i\/>/);
  assert.match(documentXml, /<w:numPr>/);
  assert.match(documentXml, /<w:pgSz w:w="12240" w:h="15840"/);
  assert.match(documentXml, /w:ascii="Arial"/);
  assert.match(documentXml, /<w:sz w:val="40"\/>/);
  assert.match(documentXml, /unsafe link/);
  assert.match(relationshipsXml, /https:\/\/example\.org\/source/);
  assert.doesNotMatch(relationshipsXml, /javascript:/i);
});

test("DOCX rejects invalid formatting and never generates for a foreign or unavailable article", async () => {
  await assert.rejects(
    renderMarkdownToDocx("# Heading", { ...formatting, bodyFontSizePt: 100 }),
    (error) => error instanceof DocumentExportError && error.code === "DOCUMENT_FORMATTING_INVALID",
  );

  let generated = false;
  const foreignClient = {
    article: { findFirst: async ({ where }) => {
      assert.deepEqual(where, {
        id: "private-article",
        ownerId: "requesting-user",
        status: "SUCCEEDED",
      });
      return null;
    } },
    documentExportSettings: { findUnique: async () => {
      assert.fail("Foreign article must be rejected before export settings are used.");
    } },
    generatedDocument: { create: async () => { generated = true; } },
  };
  await assert.rejects(
    exportSavedArticleDocx({
      articleId: "private-article",
      ownerId: "requesting-user",
    }, foreignClient),
    (error) => error instanceof DocumentExportError && error.code === "ARTICLE_NOT_FOUND",
  );
  assert.equal(generated, false);
});

test("DOCX export persists only generation metadata and honors the database enable flag", async () => {
  const stored = [];
  const client = {
    article: { findFirst: async () => ({
      id: "saved-article",
      keyword: "Spring garden",
      generatedResponse: "---\ntitle: Metadata\n---\n# Canonical article",
    }) },
    documentExportSettings: { findUnique: async () => ({
      enabled: false,
      activeConfiguration: { id: "config", currentVersion: { id: "version", formatting } },
    }) },
    generatedDocument: { create: async (input) => stored.push(input) },
  };
  await assert.rejects(
    exportSavedArticleDocx({ articleId: "saved-article", ownerId: "owner" }, client),
    (error) => error instanceof DocumentExportError && error.code === "DOCX_EXPORT_DISABLED",
  );
  assert.equal(stored.length, 0);

  client.documentExportSettings.findUnique = async () => ({
    enabled: true,
    activeConfiguration: { id: "config", currentVersion: { id: "version", formatting } },
  });
  const result = await exportSavedArticleDocx(
    { articleId: "saved-article", ownerId: "owner" },
    client,
  );
  assert.equal(result.filename, "spring-garden.docx");
  assert.equal(result.buffer.toString("ascii", 0, 2), "PK");
  assert.equal(stored.length, 1);
  assert.equal(stored[0].data.articleId, "saved-article");
  assert.equal(stored[0].data.configurationVersionId, "version");
  assert.equal(stored[0].data.storageReference, undefined);
  assert.equal(stored[0].data.fileSizeBytes, BigInt(result.buffer.length));
});
