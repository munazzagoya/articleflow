import assert from "node:assert/strict";
import express from "express";
import test from "node:test";
import { createArticleWorkflowRouter } from "../src/routes/articleWorkflowRoutes.js";
import {
  approveArticleWorkflowResearch,
  ArticleWorkflowError,
  articleWorkflowStages,
  createArticleWorkflowRun,
  getArticleWorkflowRun,
  resumeArticleWorkflowRun,
  transitionArticleWorkflowStage,
} from "../src/services/articleWorkflowService.js";
import { createCsrfToken } from "../src/services/authService.js";

const ownerId = "workflow-owner";
const foreignOwnerId = "another-workflow-owner";
const idempotencyKey = "phase-one-test-key";
const researchHash = "a".repeat(64);
const alternateHash = "b".repeat(64);
const testSessionToken = "c".repeat(64);
const testSessionSecret = "articleflow-workflow-test-secret-long-enough";
const testOrigin = "http://localhost:5173";

function createWorkflowClient() {
  const state = {
    runs: [],
    stages: [],
    approvals: [],
    runSequence: 0,
    stageSequence: 0,
  };
  const withRelations = (run) => run && ({
    ...run,
    stages: state.stages.filter((stage) => stage.workflowRunId === run.id),
    researchApprovals: state.approvals.filter(
      (approval) => approval.workflowRunId === run.id,
    ),
  });
  const client = {
    state,
    $transaction: async (operation) => operation(client),
    applicationSettings: {
      findUnique: async () => ({
        activePrompt: {
          currentActiveVersion: { id: "immutable-prompt-version-7" },
        },
        defaultWorkflow: { id: "configured-generation-workflow" },
      }),
    },
    articleWorkflowRun: {
      findUnique: async ({ where }) => {
        const compound = where.ownerId_idempotencyKey;
        return withRelations(state.runs.find(
          (run) =>
            run.ownerId === compound.ownerId &&
            run.idempotencyKey === compound.idempotencyKey,
        ));
      },
      findFirst: async ({ where }) =>
        withRelations(state.runs.find(
          (run) => run.id === where.id && run.ownerId === where.ownerId,
        )),
      create: async ({ data }) => {
        if (state.runs.some(
          (run) => run.ownerId === data.ownerId && run.idempotencyKey === data.idempotencyKey,
        )) {
          const error = new Error("Unique constraint");
          error.code = "P2002";
          throw error;
        }
        const id = `workflow-${++state.runSequence}`;
        const now = new Date();
        const run = {
          id,
          ownerId: data.ownerId,
          keyword: data.keyword,
          idempotencyKey: data.idempotencyKey,
          status: data.status ?? "ACTIVE",
          currentStage: data.currentStage,
          promptVersionId: data.promptVersionId,
          workflowId: data.workflowId,
          createdAt: now,
          updatedAt: now,
        };
        state.runs.push(run);
        for (const stageData of data.stages.create) {
          state.stages.push({
            id: `workflow-stage-${++state.stageSequence}`,
            workflowRunId: id,
            stage: stageData.stage,
            status: stageData.status,
            startedAt: null,
            completedAt: null,
            inputVersion: null,
            outputVersion: null,
            artifactHash: null,
            checkpointMetadata: null,
            createdAt: now,
            updatedAt: now,
          });
        }
        return withRelations(run);
      },
      update: async ({ where, data }) => {
        const run = state.runs.find((item) => item.id === where.id);
        Object.assign(run, data, { updatedAt: new Date() });
        return withRelations(run);
      },
    },
    articleWorkflowStage: {
      findFirst: async ({ where }) => state.stages.find(
        (stage) =>
          stage.workflowRunId === where.workflowRunId &&
          stage.stage === where.stage,
      ) ?? null,
      updateMany: async ({ where, data }) => {
        const stage = state.stages.find(
          (item) =>
            item.workflowRunId === where.workflowRunId &&
            item.stage === where.stage &&
            item.status === where.status,
        );
        if (!stage) return { count: 0 };
        Object.assign(stage, data, { updatedAt: new Date() });
        return { count: 1 };
      },
    },
    workflowResearchApproval: {
      findUnique: async ({ where }) => {
        const compound = where.workflowRunId_researchVersion_researchHash;
        return state.approvals.find(
          (approval) =>
            approval.workflowRunId === compound.workflowRunId &&
            approval.researchVersion === compound.researchVersion &&
            approval.researchHash === compound.researchHash,
        ) ?? null;
      },
      create: async ({ data }) => {
        if (state.approvals.some(
          (approval) =>
            approval.workflowRunId === data.workflowRunId &&
            approval.researchVersion === data.researchVersion &&
            approval.researchHash === data.researchHash,
        )) {
          const error = new Error("Unique constraint");
          error.code = "P2002";
          throw error;
        }
        const approval = { id: `approval-${state.approvals.length + 1}`, ...data };
        state.approvals.push(approval);
        return approval;
      },
    },
  };
  return client;
}

async function createRun(client, overrides = {}) {
  return createArticleWorkflowRun({
    keyword: "  Matter   Intake  ",
    idempotencyKey,
    ...overrides,
  }, { client, ownerId });
}

async function completeResearch(client, id = "workflow-1") {
  await transitionArticleWorkflowStage(
    { id, stage: "RESEARCH", action: "start" },
    { client, ownerId },
  );
  return transitionArticleWorkflowStage(
    {
      id,
      stage: "RESEARCH",
      action: "complete",
      outputVersion: 3,
      artifactHash: researchHash,
      checkpointMetadata: { sourceCount: 4, manualImport: true },
    },
    { client, ownerId },
  );
}

test("workflow creation snapshots immutable versions and creates all ordered stages", async () => {
  const client = createWorkflowClient();
  const result = await createRun(client);

  assert.equal(result.created, true);
  assert.equal(result.workflow.keyword, "Matter Intake");
  assert.equal(result.workflow.ownerId, ownerId);
  assert.equal(result.workflow.status, "ACTIVE");
  assert.equal(result.workflow.currentStage, "RESEARCH");
  assert.equal(result.workflow.promptVersionId, "immutable-prompt-version-7");
  assert.equal(result.workflow.workflowId, "configured-generation-workflow");
  assert.deepEqual(
    result.workflow.stages.map(({ stage, status }) => ({ stage, status })),
    articleWorkflowStages.map((stage) => ({ stage, status: "PENDING" })),
  );
});

test("workflow creation is idempotent per owner and rejects a reused key for another keyword", async () => {
  const client = createWorkflowClient();
  const first = await createRun(client);
  const repeated = await createRun(client);

  assert.equal(repeated.created, false);
  assert.equal(repeated.workflow.id, first.workflow.id);
  assert.equal(client.state.runs.length, 1);
  await assert.rejects(
    createRun(client, { keyword: "Different topic" }),
    (error) =>
      error instanceof ArticleWorkflowError &&
      error.code === "IDEMPOTENCY_KEY_REUSED" &&
      error.httpStatus === 409,
  );
});

test("stage transitions are ordered, checkpointed and resumable without repeating completed work", async () => {
  const client = createWorkflowClient();
  const { workflow } = await createRun(client);
  const started = await transitionArticleWorkflowStage(
    { id: workflow.id, stage: "RESEARCH", action: "start", inputVersion: 1 },
    { client, ownerId },
  );
  assert.equal(started.stages[0].status, "RUNNING");
  assert.ok(started.stages[0].startedAt instanceof Date);

  const resumed = await resumeArticleWorkflowRun(workflow.id, { client, ownerId });
  assert.equal(resumed.stages[0].status, "RUNNING");
  assert.equal(client.state.stages.filter(({ stage }) => stage === "RESEARCH").length, 1);

  const completed = await transitionArticleWorkflowStage(
    {
      id: workflow.id,
      stage: "RESEARCH",
      action: "complete",
      outputVersion: 3,
      artifactHash: researchHash,
      checkpointMetadata: { sourceCount: 4, manualImport: true },
    },
    { client, ownerId },
  );
  assert.equal(completed.currentStage, "RESEARCH_APPROVAL");
  assert.equal(completed.stages[0].status, "COMPLETED");
  assert.equal(completed.stages[0].outputVersion, 3);
  assert.equal(completed.stages[0].artifactHash, researchHash);
  assert.deepEqual(completed.stages[0].checkpointMetadata, {
    sourceCount: 4,
    manualImport: true,
  });

  const repeatedCompletion = await transitionArticleWorkflowStage(
    {
      id: workflow.id,
      stage: "RESEARCH",
      action: "complete",
      outputVersion: 3,
      artifactHash: researchHash,
      checkpointMetadata: { sourceCount: 4, manualImport: true },
    },
    { client, ownerId },
  );
  assert.equal(repeatedCompletion.currentStage, "RESEARCH_APPROVAL");
});

test("workflow transitions reject out-of-order work and unsafe checkpoint payloads", async () => {
  const client = createWorkflowClient();
  const { workflow } = await createRun(client);
  await assert.rejects(
    transitionArticleWorkflowStage(
      { id: workflow.id, stage: "DRAFT", action: "start" },
      { client, ownerId },
    ),
    (error) => error.code === "WORKFLOW_STAGE_OUT_OF_ORDER",
  );
  await transitionArticleWorkflowStage(
    { id: workflow.id, stage: "RESEARCH", action: "start" },
    { client, ownerId },
  );
  await assert.rejects(
    transitionArticleWorkflowStage(
      {
        id: workflow.id,
        stage: "RESEARCH",
        action: "complete",
        outputVersion: 1,
        artifactHash: researchHash,
        checkpointMetadata: { note: "Do not persist arbitrary text." },
      },
      { client, ownerId },
    ),
    (error) => error.code === "INVALID_CHECKPOINT",
  );
});

test("research approval is owner-scoped, idempotent and bound to the exact completed research hash", async () => {
  const client = createWorkflowClient();
  const { workflow } = await createRun(client);
  await completeResearch(client, workflow.id);

  await assert.rejects(
    approveArticleWorkflowResearch(
      {
        id: workflow.id,
        researchVersion: 3,
        researchHash: alternateHash,
      },
      { client, ownerId },
    ),
    (error) => error.code === "RESEARCH_VERSION_MISMATCH",
  );
  await assert.rejects(
    approveArticleWorkflowResearch(
      {
        id: workflow.id,
        researchVersion: 3,
        researchHash,
      },
      { client, ownerId: foreignOwnerId },
    ),
    (error) => error.code === "WORKFLOW_NOT_FOUND" && error.httpStatus === 404,
  );

  const approved = await approveArticleWorkflowResearch(
    {
      id: workflow.id,
      researchVersion: 3,
      researchHash,
    },
    { client, ownerId },
  );
  assert.equal(approved.currentStage, "EVIDENCE");
  assert.equal(approved.stages[1].status, "COMPLETED");
  assert.equal(approved.stages[1].artifactHash, researchHash);
  assert.equal(approved.researchApprovals.length, 1);
  assert.equal(approved.researchApprovals[0].approverId, ownerId);

  const repeated = await approveArticleWorkflowResearch(
    {
      id: workflow.id,
      researchVersion: 3,
      researchHash,
    },
    { client, ownerId },
  );
  assert.equal(repeated.researchApprovals.length, 1);
  assert.equal(repeated.currentStage, "EVIDENCE");
});

test("workflow reads and resume are restricted to the owning user", async () => {
  const client = createWorkflowClient();
  const { workflow } = await createRun(client);

  assert.equal(
    (await getArticleWorkflowRun(workflow.id, { client, ownerId })).id,
    workflow.id,
  );
  await assert.rejects(
    getArticleWorkflowRun(workflow.id, { client, ownerId: foreignOwnerId }),
    (error) => error.code === "WORKFLOW_NOT_FOUND" && error.httpStatus === 404,
  );
  await assert.rejects(
    resumeArticleWorkflowRun(workflow.id, { client, ownerId: foreignOwnerId }),
    (error) => error.code === "WORKFLOW_NOT_FOUND" && error.httpStatus === 404,
  );
});

function requestHeaders({ csrf = true, origin = true } = {}) {
  return {
    "content-type": "application/json",
    ...(origin ? { origin: testOrigin } : {}),
    ...(csrf
      ? { "x-csrf-token": createCsrfToken(testSessionToken, testSessionSecret) }
      : {}),
  };
}

async function listen(app, context) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  return `http://127.0.0.1:${server.address().port}/api`;
}

test("workflow routes require a session, trusted origin, CSRF proof, and the disabled feature flag", async (context) => {
  const client = createWorkflowClient();
  const app = express();
  app.use(express.json());
  app.use("/api", (request, _response, next) => {
    request.user = { id: ownerId, role: "USER" };
    request.authSessionToken = testSessionToken;
    next();
  });
  const configuredEnablement = process.env.ARTICLE_STAGED_WORKFLOW_ENABLED;
  delete process.env.ARTICLE_STAGED_WORKFLOW_ENABLED;
  let disabledRouter;
  try {
    disabledRouter = createArticleWorkflowRouter({
      client,
      sessionSecret: testSessionSecret,
      allowedOrigins: [testOrigin],
    });
  } finally {
    if (configuredEnablement !== undefined) {
      process.env.ARTICLE_STAGED_WORKFLOW_ENABLED = configuredEnablement;
    }
  }
  app.use("/api", disabledRouter);
  const baseUrl = await listen(app, context);
  const response = await fetch(`${baseUrl}/workflows`, {
    method: "POST",
    headers: requestHeaders(),
    body: JSON.stringify({ keyword: "No database access while disabled" }),
  });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, "ARTICLE_WORKFLOW_DISABLED");
  assert.equal(client.state.runs.length, 0);

  const unauthenticatedApp = express();
  unauthenticatedApp.use(express.json());
  unauthenticatedApp.use("/api", createArticleWorkflowRouter({
    enabled: true,
    client,
    sessionSecret: testSessionSecret,
    allowedOrigins: [testOrigin],
  }));
  const unauthenticatedBaseUrl = await listen(unauthenticatedApp, context);
  const unauthenticated = await fetch(`${unauthenticatedBaseUrl}/workflows`, {
    method: "POST",
    headers: requestHeaders(),
    body: JSON.stringify({ keyword: "Unauthenticated" }),
  });
  assert.equal(unauthenticated.status, 401);

  const csrfApp = express();
  csrfApp.use(express.json());
  csrfApp.use("/api", (request, _response, next) => {
    request.user = { id: ownerId, role: "USER" };
    request.authSessionToken = testSessionToken;
    next();
  });
  csrfApp.use("/api", createArticleWorkflowRouter({
    enabled: true,
    client,
    sessionSecret: testSessionSecret,
    allowedOrigins: [testOrigin],
  }));
  const csrfBaseUrl = await listen(csrfApp, context);

  const untrustedOrigin = await fetch(`${csrfBaseUrl}/workflows`, {
    method: "POST",
    headers: requestHeaders({ origin: false }),
    body: JSON.stringify({ keyword: "Protected request" }),
  });
  assert.equal(untrustedOrigin.status, 403);
  assert.equal((await untrustedOrigin.json()).error.code, "UNTRUSTED_ORIGIN");

  const protectedRequest = await fetch(`${csrfBaseUrl}/workflows`, {
    method: "POST",
    headers: requestHeaders({ csrf: false }),
    body: JSON.stringify({ keyword: "Protected request" }),
  });
  assert.equal(protectedRequest.status, 403);
  assert.equal((await protectedRequest.json()).error.code, "CSRF_VALIDATION_FAILED");
});
