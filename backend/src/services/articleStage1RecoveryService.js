
import { prisma } from "../db/prisma.js";

import {
  transitionArticleWorkflowStage,
} from "./articleWorkflowService.js";

export async function recoverStage1Research({
  workflowRunId,
  ownerId,
  generationStopped = false,
  client = prisma,
}) {
  if (
    typeof workflowRunId !== "string" ||
    !workflowRunId.trim() ||
    typeof ownerId !== "string" ||
    !ownerId.trim()
  ) {
    throw new Error("Valid workflow and owner are required.");
  }

  const workflow = await client.articleWorkflowRun.findFirst({
    where: {
      id: workflowRunId,
      ownerId,
    },
    include: {
      stages: { where: { stage: { in: ["RESEARCH", "RESEARCH_APPROVAL"] } } },
    },
  });

  if (!workflow) {
    throw new Error("Workflow not found.");
  }

  if (
    workflow.status === "ACTIVE" &&
    workflow.currentStage === "RESEARCH_APPROVAL" &&
    workflow.stages.find(({ stage }) => stage === "RESEARCH_APPROVAL")?.status === "RUNNING"
  ) {
    if (generationStopped !== true) {
      throw new Error("Recovery blocked: first confirm that the original AI generation process has stopped.");
    }
    const unlocked = await client.articleWorkflowStage.updateMany({
      where: { workflowRunId, stage: "RESEARCH_APPROVAL", status: "RUNNING" },
      data: { status: "PENDING", startedAt: null },
    });
    if (unlocked.count !== 1) throw new Error("Research revision recovery conflicted with another request.");
    return {
      status: "AWAITING_APPROVAL",
      workflow: await client.articleWorkflowRun.findFirst({
        where: { id: workflowRunId, ownerId },
        include: { stages: true, researchApprovals: true },
      }),
    };
  }

  const researchStage = workflow.stages.find(({ stage }) => stage === "RESEARCH");
  if (
    workflow.status !== "ACTIVE" ||
    workflow.currentStage !== "RESEARCH" ||
    !["RUNNING", "PENDING"].includes(researchStage?.status)
  ) {
    throw new Error(
      "Workflow is not eligible for research recovery."
    );
  }

  if (generationStopped !== true) {
    throw new Error(
      "Recovery blocked: first confirm that the original AI generation process has stopped."
    );
  }

  const saved = await client.articleWorkflowResearchArtifact.findFirst({
    where: { workflowRunId },
    orderBy: { version: "desc" },
    select: {
      version: true,
      contentSha256: true,
    },
  });

  if (!saved) {
    if (researchStage.status === "RUNNING") {
      const released = await client.articleWorkflowStage.updateMany({
        where: { workflowRunId, stage: "RESEARCH", status: "RUNNING" },
        data: { status: "PENDING", startedAt: null },
      });
      if (released.count !== 1) throw new Error("Research recovery conflicted with another request.");
    }
    return {
      status: "RETRY_ALLOWED",
      workflow: await client.articleWorkflowRun.findFirst({
        where: { id: workflowRunId, ownerId },
        include: { stages: true, researchApprovals: true },
      }),
    };
  }

  if (researchStage.status === "PENDING") {
    await transitionArticleWorkflowStage(
      { id: workflowRunId, stage: "RESEARCH", action: "start" },
      { client, ownerId },
    );
  }

  const updated = await transitionArticleWorkflowStage(
    {
      id: workflowRunId,
      stage: "RESEARCH",
      action: "complete",
      outputVersion: saved.version,
      artifactHash: saved.contentSha256,
      checkpointMetadata: {},
    },
    {
      client,
      ownerId,
    },
  );

  return {
    status: "AWAITING_APPROVAL",
    workflow: updated,
    recoveredVersion: saved.version,
  };
}
