import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { prisma } from "../src/db/prisma.js";
import { createArticleWorkflowRun, approveArticleWorkflowResearch } from "../src/services/articleWorkflowService.js";
import { generateStage1Research } from "../src/services/articleStage1GenerationService.js";
import { getLatestStage1Research } from "../src/services/articleWorkflowResearchService.js";
import { approveEvidenceReview, getEvidenceReview, saveEvidenceReview } from "../src/services/articleWorkflowEvidenceService.js";
import { approveStage3Outline, generateStage3Outline, getStage3Outline, recoverStage3Outline, saveStage3Outline } from "../src/services/articleWorkflowOutlineService.js";
import { approveStage4Draft, generateStage4Draft, getStage4Draft, recoverStage4Draft, saveStage4DraftEdit } from "../src/services/articleWorkflowDraftService.js";
import { decideStage5Validation, getStage5Validation, runStage5Validation } from "../src/services/articleWorkflowValidationService.js";

const integrationEnabled = process.env.DATABASE_TESTS === "1" && Boolean(process.env.DATABASE_URL);

test("MySQL Stage 1 through Stage 5 generation, evidence and outline revisions, draft editing, validation persistence, review, and approvals", {
  skip: integrationEnabled ? false : "Set DATABASE_TESTS=1 to run the isolated Stage 1 through Stage 5 MySQL workflow test.",
}, async () => {
  const testId = randomUUID();
  let ownerId;
  let workflowRunId;
  try {
    const owner = await prisma.user.create({
      data: { email: `stage1-${testId}@example.org`, passwordHash: "test-only-not-a-login-hash" },
      select: { id: true },
    });
    ownerId = owner.id;
    const { workflow } = await createArticleWorkflowRun({
      keyword: "Isolated Stage 1 integration test",
      idempotencyKey: `stage1-${testId}`,
    }, { client: prisma, ownerId });
    workflowRunId = workflow.id;

    const mockOutputs = [
      "Version one: a claim supported by supplied test notes.",
      "Version two: corrected wording from the requested revision.",
    ];
    let calls = 0;
    const providerFactory = () => ({
      generate: async () => ({ text: mockOutputs[calls++], finishReason: "STOP" }),
    });
    const generated = await generateStage1Research({
      workflowRunId: workflow.id,
      ownerId,
      sourceText: "Test notes: a claim is supported by the supplied test material.",
      client: prisma,
      providerFactory,
      workflowEnabled: true,
    });
    assert.equal(generated.research.version, 1);
    assert.equal(generated.workflow.currentStage, "RESEARCH_APPROVAL");

    const persisted = await getLatestStage1Research({ workflowRunId: workflow.id, ownerId }, { client: prisma });
    assert.equal(persisted.content, mockOutputs[0]);
    assert.equal(persisted.contentSha256, generated.research.contentSha256);

    const revised = await generateStage1Research({
      workflowRunId: workflow.id,
      ownerId,
      revision: true,
      revisionInstruction: "Correct wording while retaining the supported claim.",
      client: prisma,
      providerFactory,
      workflowEnabled: true,
    });
    assert.equal(revised.research.version, 2);
    assert.notEqual(revised.research.contentSha256, generated.research.contentSha256);
    assert.equal((await getLatestStage1Research({ workflowRunId: workflow.id, ownerId }, { client: prisma })).content, mockOutputs[1]);

    const approved = await approveArticleWorkflowResearch({
      id: workflow.id,
      researchVersion: revised.research.version,
      researchHash: revised.research.contentSha256,
    }, { client: prisma, ownerId });
    assert.equal(approved.currentStage, "EVIDENCE");
    assert.equal(approved.researchApprovals.at(-1).researchVersion, 2);
    assert.equal(calls, 2);

    const proposed = await getEvidenceReview({ workflowRunId: workflow.id, ownerId }, { client: prisma });
    assert.equal(proposed.evidence, null);
    assert.ok(proposed.proposedClaims.length > 0);
    const exactClaim = proposed.proposedClaims[0];
    let retrievalCalls = 0;
    const sourceFetcher = async () => {
      retrievalCalls += 1;
      return { title: "Mock source title", content: exactClaim.text, retrievalStatus: "RETRIEVED" };
    };
    const draft = await saveEvidenceReview({
      workflowRunId: workflow.id,
      ownerId,
      expectedVersion: 0,
      expectedHash: null,
      idempotencyKey: `evidence-${testId}-1`,
      sources: [{ key: "source-a", sourceUrl: "https://docs.example.org/fact" }],
      claims: proposed.proposedClaims,
    }, { client: prisma, sourceFetcher });
    assert.equal(draft.evidence.version, 1);
    assert.equal(draft.evidence.sources[0].retrievalStatus, "RETRIEVED");
    assert.equal(retrievalCalls, 1);
    const duplicateDraft = await saveEvidenceReview({
      workflowRunId: workflow.id,
      ownerId,
      expectedVersion: 0,
      expectedHash: null,
      idempotencyKey: `evidence-${testId}-1`,
      sources: [{ key: "source-a", sourceUrl: "https://docs.example.org/fact" }],
      claims: proposed.proposedClaims,
    }, { client: prisma, sourceFetcher });
    assert.equal(duplicateDraft.evidence.version, 1);
    assert.equal(retrievalCalls, 1, "An idempotent retry must not repeat URL retrieval.");
    await assert.rejects(approveEvidenceReview({
      workflowRunId: workflow.id,
      ownerId,
      evidenceVersion: 1,
      evidenceHash: draft.evidence.contentSha256,
    }, { client: prisma }), { code: "EVIDENCE_REVIEW_INCOMPLETE" });

    const revisedClaims = proposed.proposedClaims.map((claim) => ({
      ...claim,
      status: "CONFLICTING",
      sourceRefs: [
        { sourceKey: "source-a", quote: exactClaim.text },
        { sourceKey: "source-b", quote: "Mock conflicting excerpt" },
      ],
      reviewNote: "Two checked sources provide conflicting statements.",
    })).concat([{
      id: "verified-stage4-claim", text: "A test source confirms this fact.", status: "VERIFIED",
      sourceRefs: [{ sourceKey: "source-a", quote: exactClaim.text }], reviewNote: "Matched against the retrieved source text.",
    }]);
    const revisedEvidence = await saveEvidenceReview({
      workflowRunId: workflow.id,
      ownerId,
      expectedVersion: 1,
      expectedHash: draft.evidence.contentSha256,
      idempotencyKey: `evidence-${testId}-2`,
      sources: [...draft.evidence.sources, {
        key: "source-b", sourceUrl: null, title: "Conflicting manual source", content: "Mock conflicting excerpt",
      }],
      claims: revisedClaims,
    }, { client: prisma, sourceFetcher });
    assert.equal(revisedEvidence.evidence.version, 2);
    assert.notEqual(revisedEvidence.evidence.contentSha256, draft.evidence.contentSha256);
    const persistedEvidence = await getEvidenceReview({ workflowRunId: workflow.id, ownerId }, { client: prisma });
    assert.equal(persistedEvidence.evidence.version, 2);
    assert.equal(persistedEvidence.evidence.sources.length, 2);
    assert.equal(persistedEvidence.evidence.sources[0].content, exactClaim.text);
    assert.equal(persistedEvidence.evidence.claims[0].status, "CONFLICTING");
    await assert.rejects(approveEvidenceReview({
      workflowRunId: workflow.id,
      ownerId,
      evidenceVersion: 1,
      evidenceHash: draft.evidence.contentSha256,
    }, { client: prisma }), { code: "EVIDENCE_VERSION_MISMATCH" });
    const evidenceApproved = await approveEvidenceReview({
      workflowRunId: workflow.id,
      ownerId,
      evidenceVersion: revisedEvidence.evidence.version,
      evidenceHash: revisedEvidence.evidence.contentSha256,
    }, { client: prisma, ownerId });
    assert.equal(evidenceApproved.currentStage, "OUTLINE");
    assert.equal(evidenceApproved.stages.find((stage) => stage.stage === "EVIDENCE").status, "COMPLETED");
    const duplicateApproval = await approveEvidenceReview({
      workflowRunId: workflow.id,
      ownerId,
      evidenceVersion: revisedEvidence.evidence.version,
      evidenceHash: revisedEvidence.evidence.contentSha256,
    }, { client: prisma });
    assert.equal(duplicateApproval.currentStage, "OUTLINE");

    const outlineFixture = (h1) => ({
      primaryKeyword: "Isolated Stage 1 integration test", secondaryKeywords: ["related topic"], semanticKeywords: ["semantic topic"],
      searchIntent: "Informational", targetAudience: "Readers", h1,
      metaTitle: "Integration test guide", metaDescription: "A test outline description.",
      introductionPlan: ["Introduce the topic"],
      sections: [
        { h2: "Evidence overview", h3: ["What was reviewed"], keyPoints: [], unverifiedSuggestions: [{ text: "An explicitly unsupported outline idea" }] },
        { h2: "Practical next steps", h3: [], keyPoints: [], unverifiedSuggestions: [] },
      ],
      faqs: [{ question: "What is this test?", answerPlan: "Explain that this is a test-only outline.", evidenceClaimIds: [] }],
      conclusion: "Summarize only the reviewed material.", cta: "Review the cited sources.", unverifiedSuggestions: [],
    });
    const outlineOutputs = [outlineFixture("Integration test outline"), outlineFixture("Revised integration test outline")];
    let outlineCalls = 0;
    const outlineProviderFactory = () => ({ generate: async () => ({ text: JSON.stringify(outlineOutputs[outlineCalls++]), finishReason: "STOP" }) });
    await assert.rejects(generateStage3Outline({
      workflowRunId: workflow.id, ownerId, expectedVersion: 0, expectedHash: null,
      idempotencyKey: `outline-${testId}-failed`, providerFactory: () => ({ generate: async () => ({ text: "not valid outline JSON", finishReason: "STOP" }) }),
    }, { client: prisma }), { code: "INVALID_OUTLINE" });
    assert.equal((await prisma.articleWorkflowStage.findUnique({ where: { workflowRunId_stage: { workflowRunId: workflow.id, stage: "OUTLINE" } } })).status, "PENDING", "A failed model response must release the stage lock safely.");
    await prisma.articleWorkflowStage.update({ where: { workflowRunId_stage: { workflowRunId: workflow.id, stage: "OUTLINE" } }, data: { status: "RUNNING", startedAt: new Date() } });
    await assert.rejects(recoverStage3Outline({ workflowRunId: workflow.id, ownerId, generationStopped: false }, { client: prisma }), { code: "RECOVERY_CONFIRMATION_REQUIRED" });
    await recoverStage3Outline({ workflowRunId: workflow.id, ownerId, generationStopped: true }, { client: prisma });
    assert.equal((await prisma.articleWorkflowStage.findUnique({ where: { workflowRunId_stage: { workflowRunId: workflow.id, stage: "OUTLINE" } } })).status, "PENDING", "Confirmed recovery must release an interrupted outline operation.");
    const generatedOutline = await generateStage3Outline({
      workflowRunId: workflow.id, ownerId, expectedVersion: 0, expectedHash: null,
      idempotencyKey: `outline-${testId}-1`, providerFactory: outlineProviderFactory,
    }, { client: prisma });
    assert.equal(generatedOutline.outline.version, 1);
    const duplicateOutline = await generateStage3Outline({
      workflowRunId: workflow.id, ownerId, expectedVersion: 0, expectedHash: null,
      idempotencyKey: `outline-${testId}-1`, providerFactory: outlineProviderFactory,
    }, { client: prisma });
    assert.equal(duplicateOutline.outline.version, 1);
    assert.equal(outlineCalls, 1, "An idempotent retry must not call the AI provider twice.");
    const persistedOutline = await getStage3Outline({ workflowRunId: workflow.id, ownerId }, { client: prisma });
    assert.equal(persistedOutline.outline.outline.h1, "Integration test outline");
    assert.equal(persistedOutline.outline.inputEvidenceVersion, revisedEvidence.evidence.version);

    const edited = structuredClone(persistedOutline.outline.outline);
    edited.metaTitle = "Manually edited SEO title";
    const savedEdit = await saveStage3Outline({
      workflowRunId: workflow.id, ownerId, expectedVersion: 1, expectedHash: generatedOutline.outline.contentSha256,
      idempotencyKey: `outline-${testId}-edit`, outline: edited,
    }, { client: prisma });
    assert.equal(savedEdit.outline.version, 2);
    assert.equal(savedEdit.outline.outline.metaTitle, "Manually edited SEO title");
    const revisedOutline = await generateStage3Outline({
      workflowRunId: workflow.id, ownerId, expectedVersion: 2, expectedHash: savedEdit.outline.contentSha256,
      idempotencyKey: `outline-${testId}-revision`, revisionInstruction: "Improve the topic headings without adding unsupported facts.",
      providerFactory: outlineProviderFactory,
    }, { client: prisma });
    assert.equal(revisedOutline.outline.version, 3);
    assert.equal(outlineCalls, 2);
    await assert.rejects(approveStage3Outline({
      workflowRunId: workflow.id, ownerId, outlineVersion: 1, outlineHash: generatedOutline.outline.contentSha256,
    }, { client: prisma }), { code: "OUTLINE_VERSION_MISMATCH" });
    const outlineApprovalRun = await approveStage3Outline({
      workflowRunId: workflow.id, ownerId, outlineVersion: 3, outlineHash: revisedOutline.outline.contentSha256,
    }, { client: prisma });
    assert.equal(outlineApprovalRun.currentStage, "DRAFT");
    assert.equal(outlineApprovalRun.stages.find((stage) => stage.stage === "OUTLINE").status, "COMPLETED");
    const duplicateOutlineApproval = await approveStage3Outline({
      workflowRunId: workflow.id, ownerId, outlineVersion: 3, outlineHash: revisedOutline.outline.contentSha256,
    }, { client: prisma });
    assert.equal(duplicateOutlineApproval.currentStage, "DRAFT");
    const restoredOutline = await getStage3Outline({ workflowRunId: workflow.id, ownerId }, { client: prisma });
    assert.equal(restoredOutline.outline.version, 3);
    assert.equal(restoredOutline.approval.outlineHash, revisedOutline.outline.contentSha256);
    assert.equal(restoredOutline.history.length, 3);

    const verifiedParagraph = { text: "A verified statement retained for this integration test.", claimIds: ["verified-stage4-claim"] };
    const faqParagraph = { text: "The test source text was checked for this integration workflow.", claimIds: [] };
    const approvedOutline = revisedOutline.outline.outline;
    const makeDraftOutput = (version) => ({
      title: approvedOutline.h1, metaTitle: approvedOutline.metaTitle, metaDescription: approvedOutline.metaDescription,
      introduction: [{ ...verifiedParagraph, text: `${verifiedParagraph.text} Draft provider version ${version}.` }],
      sections: approvedOutline.sections.map((section) => ({ h2: section.h2, lead: [verifiedParagraph], subsections: section.h3.map((h3) => ({ h3, paragraphs: [verifiedParagraph] })), closing: [] })),
      faqs: approvedOutline.faqs.map((faq) => ({ question: faq.question, answer: [faqParagraph] })),
      conclusion: [verifiedParagraph], cta: approvedOutline.cta,
    });
    let draftProviderCalls = 0;
    const draftProviderFactory = () => ({ generate: async ({ systemInstruction }) => {
      draftProviderCalls += 1;
      assert.equal(systemInstruction, (await prisma.articleWorkflowRun.findUnique({ where: { id: workflow.id }, include: { promptVersion: true } })).promptVersion.originalInstructions, "Stage 4 must pass the pinned existing article-writing prompt unchanged.");
      return { text: JSON.stringify(makeDraftOutput(draftProviderCalls)), finishReason: "STOP" };
    } });
    await assert.rejects(generateStage4Draft({ workflowRunId: workflow.id, ownerId, expectedVersion: 0, expectedHash: null, revisionInstruction: "", idempotencyKey: `draft-${testId}-bad` }, { client: prisma, providerFactory: () => ({ generate: async () => ({ text: "not JSON", finishReason: "STOP" }) }) }), { code: "INVALID_DRAFT_OUTPUT" });
    assert.equal((await prisma.articleWorkflowStage.findUnique({ where: { workflowRunId_stage: { workflowRunId: workflow.id, stage: "DRAFT" } } })).status, "PENDING");
    await prisma.articleWorkflowStage.update({ where: { workflowRunId_stage: { workflowRunId: workflow.id, stage: "DRAFT" } }, data: { status: "RUNNING", startedAt: new Date() } });
    await recoverStage4Draft({ workflowRunId: workflow.id, ownerId, generationStopped: true }, { client: prisma });
    const generatedDraft = await generateStage4Draft({ workflowRunId: workflow.id, ownerId, expectedVersion: 0, expectedHash: null, revisionInstruction: "", idempotencyKey: `draft-${testId}-1` }, { client: prisma, providerFactory: draftProviderFactory });
    assert.equal(generatedDraft.draft.version, 1);
    assert.ok(generatedDraft.draft.sources.some((entry) => entry.evidenceSource.sourceKey === "source-a"));
    const duplicateGeneratedDraft = await generateStage4Draft({ workflowRunId: workflow.id, ownerId, expectedVersion: 0, expectedHash: null, revisionInstruction: "", idempotencyKey: `draft-${testId}-1` }, { client: prisma, providerFactory: draftProviderFactory });
    assert.equal(duplicateGeneratedDraft.draft.version, 1);
    assert.equal(draftProviderCalls, 1, "An idempotent retry must not make a second provider call.");
    const savedDraft = await getStage4Draft({ workflowRunId: workflow.id, ownerId }, { client: prisma });
    assert.equal(savedDraft.draft.markdown, generatedDraft.draft.markdown);
    assert.equal(savedDraft.inputs.outline.version, 3);
    const revisedDraft = await generateStage4Draft({ workflowRunId: workflow.id, ownerId, expectedVersion: 1, expectedHash: generatedDraft.draft.contentSha256, revisionInstruction: "Clarify the checked statement.", idempotencyKey: `draft-${testId}-revision` }, { client: prisma, providerFactory: draftProviderFactory });
    assert.equal(revisedDraft.draft.version, 2);
    assert.notEqual(revisedDraft.draft.contentSha256, generatedDraft.draft.contentSha256);
    const editedMarkdown = `${revisedDraft.draft.markdown}\n\nAn editorial clarification.`;
    const editedDraft = await saveStage4DraftEdit({ workflowRunId: workflow.id, ownerId, expectedVersion: 2, expectedHash: revisedDraft.draft.contentSha256, markdown: editedMarkdown, idempotencyKey: `draft-${testId}-edit` }, { client: prisma });
    assert.equal(editedDraft.draft.version, 3);
    assert.notEqual(editedDraft.draft.contentSha256, revisedDraft.draft.contentSha256);
    await assert.rejects(approveStage4Draft({ workflowRunId: workflow.id, ownerId, draftVersion: 2, draftHash: revisedDraft.draft.contentSha256 }, { client: prisma }), { code: "DRAFT_VERSION_MISMATCH" });
    const advanced = await approveStage4Draft({ workflowRunId: workflow.id, ownerId, draftVersion: 3, draftHash: editedDraft.draft.contentSha256 }, { client: prisma });
    assert.equal(advanced.currentStage, "VALIDATION");
    const restoredDraft = await getStage4Draft({ workflowRunId: workflow.id, ownerId }, { client: prisma });
    assert.equal(restoredDraft.draft.version, 3);
    assert.equal(restoredDraft.approval.draftHash, editedDraft.draft.contentSha256);
    assert.equal(restoredDraft.history.length, 3);

    await assert.rejects(runStage5Validation({ workflowRunId: workflow.id, ownerId: "not-the-owner", idempotencyKey: `validation-${testId}-wrong-owner` }, { client: prisma }), { code: "WORKFLOW_NOT_FOUND" });
    const validationKey = `validation-${testId}-1`;
    const validation = await runStage5Validation({ workflowRunId: workflow.id, ownerId, idempotencyKey: validationKey }, { client: prisma });
    assert.equal(validation.report.version, 1);
    assert.equal(validation.report.draftVersion, 3);
    assert.equal(validation.report.draftHash, editedDraft.draft.contentSha256);
    assert.equal(validation.report.report.summary.passed + validation.report.report.summary.failed + validation.report.report.summary.unverified, validation.report.report.checks.length);
    assert.ok(validation.report.report.checks.some((item) => item.status === "UNVERIFIED"), "semantic claims cannot become automatic passes");
    const duplicateValidation = await runStage5Validation({ workflowRunId: workflow.id, ownerId, idempotencyKey: validationKey }, { client: prisma });
    assert.equal(duplicateValidation.report.id, validation.report.id);
    const restoredValidation = await getStage5Validation({ workflowRunId: workflow.id, ownerId }, { client: prisma });
    assert.equal(restoredValidation.report.reportHash, validation.report.reportHash);
    assert.equal(restoredValidation.history.length, 1);
    await assert.rejects(decideStage5Validation({ workflowRunId: workflow.id, ownerId, reportVersion: 1, reportHash: "f".repeat(64) }, { client: prisma }), { code: "VALIDATION_REPORT_STALE" });
    const validationAdvanced = await decideStage5Validation({ workflowRunId: workflow.id, ownerId, reportVersion: 1, reportHash: validation.report.reportHash }, { client: prisma });
    assert.equal(validationAdvanced.currentStage, "REVISION");
    assert.equal((await decideStage5Validation({ workflowRunId: workflow.id, ownerId, reportVersion: 1, reportHash: validation.report.reportHash }, { client: prisma })).currentStage, "REVISION", "a duplicate decision retry is idempotent after advancement");
    const restoredAfterDecision = await getStage5Validation({ workflowRunId: workflow.id, ownerId }, { client: prisma });
    assert.equal(restoredAfterDecision.decision.reportHash, validation.report.reportHash);
    assert.equal((await runStage5Validation({ workflowRunId: workflow.id, ownerId, idempotencyKey: validationKey }, { client: prisma })).report.id, validation.report.id, "retry after transition returns the persisted report");
  } finally {
    if (workflowRunId) {
      const reports = await prisma.articleWorkflowValidationReport.findMany({ where: { workflowRunId }, select: { id: true } });
      if (reports.length) {
        await prisma.workflowValidationDecision.deleteMany({ where: { workflowRunId } });
        await prisma.articleWorkflowValidationReport.deleteMany({ where: { workflowRunId } });
      }
    }
    if (ownerId) await prisma.user.deleteMany({ where: { id: ownerId } });
  }
});
