import assert from "node:assert/strict";
import test from "node:test";
import { validateStage3Outline } from "../src/services/articleWorkflowOutlineService.js";

const makeOutline = (evidenceClaimIds = ["claim-a"]) => ({
  primaryKeyword: "topic", secondaryKeywords: ["related topic"], semanticKeywords: ["semantic phrase"],
  searchIntent: "Informational", targetAudience: "Readers", h1: "A guide to topic",
  metaTitle: "Topic guide", metaDescription: "A concise guide to the topic.",
  introductionPlan: ["Explain the reader problem"],
  sections: [
    { h2: "What the evidence says", h3: ["Key details"], keyPoints: [{ text: "A checked finding", evidenceClaimIds }], unverifiedSuggestions: [{ text: "A possible benefit" }] },
    { h2: "Practical next steps", h3: [], keyPoints: [], unverifiedSuggestions: [] },
  ],
  faqs: [{ question: "What is topic?", answerPlan: "Define it", evidenceClaimIds: ["claim-a"] }],
  conclusion: "Summarize the evidence", cta: "Review the source material", unverifiedSuggestions: [],
});

test("outline validator accepts only key points linked to verified claim IDs and labels suggestions", () => {
  const result = validateStage3Outline(makeOutline(), "topic", new Set(["claim-a"]));
  assert.equal(result.sections[0].keyPoints[0].supportStatus, "SUPPORTED_BY_APPROVED_EVIDENCE");
  assert.equal(result.sections[0].unverifiedSuggestions[0].supportStatus, "UNSUPPORTED");
  assert.equal(result.faqs[0].supportStatus, "SUPPORTED_BY_APPROVED_EVIDENCE");
});

test("outline validator rejects factual points linked to unsupported or unknown claims", () => {
  assert.throws(() => validateStage3Outline(makeOutline(["unsupported-claim"]), "topic", new Set(["claim-a"])), { code: "UNSUPPORTED_OUTLINE_FACT" });
});

test("outline validator rejects malformed output and a changed primary keyword", () => {
  assert.throws(() => validateStage3Outline({}, "topic", new Set()), { code: "INVALID_OUTLINE" });
  assert.throws(() => validateStage3Outline(makeOutline(), "different topic", new Set(["claim-a"])), { code: "INVALID_OUTLINE" });
});
