import { createHash } from "node:crypto";
import { prisma } from "../db/prisma.js";
import { createCloudflareWorkersAiProvider } from "../providers/cloudflareWorkersAiProvider.js";

const HASH_RE = /^[a-f0-9]{64}$/i;
const hash = (value) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");

export class DraftWorkflowError extends Error {
  constructor(code, message, httpStatus = 409) {
    super(message);
    this.name = "DraftWorkflowError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const fail = (code, message, httpStatus = 409) => { throw new DraftWorkflowError(code, message, httpStatus); };

function idempotencyKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(value)) {
    fail("INVALID_IDEMPOTENCY_KEY", "Provide an Idempotency-Key header containing 8–128 safe characters.", 400);
  }
  return value;
}

function expectedVersion(version, contentHash) {
  if (!Number.isSafeInteger(version) || version < 0 || (version === 0 ? contentHash !== null : typeof contentHash !== "string" || !HASH_RE.test(contentHash))) {
    fail("INVALID_DRAFT_VERSION", "Expected draft version and SHA-256 hash are required.", 400);
  }
}

function cleanText(value, field, max = 8000) {
  if (typeof value !== "string" || !value.trim() || value.length > max) fail("INVALID_DRAFT_OUTPUT", `Draft field ${field} is missing or invalid.`, 502);
  return value.trim();
}

function cleanParagraphs(value, field, verifiedIds) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 40) fail("INVALID_DRAFT_OUTPUT", `${field} must contain 1–40 paragraphs.`, 502);
  return value.map((paragraph) => {
    if (!paragraph || !Array.isArray(paragraph.claimIds) || paragraph.claimIds.length > 20 || paragraph.claimIds.some((id) => typeof id !== "string" || !verifiedIds.has(id))) {
      fail("UNSUPPORTED_DRAFT_CLAIM", `${field} contains a citation to evidence that is not approved and verified.`, 502);
    }
    return { text: cleanText(paragraph.text, field, 6000), claimIds: [...new Set(paragraph.claimIds)] };
  });
}

export function validateStage4Draft(value, outline, verifiedClaims, evidenceSources) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_DRAFT_OUTPUT", "The configured model did not return a structured article draft.", 502);
  const verifiedIds = new Set(verifiedClaims.filter((claim) => claim.status === "VERIFIED").map((claim) => claim.id));
  const sourceByKey = new Map(evidenceSources.map((source) => [source.sourceKey, source]));
  const claimById = new Map(verifiedClaims.filter((claim) => claim.status === "VERIFIED").map((claim) => [claim.id, claim]));
  const title = cleanText(value.title, "title", 300);
  const metaTitle = cleanText(value.metaTitle, "metaTitle", 70);
  const metaDescription = cleanText(value.metaDescription, "metaDescription", 180);
  if (title !== outline.h1) fail("DRAFT_OUTLINE_MISMATCH", "The article H1 must match the approved SEO outline.", 502);
  const introduction = cleanParagraphs(value.introduction, "introduction", verifiedIds);
  if (!Array.isArray(value.sections) || value.sections.length !== outline.sections.length) fail("DRAFT_OUTLINE_MISMATCH", "The article must follow every approved H2 section in order.", 502);
  const sections = value.sections.map((section, index) => {
    const expected = outline.sections[index];
    if (!section || section.h2 !== expected.h2 || !Array.isArray(section.subsections) || section.subsections.length !== expected.h3.length) {
      fail("DRAFT_OUTLINE_MISMATCH", `Article section ${index + 1} does not match the approved outline.`, 502);
    }
    const lead = cleanParagraphs(section.lead, `${expected.h2} lead`, verifiedIds);
    const subsections = section.subsections.map((subsection, subIndex) => {
      if (!subsection || subsection.h3 !== expected.h3[subIndex]) fail("DRAFT_OUTLINE_MISMATCH", `Article subheading ${subIndex + 1} does not match the approved outline.`, 502);
      return { h3: subsection.h3, paragraphs: cleanParagraphs(subsection.paragraphs, subsection.h3, verifiedIds) };
    });
    const closing = Array.isArray(section.closing) && section.closing.length
      ? cleanParagraphs(section.closing, `${expected.h2} closing`, verifiedIds)
      : [];
    return { h2: expected.h2, lead, subsections, closing };
  });
  const outlineFaqs = outline.faqs ?? [];
  if (!Array.isArray(value.faqs) || value.faqs.length !== outlineFaqs.length) fail("DRAFT_OUTLINE_MISMATCH", "The article FAQ section must match the approved outline.", 502);
  const faqs = value.faqs.map((faq, index) => {
    if (!faq || faq.question !== outlineFaqs[index].question) fail("DRAFT_OUTLINE_MISMATCH", `FAQ ${index + 1} does not match the approved outline.`, 502);
    const answer = cleanParagraphs(faq.answer, `FAQ ${index + 1}`, verifiedIds);
    const permitted = new Set(outlineFaqs[index].evidenceClaimIds ?? []);
    if (answer.some((paragraph) => paragraph.claimIds.some((id) => !permitted.has(id)))) fail("UNSUPPORTED_DRAFT_CLAIM", `FAQ ${index + 1} uses evidence not approved for that outline answer.`, 502);
    return { question: faq.question, answer };
  });
  const conclusion = cleanParagraphs(value.conclusion, "conclusion", verifiedIds);
  const cta = cleanText(value.cta, "cta", 1000);
  const paragraphs = [
    ...introduction,
    ...sections.flatMap((section) => [...section.lead, ...section.subsections.flatMap((subsection) => subsection.paragraphs), ...section.closing]),
    ...faqs.flatMap((faq) => faq.answer),
    ...conclusion,
  ];
  const sourceCounts = new Map();
  for (const paragraph of paragraphs) {
    for (const claimId of paragraph.claimIds) {
      const claim = claimById.get(claimId);
      if (!claim) fail("UNSUPPORTED_DRAFT_CLAIM", "Draft references an unapproved evidence claim.", 502);
      for (const ref of claim.sourceRefs ?? []) {
        if (!sourceByKey.has(ref.sourceKey)) fail("DRAFT_SOURCE_MISMATCH", "A cited source is no longer part of the approved evidence version.", 409);
        sourceCounts.set(ref.sourceKey, (sourceCounts.get(ref.sourceKey) ?? 0) + 1);
      }
    }
  }
  const citations = [...sourceCounts.keys()].map((sourceKey, index) => ({
    label: `S${index + 1}`,
    sourceKey,
    sourceId: sourceByKey.get(sourceKey).id,
  }));
  const citationLabel = new Map(citations.map((citation) => [citation.sourceKey, citation.label]));
  const suffixFor = (paragraph) => {
    const labels = [...new Set(paragraph.claimIds.flatMap((claimId) =>
      (claimById.get(claimId)?.sourceRefs ?? []).map((ref) => citationLabel.get(ref.sourceKey)).filter(Boolean),
    ))];
    return labels.length ? ` ${labels.map((label) => `[${label}]`).join(" ")}` : "";
  };
  const lines = [`# ${title}`, "", ...introduction.flatMap((paragraph) => [`${paragraph.text}${suffixFor(paragraph)}`, ""])];
  for (const section of sections) {
    lines.push(`## ${section.h2}`, "");
    for (const paragraph of section.lead) lines.push(`${paragraph.text}${suffixFor(paragraph)}`, "");
    for (const subsection of section.subsections) {
      lines.push(`### ${subsection.h3}`, "");
      for (const paragraph of subsection.paragraphs) lines.push(`${paragraph.text}${suffixFor(paragraph)}`, "");
    }
    for (const paragraph of section.closing) lines.push(`${paragraph.text}${suffixFor(paragraph)}`, "");
  }
  if (faqs.length) {
    lines.push("## Frequently Asked Questions", "");
    for (const faq of faqs) {
      lines.push(`### ${faq.question}`, "");
      for (const paragraph of faq.answer) lines.push(`${paragraph.text}${suffixFor(paragraph)}`, "");
    }
  }
  lines.push("## Conclusion", "");
  for (const paragraph of conclusion) lines.push(`${paragraph.text}${suffixFor(paragraph)}`, "");
  lines.push("", `**Next step:** ${cta}`);
  if (citations.length) {
    lines.push("", "## Sources", "");
    for (const citation of citations) {
      const source = sourceByKey.get(citation.sourceKey);
      const titleText = String(source.title || citation.sourceKey).replace(/[\[\]\\]/g, "\\$&");
      lines.push(`[${citation.label}] ${titleText}${source.sourceUrl ? ` — ${source.sourceUrl}` : ""}`);
    }
  }
  return {
    markdown: lines.join("\n").trim(),
    metadata: { title, metaTitle, metaDescription, citations, wordCount: lines.join(" ").trim().split(/\s+/).length },
    sourceCounts,
  };
}

function unpackJson(text) {
  if (typeof text !== "string" || !text.trim()) fail("INVALID_DRAFT_OUTPUT", "The configured model returned an empty article draft.", 502);
  try { return JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")); }
  catch { fail("INVALID_DRAFT_OUTPUT", "The configured model could not produce the required structured article. Check the selected model and retry.", 502); }
}

function validateExpectedInputs(input) {
  expectedVersion(input.expectedVersion, input.expectedHash);
  if (typeof input.revisionInstruction !== "string" || input.revisionInstruction.length > 4000) fail("INVALID_REVISION_INSTRUCTION", "Revision instructions must be at most 4,000 characters.", 400);
}

async function loadApprovedContext(client, workflowRunId, ownerId, allowValidation = false) {
  const run = await client.articleWorkflowRun.findFirst({
    where: { id: workflowRunId, ownerId },
    include: { workflow: { include: { aiProvider: true } }, promptVersion: true, stages: true },
  });
  if (!run) fail("WORKFLOW_NOT_FOUND", "The workflow run was not found.", 404);
  if (run.status !== "ACTIVE" || (run.currentStage !== "DRAFT" && !(allowValidation && run.currentStage === "VALIDATION"))) fail("DRAFT_STAGE_NOT_CURRENT", "Article draft review is only available after outline approval at Stage 4.");
  const [research, evidence, outline] = await Promise.all([
    client.articleWorkflowResearchArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } }),
    client.articleWorkflowEvidenceArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" }, include: { sources: true } }),
    client.articleWorkflowOutlineArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } }),
  ]);
  const [researchApproval, evidenceApproval, outlineApproval] = await Promise.all([
    research && client.workflowResearchApproval.findFirst({ where: { workflowRunId, approverId: ownerId, researchVersion: research.version, researchHash: research.contentSha256 } }),
    evidence && client.workflowEvidenceApproval.findFirst({ where: { workflowRunId, approverId: ownerId, evidenceVersion: evidence.version, evidenceHash: evidence.contentSha256 } }),
    outline && client.workflowOutlineApproval.findFirst({ where: { workflowRunId, approverId: ownerId, outlineVersion: outline.version, outlineHash: outline.contentSha256 } }),
  ]);
  if (!research || !researchApproval || !evidence || !evidenceApproval || !outline || !outlineApproval ||
      evidence.inputResearchVersion !== research.version || evidence.inputResearchHash !== research.contentSha256 ||
      outline.inputResearchVersion !== research.version || outline.inputResearchHash !== research.contentSha256 ||
      outline.inputEvidenceVersion !== evidence.version || outline.inputEvidenceHash !== evidence.contentSha256) {
    fail("APPROVED_INPUTS_REQUIRED", "Stage 4 requires the latest approved research, evidence, and SEO outline versions.");
  }
  return { run, research, evidence, outline, sources: evidence.sources };
}

async function latestArtifact(client, workflowRunId) {
  return client.articleWorkflowDraftArtifact.findFirst({
    where: { workflowRunId }, orderBy: { version: "desc" }, include: { sources: { include: { evidenceSource: true } } },
  });
}

export async function getStage4Draft({ workflowRunId, ownerId }, { client = prisma } = {}) {
  const context = await loadApprovedContext(client, workflowRunId, ownerId, true);
  const [draft, history, stage] = await Promise.all([
    latestArtifact(client, workflowRunId),
    client.articleWorkflowDraftArtifact.findMany({ where: { workflowRunId }, orderBy: { version: "desc" }, select: { version: true, contentSha256: true, createdAt: true, metadata: true, markdown: true } }),
    client.articleWorkflowStage.findFirst({ where: { workflowRunId, stage: "DRAFT" } }),
  ]);
  const approval = draft && await client.workflowDraftApproval.findFirst({ where: { workflowRunId, draftVersion: draft.version, draftHash: draft.contentSha256 } });
  return { draft, history, approval, stage, inputs: {
    research: { version: context.research.version, contentSha256: context.research.contentSha256, content: context.research.content },
    evidence: { version: context.evidence.version, contentSha256: context.evidence.contentSha256, claims: context.evidence.claims },
    outline: { version: context.outline.version, contentSha256: context.outline.contentSha256, outline: context.outline.outline },
  } };
}

async function persistDraft({ client, context, ownerId, expectedVersion, expectedHash, idempotencyKey: key, requestHash, markdown, metadata, promptVersionId, sourceCounts }) {
  return client.$transaction(async (tx) => {
    const current = await loadApprovedContext(tx, context.run.id, ownerId);
    const stage = await tx.articleWorkflowStage.findFirst({ where: { workflowRunId: context.run.id, stage: "DRAFT" } });
    const latest = await latestArtifact(tx, context.run.id);
    if (!stage || stage.status !== "RUNNING") fail("DRAFT_REQUEST_CONFLICT", "A draft operation is not running or has already stopped.");
    if ((latest?.version ?? 0) !== expectedVersion || (latest?.contentSha256 ?? null) !== expectedHash) fail("DRAFT_VERSION_CONFLICT", "The draft changed. Reload before saving this version.");
    if (current.research.version !== context.research.version || current.research.contentSha256 !== context.research.contentSha256 || current.evidence.version !== context.evidence.version || current.evidence.contentSha256 !== context.evidence.contentSha256 || current.outline.version !== context.outline.version || current.outline.contentSha256 !== context.outline.contentSha256) fail("DRAFT_INPUT_VERSION_CONFLICT", "Approved research, evidence, or outline changed while the article draft was being prepared.");
    const duplicate = await tx.articleWorkflowDraftArtifact.findFirst({ where: { workflowRunId: context.run.id, idempotencyKey: key }, include: { sources: { include: { evidenceSource: true } } } });
    if (duplicate) {
      if (duplicate.requestHash !== requestHash) fail("IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for another draft request.");
      return duplicate;
    }
    const version = expectedVersion + 1;
    const contentSha256 = hash({ markdown, metadata });
    const sourceRows = [...sourceCounts.entries()].filter(([sourceKey]) => sourceCounts.get(sourceKey) > 0);
    const created = await tx.articleWorkflowDraftArtifact.create({
      data: {
        workflowRunId: context.run.id, version,
        inputResearchVersion: context.research.version, inputResearchHash: context.research.contentSha256,
        inputEvidenceVersion: context.evidence.version, inputEvidenceHash: context.evidence.contentSha256,
        inputOutlineVersion: context.outline.version, inputOutlineHash: context.outline.contentSha256,
        promptVersionId, idempotencyKey: key, requestHash, markdown, metadata, contentSha256,
        sources: { create: sourceRows.map(([sourceKey, citationCount]) => {
          const source = context.sources.find((entry) => entry.sourceKey === sourceKey);
          if (!source) fail("DRAFT_SOURCE_MISMATCH", "A cited source is no longer part of the approved evidence version.", 409);
          return { evidenceSourceId: source.id, citationCount };
        }) },
      },
      include: { sources: { include: { evidenceSource: true } } },
    });
    await tx.articleWorkflowStage.update({ where: { workflowRunId_stage: { workflowRunId: context.run.id, stage: "DRAFT" } }, data: { status: "PENDING", startedAt: null, completedAt: null } });
    return created;
  });
}

async function runDraftOperation({ workflowRunId, ownerId, expectedVersion, expectedHash, idempotencyKey: key, requestHash, operation }, { client, context, promptVersionId }) {
  const prior = await client.articleWorkflowDraftArtifact.findFirst({ where: { workflowRunId, idempotencyKey: key }, include: { sources: { include: { evidenceSource: true } } } });
  if (prior) {
    if (prior.requestHash !== requestHash) fail("IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for another draft request.");
    return { draft: prior, replayed: true, workflow: await client.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true } }) };
  }
  const latest = await latestArtifact(client, workflowRunId);
  if ((latest?.version ?? 0) !== expectedVersion || (latest?.contentSha256 ?? null) !== expectedHash) fail("DRAFT_VERSION_CONFLICT", "The draft changed. Reload before creating a revision.");
  const lock = await client.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "DRAFT", status: "PENDING", workflowRun: { ownerId, status: "ACTIVE", currentStage: "DRAFT" } }, data: { status: "RUNNING", startedAt: new Date() } });
  if (lock.count !== 1) fail("DRAFT_REQUEST_CONFLICT", "Another draft request is running or Stage 4 is not ready.");
  try {
    const result = await operation();
    const draft = await persistDraft({ client, context, ownerId, expectedVersion, expectedHash, idempotencyKey: key, requestHash, ...result, promptVersionId });
    return { draft, replayed: false, workflow: await client.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true } }) };
  } catch (error) {
    await client.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "DRAFT", status: "RUNNING", workflowRun: { ownerId, currentStage: "DRAFT" } }, data: { status: "PENDING", startedAt: null } });
    throw error;
  }
}

export async function generateStage4Draft(input, { client = prisma, providerFactory = createCloudflareWorkersAiProvider } = {}) {
  const key = idempotencyKey(input.idempotencyKey);
  validateExpectedInputs(input);
  if (input.expectedHash) input.expectedHash = input.expectedHash.toLowerCase();
  const context = await loadApprovedContext(client, input.workflowRunId, input.ownerId);
  if (typeof context.run.promptVersion?.originalInstructions !== "string" || !context.run.promptVersion.originalInstructions.trim()) fail("ACTIVE_PROMPT_UNAVAILABLE", "The workflow’s saved article-writing prompt is unavailable.", 503);
  const requestHash = hash({ expectedVersion: input.expectedVersion, expectedHash: input.expectedHash, revisionInstruction: input.revisionInstruction.trim(), research: [context.research.version, context.research.contentSha256], evidence: [context.evidence.version, context.evidence.contentSha256], outline: [context.outline.version, context.outline.contentSha256], promptVersionId: context.run.promptVersionId });
  const prior = await client.articleWorkflowDraftArtifact.findFirst({ where: { workflowRunId: input.workflowRunId, idempotencyKey: key }, include: { sources: { include: { evidenceSource: true } } } });
  if (prior) {
    if (prior.requestHash !== requestHash) fail("IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for another draft request.");
    return { draft: prior, replayed: true, workflow: await client.articleWorkflowRun.findFirst({ where: { id: input.workflowRunId, ownerId: input.ownerId }, include: { stages: true } }) };
  }
  const latest = await latestArtifact(client, input.workflowRunId);
  if ((latest?.version ?? 0) !== input.expectedVersion || (latest?.contentSha256 ?? null) !== input.expectedHash) fail("DRAFT_VERSION_CONFLICT", "The draft changed. Reload before generating a new version.");
  const providerRecord = context.run.workflow.aiProvider;
  if (!providerRecord?.enabled || providerRecord.identifier !== "cloudflare-workers-ai") fail("AI_PROVIDER_UNAVAILABLE", "Cloudflare Workers AI is not enabled for this workflow.", 503);
  const settings = await client.applicationSettings.findUnique({ where: { id: "singleton" } });
  const model = settings?.defaultModel || providerRecord.modelConfigurationMetadata?.modelId;
  const limits = context.run.workflow.generationLimits;
  if (typeof model !== "string" || !model.trim() || !Number.isInteger(limits?.maxOutputTokens) || limits.maxOutputTokens < 1 || !Number.isInteger(limits?.timeoutMs) || limits.timeoutMs < 1000) fail("AI_CONFIGURATION_INVALID", "The configured model or generation limits are invalid.", 503);
  const result = await runDraftOperation({ ...input, idempotencyKey: key, requestHash, context, promptVersionId: context.run.promptVersionId,
    operation: async () => {
      const current = await loadApprovedContext(client, input.workflowRunId, input.ownerId);
      if (current.evidence.contentSha256 !== context.evidence.contentSha256 || current.outline.contentSha256 !== context.outline.contentSha256) fail("DRAFT_INPUT_VERSION_CONFLICT", "Approved inputs changed before draft generation started.");
      const verified = context.evidence.claims.filter((claim) => claim.status === "VERIFIED");
      const safeClaims = verified.map((claim) => ({ id: claim.id, text: claim.text, sources: (claim.sourceRefs ?? []).map((ref) => {
        const source = context.sources.find((entry) => entry.sourceKey === ref.sourceKey);
        return { sourceKey: ref.sourceKey, title: source?.title ?? null, sourceUrl: source?.sourceUrl ?? null, checkedExcerpt: ref.quote };
      }) }));
      const provider = providerFactory();
      const generated = await provider.generate({
        model,
        // Keep the immutable, workflow-pinned active writing prompt verbatim.
        systemInstruction: context.run.promptVersion.originalInstructions,
        maxOutputTokens: Math.min(limits.maxOutputTokens, 12000),
        timeoutMs: limits.timeoutMs,
        temperature: 0.35,
        contents: JSON.stringify({
          stage: "Stage 4 article draft",
          task: "Write a complete SEO article that follows the approved outline in exact heading order. Apply every existing editorial instruction in the system prompt. Use only approved verified claims for facts; do not invent or estimate facts, statistics, quotations, citations, or URLs. Each factual paragraph must list one or more exact verified claim IDs. Nonfactual transitions may use an empty claimIds array. Return JSON only; do not include prose outside the JSON object.",
          workflowTopic: context.run.keyword,
          approvedResearch: { version: context.research.version, content: context.research.content },
          approvedEvidence: { version: context.evidence.version, contentSha256: context.evidence.contentSha256, verifiedClaims: safeClaims },
          approvedOutline: context.outline.outline,
          previousDraft: latest ? { markdown: latest.markdown, revisionInstruction: input.revisionInstruction.trim() } : null,
          requiredOutput: {
            title: "must exactly equal approved outline h1",
            metaTitle: "string up to 70 characters",
            metaDescription: "string up to 180 characters",
            introduction: [{ text: "paragraph", claimIds: ["verified claim ID"] }],
            sections: [{ h2: "exact approved H2", lead: [{ text: "paragraph", claimIds: ["verified claim ID"] }], subsections: [{ h3: "exact approved H3", paragraphs: [{ text: "paragraph", claimIds: ["verified claim ID"] }] }], closing: [{ text: "paragraph", claimIds: ["verified claim ID"] }] }],
            faqs: [{ question: "exact approved FAQ question", answer: [{ text: "answer paragraph", claimIds: ["claim ID approved for this FAQ"] }] }],
            conclusion: [{ text: "paragraph", claimIds: ["verified claim ID"] }],
            cta: "string",
          },
        }),
      });
      const finish = String(generated?.finishReason ?? "").toUpperCase();
      if (!generated?.text?.trim() || /MAX_TOKENS|SAFETY|PROHIBITED|BLOCKLIST|RECITATION/.test(finish)) fail("INCOMPLETE_DRAFT", "The AI provider returned an incomplete article draft. Check the configured model and retry.", 502);
      const rendered = validateStage4Draft(unpackJson(generated.text), context.outline.outline, context.evidence.claims, context.sources);
      return { markdown: rendered.markdown, metadata: rendered.metadata, sourceCounts: rendered.sourceCounts };
    },
  }, { client, context, promptVersionId: context.run.promptVersionId });
  return result;
}

function validateEditedMarkdown(markdown, outline, citations) {
  if (typeof markdown !== "string" || !markdown.trim() || markdown.length > 250_000) fail("INVALID_DRAFT_EDIT", "Edited article Markdown must be non-empty and no more than 250,000 characters.", 400);
  const headings = [...markdown.matchAll(/^(#{1,3})\s+(.+)$/gm)].map((match) => ({ depth: match[1].length, text: match[2].trim() }));
  const expected = [{ depth: 1, text: outline.h1 }, ...outline.sections.flatMap((section) => [
    { depth: 2, text: section.h2 }, ...section.h3.map((h3) => ({ depth: 3, text: h3 })),
  ])];
  const actual = headings.filter((heading) => heading.depth <= 3 && heading.text !== "Frequently Asked Questions" && heading.text !== "Conclusion" && heading.text !== "Sources");
  if (actual.length < expected.length || expected.some((heading, index) => actual[index]?.depth !== heading.depth || actual[index]?.text !== heading.text)) fail("DRAFT_OUTLINE_MISMATCH", "Edited article headings must retain the approved H1, H2 and H3 outline order.", 400);
  const allowedUrls = new Set(citations.map((citation) => citation.sourceUrl).filter(Boolean));
  for (const match of markdown.matchAll(/https?:\/\/[^\s)\]>]+/gi)) if (!allowedUrls.has(match[0].replace(/[.,;]+$/, ""))) fail("UNAPPROVED_DRAFT_URL", "Draft contains a URL that is not present in approved evidence.", 400);
  const labels = new Set(citations.map((citation) => citation.label));
  const cited = new Map();
  for (const [, label] of markdown.matchAll(/\[(S\d+)\]/g)) {
    if (!labels.has(label)) fail("UNAPPROVED_DRAFT_CITATION", "Draft contains a citation label that is not connected to approved evidence.", 400);
    cited.set(label, (cited.get(label) ?? 0) + 1);
  }
  return cited;
}

export async function saveStage4DraftEdit(input, { client = prisma } = {}) {
  const key = idempotencyKey(input.idempotencyKey);
  expectedVersion(input.expectedVersion, input.expectedHash);
  const context = await loadApprovedContext(client, input.workflowRunId, input.ownerId);
  const latest = await latestArtifact(client, input.workflowRunId);
  if (!latest || latest.version !== input.expectedVersion || latest.contentSha256 !== input.expectedHash?.toLowerCase()) fail("DRAFT_VERSION_CONFLICT", "The draft changed. Reload before editing.");
  const requestHash = hash({ expectedVersion: input.expectedVersion, expectedHash: input.expectedHash.toLowerCase(), markdown: input.markdown, metadata: latest.metadata });
  const citations = (latest.metadata?.citations ?? []).map((entry) => {
    const source = context.sources.find((item) => item.sourceKey === entry.sourceKey);
    return { ...entry, sourceUrl: source?.sourceUrl ?? null };
  });
  const cited = validateEditedMarkdown(input.markdown, context.outline.outline, citations);
  const lines = input.markdown.trim().split(/\r?\n/);
  const withoutSources = lines.slice(0, lines.findIndex((line) => /^## Sources\s*$/.test(line)) < 0 ? undefined : lines.findIndex((line) => /^## Sources\s*$/.test(line))).join("\n").trim();
  const references = citations.filter((citation) => (cited.get(citation.label) ?? 0) > 0);
  const canonicalMarkdown = references.length
    ? `${withoutSources}\n\n## Sources\n\n${references.map((entry) => {
      const source = context.sources.find((item) => item.sourceKey === entry.sourceKey);
      return `[${entry.label}] ${String(source.title || entry.sourceKey).replace(/[\[\]\\]/g, "\\$&")}${source.sourceUrl ? ` — ${source.sourceUrl}` : ""}`;
    }).join("\n")}`
    : withoutSources;
  const sourceCounts = new Map(references.map((entry) => [entry.sourceKey, cited.get(entry.label)]));
  return runDraftOperation({ ...input, idempotencyKey: key, requestHash, context, promptVersionId: context.run.promptVersionId,
    operation: async () => ({ markdown: canonicalMarkdown, metadata: latest.metadata, sourceCounts }),
  }, { client, context, promptVersionId: context.run.promptVersionId });
}

export async function recoverStage4Draft({ workflowRunId, ownerId, generationStopped }, { client = prisma } = {}) {
  if (generationStopped !== true) fail("RECOVERY_CONFIRMATION_REQUIRED", "Confirm that the earlier draft request has stopped before recovering it.", 400);
  const run = await client.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId } });
  if (!run) fail("WORKFLOW_NOT_FOUND", "The workflow run was not found.", 404);
  const released = await client.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "DRAFT", status: "RUNNING", workflowRun: { ownerId, status: "ACTIVE", currentStage: "DRAFT" } }, data: { status: "PENDING", startedAt: null } });
  if (released.count !== 1) fail("DRAFT_NOT_INTERRUPTED", "There is no interrupted article draft generation to recover.");
  return getStage4Draft({ workflowRunId, ownerId }, { client });
}

export async function approveStage4Draft({ workflowRunId, ownerId, draftVersion, draftHash }, { client = prisma } = {}) {
  if (!Number.isSafeInteger(draftVersion) || draftVersion < 1 || typeof draftHash !== "string" || !HASH_RE.test(draftHash)) fail("INVALID_DRAFT_APPROVAL", "Approval requires the latest draft version and SHA-256 hash.", 400);
  return client.$transaction(async (tx) => {
    const context = await loadApprovedContext(tx, workflowRunId, ownerId, true);
    const artifact = await latestArtifact(tx, workflowRunId);
    const normalizedHash = draftHash.toLowerCase();
    if (!artifact || artifact.version !== draftVersion || artifact.contentSha256 !== normalizedHash || artifact.inputResearchVersion !== context.research.version || artifact.inputResearchHash !== context.research.contentSha256 || artifact.inputEvidenceVersion !== context.evidence.version || artifact.inputEvidenceHash !== context.evidence.contentSha256 || artifact.inputOutlineVersion !== context.outline.version || artifact.inputOutlineHash !== context.outline.contentSha256) fail("DRAFT_VERSION_MISMATCH", "Approval must match the latest draft and its still-approved research, evidence, and outline versions.");
    const prior = await tx.workflowDraftApproval.findFirst({ where: { workflowRunId, draftVersion, draftHash: normalizedHash } });
    if (prior) return tx.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true } });
    if (context.run.currentStage !== "DRAFT") fail("DRAFT_STAGE_NOT_CURRENT", "Draft approval is only accepted at Stage 4.");
    const completed = await tx.articleWorkflowStage.updateMany({ where: { workflowRunId, stage: "DRAFT", status: "PENDING" }, data: { status: "COMPLETED", startedAt: new Date(), completedAt: new Date(), inputVersion: context.outline.version, outputVersion: artifact.version, artifactHash: artifact.contentSha256, checkpointMetadata: { researchVersion: context.research.version, evidenceVersion: context.evidence.version, outlineVersion: context.outline.version } } });
    if (completed.count !== 1) fail("DRAFT_APPROVAL_CONFLICT", "The draft stage is busy or has already been completed.");
    await tx.workflowDraftApproval.create({ data: { workflowRunId, draftArtifactId: artifact.id, approverId: ownerId, draftVersion, draftHash: normalizedHash } });
    await tx.articleWorkflowRun.update({ where: { id: workflowRunId }, data: { currentStage: "VALIDATION" } });
    return tx.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true } });
  });
}
