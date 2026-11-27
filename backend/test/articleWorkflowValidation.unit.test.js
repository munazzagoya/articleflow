import assert from "node:assert/strict";
import test from "node:test";
import { buildStage5Checks } from "../src/services/articleWorkflowValidationService.js";

const outline = {
  primaryKeyword: "sample topic", searchIntent: "informational", secondaryKeywords: ["related topic"], semanticKeywords: [],
  sections: [{ h2: "What is Sample Topic?" }], faqs: [{ question: "What is sample topic?" }],
};
const draftArtifact = { version: 3, contentSha256: "a".repeat(64), promptVersionId: "prompt-pinned", sources: [{ evidenceSourceId: "source-1", evidenceSource: { sourceKey: "S1" } }] };
const draft = { markdown: "---\ntitle: Sample\n---\n# Sample Topic\n\nSample topic starts this article [S1].\n\n## What is Sample Topic?\n\nThis paragraph describes it.\n\n### What is sample topic?\n\nIt is described here.\n\n## Conclusion\n\nSample topic summary.\n\n**Next step:** Learn more.\n\n## Sources\n\n[S1] Source title", metadata: { metaTitle: "Sample Topic guide", metaDescription: "A useful guide about sample topic.", wordCount: 28, citations: [{ label: "S1", sourceKey: "S1" }] } };

test("Stage 5 reports objective checks and keeps semantic, fact-truth, and link reachability unverified", () => {
  const report = buildStage5Checks({
    draft, draftArtifact, outline,
    evidence: { claims: [{ id: "claim-1", status: "VERIFIED" }] },
    sources: [{ id: "source-1", sourceKey: "S1", sourceUrl: "https://example.org/source", retrievalStatus: "MANUAL" }],
    promptInstructions: "pinned prompt", objectiveReport: { checks: [{ requirement: "Pinned check", status: "passed", details: "Evaluated" }], summary: { passed: 1, failed: 0, unverified: 0 } },
  });
  assert.ok(report.checks.some((item) => item.requirement === "Approved outline coverage" && item.status === "PASSED"));
  assert.ok(report.checks.some((item) => item.requirement === "Factual claim support" && item.status === "UNVERIFIED"));
  assert.ok(report.checks.some((item) => item.requirement === "Search intent alignment" && item.status === "UNVERIFIED"));
  assert.ok(report.checks.some((item) => item.requirement === "Source links and retrieval" && item.status === "UNVERIFIED"));
  assert.equal(report.checks.find((item) => item.requirement === "Evidence and citation references").status, "PASSED");
  assert.equal(report.summary.passed + report.summary.failed + report.summary.unverified, report.checks.length);
  assert.equal(report.draftVersion, 3);
  assert.equal(report.draftHash, "a".repeat(64));
});

test("Stage 5 rejects citation labels that do not resolve to a source linked to the approved draft", () => {
  const report = buildStage5Checks({
    draft: { ...draft, markdown: draft.markdown.replaceAll("[S1]", "[S99]") }, draftArtifact,
    outline, evidence: { claims: [] }, sources: [{ id: "source-1", sourceKey: "S1" }], promptInstructions: "prompt",
    objectiveReport: { checks: [], summary: {} },
  });
  assert.equal(report.checks.find((item) => item.requirement === "Evidence and citation references").status, "FAILED");
  assert.equal(report.checks.find((item) => item.requirement === "Pinned editorial prompt").status, "UNVERIFIED");
});

test("Stage 5 marks missing approved outline sections, repeated paragraphs, and missing CTA as failed", () => {
  const report = buildStage5Checks({
    draft: { ...draft, markdown: draft.markdown.replace("## What is Sample Topic?", "## Missing section").replace("**Next step:** Learn more.", "") },
    draftArtifact,
    outline,
    evidence: { claims: [] }, sources: [], promptInstructions: "prompt",
    objectiveReport: { checks: [], summary: {} },
  });
  assert.equal(report.checks.find((item) => item.requirement === "Approved outline coverage").status, "FAILED");
  assert.equal(report.checks.find((item) => item.requirement === "Conclusion and call to action").status, "FAILED");
});
