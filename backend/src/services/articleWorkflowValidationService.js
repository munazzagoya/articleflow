import { createHash } from "node:crypto";
import { prisma } from "../db/prisma.js";
import { validateGeneratedArticle } from "./articleValidationService.js";

const HASH_RE = /^[a-f0-9]{64}$/i;
const sha = (value) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");

export class ValidationWorkflowError extends Error {
  constructor(code, message, httpStatus = 409) { super(message); this.name = "ValidationWorkflowError"; this.code = code; this.httpStatus = httpStatus; }
}
const fail = (code, message, httpStatus = 409) => { throw new ValidationWorkflowError(code, message, httpStatus); };
const keyCheck = (key) => {
  if (typeof key !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(key)) fail("INVALID_IDEMPOTENCY_KEY", "Provide a valid Idempotency-Key header.", 400);
  return key;
};

function check(requirement, status, explanation, evidence = null, correction = null) {
  return { requirement, status, explanation, evidence, recommendedCorrection: correction };
}

export function buildStage5Checks({ draft, draftArtifact, outline, evidence, sources, promptInstructions, objectiveReport }) {
  const checks = objectiveReport.checks.map((item) => ({
    requirement: item.requirement,
    status: item.status.toUpperCase(),
    explanation: item.details,
    evidence: null,
    recommendedCorrection: item.status === "failed" ? "Edit the article to satisfy the pinned editorial requirement, then run validation again." : null,
  }));
  const body = draft.markdown.replace(/^---[\s\S]*?---\s*/m, "");
  const metaTitle = draft.metadata?.metaTitle ?? "";
  const metaDescription = draft.metadata?.metaDescription ?? "";
  const headings = [...body.matchAll(/^(#{1,6})\s+(.+)$/gm)].map((m) => ({ level: m[1].length, text: m[2].trim() }));
  const h1 = headings.filter((h) => h.level === 1);
  checks.push(check("SEO title and meta description", metaTitle.length > 0 && metaTitle.length <= 70 && metaDescription.length > 0 && metaDescription.length <= 180 ? "PASSED" : "FAILED",
    `Meta title: ${metaTitle.length} characters; meta description: ${metaDescription.length} characters.`, { metaTitle, metaDescription }, "Edit the title (max 70 characters) and description (max 180 characters)."));
  const hierarchyValid = headings.every((heading, index) => heading.level >= 1 && heading.level <= 3 && (index === 0 ? heading.level === 1 : heading.level > 1 && heading.level <= headings[index - 1].level + 1));
  checks.push(check("Article heading hierarchy", h1.length === 1 && headings[0]?.level === 1 && hierarchyValid ? "PASSED" : "FAILED",
    `Found ${h1.length} H1 and ${headings.length} total headings; only properly nested H1/H2/H3 levels are accepted.`, headings, "Use one H1 followed by correctly nested H2/H3 headings without skipped levels."));
  const expectedSections = (outline.sections ?? []).map((s) => s.h2);
  const actualH2 = headings.filter((h) => h.level === 2).map((h) => h.text);
  const bodyH2 = actualH2.filter((title) => !/^(?:conclusion|frequently asked questions|faqs?|sources)\b/i.test(title));
  const coverage = expectedSections.every((title, i) => bodyH2[i] === title) && bodyH2.length === expectedSections.length;
  checks.push(check("Approved outline coverage", coverage ? "PASSED" : "FAILED", coverage ? "All approved body H2 sections appear in order." : `Expected ${expectedSections.length} approved body H2 sections; found ${bodyH2.length}.`, { expected: expectedSections, actual: bodyH2 }, "Restore missing or reordered approved outline sections."));
  checks.push(check("Search intent alignment", "UNVERIFIED", `The approved outline records search intent as: ${outline.searchIntent}. Semantic alignment requires editorial review.`, { searchIntent: outline.searchIntent }, "Review whether the article answers the intended searcher's need."));
  const paras = body.split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter((p) => p && !/^#{1,6}\s/.test(p) && !/^\[S\d+\]/.test(p));
  const longParas = paras.filter((p) => p.split(/\s+/).length > 150);
  checks.push(check("Readability and paragraph structure", longParas.length ? "FAILED" : "PASSED", `${paras.length} prose blocks; ${longParas.length} exceed 150 words.`, { longParagraphCount: longParas.length }, "Split long paragraphs and review reading level manually."));
  const normalized = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  const normalizedParagraphs = paras.map(normalized).filter(Boolean);
  const duplicates = normalizedParagraphs.filter((p, i) => normalizedParagraphs.indexOf(p) !== i);
  checks.push(check("Repeated or duplicate paragraphs", duplicates.length ? "FAILED" : "PASSED", `${duplicates.length} exact repeated prose block(s) found.`, { repeatedBlocks: duplicates.length }, "Remove or consolidate repeated paragraphs."));
  const primary = String(outline.primaryKeyword ?? "").toLowerCase();
  const primaryCount = primary ? (body.toLowerCase().match(new RegExp(primary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) ?? []).length : 0;
  checks.push(check("Primary keyword usage", primaryCount > 0 ? "PASSED" : "FAILED", `The approved primary keyword appears ${primaryCount} time(s).`, { keyword: outline.primaryKeyword, occurrences: primaryCount }, "Include the primary keyword naturally in relevant article sections."));
  checks.push(check("Related keyword suggestions", "UNVERIFIED", "Keyword relevance and natural usage require editorial review; search-volume data was not fetched.", { secondaryKeywords: outline.secondaryKeywords ?? [], semanticKeywords: outline.semanticKeywords ?? [] }, "Review relevance and avoid forced repetition."));
  const supportedClaimIds = new Set((evidence.claims ?? []).filter((claim) => claim.status === "VERIFIED").map((claim) => claim.id));
  const citedLabels = [...draft.markdown.matchAll(/\[(S\d+)\]/g)].map((m) => m[1]);
  const metadataCitations = draft.metadata?.citations ?? [];
  const citationByLabel = new Map(metadataCitations.map((citation) => [citation.label, citation]));
  const linkedSourceKeys = new Set((draftArtifact.sources ?? []).map((entry) => entry.evidenceSource?.sourceKey).filter(Boolean));
  const unknownRefs = citedLabels.filter((label) => !citationByLabel.has(label) || !linkedSourceKeys.has(citationByLabel.get(label)?.sourceKey));
  const linkedSourceIds = new Set((draftArtifact.sources ?? []).map((entry) => entry.evidenceSourceId));
  const actualSources = sources.filter((source) => linkedSourceIds.has(source.id));
  checks.push(check("Evidence and citation references", unknownRefs.length ? "FAILED" : "PASSED", `${citedLabels.length} source citation reference(s) found; ${unknownRefs.length} do not match a source linked to the approved draft.`, { citationLabels: citedLabels, unknownLabels: unknownRefs, linkedSources: actualSources.map((s) => ({ sourceKey: s.sourceKey, title: s.title })) }, "Remove unsupported references and link citations to sources in the approved evidence artifact."));
  checks.push(check("Factual claim support", "UNVERIFIED", "Stage 4 restricts cited claim IDs to approved VERIFIED claims, but this validator does not independently establish the truth of prose statements.", { verifiedClaimCount: supportedClaimIds.size, linkedSourceCount: actualSources.length }, "Review factual statements against the linked source passages and mark unsupported claims for revision."));
  const markdownUrls = [...draft.markdown.matchAll(/https?:\/\/[^\s)\]>]+/g)].map((m) => m[0].replace(/[.,;]+$/, ""));
  const storedUrls = new Set(sources.map((source) => source.sourceUrl).filter(Boolean));
  const unmatched = markdownUrls.filter((url) => !storedUrls.has(url));
  checks.push(check("Source links and retrieval", unmatched.length ? "UNVERIFIED" : "UNVERIFIED", `${markdownUrls.length} URL(s) found; ${unmatched.length} are not exact matches for stored evidence-source URLs. Link reachability and current content were not fetched.`, { urls: markdownUrls, unmatched }, "Check each source URL manually and confirm it still supports the cited claim."));
  const hasConclusion = headings.some((h) => /conclusion/i.test(h.text));
  checks.push(check("Conclusion and call to action", hasConclusion && /\*\*Next step:\*\*/i.test(body) ? "PASSED" : "FAILED", `Conclusion heading: ${hasConclusion ? "present" : "missing"}; CTA marker: ${/\*\*Next step:\*\*/i.test(body) ? "present" : "missing"}.`, null, "Restore the conclusion and explicit next step from the approved outline."));
  const requiresFaq = Array.isArray(outline.faqs) && outline.faqs.length > 0;
  const faqCount = (body.match(/^#{3,6}\s+.+\?\s*$/gm) ?? []).length;
  checks.push(check("FAQ coverage", !requiresFaq || faqCount >= outline.faqs.length ? "PASSED" : "FAILED", `${faqCount} question headings found; ${outline.faqs?.length ?? 0} approved FAQ(s) expected.`, { expected: outline.faqs?.length ?? 0, actual: faqCount }, "Add the FAQs from the approved outline with evidence-supported answers."));
  const promptChecksExecuted = objectiveReport.validationExecuted !== false && objectiveReport.checks.length > 0;
  checks.push(check("Pinned editorial prompt", promptChecksExecuted ? "PASSED" : "UNVERIFIED", promptChecksExecuted ? `Evaluated ${objectiveReport.checks.length} objective checks against prompt version ${draftArtifact.promptVersionId}; see individual results above.` : "The pinned editorial prompt could not be evaluated by the objective validator.", { promptVersionId: draftArtifact.promptVersionId, originalInstructionsSha256: sha(promptInstructions) }, promptChecksExecuted ? null : "Review the stored prompt format and rerun validation."));
  checks.push(check("Editorial completeness", "UNVERIFIED", "Completeness beyond the objective checks and structure requires human editorial review.", { outlineSectionCount: expectedSections.length, draftWordCount: draft.metadata?.wordCount ?? null }, "Review clarity, usefulness, tone, and completeness against the approved outline."));
  const summary = Object.fromEntries(["PASSED", "FAILED", "UNVERIFIED"].map((status) => [status.toLowerCase(), checks.filter((entry) => entry.status === status).length]));
  return { draftVersion: draftArtifact.version, draftHash: draftArtifact.contentSha256, promptVersionId: draftArtifact.promptVersionId, checks, summary, overall: summary.failed ? "NEEDS_REVISION" : summary.unverified ? "REVIEW_REQUIRED" : "READY_FOR_REVIEW" };
}

async function loadContext(client, workflowRunId, ownerId, allowRevision = false) {
  const run = await client.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { promptVersion: true, stages: true } });
  if (!run) fail("WORKFLOW_NOT_FOUND", "Workflow was not found.", 404);
  if (run.status !== "ACTIVE" || (run.currentStage !== "VALIDATION" && !(allowRevision && run.currentStage === "REVISION"))) fail("VALIDATION_STAGE_NOT_CURRENT", "Validation review is only available after Stage 4 draft approval.");
  const draftArtifact = await client.articleWorkflowDraftArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" }, include: { sources: { include: { evidenceSource: true } } } });
  if (!draftArtifact) fail("APPROVED_DRAFT_REQUIRED", "An approved Stage 4 draft is required.");
  const [draftApproval, outline, evidence] = await Promise.all([
    client.workflowDraftApproval.findFirst({ where: { workflowRunId, draftVersion: draftArtifact.version, draftHash: draftArtifact.contentSha256 } }),
    client.articleWorkflowOutlineArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } }),
    client.articleWorkflowEvidenceArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" }, include: { sources: true } }),
  ]);
  const [outlineApproval, evidenceApproval] = await Promise.all([
    outline && client.workflowOutlineApproval.findFirst({ where: { workflowRunId, outlineVersion: outline.version, outlineHash: outline.contentSha256 } }),
    evidence && client.workflowEvidenceApproval.findFirst({ where: { workflowRunId, evidenceVersion: evidence.version, evidenceHash: evidence.contentSha256 } }),
  ]);
  if (!draftApproval || !outlineApproval || !evidenceApproval || !outline || !evidence || draftArtifact.promptVersionId !== run.promptVersionId || draftArtifact.inputOutlineVersion !== outline.version || draftArtifact.inputOutlineHash !== outline.contentSha256 || draftArtifact.inputEvidenceVersion !== evidence.version || draftArtifact.inputEvidenceHash !== evidence.contentSha256) fail("APPROVED_INPUTS_REQUIRED", "The approved draft must match the latest approved outline, evidence and pinned prompt.");
  return { run, draftArtifact, outline, evidence };
}

export async function getStage5Validation({ workflowRunId, ownerId }, { client = prisma } = {}) {
  const context = await loadContext(client, workflowRunId, ownerId, true);
  const [reports, stage] = await Promise.all([
    client.articleWorkflowValidationReport.findMany({ where: { workflowRunId }, orderBy: { version: "desc" } }),
    client.articleWorkflowStage.findFirst({ where: { workflowRunId, stage: "VALIDATION" } }),
  ]);
  const report = reports[0] ?? null;
  const decision = report && await client.workflowValidationDecision.findFirst({ where: { workflowRunId, reportVersion: report.version, reportHash: report.reportHash } });
  return { report, history: reports, decision, stage, inputs: { draftVersion: context.draftArtifact.version, draftHash: context.draftArtifact.contentSha256, outlineVersion: context.outline.version, evidenceVersion: context.evidence.version } };
}

export async function runStage5Validation({ workflowRunId, ownerId, idempotencyKey }, { client = prisma } = {}) {
  const key = keyCheck(idempotencyKey);
  const context = await loadContext(client, workflowRunId, ownerId, true);
  const requestHash = sha({ draftVersion: context.draftArtifact.version, draftHash: context.draftArtifact.contentSha256 });
  const prior = await client.articleWorkflowValidationReport.findFirst({ where: { workflowRunId, idempotencyKey: key } });
  if (prior) {
    if (prior.requestHash !== requestHash) fail("IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for a different validation input.");
    return { report: prior };
  }
  if (context.run.currentStage !== "VALIDATION") fail("VALIDATION_STAGE_NOT_CURRENT", "A new validation report can only be created at Stage 5.");
  const stage = await client.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "VALIDATION", status: "PENDING" }, data: { status: "RUNNING", startedAt: new Date() } });
  if (stage.count !== 1) fail("VALIDATION_OPERATION_IN_PROGRESS", "Validation is already running or requires recovery.");
  try {
    const inventory = await client.articleInventory.findMany({ select: { title: true, slug: true, url: true, status: true, snapshotDate: true } });
    const snapshots = inventory.map((item) => item.snapshotDate).filter(Boolean).sort((a, b) => b - a);
    const newest = snapshots[0];
    const ageDays = newest ? Math.floor((Date.now() - newest.getTime()) / 86400000) : null;
    let objectiveReport;
    try {
      objectiveReport = validateGeneratedArticle({ markdown: context.draftArtifact.markdown, promptInstructions: context.run.promptVersion.originalInstructions, inventory, inventoryFreshness: newest ? { snapshotDate: newest.toISOString().slice(0, 10), ageDays, refreshedWithinTwoWeeks: ageDays <= 14 } : null, researchReport: { available: false } });
      objectiveReport.validationExecuted = true;
    } catch (error) {
      objectiveReport = { validationExecuted: false, checks: [{ requirement: "Pinned editorial prompt rules", status: "unverified", details: `Objective validation could not run: ${error.message}` }], summary: { passed: 0, failed: 0, unverified: 1 } };
    }
    const reportBody = buildStage5Checks({ draft: context.draftArtifact, draftArtifact: context.draftArtifact, outline: context.outline.outline, evidence: context.evidence, sources: context.evidence.sources, promptInstructions: context.run.promptVersion.originalInstructions, objectiveReport });
    const result = await client.$transaction(async (tx) => {
      const latest = await tx.articleWorkflowDraftArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
      const approved = latest && await tx.workflowDraftApproval.findFirst({ where: { workflowRunId, draftVersion: latest.version, draftHash: latest.contentSha256 } });
      if (!approved || latest.id !== context.draftArtifact.id) fail("VALIDATION_DRAFT_STALE", "Draft approval changed while validation was running. Reload and retry.");
      const existing = await tx.articleWorkflowValidationReport.findFirst({ where: { workflowRunId, idempotencyKey: key } });
      if (existing) return existing;
      const version = (await tx.articleWorkflowValidationReport.count({ where: { workflowRunId } })) + 1;
      const reportHash = sha(reportBody);
      const created = await tx.articleWorkflowValidationReport.create({ data: { workflowRunId, version, draftArtifactId: context.draftArtifact.id, draftVersion: context.draftArtifact.version, draftHash: context.draftArtifact.contentSha256, promptVersionId: context.run.promptVersionId, inputOutlineVersion: context.draftArtifact.inputOutlineVersion, inputOutlineHash: context.draftArtifact.inputOutlineHash, inputEvidenceVersion: context.draftArtifact.inputEvidenceVersion, inputEvidenceHash: context.draftArtifact.inputEvidenceHash, idempotencyKey: key, requestHash, report: reportBody, reportHash } });
      await tx.articleWorkflowStage.update({ where: { workflowRunId_stage: { workflowRunId, stage: "VALIDATION" } }, data: { status: "PENDING", startedAt: null, completedAt: null, inputVersion: context.draftArtifact.version, outputVersion: version, artifactHash: reportHash } });
      return created;
    });
    return { report: result };
  } catch (error) {
    await client.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "VALIDATION", status: "RUNNING" }, data: { status: "PENDING", startedAt: null } }).catch(() => {});
    throw error;
  }
}

export async function recoverStage5Validation({ workflowRunId, ownerId, validationStopped }, { client = prisma } = {}) {
  if (validationStopped !== true) fail("RECOVERY_CONFIRMATION_REQUIRED", "Confirm the interrupted validation operation has stopped.", 400);
  await loadContext(client, workflowRunId, ownerId, true);
  await client.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "VALIDATION", status: "RUNNING" }, data: { status: "PENDING", startedAt: null } });
  return getStage5Validation({ workflowRunId, ownerId }, { client });
}

export async function decideStage5Validation({ workflowRunId, ownerId, reportVersion, reportHash }, { client = prisma } = {}) {
  if (!Number.isSafeInteger(reportVersion) || reportVersion < 1 || typeof reportHash !== "string" || !HASH_RE.test(reportHash)) fail("INVALID_VALIDATION_DECISION", "Decision requires the latest report version and SHA-256 hash.", 400);
  return client.$transaction(async (tx) => {
    const context = await loadContext(tx, workflowRunId, ownerId, true);
    const report = await tx.articleWorkflowValidationReport.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
    if (!report || report.version !== reportVersion || report.reportHash !== reportHash.toLowerCase() || report.draftArtifactId !== context.draftArtifact.id || report.draftHash !== context.draftArtifact.contentSha256) fail("VALIDATION_REPORT_STALE", "Review decision must match the latest report for the approved draft.");
    const duplicate = await tx.workflowValidationDecision.findFirst({ where: { workflowRunId, reportVersion, reportHash: report.reportHash } });
    if (duplicate) return tx.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true } });
    if (context.run.currentStage !== "VALIDATION") fail("VALIDATION_STAGE_NOT_CURRENT", "A new review decision can only be recorded at Stage 5.");
    const updated = await tx.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "VALIDATION", status: "PENDING" }, data: { status: "COMPLETED", startedAt: new Date(), completedAt: new Date(), inputVersion: report.draftVersion, outputVersion: report.version, artifactHash: report.reportHash } });
    if (updated.count !== 1) fail("VALIDATION_DECISION_CONFLICT", "Validation report stage is busy or already completed.");
    await tx.workflowValidationDecision.create({ data: { workflowRunId, reportId: report.id, approverId: ownerId, reportVersion, reportHash: report.reportHash, decision: "CONTINUE_TO_REVISION" } });
    return tx.articleWorkflowRun.update({ where: { id: workflowRunId }, data: { currentStage: "REVISION" }, include: { stages: true } });
  });
}
