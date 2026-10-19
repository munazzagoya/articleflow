import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();

function hashResearch(content) {
  return createHash("sha256").update(content).digest("hex");
}

export async function saveStage1Research({
  workflowRunId,
  ownerId,
  content
}) {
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
      return await db.$transaction(async (tx) => {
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
  ownerId
}) {
  if (!workflowRunId || !ownerId) {
    throw new Error("Workflow and owner are required.");
  }

  const run = await db.articleWorkflowRun.findFirst({
    where: {
      id: workflowRunId,
      ownerId
    },
    select: { id: true }
  });

  if (!run) {
    throw new Error("Workflow not found.");
  }

  return db.articleWorkflowResearchArtifact.findFirst({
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
