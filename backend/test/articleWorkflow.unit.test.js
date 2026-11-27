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
import { generateStage1Research } from "../src/services/articleStage1GenerationService.js";
import { getLatestStage1Research } from "../src/services/articleWorkflowResearchService.js";
import { recoverStage1Research } from "../src/services/articleStage1RecoveryService.js";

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
    artifacts: [],
    runSequence: 0,
    stageSequence: 0,
  };
  const withRelations = (run) => run && ({
    ...run,
    workflow: {
      aiProvider: {
        enabled: true,
        identifier: "cloudflare-workers-ai",
        modelConfigurationMetadata: { modelId: "@cf/meta/test-model" },
      },
      generationLimits: { maxOutputTokens: 2048, timeoutMs: 10000 },
    },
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
        defaultModel: "@cf/meta/test-model",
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
    articleWorkflowResearchArtifact: {
      findFirst: async ({ where, orderBy }) => {
        const matches = state.artifacts.filter((artifact) => artifact.workflowRunId === where.workflowRunId);
        const descending = orderBy?.version === "desc" || orderBy?.version?.desc;
        return matches.sort((a, b) => descending ? b.version - a.version : a.version - b.version)[0] ?? null;
      },
      create: async ({ data }) => {
        const artifact = { id: `artifact-${state.artifacts.length + 1}`, ...data, createdAt: new Date() };
        state.artifacts.push(artifact);
        return artifact;
      },
    },
    prompt: {
      findFirst: async () => ({ versions: [{ originalInstructions: "Use only the submitted source material." }] }),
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
  client.state.artifacts.push({
    workflowRunId: id,
    version: 3,
    contentSha256: researchHash,
  });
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
  client.state.artifacts.push({
    workflowRunId: workflow.id,
    version: 3,
    contentSha256: researchHash,
  });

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

test("evidence stage cannot be started or completed through the generic transition endpoint", async () => {
  await assert.rejects(
    transitionArticleWorkflowStage({ id: "run", stage: "EVIDENCE", action: "start" }, { ownerId }),
    (error) => error.code === "EVIDENCE_APPROVAL_REQUIRED",
  );
  await assert.rejects(
    transitionArticleWorkflowStage({
      id: "run", stage: "EVIDENCE", action: "complete", outputVersion: 1,
      artifactHash: "a".repeat(64), checkpointMetadata: {},
    }, { ownerId }),
    (error) => error.code === "EVIDENCE_APPROVAL_REQUIRED",
  );
});

test("outline stage cannot be started or completed through the generic transition endpoint", async () => {
  for (const action of ["start", "complete"]) {
    await assert.rejects(transitionArticleWorkflowStage({
      id: "run", stage: "OUTLINE", action, outputVersion: 1,
      artifactHash: "a".repeat(64), checkpointMetadata: {},
    }, { ownerId }), (error) => error.code === "OUTLINE_APPROVAL_REQUIRED");
  }
});

test("draft completion cannot bypass hash-bound Stage 4 approval", async () => {
  await assert.rejects(transitionArticleWorkflowStage({
    id: "run", stage: "DRAFT", action: "complete", outputVersion: 1,
    artifactHash: "a".repeat(64), checkpointMetadata: {},
  }, { ownerId }), (error) => error.code === "DRAFT_APPROVAL_REQUIRED");
});

test("validation completion cannot bypass the latest hash-bound report decision", async () => {
  for (const action of ["start", "complete", "fail"]) await assert.rejects(transitionArticleWorkflowStage({
    id: "run", stage: "VALIDATION", action, outputVersion: 1,
    artifactHash: "a".repeat(64), checkpointMetadata: {},
  }, { ownerId }), (error) => error.code === "VALIDATION_DECISION_REQUIRED");
});

test("unimplemented Stage 6 cannot be started through a generic stage transition", async () => {
  await assert.rejects(transitionArticleWorkflowStage({ id: "run", stage: "REVISION", action: "start" }, { ownerId }), { code: "REVISION_STAGE_UNAVAILABLE" });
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

test("mocked Stage 1 persists, retrieves, revises with a new hash, and approves only the latest version", async () => {
  const client = createWorkflowClient();
  const { workflow: run } = await createRun(client, { idempotencyKey: "stage1-mocked-flow" });
  const mockOutputs = [
    "Research v1: sourced facts from supplied notes.",
    "Research v2: corrected facts and expanded scope.",
  ];
  let providerCalls = 0;
  const providerFactory = () => ({
    generate: async ({ contents }) => {
      providerCalls += 1;
      if (providerCalls === 2) assert.match(contents, /Correct the dates/);
      return { text: mockOutputs[providerCalls - 1], finishReason: "STOP" };
    },
  });

  const generated = await generateStage1Research({
    workflowRunId: run.id,
    ownerId,
    sourceText: "Verified source notes for the topic.",
    client,
    providerFactory,
    workflowEnabled: true,
  });
  assert.equal(generated.research.version, 1);
  assert.equal(generated.workflow.currentStage, "RESEARCH_APPROVAL");
  const saved = await getLatestStage1Research({ workflowRunId: run.id, ownerId }, { client });
  assert.equal(saved.content, mockOutputs[0]);
  assert.equal(saved.contentSha256, generated.research.contentSha256);

  const revised = await generateStage1Research({
    workflowRunId: run.id,
    ownerId,
    revision: true,
    revisionInstruction: "Correct the dates and expand scope.",
    client,
    providerFactory,
    workflowEnabled: true,
  });
  assert.equal(revised.research.version, 2);
  assert.notEqual(revised.research.contentSha256, generated.research.contentSha256);
  assert.deepEqual(client.state.artifacts.map(({ version, content }) => ({ version, content })), [
    { version: 1, content: mockOutputs[0] },
    { version: 2, content: mockOutputs[1] },
  ]);
  assert.equal((await getLatestStage1Research({ workflowRunId: run.id, ownerId }, { client })).content, mockOutputs[1]);

  const approved = await approveArticleWorkflowResearch({
    id: run.id,
    researchVersion: revised.research.version,
    researchHash: revised.research.contentSha256,
  }, { client, ownerId });
  assert.equal(approved.currentStage, "EVIDENCE");
  assert.equal(approved.researchApprovals[0].researchVersion, 2);
  assert.equal(providerCalls, 2);
});

test("failed and duplicate Stage 1 requests safely release or retain the generation lock", async () => {
  const client = createWorkflowClient();
  const { workflow } = await createRun(client, { idempotencyKey: "stage1-lock-test" });
  const base = {
    workflowRunId: workflow.id,
    ownerId,
    sourceText: "Source notes for the article.",
    client,
    workflowEnabled: true,
  };
  await assert.rejects(generateStage1Research({
    ...base,
    providerFactory: () => ({ generate: async () => { throw new Error("mock provider failure"); } }),
  }));
  assert.equal(client.state.stages.find(({ stage }) => stage === "RESEARCH").status, "PENDING");

  let providerStarted;
  const started = new Promise((resolve) => { providerStarted = resolve; });
  let releaseProvider;
  const providerGate = new Promise((resolve) => { releaseProvider = resolve; });
  let calls = 0;
  const providerFactory = () => ({ generate: async () => {
    calls += 1;
    providerStarted();
    await providerGate;
    return { text: "Mock research after lock test.", finishReason: "STOP" };
  } });
  const first = generateStage1Research({ ...base, providerFactory });
  await started;
  await assert.rejects(generateStage1Research({ ...base, providerFactory }), /already running|not ready/i);
  releaseProvider();
  await first;
  assert.equal(calls, 1);
});

test("confirmed recovery unlocks interrupted generation without an artifact for a safe retry", async () => {
  const client = createWorkflowClient();
  const { workflow } = await createRun(client, { idempotencyKey: "stage1-recovery-test" });
  await transitionArticleWorkflowStage({ id: workflow.id, stage: "RESEARCH", action: "start" }, { client, ownerId });
  await assert.rejects(recoverStage1Research({ workflowRunId: workflow.id, ownerId, client }), /confirm/i);
  const recovered = await recoverStage1Research({
    workflowRunId: workflow.id, ownerId, generationStopped: true, client,
  });
  assert.equal(recovered.status, "RETRY_ALLOWED");
  assert.equal(recovered.workflow.stages.find(({ stage }) => stage === "RESEARCH").status, "PENDING");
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
  const unauthenticatedValidation = await fetch(`${unauthenticatedBaseUrl}/workflows/not-owned/validation`);
  assert.equal(unauthenticatedValidation.status, 401, "Stage 5 report reads require an authenticated session");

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
  const protectedValidation = await fetch(`${csrfBaseUrl}/workflows/not-owned/validation/run`, {
    method: "POST",
    headers: requestHeaders({ csrf: false, "idempotency-key": "validation-route-test-123" }),
    body: JSON.stringify({}),
  });
  assert.equal(protectedValidation.status, 403, "Stage 5 report creation requires CSRF proof");
});

test("mocked workflow HTTP API completes create, generate, retrieve, revise, and approval responses", async (context) => {
  const client = createWorkflowClient();
  let generation = 0;
  const app = express();
  app.use(express.json());
  app.use("/api", (request, _response, next) => {
    request.user = { id: ownerId, role: "USER" };
    request.authSessionToken = testSessionToken;
    next();
  });
  app.use("/api", createArticleWorkflowRouter({
    enabled: true,
    workflowEnabled: true,
    client,
    providerFactory: () => ({ generate: async () => ({
      text: `HTTP mocked research v${++generation}`,
      finishReason: "STOP",
    }) }),
    sessionSecret: testSessionSecret,
    allowedOrigins: [testOrigin],
  }));
  const baseUrl = await listen(app, context);
  const created = await fetch(`${baseUrl}/workflows`, {
    method: "POST",
    headers: { ...requestHeaders(), "idempotency-key": "http-stage1-test" },
    body: JSON.stringify({ keyword: "HTTP workflow topic" }),
  });
  assert.equal(created.status, 201);
  const { workflow } = await created.json();

  const generatedResponse = await fetch(`${baseUrl}/workflows/${workflow.id}/research/generate`, {
    method: "POST",
    headers: requestHeaders(),
    body: JSON.stringify({ sourceText: "HTTP integration source notes" }),
  });
  assert.equal(generatedResponse.status, 200);
  const generated = await generatedResponse.json();
  assert.equal(generated.research.version, 1);
  assert.equal(generated.workflow.currentStage, "RESEARCH_APPROVAL");

  const retrievedResponse = await fetch(`${baseUrl}/workflows/${workflow.id}/research`);
  const retrieved = await retrievedResponse.json();
  assert.equal(retrieved.research.content, generated.research.content);

  const revisionResponse = await fetch(`${baseUrl}/workflows/${workflow.id}/research/revise`, {
    method: "POST",
    headers: requestHeaders(),
    body: JSON.stringify({ revisionInstruction: "Add the requested detail." }),
  });
  assert.equal(revisionResponse.status, 200);
  const revised = await revisionResponse.json();
  assert.equal(revised.research.version, 2);
  assert.notEqual(revised.research.contentSha256, generated.research.contentSha256);

  const approvalResponse = await fetch(`${baseUrl}/workflows/${workflow.id}/research-approval`, {
    method: "POST",
    headers: requestHeaders(),
    body: JSON.stringify({ researchVersion: revised.research.version, researchHash: revised.research.contentSha256 }),
  });
  assert.equal(approvalResponse.status, 200);
  assert.equal((await approvalResponse.json()).workflow.currentStage, "EVIDENCE");
});
