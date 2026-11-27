import { createHash } from "node:crypto";
import { prisma } from "../db/prisma.js";
import { createCloudflareWorkersAiProvider } from "../providers/cloudflareWorkersAiProvider.js";

const hash = (value) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const HASH_RE = /^[a-f0-9]{64}$/i;
const PROMPT_NAME = "article-stage-3-outline";
const STAGE3_PROMPT = `You are ArticleFlow Stage 3. Return only valid JSON matching the requested outline structure. Create an SEO outline for the provided primary keyword. Factual key points and FAQ answer plans may cite only supplied evidence claims marked VERIFIED, and must include their exact claim IDs. Put every unsupported factual suggestion in unverifiedSuggestions with supportStatus UNSUPPORTED. Never invent evidence, sources, citation IDs, search metrics, or facts. Include keyword suggestions, intent, audience, H1, metadata, introduction plan, ordered H2/H3 sections, appropriate FAQs, conclusion, and CTA. Keywords and search intent are suggestions, not verified facts.`;

export class OutlineWorkflowError extends Error {
  constructor(code, message, httpStatus = 409) { super(message); this.name = "OutlineWorkflowError"; this.code = code; this.httpStatus = httpStatus; }
}
const fail = (code, message, status = 409) => { throw new OutlineWorkflowError(code, message, status); };
const ownedRun = async (client, id, ownerId) => {
  const run = await client.articleWorkflowRun.findFirst({ where: { id, ownerId }, include: { workflow: { include: { aiProvider: true } }, stages: true } });
  if (!run) fail("WORKFLOW_NOT_FOUND", "The workflow run was not found.", 404);
  return run;
};
function validateIdempotency(key) {
  if (typeof key !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(key)) fail("INVALID_IDEMPOTENCY_KEY", "Provide an Idempotency-Key header containing 8-128 safe characters.", 400);
  return key;
}
export function validateStage3Outline(value, keyword, verifiedIds) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_OUTLINE", "The model did not return a valid structured outline.", 502);
  const string = (key, max = 1000) => {
    if (typeof value[key] !== "string" || !value[key].trim() || value[key].length > max) fail("INVALID_OUTLINE", `Outline field ${key} is missing or invalid.`, 502);
  };
  for (const [key, max] of [["primaryKeyword", 200], ["searchIntent", 500], ["targetAudience", 1000], ["h1", 300], ["metaTitle", 70], ["metaDescription", 180], ["conclusion", 2000], ["cta", 1000]]) string(key, max);
  if (value.primaryKeyword.trim().toLowerCase() !== keyword.trim().toLowerCase()) fail("INVALID_OUTLINE", "The outline primary keyword must match the workflow topic.", 502);
  for (const key of ["secondaryKeywords", "semanticKeywords", "introductionPlan", "sections", "faqs", "unverifiedSuggestions"]) {
    if (!Array.isArray(value[key])) fail("INVALID_OUTLINE", `Outline field ${key} must be an array.`, 502);
  }
  if (value.secondaryKeywords.length > 30 || value.semanticKeywords.length > 30 || value.introductionPlan.length > 20 || value.faqs.length > 12 || value.unverifiedSuggestions.length > 30) fail("INVALID_OUTLINE", "The outline contains too many keyword, introduction, FAQ, or suggestion entries.", 502);
  if (value.introductionPlan.some((item) => typeof item !== "string" || !item.trim() || item.length > 1000)) fail("INVALID_OUTLINE", "Introduction plan items must be concise text.", 502);
  if (value.sections.length < 2 || value.sections.length > 20) fail("INVALID_OUTLINE", "The outline must contain 2-20 H2 sections.", 502);
  for (const [index, section] of value.sections.entries()) {
    if (!section || typeof section.h2 !== "string" || !section.h2.trim() || section.h2.length > 300 || (section.purpose !== undefined && (typeof section.purpose !== "string" || !section.purpose.trim() || section.purpose.length > 1000)) || !Array.isArray(section.h3) || section.h3.length > 12 || section.h3.some((heading) => typeof heading !== "string" || !heading.trim() || heading.length > 300) || !Array.isArray(section.keyPoints) || section.keyPoints.length > 20 || !Array.isArray(section.unverifiedSuggestions) || section.unverifiedSuggestions.length > 20) fail("INVALID_OUTLINE", `Outline section ${index + 1} is malformed.`, 502);
    for (const point of section.keyPoints) {
      if (!point || typeof point.text !== "string" || !point.text.trim() || point.text.length > 1200 || !Array.isArray(point.evidenceClaimIds) || !point.evidenceClaimIds.length || point.evidenceClaimIds.length > 10 || point.evidenceClaimIds.some((id) => !verifiedIds.has(id))) fail("UNSUPPORTED_OUTLINE_FACT", "Factual outline points must reference approved VERIFIED evidence claim IDs. Move unsupported suggestions to the unverifiedSuggestions field.", 502);
      point.supportStatus = "SUPPORTED_BY_APPROVED_EVIDENCE";
    }
    for (const suggestion of section.unverifiedSuggestions) if (!suggestion || typeof suggestion.text !== "string" || !suggestion.text.trim() || suggestion.text.length > 1200) fail("INVALID_OUTLINE", "Unverified section suggestions need concise text.", 502); else suggestion.supportStatus = "UNSUPPORTED";
  }
  for (const faq of value.faqs) {
    if (!faq || typeof faq.question !== "string" || !faq.question.trim() || faq.question.length > 400 || typeof faq.answerPlan !== "string" || !faq.answerPlan.trim() || faq.answerPlan.length > 1200 || !Array.isArray(faq.evidenceClaimIds) || faq.evidenceClaimIds.length > 10) fail("INVALID_OUTLINE", "FAQ entries must include a concise question, answer plan and evidenceClaimIds array.", 502);
    if (faq.evidenceClaimIds.some((id) => !verifiedIds.has(id))) { faq.supportStatus = "UNSUPPORTED"; faq.evidenceClaimIds = []; }
    else faq.supportStatus = faq.evidenceClaimIds.length ? "SUPPORTED_BY_APPROVED_EVIDENCE" : "UNSUPPORTED";
  }
  for (const suggestion of value.unverifiedSuggestions) if (!suggestion || typeof suggestion.text !== "string" || !suggestion.text.trim() || suggestion.text.length > 1200) fail("INVALID_OUTLINE", "Unverified suggestions need concise text.", 502); else suggestion.supportStatus = "UNSUPPORTED";
  for (const key of ["secondaryKeywords", "semanticKeywords"]) if (value[key].some((item) => typeof item !== "string" || !item.trim() || item.length > 200)) fail("INVALID_OUTLINE", `${key} must contain short text values.`, 502);
  return value;
}
async function context(client, workflowRunId, ownerId, allowDraft = false) {
  const run = await ownedRun(client, workflowRunId, ownerId);
  if (run.status !== "ACTIVE" || (run.currentStage !== "OUTLINE" && !(allowDraft && run.currentStage === "DRAFT"))) fail("OUTLINE_STAGE_NOT_CURRENT", "Outline review is only available after evidence approval at Stage 3.");
  const research = await client.articleWorkflowResearchArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
  const researchApproval = research && await client.workflowResearchApproval.findFirst({ where: { workflowRunId, approverId: ownerId, researchVersion: research.version, researchHash: research.contentSha256 } });
  const evidence = await client.articleWorkflowEvidenceArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
  const evidenceApproval = evidence && await client.workflowEvidenceApproval.findFirst({ where: { workflowRunId, approverId: ownerId, evidenceVersion: evidence.version, evidenceHash: evidence.contentSha256 }, include: { evidenceArtifact: { include: { sources: true } } } });
  if (!research || !researchApproval || !evidence || !evidenceApproval || evidence.inputResearchVersion !== research.version || evidence.inputResearchHash !== research.contentSha256) fail("APPROVED_EVIDENCE_REQUIRED", "Stage 3 requires the latest approved research and evidence versions.");
  return { run, research, evidence, sources: evidenceApproval.evidenceArtifact.sources };
}
async function getOrCreateStage3Prompt(client) {
  let prompt = await client.prompt.findFirst({ where: { name: PROMPT_NAME }, include: { versions: { orderBy: { version: "desc" }, take: 1 } } });
  if (prompt?.versions?.[0]) return prompt.versions[0];
  if (!prompt) prompt = await client.prompt.create({ data: { name: PROMPT_NAME, description: "Independent versioned prompt for SEO outline generation.", status: "DRAFT" } });
  const version = await client.promptVersion.create({ data: { promptId: prompt.id, version: 1, originalInstructions: STAGE3_PROMPT, generationSettings: { temperature: 0.2, maxOutputTokens: 6000 }, sourceDocumentMetadata: { kind: "articleflow-stage-prompt", stage: 3, version: 1 }, sourceDocumentSha256: hash(STAGE3_PROMPT) } });
  return version;
}
function unpackModelJson(text) {
  if (typeof text !== "string" || !text.trim()) fail("INVALID_OUTLINE", "The configured model returned an empty outline.", 502);
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(cleaned); } catch { fail("INVALID_OUTLINE", "The configured model could not produce valid outline JSON. Check the selected model and retry.", 502); }
}
export async function getStage3Outline({ workflowRunId, ownerId }, { client = prisma } = {}) {
  const { evidence, sources } = await context(client, workflowRunId, ownerId, true);
  const [artifact, history, stage] = await Promise.all([
    client.articleWorkflowOutlineArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } }),
    client.articleWorkflowOutlineArtifact.findMany({ where: { workflowRunId }, orderBy: { version: "desc" }, select: { version: true, contentSha256: true, createdAt: true } }),
    client.articleWorkflowStage.findFirst({ where: { workflowRunId, stage: "OUTLINE" } }),
  ]);
  const approval = artifact && await client.workflowOutlineApproval.findFirst({ where: { workflowRunId, outlineVersion: artifact.version, outlineHash: artifact.contentSha256 } });
  const sourceByKey = new Map(sources.map((source) => [source.sourceKey, source]));
  const supportingEvidence = evidence.claims.map((claim) => ({
    id: claim.id, text: claim.text, status: claim.status, reviewNote: claim.reviewNote,
    sourceRefs: (claim.sourceRefs ?? []).map((ref) => {
      const source = sourceByKey.get(ref.sourceKey);
      return { sourceKey: ref.sourceKey, quote: ref.quote, title: source?.title ?? null, sourceUrl: source?.sourceUrl ?? null };
    }),
  }));
  return { outline: artifact, history, approval, stage, supportingEvidence };
}
async function persistOutline({ client, workflowRunId, ownerId, expectedVersion, expectedHash, idempotencyKey, inputOutline, promptVersionId, requestHash }) {
  return client.$transaction(async (tx) => {
    const run = await ownedRun(tx, workflowRunId, ownerId);
    if (run.currentStage !== "OUTLINE" || run.status !== "ACTIVE") fail("OUTLINE_STAGE_NOT_CURRENT", "Outline cannot be changed outside Stage 3.");
    const stage = await tx.articleWorkflowStage.findFirst({ where: { workflowRunId, stage: "OUTLINE" } });
    if (!stage || stage.status !== "RUNNING") fail("OUTLINE_REQUEST_CONFLICT", "Another outline operation is running, or Stage 3 is not ready.");
    const latest = await tx.articleWorkflowOutlineArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
    if ((latest?.version ?? 0) !== expectedVersion || (latest?.contentSha256 ?? null) !== expectedHash) fail("OUTLINE_VERSION_CONFLICT", "The outline changed. Reload before saving this version.");
    const approvedEvidence = await tx.articleWorkflowEvidenceArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
    const approved = approvedEvidence && await tx.workflowEvidenceApproval.findFirst({ where: { workflowRunId, evidenceVersion: approvedEvidence.version, evidenceHash: approvedEvidence.contentSha256 } });
    if (!approved) fail("APPROVED_EVIDENCE_REQUIRED", "The latest evidence must remain approved to save an outline.");
    const duplicate = await tx.articleWorkflowOutlineArtifact.findFirst({ where: { workflowRunId, idempotencyKey } });
    if (duplicate) {
      if (duplicate.requestHash !== requestHash) fail("IDEMPOTENCY_KEY_REUSED", "This idempotency key was already used for another outline request.");
      return duplicate;
    }
    const version = expectedVersion + 1;
    const created = await tx.articleWorkflowOutlineArtifact.create({ data: { workflowRunId, version, inputResearchVersion: approvedEvidence.inputResearchVersion, inputResearchHash: approvedEvidence.inputResearchHash, inputEvidenceVersion: approvedEvidence.version, inputEvidenceHash: approvedEvidence.contentSha256, promptVersionId, idempotencyKey, requestHash, outline: inputOutline, contentSha256: hash(inputOutline) } });
    await tx.articleWorkflowStage.update({ where: { workflowRunId_stage: { workflowRunId, stage: "OUTLINE" } }, data: { status: "PENDING", startedAt: null } });
    return created;
  });
}
export async function saveStage3Outline({ workflowRunId, ownerId, expectedVersion, expectedHash, idempotencyKey: rawKey, outline: rawOutline }, { client = prisma } = {}) {
  const key = validateIdempotency(rawKey);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || (expectedVersion === 0 ? expectedHash !== null : typeof expectedHash !== "string" || !HASH_RE.test(expectedHash))) fail("INVALID_OUTLINE_VERSION", "Expected outline version and hash are required.", 400);
  const { run, evidence, research } = await context(client, workflowRunId, ownerId);
  const current = await client.articleWorkflowOutlineArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
  if ((current?.version ?? 0) !== expectedVersion || (current?.contentSha256 ?? null) !== expectedHash) fail("OUTLINE_VERSION_CONFLICT", "The outline changed. Reload before saving.");
  const verifiedIds = new Set(evidence.claims.filter((claim) => claim.status === "VERIFIED").map((claim) => claim.id));
  const outline = validateStage3Outline(structuredClone(rawOutline), run.keyword, verifiedIds);
  const prompt = await getOrCreateStage3Prompt(client);
  const requestHash = hash({ expectedVersion, expectedHash, outline });
  const prior = await client.articleWorkflowOutlineArtifact.findFirst({ where: { workflowRunId, idempotencyKey: key } });
  if (prior) { if (prior.requestHash !== requestHash) fail("IDEMPOTENCY_KEY_REUSED", "This idempotency key was already used for another outline request."); return { outline: prior, replayed: true }; }
  const latest = await client.articleWorkflowOutlineArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
  if ((latest?.version ?? 0) !== expectedVersion || (latest?.contentSha256 ?? null) !== expectedHash) fail("OUTLINE_VERSION_CONFLICT", "The outline changed. Reload before saving.");
  const lock = await client.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "OUTLINE", status: "PENDING", workflowRun: { ownerId, status: "ACTIVE", currentStage: "OUTLINE" } }, data: { status: "RUNNING", startedAt: new Date() } });
  if (lock.count !== 1) fail("OUTLINE_REQUEST_CONFLICT", "Another outline operation is running.");
  try { const saved = await persistOutline({ client, workflowRunId, ownerId, expectedVersion, expectedHash, idempotencyKey: key, inputOutline: outline, promptVersionId: prompt.id, requestHash }); return { outline: saved, workflow: await client.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true } }) }; }
  catch (error) { await client.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "OUTLINE", status: "RUNNING", workflowRun: { ownerId, currentStage: "OUTLINE" } }, data: { status: "PENDING", startedAt: null } }); throw error; }
}
export async function generateStage3Outline({ workflowRunId, ownerId, expectedVersion = 0, expectedHash = null, idempotencyKey: rawKey, revisionInstruction = "", providerFactory = createCloudflareWorkersAiProvider }, { client = prisma } = {}) {
  const key = validateIdempotency(rawKey);
  const { run, research, evidence, sources } = await context(client, workflowRunId, ownerId);
  if (typeof revisionInstruction !== "string" || revisionInstruction.length > 4000) fail("INVALID_REVISION_INSTRUCTION", "Revision instructions must be 1-4,000 characters.", 400);
  const prompt = await getOrCreateStage3Prompt(client);
  const requestHash = hash({ expectedVersion, expectedHash, revisionInstruction: revisionInstruction.trim(), evidenceVersion: evidence.version, evidenceHash: evidence.contentSha256 });
  const prior = await client.articleWorkflowOutlineArtifact.findFirst({ where: { workflowRunId, idempotencyKey: key } });
  if (prior) { if (prior.requestHash !== requestHash) fail("IDEMPOTENCY_KEY_REUSED", "This idempotency key was already used for another outline request."); return { outline: prior, replayed: true }; }
  const latest = await client.articleWorkflowOutlineArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
  if ((latest?.version ?? 0) !== expectedVersion || (latest?.contentSha256 ?? null) !== expectedHash) fail("OUTLINE_VERSION_CONFLICT", "The outline changed. Reload before generating a new version.");
  const providerRecord = run.workflow.aiProvider;
  if (!providerRecord?.enabled || providerRecord.identifier !== "cloudflare-workers-ai") fail("AI_PROVIDER_UNAVAILABLE", "Cloudflare Workers AI is not enabled for this workflow.", 503);
  const settings = await client.applicationSettings.findUnique({ where: { id: "singleton" } });
  const model = settings?.defaultModel || providerRecord.modelConfigurationMetadata?.modelId;
  const limits = run.workflow.generationLimits;
  if (typeof model !== "string" || !model.trim() || !Number.isInteger(limits?.maxOutputTokens) || limits.maxOutputTokens < 1 || !Number.isInteger(limits?.timeoutMs) || limits.timeoutMs < 1000) fail("AI_CONFIGURATION_INVALID", "The configured model or generation limits are invalid.", 503);
  const verified = evidence.claims.filter((claim) => claim.status === "VERIFIED");
  const lock = await client.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "OUTLINE", status: "PENDING", workflowRun: { ownerId, status: "ACTIVE", currentStage: "OUTLINE" } }, data: { status: "RUNNING", startedAt: new Date() } });
  if (lock.count !== 1) fail("OUTLINE_REQUEST_CONFLICT", "Another outline operation is running, or Stage 3 is not ready.");
  try {
    const currentContext = await context(client, workflowRunId, ownerId);
    if (currentContext.evidence.version !== evidence.version || currentContext.evidence.contentSha256 !== evidence.contentSha256) fail("EVIDENCE_VERSION_CONFLICT", "Approved evidence changed while the outline was being prepared.");
    const provider = providerFactory();
    const generated = await provider.generate({ model, systemInstruction: prompt.originalInstructions, maxOutputTokens: Math.min(limits.maxOutputTokens, 6000), timeoutMs: limits.timeoutMs, temperature: 0.2, contents: JSON.stringify({ keyword: run.keyword, approvedResearch: { version: research.version, text: research.content }, approvedEvidence: { version: evidence.version, hash: evidence.contentSha256, verifiedClaims: verified.map(({ id, text, sourceRefs }) => ({ id, text, sourceRefs })), excludedClaims: evidence.claims.filter((claim) => claim.status !== "VERIFIED").map(({ id, text, status }) => ({ id, text, status })), sources: sources.map(({ sourceKey, title, sourceUrl, content }) => ({ sourceKey, title, sourceUrl, content: content.slice(0, 12000) })) }, currentOutline: latest?.outline ?? null, revisionInstruction: revisionInstruction.trim(), requiredStructure: { primaryKeyword: "string", secondaryKeywords: ["string"], semanticKeywords: ["string"], searchIntent: "string", targetAudience: "string", h1: "string", metaTitle: "string (<=70 chars)", metaDescription: "string (<=180 chars)", introductionPlan: ["string"], sections: [{ h2: "string", h3: ["string"], keyPoints: [{ text: "string", evidenceClaimIds: ["verified claim ID"] }], unverifiedSuggestions: [{ text: "string" }] }], faqs: [{ question: "string", answerPlan: "string", evidenceClaimIds: ["verified claim IDs"] }], conclusion: "string", cta: "string", unverifiedSuggestions: [{ text: "string" }] } }) });
    const finish = String(generated?.finishReason ?? "").toUpperCase();
    if (!generated?.text?.trim() || /MAX_TOKENS|SAFETY|PROHIBITED|BLOCKLIST|RECITATION/.test(finish)) fail("INCOMPLETE_OUTLINE", "The AI provider returned an incomplete outline. Retry after checking the configured model.", 502);
    const outline = validateStage3Outline(unpackModelJson(generated.text), run.keyword, new Set(verified.map((claim) => claim.id)));
    const saved = await persistOutline({ client, workflowRunId, ownerId, expectedVersion, expectedHash, idempotencyKey: key, inputOutline: outline, promptVersionId: prompt.id, requestHash });
    return { outline: saved, workflow: await client.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true } }) };
  } catch (error) {
    await client.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "OUTLINE", status: "RUNNING", workflowRun: { ownerId, currentStage: "OUTLINE" } }, data: { status: "PENDING", startedAt: null } });
    throw error;
  }
}
export async function recoverStage3Outline({ workflowRunId, ownerId, generationStopped }, { client = prisma } = {}) {
  if (generationStopped !== true) fail("RECOVERY_CONFIRMATION_REQUIRED", "Confirm that the outline request has stopped before recovering it.", 400);
  await ownedRun(client, workflowRunId, ownerId);
  const result = await client.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "OUTLINE", status: "RUNNING", workflowRun: { ownerId, status: "ACTIVE", currentStage: "OUTLINE" } }, data: { status: "PENDING", startedAt: null } });
  if (result.count !== 1) fail("OUTLINE_NOT_INTERRUPTED", "There is no interrupted outline generation to recover.");
  return getStage3Outline({ workflowRunId, ownerId }, { client });
}
export async function approveStage3Outline({ workflowRunId, ownerId, outlineVersion, outlineHash }, { client = prisma } = {}) {
  if (!Number.isSafeInteger(outlineVersion) || outlineVersion < 1 || typeof outlineHash !== "string" || !HASH_RE.test(outlineHash)) fail("INVALID_OUTLINE_APPROVAL", "Approval needs the latest outline version and SHA-256 hash.", 400);
  return client.$transaction(async (tx) => {
    const { run, research, evidence } = await context(tx, workflowRunId, ownerId, true);
    const artifact = await tx.articleWorkflowOutlineArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
    if (!artifact || artifact.version !== outlineVersion || artifact.contentSha256 !== outlineHash.toLowerCase() || artifact.inputResearchVersion !== research.version || artifact.inputResearchHash !== research.contentSha256 || artifact.inputEvidenceVersion !== evidence.version || artifact.inputEvidenceHash !== evidence.contentSha256) fail("OUTLINE_VERSION_MISMATCH", "Approval must match the latest outline and its still-approved research and evidence.");
    const prior = await tx.workflowOutlineApproval.findFirst({ where: { workflowRunId, outlineVersion, outlineHash: outlineHash.toLowerCase() } });
    if (prior) return tx.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true } });
    if (run.currentStage !== "OUTLINE") fail("OUTLINE_STAGE_NOT_CURRENT", "Outline approval is only accepted at Stage 3.");
    const updated = await tx.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "OUTLINE", status: "PENDING" }, data: { status: "COMPLETED", startedAt: new Date(), completedAt: new Date(), inputVersion: evidence.version, outputVersion: artifact.version, artifactHash: artifact.contentSha256, checkpointMetadata: { claimCount: evidence.claims.length } } });
    if (updated.count !== 1) fail("OUTLINE_APPROVAL_CONFLICT", "The outline stage is busy or already completed.");
    await tx.workflowOutlineApproval.create({ data: { workflowRunId, outlineArtifactId: artifact.id, approverId: ownerId, outlineVersion, outlineHash: outlineHash.toLowerCase() } });
    await tx.articleWorkflowRun.update({ where: { id: workflowRunId }, data: { currentStage: "DRAFT" } });
    return tx.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true } });
  });
}
