import { createHash } from "node:crypto";
import { PrismaClient } from "../generated/prisma-stage5/index.js";

const db = new PrismaClient();

function hashResearch(content) {
  return createHash("sha256").update(content).digest("hex");
}

export async function saveStage1Research({
  workflowRunId,
  ownerId,
  content,
}, { client = db } = {}) {
  if (!workflowRunId || !ownerId) {
    throw new Error("Workflow and owner are required.");
  }

  if (
    typeof content !== "string" ||
    !content.trim() ||
    content.length > 100000
  ) {
    throw new Error("Valid research content is required.");
  }

  const researchText = content.trim();

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await client.$transaction(async (tx) => {
        const run = await tx.articleWorkflowRun.findFirst({
          where: {
            id: workflowRunId,
            ownerId,
            status: "ACTIVE",
            currentStage: "RESEARCH"
          },
          select: { id: true }
        });

        if (!run) {
          throw new Error(
            "Active research workflow not found."
          );
        }

        const latest = await tx.articleWorkflowResearchArtifact.findFirst({
          where: { workflowRunId },
          orderBy: { version: "desc" },
          select: { version: true }
        });

        const version = (latest?.version ?? 0) + 1;

        return tx.articleWorkflowResearchArtifact.create({
          data: {
            workflowRunId,
            version,
            content: researchText,
            contentSha256: hashResearch(researchText)
          },
          select: {
            id: true,
            workflowRunId: true,
            version: true,
            content: true,
            contentSha256: true,
            createdAt: true
          }
        });
      });
    } catch (error) {
      if (error.code === "P2002" && attempt < 2) {
        continue;
      }

      throw error;
    }
  }

  throw new Error("Unable to save research version.");
}

export async function getLatestStage1Research({
  workflowRunId,
  ownerId,
}, { client = db } = {}) {
  if (!workflowRunId || !ownerId) {
    throw new Error("Workflow and owner are required.");
  }

  const run = await client.articleWorkflowRun.findFirst({
    where: {
      id: workflowRunId,
      ownerId
    },
    select: { id: true }
  });

  if (!run) {
    throw new Error("Workflow not found.");
  }

  return client.articleWorkflowResearchArtifact.findFirst({
    where: { workflowRunId },
    orderBy: { version: "desc" },
    select: {
      id: true,
      version: true,
      content: true,
      contentSha256: true,
      createdAt: true
    }
  });
}

export async function saveStage1ResearchRevision({
  workflowRunId,
  ownerId,
  content,
  inputVersion,
  inputHash,
}, { client = db } = {}) {
  if (typeof content !== "string" || !content.trim() || content.length > 100000) {
    throw new Error("Valid revised research is required.");
  }
  const researchText = content.trim();
  return client.$transaction(async (tx) => {
    const run = await tx.articleWorkflowRun.findFirst({
      where: { id: workflowRunId, ownerId, status: "ACTIVE", currentStage: "RESEARCH_APPROVAL" },
      select: { id: true },
    });
    if (!run) throw new Error("Active research approval workflow not found.");
    const [researchStage, approvalStage, latest] = await Promise.all([
      tx.articleWorkflowStage.findFirst({ where: { workflowRunId, stage: "RESEARCH" } }),
      tx.articleWorkflowStage.findFirst({ where: { workflowRunId, stage: "RESEARCH_APPROVAL" } }),
      tx.articleWorkflowResearchArtifact.findFirst({
        where: { workflowRunId }, orderBy: { version: "desc" },
      }),
    ]);
    if (approvalStage?.status !== "RUNNING") throw new Error("Research revision is not locked.");
    if (
      researchStage?.status !== "COMPLETED" ||
      researchStage.outputVersion !== inputVersion ||
      researchStage.artifactHash !== inputHash ||
      latest?.version !== inputVersion ||
      latest.contentSha256 !== inputHash
    ) throw new Error("Research changed while the revision was being generated. Reload and try again.");

    const saved = await tx.articleWorkflowResearchArtifact.create({
      data: {
        workflowRunId,
        version: inputVersion + 1,
        content: researchText,
        contentSha256: hashResearch(researchText),
      },
      select: {
        id: true, workflowRunId: true, version: true, content: true,
        contentSha256: true, createdAt: true,
      },
    });
    const updatedResearch = await tx.articleWorkflowStage.updateMany({
      where: { workflowRunId, stage: "RESEARCH", status: "COMPLETED", outputVersion: inputVersion, artifactHash: inputHash },
      data: { outputVersion: saved.version, artifactHash: saved.contentSha256 },
    });
    const unlockedApproval = await tx.articleWorkflowStage.updateMany({
      where: { workflowRunId, stage: "RESEARCH_APPROVAL", status: "RUNNING" },
      data: { status: "PENDING", startedAt: null, completedAt: null },
    });
    if (updatedResearch.count !== 1 || unlockedApproval.count !== 1) {
      throw new Error("Research changed while the revision was being saved.");
    }
    return saved;
  });
}
