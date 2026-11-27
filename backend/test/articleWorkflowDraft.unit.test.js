import assert from "node:assert/strict";
import test from "node:test";
import { validateStage4Draft } from "../src/services/articleWorkflowDraftService.js";

const outline = {
  h1: "Test article", sections: [{ h2: "Evidence", h3: ["Checked sources"] }],
  faqs: [{ question: "What was checked?", evidenceClaimIds: ["claim-1"] }],
};
const claims = [{ id: "claim-1", status: "VERIFIED", sourceRefs: [{ sourceKey: "source-1", quote: "checked excerpt" }] }];
const sources = [{ id: "db-source-1", sourceKey: "source-1", title: "Manual source", sourceUrl: "https://example.test/source" }];
const paragraph = { text: "A checked factual statement.", claimIds: ["claim-1"] };
const draft = () => ({
  title: "Test article", metaTitle: "Test article guide", metaDescription: "A concise description for the test article.",
  introduction: [paragraph], sections: [{ h2: "Evidence", lead: [paragraph], subsections: [{ h3: "Checked sources", paragraphs: [paragraph] }], closing: [] }],
  faqs: [{ question: "What was checked?", answer: [paragraph] }], conclusion: [paragraph], cta: "Review the source.",
});

test("Stage 4 validates outline structure and renders approved source citations", () => {
  const result = validateStage4Draft(draft(), outline, claims, sources);
  assert.match(result.markdown, /^# Test article/m);
  assert.match(result.markdown, /\[S1\]/);
  assert.match(result.markdown, /https:\/\/example\.test\/source/);
  assert.equal(result.metadata.citations[0].sourceId, "db-source-1");
  assert.equal(result.sourceCounts.get("source-1"), 5);
});

test("Stage 4 rejects unsupported claim IDs, changed outline headings and invented sources", () => {
  const unsupported = draft(); unsupported.sections[0].lead[0] = { text: "Unverified fact", claimIds: ["made-up"] };
  assert.throws(() => validateStage4Draft(unsupported, outline, claims, sources), { code: "UNSUPPORTED_DRAFT_CLAIM" });
  const wrongHeading = draft(); wrongHeading.sections[0].h2 = "Invented heading";
  assert.throws(() => validateStage4Draft(wrongHeading, outline, claims, sources), { code: "DRAFT_OUTLINE_MISMATCH" });
  const missingSource = [{ ...claims[0], sourceRefs: [{ sourceKey: "unknown", quote: "unchecked" }] }];
  assert.throws(() => validateStage4Draft(draft(), outline, missingSource, sources), { code: "DRAFT_SOURCE_MISMATCH" });
});
