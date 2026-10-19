
import { prisma } from "../db/prisma.js";

import {
  transitionArticleWorkflowStage,
} from "./articleWorkflowService.js";

export async function recoverStage1Research({
  workflowRunId,
  ownerId,
  generationStopped = false,
}) {
  if (
    typeof workflowRunId !== "string" ||
    !workflowRunId.trim() ||
    typeof ownerId !== "string" ||
    !ownerId.trim()
  ) {
    throw new Error("Valid workflow and owner are required.");
  }

  const workflow = await prisma.articleWorkflowRun.findFirst({
    where: {
      id: workflowRunId,
      ownerId,
    },
    include: {
      stages: {
        where: { stage: "RESEARCH" },
      },
    },
  });

  if (!workflow) {
    throw new Error("Workflow not found.");
  }

  if (
    workflow.status === "ACTIVE" &&
    workflow.currentStage === "RESEARCH_APPROVAL"
  ) {
    return {
      status: "AWAITING_APPROVAL",
      workflow,
    };
  }

  if (
    workflow.status !== "ACTIVE" ||
    workflow.currentStage !== "RESEARCH" ||
    workflow.stages[0]?.status !== "RUNNING"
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

  const saved = await prisma.articleWorkflowResearchArtifact.findFirst({
    where: { workflowRunId },
    orderBy: { version: "desc" },
    select: {
      version: true,
      contentSha256: true,
    },
  });

  if (!saved) {
    throw new Error(
      "No saved research exists. This workflow requires manual investigation."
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
      client: prisma,
      ownerId,
    },
  );

  return {
    status: "AWAITING_APPROVAL",
    workflow: updated,
    recoveredVersion: saved.version,
  };
}
