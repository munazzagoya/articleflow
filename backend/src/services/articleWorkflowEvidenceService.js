import { lookup } from "node:dns/promises";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import https from "node:https";
import { prisma } from "../db/prisma.js";

const maxSources = 20;
const maxRemoteRetrievalsPerSave = 5;
const maxClaims = 50;
const maxSourceLength = 100_000;
const maxTotalSourceLength = 500_000;
const maxRemoteBytes = 1_000_000;
const hashPattern = /^[a-f\d]{64}$/i;
const statuses = new Set(["UNREVIEWED", "VERIFIED", "UNSUPPORTED", "CONFLICTING"]);

export class EvidenceReviewError extends Error {
  constructor(code, message, httpStatus = 409) {
    super(message);
    this.name = "EvidenceReviewError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function fail(code, message, status = 400) {
  throw new EvidenceReviewError(code, message, status);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function evidenceRequestHash({ expectedVersion, expectedHash, sources, claims }) {
  if (!Array.isArray(sources) || !Array.isArray(claims)) fail("INVALID_EVIDENCE_REQUEST", "Sources and claims must be provided as arrays.", 400);
  const request = {
    expectedVersion,
    expectedHash,
    sources: sources.map((source) => ({
      key: source?.key,
      sourceUrl: source?.sourceUrl || null,
      title: source?.title || "",
      content: source?.content || "",
    })),
    claims: claims.map((claim) => ({
      id: claim?.id,
      text: claim?.text,
      status: String(claim?.status ?? "UNREVIEWED").toUpperCase(),
      sourceRefs: Array.isArray(claim?.sourceRefs) ? claim.sourceRefs.map((ref) => ({ sourceKey: ref?.sourceKey, quote: ref?.quote ?? "" })) : claim?.sourceRefs,
      reviewNote: claim?.reviewNote ?? "",
    })),
  };
  return sha256(JSON.stringify(request));
}

function validateEvidenceIdempotencyKey(value) {
  if (typeof value !== "string" || value.length < 8 || value.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(value)) {
    fail("INVALID_IDEMPOTENCY_KEY", "Provide an Idempotency-Key header containing 8-128 safe characters.", 400);
  }
  return value;
}

async function findIdempotentEvidence(client, workflowRunId, ownerId, idempotencyKey, requestHash) {
  const workflow = await client.articleWorkflowRun.findFirst({
    where: { id: workflowRunId, ownerId },
    include: { stages: true, researchApprovals: true },
  });
  if (!workflow) fail("WORKFLOW_NOT_FOUND", "The workflow run was not found.", 404);
  const artifact = await client.articleWorkflowEvidenceArtifact.findFirst({
    where: { workflowRunId, idempotencyKey },
    include: { sources: true },
  });
  if (!artifact) return null;
  if (artifact.idempotencyRequestHash !== requestHash) {
    fail("IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for a different evidence review.", 409);
  }
  return { evidence: presentArtifact(artifact), workflow };
}

function isPublicIp(address) {
  const family = isIP(address);
  if (family === 4) {
    const numbers = address.split(".").map(Number);
    const [a, b, c] = numbers;
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && c === 0) || (b === 0 && c === 2) || (b === 88 && c === 99))) ||
      (a === 198 && ((b === 18 || b === 19) || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (family !== 6) return false;
  const normalized = address.toLowerCase().split("%")[0];
  if (normalized.startsWith("::ffff:")) {
    const mapped = normalized.slice(7);
    return isIP(mapped) === 4 && isPublicIp(mapped);
  }
  const expanded = expandIpv6(normalized);
  if (!expanded) return false;
  const first = Number.parseInt(expanded.slice(0, 4), 16);
  const second = Number.parseInt(expanded.slice(4, 8), 16);
  // Only global unicast (2000::/3), excluding documentation and special-use ranges.
  return first >= 0x2000 && first <= 0x3fff &&
    !(first === 0x2001 && second <= 0x01ff) &&
    !(first === 0x2001 && second === 0x0002) &&
    first !== 0x2002 && first !== 0x3fff;
}

function expandIpv6(address) {
  if (address.includes(".")) return null;
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const parts = [...left, ...Array(missing).fill("0"), ...right];
  if (parts.length !== 8 || parts.some((part) => !/^[a-f\d]{1,4}$/i.test(part))) return null;
  return parts.map((part) => part.padStart(4, "0")).join("");
}

async function resolvePublicAddresses(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    fail("SOURCE_URL_UNSUPPORTED", "Local and internal source URLs cannot be retrieved. Paste the source text instead.", 422);
  }
  const literalFamily = isIP(host);
  const addresses = literalFamily
    ? [{ address: host, family: literalFamily }]
    : await lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some(({ address }) => !isPublicIp(address))) {
    fail("SOURCE_URL_UNSUPPORTED", "The source host could not be safely verified as public. Paste the source text instead.", 422);
  }
  return addresses;
}

function requestOnce(url, addresses, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timeout;
    const clearDeadline = () => {
      if (timeout) clearTimeout(timeout);
    };
    const request = https.request(url, {
      method: "GET",
      headers: {
        accept: "text/html,application/xhtml+xml,text/plain,application/xml,text/xml;q=0.8",
        "user-agent": "ArticleFlow-Evidence-Retriever/1.0",
      },
      lookup: (_hostname, options, callback) => {
        if (options?.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
      timeout: timeoutMs,
    }, (response) => {
      const chunks = [];
      let total = 0;
      response.on("data", (chunk) => {
        total += chunk.length;
        if (total > maxRemoteBytes) {
          request.destroy(new EvidenceReviewError("SOURCE_TOO_LARGE", "The remote source exceeds the 1 MB retrieval limit. Paste a shorter source excerpt instead.", 413));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({
        statusCode: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    const deadlineError = () => new EvidenceReviewError("SOURCE_RETRIEVAL_TIMEOUT", "The source did not respond within the retrieval time limit. Paste the source text instead.", 422);
    timeout = setTimeout(() => request.destroy(deadlineError()), timeoutMs);
    timeout.unref?.();
    request.on("timeout", () => request.destroy(deadlineError()));
    request.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearDeadline();
      reject(error);
    });
    request.on("close", () => {
      if (!settled) {
        settled = true;
        clearDeadline();
        reject(new Error("Source connection closed before the response completed."));
      }
    });
    request.on("response", (response) => response.on("end", () => {
      settled = true;
      clearDeadline();
    }));
    request.end();
  });
}

function decodeHtml(text) {
  return text
    .replace(/&#(\d+);/g, (_match, code) => safeCodePoint(Number(code)))
    .replace(/&#x([a-f\d]+);/gi, (_match, code) => safeCodePoint(Number.parseInt(code, 16)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function safeCodePoint(value) {
  return Number.isInteger(value) && value >= 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)
    ? String.fromCodePoint(value)
    : "�";
}

function extractHtml(html) {
  const title = decodeHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]+>/g, " ") ?? "").trim();
  const text = decodeHtml(html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--([\s\S]*?)-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/article|\/section)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[\t\f\v ]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, content: text };
}

export async function retrievePublicSource(sourceUrl, {
  timeoutMs = 10_000,
  maxRedirects = 3,
  resolveAddresses = resolvePublicAddresses,
  requestSource = requestOnce,
} = {}) {
  let current;
  try {
    current = new URL(sourceUrl);
  } catch {
    fail("INVALID_SOURCE_URL", "Enter a valid HTTPS source URL.");
  }
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    if (current.protocol !== "https:" || current.username || current.password || current.port && current.port !== "443") {
      fail("SOURCE_URL_UNSUPPORTED", "Only public HTTPS sources on the standard port can be retrieved. Paste the source text instead.", 422);
    }
    const addresses = await resolveAddresses(current.hostname);
    let result;
    try {
      result = await requestSource(current, addresses, timeoutMs);
    } catch (error) {
      if (error instanceof EvidenceReviewError) throw error;
      fail("SOURCE_RETRIEVAL_FAILED", "The public source could not be retrieved safely. Paste the relevant source text instead.", 422);
    }
    if (result.statusCode >= 300 && result.statusCode < 400 && result.headers.location) {
      if (redirect === maxRedirects) fail("SOURCE_REDIRECT_LIMIT", "The source redirected too many times. Paste the source text instead.", 422);
      current = new URL(result.headers.location, current);
      continue;
    }
    if (result.statusCode < 200 || result.statusCode >= 300) {
      fail("SOURCE_RETRIEVAL_FAILED", `The source returned HTTP ${result.statusCode}. Paste its relevant text instead.`, 422);
    }
    const type = String(result.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (!["text/html", "application/xhtml+xml", "text/plain", "application/xml", "text/xml"].includes(type)) {
      fail("SOURCE_TYPE_UNSUPPORTED", "This source type cannot be safely extracted. Paste the relevant text instead.", 422);
    }
    const extracted = type === "text/html" || type === "application/xhtml+xml"
      ? extractHtml(result.body)
      : { title: "", content: result.body.trim() };
    if (!extracted.content) fail("SOURCE_EMPTY", "No readable text could be extracted. Paste the source text instead.", 422);
    if (extracted.content.length > maxSourceLength) extracted.content = extracted.content.slice(0, maxSourceLength);
    return { ...extracted, finalUrl: current.toString(), retrievalStatus: "RETRIEVED" };
  }
  fail("SOURCE_RETRIEVAL_FAILED", "The source could not be retrieved. Paste its relevant text instead.", 422);
}

export function extractResearchClaims(content) {
  const sentences = content
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, "").trim())
    .filter((sentence) => sentence.length >= 20 && sentence.length <= 1200)
    .filter((sentence) => !/^(?:sources?|references?|methodology|introduction|conclusion)\s*:?$/i.test(sentence));
  const unique = [...new Set(sentences)].slice(0, maxClaims);
  return unique.map((text, index) => ({
    id: `claim-${index + 1}-${sha256(text).slice(0, 8)}`,
    text,
    status: "UNREVIEWED",
    sourceRefs: [],
    reviewNote: "",
  }));
}

async function loadStage2Context(client, workflowRunId, ownerId, { requireCurrent = true } = {}) {
  const run = await client.articleWorkflowRun.findFirst({
    where: { id: workflowRunId, ownerId },
    include: { stages: true },
  });
  if (!run) fail("WORKFLOW_NOT_FOUND", "The workflow run was not found.", 404);
  if (run.status !== "ACTIVE" || (requireCurrent && run.currentStage !== "EVIDENCE")) {
    fail("EVIDENCE_STAGE_NOT_CURRENT", "Evidence review is available only while this workflow is at Stage 2.", 409);
  }
  const research = await client.articleWorkflowResearchArtifact.findFirst({
    where: { workflowRunId }, orderBy: { version: "desc" },
  });
  const approval = research && await client.workflowResearchApproval.findFirst({
    where: { workflowRunId, approverId: ownerId, researchVersion: research.version, researchHash: research.contentSha256 },
  });
  if (!research || !approval) fail("APPROVED_RESEARCH_REQUIRED", "Stage 2 requires the latest Stage 1 research to be approved.", 409);
  return { run, research, approval };
}

async function acquireEvidenceStageLock(client, workflowRunId, ownerId) {
  return client.articleWorkflowStage.updateMany({
    where: {
      workflowRunId,
      stage: "EVIDENCE",
      status: "PENDING",
      workflowRun: { ownerId, status: "ACTIVE", currentStage: "EVIDENCE" },
    },
    // Touch the stage row as a compare-and-set lock so evidence saves and
    // approvals serialize before reading the latest artifact.
    data: { updatedAt: new Date() },
  });
}

function normalizeSources(rawSources, sourceFetcher) {
  if (!Array.isArray(rawSources) || rawSources.length > maxSources) {
    fail("INVALID_EVIDENCE_SOURCES", `Provide up to ${maxSources} source records.`, 400);
  }
  return Promise.all(rawSources.map(async (source, index) => {
    if (!source || typeof source !== "object" || Array.isArray(source)) fail("INVALID_EVIDENCE_SOURCE", `Source ${index + 1} is invalid.`, 400);
    const key = typeof source.key === "string" ? source.key.trim() : "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) fail("INVALID_SOURCE_KEY", `Source ${index + 1} needs a valid source key.`, 400);
    let sourceUrl = source.sourceUrl == null || source.sourceUrl === "" ? null : String(source.sourceUrl).trim();
    let title = typeof source.title === "string" ? source.title.trim() : "";
    let content = typeof source.content === "string" ? source.content.trim() : "";
    let retrievalStatus = "MANUAL";
    if (sourceUrl) {
      if (sourceUrl.length > 2048) fail("INVALID_SOURCE_URL", `Source ${index + 1} URL exceeds 2,048 characters.`, 400);
      let parsed;
      try { parsed = new URL(sourceUrl); } catch { fail("INVALID_SOURCE_URL", `Source ${index + 1} URL is invalid.`, 400); }
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port && parsed.port !== "443") {
        fail("SOURCE_URL_UNSUPPORTED", "Only public HTTPS source URLs without credentials and on the standard port are supported. Paste the source text instead.", 422);
      }
      sourceUrl = parsed.toString();
    }
    if (sourceUrl && !content) {
      const retrieved = await sourceFetcher(sourceUrl);
      content = String(retrieved?.content ?? "").trim();
      title ||= String(retrieved?.title ?? "").trim().slice(0, 512);
      retrievalStatus = retrieved?.retrievalStatus ?? "RETRIEVED";
      if (retrieved?.finalUrl) sourceUrl = String(retrieved.finalUrl);
    } else if (sourceUrl && content) {
      retrievalStatus = "MANUAL_URL";
    }
    if (!content) fail("SOURCE_CONTENT_REQUIRED", `Source ${index + 1} has no text. Add pasted material or a retrievable HTTPS URL.`, 400);
    if (content.length > maxSourceLength) fail("SOURCE_TOO_LARGE", `Source ${index + 1} exceeds the 100,000 character limit.`, 413);
    if (title.length > 512) fail("INVALID_SOURCE_TITLE", `Source ${index + 1} title exceeds 512 characters.`, 400);
    return { key, sourceUrl, title: title || null, content, contentSha256: sha256(content), retrievalStatus };
  }));
}

function normalizeClaims(rawClaims, sources, ownerId) {
  if (!Array.isArray(rawClaims) || rawClaims.length < 1 || rawClaims.length > maxClaims) {
    fail("INVALID_EVIDENCE_CLAIMS", `Provide 1-${maxClaims} claims for review.`, 400);
  }
  const sourceByKey = new Map(sources.map((source) => [source.key, source]));
  const seen = new Set();
  return rawClaims.map((claim, index) => {
    if (!claim || typeof claim !== "object" || Array.isArray(claim)) fail("INVALID_EVIDENCE_CLAIM", `Claim ${index + 1} is invalid.`, 400);
    const id = typeof claim.id === "string" ? claim.id.trim() : "";
    const text = typeof claim.text === "string" ? claim.text.trim() : "";
    if (!/^[A-Za-z0-9_-]{1,96}$/.test(id) || seen.has(id)) fail("INVALID_CLAIM_ID", `Claim ${index + 1} has an invalid or duplicate ID.`, 400);
    seen.add(id);
    if (!text || text.length > 1200) fail("INVALID_CLAIM_TEXT", `Claim ${index + 1} must contain 1-1,200 characters.`, 400);
    const status = String(claim.status ?? "UNREVIEWED").toUpperCase();
    if (!statuses.has(status)) fail("INVALID_CLAIM_STATUS", `Claim ${index + 1} has an invalid review status.`, 400);
    const reviewNote = typeof claim.reviewNote === "string" ? claim.reviewNote.trim() : "";
    if (status !== "UNREVIEWED" && reviewNote.length < 8) fail("REVIEW_NOTE_REQUIRED", `Add a brief review note for claim ${index + 1}.`, 400);
    if (reviewNote.length > 2000) fail("INVALID_REVIEW_NOTE", `Claim ${index + 1} review note exceeds 2,000 characters.`, 400);
    if (!Array.isArray(claim.sourceRefs) || claim.sourceRefs.length > maxSources) fail("INVALID_CLAIM_SOURCES", `Claim ${index + 1} has invalid source references.`, 400);
    const refs = claim.sourceRefs.map((ref) => {
      const source = sourceByKey.get(ref?.sourceKey);
      if (!source) fail("UNKNOWN_CLAIM_SOURCE", `Claim ${index + 1} references an unknown source.`, 400);
      const quote = typeof ref.quote === "string" ? ref.quote.trim() : "";
      if (quote.length > 2000) fail("INVALID_EVIDENCE_QUOTE", `Claim ${index + 1} quote exceeds 2,000 characters.`, 400);
      if ((status === "VERIFIED" || status === "CONFLICTING") && (!quote || !source.content.includes(quote))) {
        fail("EVIDENCE_QUOTE_NOT_FOUND", `Claim ${index + 1} must include an exact excerpt copied from each cited source.`, 400);
      }
      return { sourceKey: source.key, quote };
    });
    if (status === "VERIFIED" && refs.length < 1) fail("EVIDENCE_SOURCE_REQUIRED", `Verified claim ${index + 1} needs a supporting source excerpt.`, 400);
    if (status === "CONFLICTING" && new Set(refs.map((ref) => ref.sourceKey)).size < 2) fail("CONFLICTING_SOURCES_REQUIRED", `Conflicting claim ${index + 1} needs excerpts from two distinct sources.`, 400);
    if (status === "UNSUPPORTED" && refs.length < 1) fail("EVIDENCE_SOURCE_REQUIRED", `Unsupported claim ${index + 1} must list at least one checked source.`, 400);
    return {
      id, text, status, sourceRefs: refs, reviewNote,
      ...(status === "UNREVIEWED" ? {} : { reviewedBy: ownerId, reviewedAt: new Date().toISOString() }),
    };
  });
}

function presentArtifact(artifact) {
  if (!artifact) return null;
  return {
    id: artifact.id,
    version: artifact.version,
    inputResearchVersion: artifact.inputResearchVersion,
    inputResearchHash: artifact.inputResearchHash,
    contentSha256: artifact.contentSha256,
    claims: artifact.claims,
    sources: artifact.sources?.map(({ id, sourceKey, sourceUrl, title, content, contentSha256, retrievalStatus, createdAt }) => ({
      id, key: sourceKey, sourceUrl, title, content, contentSha256, retrievalStatus, createdAt,
    })) ?? [],
    createdAt: artifact.createdAt,
  };
}

export async function getEvidenceReview({ workflowRunId, ownerId }, { client = prisma } = {}) {
  const { research } = await loadStage2Context(client, workflowRunId, ownerId, { requireCurrent: false });
  const artifact = await client.articleWorkflowEvidenceArtifact.findFirst({
    where: { workflowRunId }, orderBy: { version: "desc" }, include: { sources: true },
  });
  const history = await client.articleWorkflowEvidenceArtifact.findMany({
    where: { workflowRunId },
    orderBy: { version: "desc" },
    select: { version: true, contentSha256: true, createdAt: true, claims: true, sources: { select: { id: true } } },
  });
  const approval = artifact && await client.workflowEvidenceApproval.findFirst({
    where: { workflowRunId, evidenceVersion: artifact.version, evidenceHash: artifact.contentSha256 },
  });
  return {
    research: { version: research.version, contentSha256: research.contentSha256, content: research.content },
    evidence: presentArtifact(artifact),
    history: history.map((version) => ({
      version: version.version,
      contentSha256: version.contentSha256,
      createdAt: version.createdAt,
      claimCount: version.claims.length,
      sourceCount: version.sources.length,
    })),
    approval: approval ? { evidenceVersion: approval.evidenceVersion, evidenceHash: approval.evidenceHash, approvedAt: approval.approvedAt } : null,
    proposedClaims: artifact?.claims ?? extractResearchClaims(research.content),
  };
}

export async function saveEvidenceReview({ workflowRunId, ownerId, expectedVersion, expectedHash, idempotencyKey: rawIdempotencyKey, sources: rawSources, claims: rawClaims }, {
  client = prisma,
  sourceFetcher = retrievePublicSource,
} = {}) {
  const idempotencyKey = validateEvidenceIdempotencyKey(rawIdempotencyKey);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion > 2_147_483_647) fail("INVALID_VERSION", "expectedVersion must be a nonnegative integer.", 400);
  if (expectedVersion === 0 ? expectedHash !== null : (typeof expectedHash !== "string" || !hashPattern.test(expectedHash))) fail("INVALID_ARTIFACT_HASH", "expectedHash must match the current evidence version.", 400);
  const requestHash = evidenceRequestHash({ expectedVersion, expectedHash, sources: rawSources, claims: rawClaims });
  const existingRequest = await findIdempotentEvidence(client, workflowRunId, ownerId, idempotencyKey, requestHash);
  if (existingRequest) return existingRequest;
  const initial = await loadStage2Context(client, workflowRunId, ownerId);
  const latestBeforeFetch = await client.articleWorkflowEvidenceArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
  if ((latestBeforeFetch?.version ?? 0) !== expectedVersion || (latestBeforeFetch?.contentSha256 ?? null) !== expectedHash) fail("EVIDENCE_VERSION_CONFLICT", "Evidence changed since it was loaded. Refresh before saving.", 409);
  if (Array.isArray(rawSources) && rawSources.filter((source) => source?.sourceUrl && !String(source.content ?? "").trim()).length > maxRemoteRetrievalsPerSave) {
    fail("TOO_MANY_REMOTE_SOURCES", `Retrieve up to ${maxRemoteRetrievalsPerSave} URLs per save. You can add more sources in another revision.`, 400);
  }
  const sources = await normalizeSources(rawSources, sourceFetcher);
  if (!sources.length) fail("EVIDENCE_SOURCE_REQUIRED", "Add at least one source before saving the evidence review.", 400);
  if (sources.reduce((total, source) => total + source.content.length, 0) > maxTotalSourceLength) fail("EVIDENCE_TOO_LARGE", "Combined source text exceeds the 500,000 character limit.", 413);
  if (new Set(sources.map((source) => source.key)).size !== sources.length) fail("DUPLICATE_SOURCE_KEY", "Source keys must be unique.", 400);
  const claims = normalizeClaims(rawClaims, sources, ownerId);
  const canonical = JSON.stringify({
    researchVersion: initial.research.version,
    researchHash: initial.research.contentSha256,
    sources: sources.map(({ key, sourceUrl, title, contentSha256, retrievalStatus }) => ({ key, sourceUrl, title, contentSha256, retrievalStatus })),
    claims,
  });
  const contentSha256 = sha256(canonical);

  try {
    const artifact = await client.$transaction(async (tx) => {
      const stageLock = await acquireEvidenceStageLock(tx, workflowRunId, ownerId);
      if (stageLock.count !== 1) fail("EVIDENCE_STAGE_NOT_CURRENT", "Evidence review is available only while this workflow is at Stage 2.", 409);
      const duplicate = await tx.articleWorkflowEvidenceArtifact.findFirst({
        where: { workflowRunId, idempotencyKey }, include: { sources: true },
      });
      if (duplicate) {
        if (duplicate.idempotencyRequestHash !== requestHash) fail("IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for a different evidence review.", 409);
        return duplicate;
      }
      const context = await loadStage2Context(tx, workflowRunId, ownerId);
      const latest = await tx.articleWorkflowEvidenceArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
      if ((latest?.version ?? 0) !== expectedVersion || (latest?.contentSha256 ?? null) !== expectedHash) fail("EVIDENCE_VERSION_CONFLICT", "Evidence changed since it was loaded. Refresh before saving.", 409);
      if (context.research.version !== initial.research.version || context.research.contentSha256 !== initial.research.contentSha256) fail("RESEARCH_VERSION_CONFLICT", "Approved research changed. Refresh Stage 2 before saving.", 409);
      const version = (latest?.version ?? 0) + 1;
      return tx.articleWorkflowEvidenceArtifact.create({
        data: {
          workflowRunId,
          version,
          inputResearchVersion: context.research.version,
          inputResearchHash: context.research.contentSha256,
          idempotencyKey,
          idempotencyRequestHash: requestHash,
          claims,
          contentSha256,
          sources: { create: sources.map((source) => ({
            workflowRunId,
            sourceKey: source.key,
            sourceUrl: source.sourceUrl,
            title: source.title,
            content: source.content,
            contentSha256: source.contentSha256,
            retrievalStatus: source.retrievalStatus,
          })) },
        },
        include: { sources: true },
      });
    });
    return { evidence: presentArtifact(artifact), workflow: await client.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true, researchApprovals: true } }) };
  } catch (error) {
    if (error?.code === "P2002") fail("EVIDENCE_VERSION_CONFLICT", "Another evidence save completed first. Refresh before saving again.", 409);
    throw error;
  }
}

export async function approveEvidenceReview({ workflowRunId, ownerId, evidenceVersion, evidenceHash }, { client = prisma } = {}) {
  if (!Number.isSafeInteger(evidenceVersion) || evidenceVersion < 1 || typeof evidenceHash !== "string" || !hashPattern.test(evidenceHash)) fail("INVALID_EVIDENCE_APPROVAL", "Evidence approval needs a valid version and SHA-256 hash.", 400);
  try {
    return await client.$transaction(async (tx) => {
      const stageLock = await acquireEvidenceStageLock(tx, workflowRunId, ownerId);
      if (stageLock.count !== 1) {
        const priorApproval = await tx.workflowEvidenceApproval.findUnique({
          where: { workflowRunId_evidenceVersion_evidenceHash: { workflowRunId, evidenceVersion, evidenceHash: evidenceHash.toLowerCase() } },
        });
        if (priorApproval) return tx.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true, researchApprovals: true, evidenceApprovals: true } });
        const latest = await tx.articleWorkflowEvidenceArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
        if (!latest || latest.version !== evidenceVersion || latest.contentSha256 !== evidenceHash.toLowerCase()) {
          fail("EVIDENCE_VERSION_MISMATCH", "Approval must match the latest saved evidence version and hash.", 409);
        }
        fail("EVIDENCE_STAGE_NOT_CURRENT", "Evidence review is available only while this workflow is at Stage 2.", 409);
      }
      const context = await loadStage2Context(tx, workflowRunId, ownerId);
      const artifact = await tx.articleWorkflowEvidenceArtifact.findFirst({
        where: { workflowRunId, version: evidenceVersion, contentSha256: evidenceHash.toLowerCase() }, include: { sources: true },
      });
      const latest = await tx.articleWorkflowEvidenceArtifact.findFirst({ where: { workflowRunId }, orderBy: { version: "desc" } });
      if (!artifact || latest?.id !== artifact.id) fail("EVIDENCE_VERSION_MISMATCH", "Approval must match the latest saved evidence version and hash.", 409);
      if (artifact.inputResearchVersion !== context.research.version || artifact.inputResearchHash !== context.research.contentSha256) fail("RESEARCH_VERSION_CONFLICT", "This evidence review is based on different research. Refresh Stage 2.", 409);
      const unresolved = artifact.claims.filter((claim) => claim.status === "UNREVIEWED");
      if (unresolved.length) fail("EVIDENCE_REVIEW_INCOMPLETE", "Review every extracted claim as verified, unsupported, or conflicting before approval.", 409);
      const existing = await tx.workflowEvidenceApproval.findUnique({ where: { workflowRunId_evidenceVersion_evidenceHash: { workflowRunId, evidenceVersion, evidenceHash: evidenceHash.toLowerCase() } } });
      if (existing) return tx.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true, researchApprovals: true, evidenceApprovals: true } });
      const evidenceStage = await tx.articleWorkflowStage.findFirst({ where: { workflowRunId, stage: "EVIDENCE" } });
      if (!evidenceStage || evidenceStage.status !== "PENDING") fail("EVIDENCE_STAGE_INVALID", "Evidence approval is not available at this workflow stage.", 409);
      await tx.workflowEvidenceApproval.create({ data: { workflowRunId, evidenceArtifactId: artifact.id, approverId: ownerId, evidenceVersion, evidenceHash: evidenceHash.toLowerCase() } });
      const updated = await tx.articleWorkflowStage.updateMany({
        where: { workflowRunId, stage: "EVIDENCE", status: "PENDING" },
        data: {
          status: "COMPLETED", startedAt: new Date(), completedAt: new Date(),
          inputVersion: context.research.version, outputVersion: evidenceVersion, artifactHash: evidenceHash.toLowerCase(),
          checkpointMetadata: { sourceCount: artifact.sources.length, claimCount: artifact.claims.length, manualImport: artifact.sources.some((source) => source.retrievalStatus !== "RETRIEVED") },
        },
      });
      if (updated.count !== 1) fail("EVIDENCE_STAGE_CONFLICT", "Evidence stage changed during approval.", 409);
      await tx.articleWorkflowRun.update({ where: { id: workflowRunId }, data: { currentStage: "OUTLINE" } });
      return tx.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true, researchApprovals: true, evidenceApprovals: true } });
    });
  } catch (error) {
    if (error?.code === "P2002") {
      const approval = await client.workflowEvidenceApproval.findUnique({ where: { workflowRunId_evidenceVersion_evidenceHash: { workflowRunId, evidenceVersion, evidenceHash: evidenceHash.toLowerCase() } } });
      if (approval) return client.articleWorkflowRun.findFirst({ where: { id: workflowRunId, ownerId }, include: { stages: true, researchApprovals: true, evidenceApprovals: true } });
    }
    throw error;
  }
}
