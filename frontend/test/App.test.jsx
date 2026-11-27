import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App.jsx";
import { articleApi } from "../src/api.js";

vi.mock("../src/api.js", () => ({
  articleApi: {
    health: vi.fn(),
    status: vi.fn(),
    authConfiguration: vi.fn(),
    session: vi.fn(),
    register: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    listConversations: vi.fn(),
    listArticles: vi.fn(),
    generate: vi.fn(),
    getArticle: vi.fn(),
    downloadDocx: vi.fn(),
    getGenerationStatus: vi.fn(),
    getValidationReport: vi.fn(),
    getConversation: vi.fn(),
    createResearchWorkflow: vi.fn(),
    getResearchWorkflow: vi.fn(),
    getStage1Research: vi.fn(),
    generateStage1Research: vi.fn(),
    reviseStage1Research: vi.fn(),
    approveStage1Research: vi.fn(),
    getStage2Evidence: vi.fn(),
    getStage3Outline: vi.fn(),
    getStage4Draft: vi.fn(),
    getStage5Validation: vi.fn(),
    decideStage5Validation: vi.fn(),
  },
  getApiErrorMessage: (error) => error.message,
}));

const articleMarkdown = [
  "---",
  "title: Test",
  "---",
  "# Article heading",
  "",
  "- First point",
  "- [A source](https://example.org/source)",
].join("\n");

const savedArticleWithSeoMetadata = [
  "---",
  'title_tag: "Onit Matter Module: Implementation and Best Practices"',
  "title_tag_length: 53",
  'meta_description: "A search snippet that should remain in saved metadata."',
  "url_slug: onit-matter-module",
  "persona: Legal operations teams",
  "author: ArticleFlow",
  "category: Legal technology",
  "schema: Article",
  'h1: "Onit Matter Module Implementation and Best Practices"',
  "---",
  "",
  "## Introduction to the Onit Matter Module",
  "",
  "Onit Matter Module supports matter intake and legal workflow management.",
  "",
  "[Related guide](https://example.org/related-guide/)",
].join("\n");

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  articleApi.health.mockResolvedValue({ status: "ok" });
  articleApi.status.mockResolvedValue({
    generationEnabled: false,
    docxExportEnabled: false,
    generationMessage: "AI generation is disabled until provider access is configured and verified.",
  });
  articleApi.authConfiguration.mockResolvedValue({ registrationEnabled: false });
  articleApi.session.mockResolvedValue({ user: null, csrfToken: null });
  articleApi.listConversations.mockResolvedValue({ conversations: [] });
  articleApi.listArticles.mockResolvedValue({ articles: [] });
  articleApi.getStage2Evidence.mockResolvedValue({ evidence: null, history: [], proposedClaims: [] });
  articleApi.getStage3Outline.mockResolvedValue({ outline: null, history: [], supportingEvidence: [] });
  articleApi.getStage4Draft.mockResolvedValue({ draft: null, history: [], inputs: null });
  articleApi.getStage5Validation.mockResolvedValue({ report: null, history: [], decision: null });
  articleApi.getResearchWorkflow.mockResolvedValue({ workflow: null });
  articleApi.getStage1Research.mockResolvedValue({ research: null });
  articleApi.decideStage5Validation.mockResolvedValue({ workflow: { currentStage: "REVISION", stages: [] } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setAuthenticatedSession({
  generationEnabled = true,
  oneShotGenerationTest,
} = {}) {
  articleApi.session.mockResolvedValue({
    user: { id: "user-1", email: "writer@example.org", role: "USER" },
    csrfToken: "csrf-test-token",
  });
  articleApi.status.mockResolvedValue({
    generationEnabled,
    docxExportEnabled: false,
    generationMessage: generationEnabled
      ? "Cloudflare is configured. Token permissions, model access, quota, and availability are checked when a request runs."
      : oneShotGenerationTest?.available
        ? "Local one-shot test mode is available for the approved keyword only."
        : "AI generation is disabled until provider access is configured and verified.",
    ...(oneShotGenerationTest ? { oneShotGenerationTest } : {}),
  });
}

async function selectLegacyMode(user) {
  await user.click(await screen.findByRole("button", { name: "Legacy / Quick Generate" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Legacy / Quick Generate" }).getAttribute("aria-pressed")).toBe("true"));
}

describe("ArticleFlow chat interface", () => {
  it("restores the saved Stage 5 report and records a hash-bound review decision", async () => {
    setAuthenticatedSession({ generationEnabled: false });
    const workflow = { id: "workflow-stage5-ui", currentStage: "VALIDATION", status: "ACTIVE", stages: [{ stage: "VALIDATION", status: "PENDING" }] };
    window.localStorage.setItem("articleflow.researchWorkflowId", workflow.id);
    articleApi.getResearchWorkflow.mockResolvedValue({ workflow });
    articleApi.getStage5Validation.mockResolvedValue({
      report: { version: 2, draftVersion: 4, draftHash: "a".repeat(64), reportHash: "b".repeat(64), report: { overall: "NEEDS_REVISION", summary: { passed: 4, failed: 1, unverified: 3 }, checks: [{ requirement: "Citation support", status: "UNVERIFIED", explanation: "Human review required.", evidence: { sourceCount: 1 }, recommendedCorrection: "Check the source." }] } },
      history: [], decision: null,
    });
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Stage 5 — Article Quality, SEO & Editorial Validation" })).toBeTruthy();
    expect(await screen.findByText("Human review required.")).toBeTruthy();
    expect(screen.getByText(/4 Passed · 1 Failed · 3 Unverified/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Record Review & Continue to Revision" }));
    await waitFor(() => expect(articleApi.decideStage5Validation).toHaveBeenCalledWith(workflow.id, 2, "b".repeat(64), "csrf-test-token"));
    expect(await screen.findByText(/Workflow advanced to REVISION/)).toBeTruthy();
  });

  it("renders the login view and accurate disabled-generation status", async () => {
    render(<App />);
    expect(await screen.findByText("Service online")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "What are we writing today?" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Enter an article keyword" })).toBeTruthy();
    expect(screen.getByText("AI generation is disabled.")).toBeTruthy();
    expect(screen.getAllByText(/disabled until provider access is configured and verified/).length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Sign in to ArticleFlow" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Submit keyword" }).disabled).toBe(true);
  });

  it("starts in the seven-stage workflow and advances to Evidence only after Stage 1 approval", async () => {
    setAuthenticatedSession({ generationEnabled: false });
    const user = userEvent.setup();
    const stage1Workflow = { id: "workflow-stage1-ui", currentStage: "RESEARCH", status: "RUNNING", stages: [{ stage: "RESEARCH", status: "RUNNING" }] };
    const approvalWorkflow = { ...stage1Workflow, currentStage: "RESEARCH_APPROVAL", stages: [{ stage: "RESEARCH", status: "COMPLETED" }, { stage: "RESEARCH_APPROVAL", status: "RUNNING" }] };
    const evidenceWorkflow = { ...approvalWorkflow, currentStage: "EVIDENCE", stages: [{ stage: "RESEARCH", status: "COMPLETED" }, { stage: "RESEARCH_APPROVAL", status: "COMPLETED" }, { stage: "EVIDENCE", status: "PENDING" }] };
    articleApi.createResearchWorkflow.mockResolvedValue({ workflow: stage1Workflow });
    articleApi.generateStage1Research.mockResolvedValue({
      workflow: approvalWorkflow,
      research: { version: 1, contentSha256: "a".repeat(64), content: "Saved research from mocked AI." },
    });
    articleApi.reviseStage1Research.mockResolvedValue({
      workflow: approvalWorkflow,
      research: { version: 2, contentSha256: "b".repeat(64), content: "Revised saved research from mocked AI." },
    });
    articleApi.approveStage1Research.mockResolvedValue({ workflow: evidenceWorkflow });
    render(<App />);
    await screen.findByText("writer@example.org");

    expect(screen.getByRole("button", { name: "Seven-stage workflow" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Submit keyword" })).toBeNull();
    expect(screen.getAllByText("Not implemented").length).toBe(2);
    await user.click(screen.getByText(/Add source material/));
    await user.type(screen.getByRole("textbox", { name: "Required source material" }), "User provided background source text.");
    await user.type(screen.getByRole("textbox", { name: "Enter an article keyword" }), "workflow topic");
    await user.click(screen.getByRole("button", { name: "Generate Research" }));

    expect(await screen.findByText("Research results · Version 1")).toBeTruthy();
    expect(screen.getByText("Saved research from mocked AI.")).toBeTruthy();
    expect(articleApi.createResearchWorkflow).toHaveBeenCalledWith("workflow topic", expect.any(String), "csrf-test-token");
    expect(articleApi.generateStage1Research).toHaveBeenCalledTimes(1);

    await user.type(screen.getByLabelText("Revision instructions"), "Clarify the scope.");
    await user.click(screen.getByRole("button", { name: "Request Revision" }));
    expect(await screen.findByText("Research results · Version 2")).toBeTruthy();
    expect(screen.getByText("Revised saved research from mocked AI.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Approve & Continue" }));
    expect(await screen.findByRole("region", { name: "Stage 2 Evidence Review" })).toBeTruthy();
    expect(articleApi.approveStage1Research).toHaveBeenCalledWith("workflow-stage1-ui", 2, "b".repeat(64), "csrf-test-token");
    expect(screen.queryByRole("button", { name: "Generate Research" })).toBeNull();
  });

  it("shows loading and provider errors without fabricating an assistant article", async () => {
    setAuthenticatedSession();
    const user = userEvent.setup();
    let rejectGeneration;
    articleApi.generate.mockReturnValue(new Promise((_resolve, reject) => {
      rejectGeneration = reject;
    }));
    render(<App />);
    await screen.findByText("writer@example.org");
    await selectLegacyMode(user);

    await user.type(
      screen.getByRole("textbox", { name: "Enter an article keyword" }),
      "non-billable auth check",
    );
    await user.click(screen.getByRole("button", { name: "Submit keyword" }));

    expect(await screen.findByText("Connecting securely to article generation…")).toBeTruthy();
    rejectGeneration(new Error("The provider is unavailable."));
    expect((await screen.findByRole("alert")).textContent).toMatch(/provider is unavailable/);
    expect(screen.queryByText("ArticleFlow", { exact: true })).toBeNull();
    expect(articleApi.generate).toHaveBeenCalledWith({
      keyword: "non-billable auth check",
    }, "csrf-test-token");
  });

  it("shows the local one-shot mode and only enables the exact approved keyword", async () => {
    const oneShotGenerationTest = {
      available: true,
      keyword: "Legal Intake Software Implementation",
      label: "Local one-shot test mode",
    };
    setAuthenticatedSession({
      generationEnabled: false,
      oneShotGenerationTest,
    });
    articleApi.status
      .mockResolvedValueOnce({
        generationEnabled: false,
        oneShotGenerationTest,
        generationMessage: "Local one-shot test mode is available for the approved keyword only.",
      })
      .mockResolvedValueOnce({
        generationEnabled: false,
        oneShotGenerationTest: {
          ...oneShotGenerationTest,
          available: false,
          reason: "The one-shot local test has already been used.",
        },
        generationMessage: "AI generation is disabled until provider access is configured and verified.",
      });
    articleApi.generate.mockResolvedValue({
      status: "SUCCEEDED",
      articleId: "one-shot-article",
      conversationId: "one-shot-conversation",
      markdown: articleMarkdown,
      validationReport: {
        valid: true,
        summary: { passed: 4, failed: 0, unverified: 2 },
        checks: [{ requirement: "Body word count", status: "passed" }],
      },
    });
    articleApi.listConversations
      .mockResolvedValueOnce({ conversations: [] })
      .mockResolvedValue({
        conversations: [{
          id: "one-shot-conversation",
          title: "Legal Intake Software Implementation",
          updatedAt: "2026-10-15T12:00:00.000Z",
        }],
      });
    articleApi.listArticles
      .mockResolvedValueOnce({ articles: [] })
      .mockResolvedValue({
        articles: [{
          id: "one-shot-article",
          keyword: "Legal Intake Software Implementation",
          status: "SUCCEEDED",
          createdAt: "2026-10-15T12:00:00.000Z",
        }],
      });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("writer@example.org");
    await selectLegacyMode(user);

    expect(screen.getByText("LOCAL TEST MODE — one approved article attempt.")).toBeTruthy();
    expect(document.querySelector('.composer-note[role="status"]').textContent).toBe(
      "LOCAL TEST MODE — one approved article attempt. Only “Legal Intake Software Implementation” is allowed. The result is a draft for human review.",
    );
    const keywordInput = screen.getByRole("textbox", { name: "Enter an article keyword" });
    const generateButton = screen.getByRole("button", { name: "Generate approved test article" });
    expect(keywordInput.disabled).toBe(false);
    expect(generateButton.disabled).toBe(true);

    await user.type(keywordInput, "another keyword");
    expect(generateButton.disabled).toBe(true);
    await user.clear(keywordInput);
    await user.type(keywordInput, "Legal Intake Software Implementation");
    expect(generateButton.disabled).toBe(false);
    await user.click(generateButton);

    expect(await screen.findByRole("heading", { name: "Article heading" })).toBeTruthy();
    expect(screen.getByText(/4 passed, 0 failed, 2 unverified/)).toBeTruthy();
    expect(screen.getByText(/Local test draft — human review required/)).toBeTruthy();
    const historyNav = screen.getByRole("navigation", { name: "Recent conversations" });
    expect(within(historyNav).getByRole("button", {
      name: /Legal Intake Software Implementation/i,
    })).toBeTruthy();
    expect((await screen.findAllByText(/AI generation is disabled until provider access/)).length)
      .toBeGreaterThan(0);
    expect(screen.queryByText(/LOCAL TEST MODE/)).toBeNull();
    expect(keywordInput.disabled).toBe(true);
    expect(articleApi.generate).toHaveBeenCalledWith({
      keyword: "Legal Intake Software Implementation",
    }, "csrf-test-token");
  });

  it("shows a saved failed-validation draft and its API error without retrying", async () => {
    setAuthenticatedSession({
      generationEnabled: false,
      oneShotGenerationTest: {
        available: true,
        keyword: "Legal Intake Software Implementation",
        label: "Local one-shot test mode",
      },
    });
    const failedResult = {
      status: "FAILED",
      articleId: "failed-one-shot-article",
      conversationId: "failed-one-shot-conversation",
      markdown: articleMarkdown,
      validationReport: {
        valid: false,
        summary: { passed: 3, failed: 1, unverified: 2 },
        checks: [{ requirement: "Body word count", status: "failed" }],
      },
      error: { code: "ARTICLE_VALIDATION_FAILED", message: "The article failed validation." },
    };
    articleApi.generate.mockRejectedValue(
      Object.assign(new Error(failedResult.error.message), {
        status: 422,
        code: failedResult.error.code,
        payload: failedResult,
      }),
    );
    articleApi.listConversations
      .mockResolvedValueOnce({ conversations: [] })
      .mockResolvedValue({
        conversations: [{
          id: failedResult.conversationId,
          title: "Legal Intake Software Implementation",
          updatedAt: "2026-10-15T12:00:00.000Z",
        }],
      });
    articleApi.listArticles
      .mockResolvedValueOnce({ articles: [] })
      .mockResolvedValue({
        articles: [{
          id: failedResult.articleId,
          keyword: "Legal Intake Software Implementation",
          status: "FAILED",
          createdAt: "2026-10-15T12:00:00.000Z",
        }],
      });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("writer@example.org");
    await selectLegacyMode(user);
    const keywordInput = screen.getByRole("textbox", { name: "Enter an article keyword" });
    await user.type(keywordInput, "Legal Intake Software Implementation");
    await user.click(screen.getByRole("button", { name: "Generate approved test article" }));

    expect((await screen.findByRole("alert")).textContent)
      .toMatch(/The article failed validation/);
    expect(await screen.findByRole("heading", { name: "Article heading" })).toBeTruthy();
    expect(screen.getByText(/3 passed, 1 failed, 2 unverified/)).toBeTruthy();
    expect(screen.getByText(/Local test draft — human review required/)).toBeTruthy();
    expect(articleApi.generate).toHaveBeenCalledTimes(1);
    expect(articleApi.generate).toHaveBeenCalledWith({
      keyword: "Legal Intake Software Implementation",
    }, "csrf-test-token");
  });

  it("renders real API Markdown, validation, and saved history navigation without offering disabled export", async () => {
    setAuthenticatedSession();
    const user = userEvent.setup();
    articleApi.generate.mockResolvedValue({
      status: "SUCCEEDED",
      articleId: "article-42",
      conversationId: "conversation-42",
      markdown: articleMarkdown,
      validationReport: {
        valid: true,
        summary: { passed: 1, failed: 0, unverified: 1 },
        checks: [{ requirement: "Heading present", status: "passed" }],
      },
    });
    articleApi.listConversations
      .mockResolvedValueOnce({ conversations: [] })
      .mockResolvedValue({
        conversations: [{
          id: "conversation-42",
          title: "a tested topic",
          updatedAt: "2026-10-15T12:00:00.000Z",
        }],
      });
    articleApi.getConversation.mockResolvedValue({
      id: "conversation-42",
      messages: [
        { id: "message-1", role: "user", content: "a tested topic", linkedArticle: null },
        {
          id: "message-2",
          role: "assistant",
          content: "stored assistant message",
          linkedArticle: { id: "article-42" },
        },
      ],
    });
    articleApi.getArticle.mockResolvedValue({
      id: "article-42",
      keyword: "a tested topic",
      generatedResponse: articleMarkdown,
      status: "SUCCEEDED",
      createdAt: "2026-10-12T12:00:00.000Z",
    });
    articleApi.getGenerationStatus.mockResolvedValue({ status: "SUCCEEDED" });
    articleApi.getValidationReport.mockResolvedValue({
      report: {
        valid: true,
        summary: { passed: 1, failed: 0, unverified: 1 },
        checks: [{ requirement: "Heading present", status: "passed" }],
      },
    });
    render(<App />);
    await screen.findByText("writer@example.org");
    await selectLegacyMode(user);

    await user.type(
      screen.getByRole("textbox", { name: "Enter an article keyword" }),
      "a tested topic",
    );
    await user.click(screen.getByRole("button", { name: "Submit keyword" }));

    expect(await screen.findByRole("heading", { name: "Article heading" })).toBeTruthy();
    expect(screen.getByText("First point")).toBeTruthy();
    expect(screen.getByRole("link", { name: "A source" }).getAttribute("href"))
      .toBe("https://example.org/source");
    expect(screen.getByText(/1 passed, 0 failed, 1 unverified/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Download Word document" })).toBeNull();
    expect(screen.queryByText(/Word export will be added/)).toBeNull();

    const conversationNav = screen.getByRole("navigation", { name: "Recent conversations" });
    await user.click(within(conversationNav).getByRole("button", { name: /a tested topic/i }));
    expect(articleApi.getConversation).toHaveBeenCalledWith("conversation-42");
    expect(await screen.findByText("Open saved article")).toBeTruthy();
    expect(articleApi.getArticle).toHaveBeenCalledWith("article-42");
    expect(articleApi.getGenerationStatus).toHaveBeenCalledWith("article-42");
    expect(articleApi.getValidationReport).toHaveBeenCalledWith("article-42");
  });

  it("renders a saved article title and formatted body without exposing YAML SEO metadata", async () => {
    setAuthenticatedSession();
    articleApi.listArticles.mockResolvedValue({
      articles: [{
        id: "existing-onit-article",
        keyword: "Onit Matter Module",
        status: "SUCCEEDED",
        createdAt: "2026-10-16T00:00:00.000Z",
      }],
    });
    const savedArticleResponse = {
      id: "existing-onit-article",
      keyword: "Onit Matter Module",
      generatedResponse: savedArticleWithSeoMetadata,
      status: "SUCCEEDED",
      createdAt: "2026-10-16T00:00:00.000Z",
    };
    articleApi.getArticle.mockResolvedValue(savedArticleResponse);
    articleApi.getGenerationStatus.mockResolvedValue({ status: "SUCCEEDED" });
    articleApi.getValidationReport.mockResolvedValue({
      report: { valid: true, summary: { passed: 1, failed: 0, unverified: 1 }, checks: [] },
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("writer@example.org");
    await selectLegacyMode(user);
    const history = screen.getByRole("navigation", { name: "Article history" });
    await user.click(within(history).getByRole("button", { name: /Onit Matter Module/i }));

    const title = await screen.findByRole("heading", {
      level: 1,
      name: "Onit Matter Module Implementation and Best Practices",
    });
    expect(title).toBeTruthy();
    expect(screen.getAllByRole("heading", {
      level: 1,
      name: "Onit Matter Module Implementation and Best Practices",
    })).toHaveLength(1);
    expect(screen.getByRole("heading", {
      level: 2,
      name: "Introduction to the Onit Matter Module",
    })).toBeTruthy();
    expect(screen.getByText(
      "Onit Matter Module supports matter intake and legal workflow management.",
    )).toBeTruthy();
    expect(screen.getByText(
      "Onit Matter Module supports matter intake and legal workflow management.",
    )).toBeTruthy();
    expect(screen.getByRole("link", { name: "Related guide" }).getAttribute("href"))
      .toBe("https://example.org/related-guide/");
    for (const metadata of [
      "title_tag_length",
      "Onit Matter Module: Implementation and Best Practices",
      "meta_description",
      "url_slug",
      "persona",
      "author",
      "category",
      "schema",
      "search snippet that should remain in saved metadata",
      "Legal operations teams",
    ]) {
      expect(screen.queryByText(new RegExp(metadata, "i"))).toBeNull();
    }
    expect(articleApi.getArticle).toHaveBeenCalledWith("existing-onit-article");
    expect(savedArticleResponse.generatedResponse).toBe(savedArticleWithSeoMetadata);
  });

  it("downloads an eligible saved article only when the backend enables Word export", async () => {
    setAuthenticatedSession();
    articleApi.status.mockResolvedValue({
      generationEnabled: false,
      docxExportEnabled: true,
      generationMessage: "AI generation is disabled.",
    });
    articleApi.listArticles.mockResolvedValue({
      articles: [{
        id: "saved-docx-article",
        keyword: "Garden design",
        status: "SUCCEEDED",
        createdAt: "2026-10-12T12:00:00.000Z",
      }],
    });
    articleApi.downloadDocx.mockResolvedValue({
      blob: new Blob(["real docx bytes"]),
      filename: "garden-design.docx",
    });
    const createObjectURL = vi.fn(() => "blob:test-download");
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
    const user = userEvent.setup();
    render(<App />);

    await screen.findByText("writer@example.org");
    const downloadButton = await screen.findByRole("button", {
      name: "Download Word document for Garden design",
    });
    await user.click(downloadButton);

    expect(articleApi.downloadDocx).toHaveBeenCalledWith("saved-docx-article");
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
  });

  it("reports history authorization errors and does not persist identifiers in browser storage", async () => {
    setAuthenticatedSession();
    const user = userEvent.setup();
    articleApi.generate.mockResolvedValue({
      status: "SUCCEEDED",
      articleId: "article-43",
      conversationId: "conversation-43",
      markdown: articleMarkdown,
      validationReport: { valid: true, summary: {}, checks: [] },
    });
    articleApi.listConversations
      .mockResolvedValueOnce({ conversations: [] })
      .mockResolvedValue({
        conversations: [{
          id: "conversation-43",
          title: "history check",
          updatedAt: "2026-10-15T12:00:00.000Z",
        }],
      });
    articleApi.getConversation.mockRejectedValue(
      new Error("Sign in to access your articles and conversations."),
    );
    render(<App />);
    await screen.findByText("writer@example.org");
    await selectLegacyMode(user);

    await user.type(
      screen.getByRole("textbox", { name: "Enter an article keyword" }),
      "history check",
    );
    await user.click(screen.getByRole("button", { name: "Submit keyword" }));
    const conversationNav = screen.getByRole("navigation", { name: "Recent conversations" });
    await user.click(await within(conversationNav).findByRole("button", { name: /history check/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Sign in/);
    expect(localStorage.length).toBe(0);
  });

  it("restores session state and history from the server after refresh", async () => {
    setAuthenticatedSession();
    const user = userEvent.setup();
    articleApi.listConversations.mockResolvedValue({
      conversations: [{
        id: "conversation-refresh-test",
        title: "refresh boundary test",
        updatedAt: "2026-10-12T12:00:00.000Z",
      }],
    });
    articleApi.generate.mockResolvedValue({
      status: "SUCCEEDED",
      articleId: "article-refresh-test",
      conversationId: "conversation-refresh-test",
      markdown: articleMarkdown,
      validationReport: { valid: true, summary: {}, checks: [] },
    });
    const firstRender = render(<App />);
    await screen.findByText("writer@example.org");
    await selectLegacyMode(user);
    await user.type(
      screen.getByRole("textbox", { name: "Enter an article keyword" }),
      "refresh boundary test",
    );
    await user.click(screen.getByRole("button", { name: "Submit keyword" }));
    const currentConversationNav = await screen.findByRole("navigation", {
      name: "Recent conversations",
    });
    expect(within(currentConversationNav).getByRole("button", {
      name: /refresh boundary test/i,
    })).toBeTruthy();
    firstRender.unmount();

    render(<App />);
    expect(await screen.findByRole("button", { name: /refresh boundary test/i })).toBeTruthy();
    expect(localStorage.length).toBe(0);
  });

  it("logs in, loads private history, and signs out without browser storage", async () => {
    const user = userEvent.setup();
    articleApi.authConfiguration.mockResolvedValue({ registrationEnabled: true });
    articleApi.login.mockResolvedValue({
      user: { id: "user-2", email: "login@example.org", role: "USER" },
      csrfToken: "csrf-after-login",
    });
    articleApi.listConversations.mockResolvedValue({
      conversations: [{ id: "conversation-private", title: "My private draft", updatedAt: "2026-10-12" }],
    });
    render(<App />);

    await screen.findByRole("heading", { name: "Sign in to ArticleFlow" });
    await user.type(screen.getByLabelText("Email"), "login@example.org");
    await user.type(screen.getByLabelText("Password"), "a long test password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("login@example.org")).toBeTruthy();
    expect(await screen.findByRole("button", { name: /My private draft/i })).toBeTruthy();
    expect(articleApi.login).toHaveBeenCalledWith({
      email: "login@example.org",
      password: "a long test password",
    });
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in to ArticleFlow" })).toBeTruthy();
    expect(articleApi.logout).toHaveBeenCalledWith("csrf-after-login");
    expect(screen.queryByText("login@example.org")).toBeNull();
    expect(screen.queryByRole("button", { name: /My private draft/i })).toBeNull();
    expect(localStorage.length).toBe(0);

    articleApi.session.mockResolvedValue({ user: null, csrfToken: null });
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Sign in to ArticleFlow" })).toBeTruthy();
    expect(screen.queryByText("login@example.org")).toBeNull();
    expect(articleApi.session).toHaveBeenCalledTimes(2);
  });

  it("offers registration only when the backend configuration enables it", async () => {
    const user = userEvent.setup();
    articleApi.authConfiguration.mockResolvedValue({ registrationEnabled: true });
    articleApi.register.mockResolvedValue({
      user: { id: "new-user", email: "new@example.org", role: "USER" },
      csrfToken: "csrf-new-user",
    });
    render(<App />);

    await screen.findByRole("heading", { name: "Sign in to ArticleFlow" });
    await user.click(screen.getByRole("button", { name: "Create an account" }));
    expect(screen.getByRole("heading", { name: "Create your account" })).toBeTruthy();
    await user.type(screen.getByLabelText("Email"), "new@example.org");
    await user.type(screen.getByLabelText("Password"), "registration-password");
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByText("new@example.org")).toBeTruthy();
    expect(articleApi.register).toHaveBeenCalledWith({
      email: "new@example.org",
      password: "registration-password",
    });
  });
});
