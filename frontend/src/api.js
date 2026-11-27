
const apiBaseUrl = import.meta.env?.VITE_API_BASE_URL?.replace(/\/+$/, "");

export class ApiError extends Error {
  constructor(message, { status, code, payload } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export function createArticleApi({
  baseUrl = apiBaseUrl,
  fetchImplementation = globalThis.fetch,
} = {}) {
  async function request(
    path,
    {
      method = "GET",
      body,
      csrfToken,
      headers = {},
      responseType = "json",
    } = {},
  ) {
    if (!baseUrl) {
      throw new ApiError(
        "Set VITE_API_BASE_URL in frontend/.env.local and restart the frontend.",
      );
    }

    if (typeof fetchImplementation !== "function") {
      throw new ApiError("This browser does not support API requests.");
    }

    let response;

    try {
      response = await fetchImplementation(
        `${baseUrl.replace(/\/+$/, "")}${path}`,
        {
          method,
          credentials: "include",
          headers: {
            ...(body !== undefined
              ? { "content-type": "application/json" }
              : {}),
            ...(csrfToken
              ? { "x-csrf-token": csrfToken }
              : {}),
            ...headers,
          },
          body:
            body !== undefined
              ? JSON.stringify(body)
              : undefined,
        },
      );
    } catch {
      throw new ApiError(
        "Could not reach the ArticleFlow API. Check the backend connection.",
      );
    }

    let payload = {};

    if (!response.ok || responseType === "json") {
      try {
        payload = await response.json();
      } catch {
        if (response.ok) {
          throw new ApiError(
            "The ArticleFlow API returned an invalid response.",
            { status: response.status },
          );
        }
      }
    }

    if (!response.ok) {
      const code = payload?.error?.code;

      const message =
        code === "ARTICLE_API_UNAUTHORIZED"
          ? "Sign in to access your articles and conversations."
          : code === "ARTICLE_API_AUTH_NOT_CONFIGURED"
            ? "Secure sign-in is not configured on the server."
            : code === "ARTICLE_GENERATION_DISABLED"
              ? "AI generation is disabled until provider inference is verified."
              : typeof payload?.error?.message === "string"
                ? payload.error.message
                : `ArticleFlow API request failed (HTTP ${response.status}).`;

      throw new ApiError(message, {
        status: response.status,
        code,
        payload,
      });
    }

    if (responseType === "none") {
      return undefined;
    }

    if (responseType === "blob") {
      const disposition =
        response.headers?.get("content-disposition") ?? "";

      const encodedName = disposition.match(
        /filename\*=UTF-8''([^;]+)/i,
      )?.[1];

      const plainName = disposition.match(
        /filename="?([^";]+)"?/i,
      )?.[1];

      let filename = plainName ?? "article.docx";

      if (encodedName) {
        try {
          filename = decodeURIComponent(encodedName);
        } catch {
          throw new ApiError(
            "The ArticleFlow API returned an invalid download filename.",
            { status: response.status },
          );
        }
      }

      if (!/^[a-z0-9][a-z0-9._-]{0,150}\.docx$/i.test(filename)) {
        throw new ApiError(
          "The ArticleFlow API returned an invalid download filename.",
          { status: response.status },
        );
      }

      return {
        blob: await response.blob(),
        filename,
      };
    }

    return payload;
  }

  return {
    // Existing API methods
    health: () => request("/health"),
    status: () => request("/status"),
    authConfiguration: () => request("/auth/configuration"),
    session: () => request("/auth/session"),

    register: (input) =>
      request("/auth/register", {
        method: "POST",
        body: input,
      }),

    login: (input) =>
      request("/auth/login", {
        method: "POST",
        body: input,
      }),

    logout: (csrfToken) =>
      request("/auth/logout", {
        method: "POST",
        csrfToken,
        responseType: "none",
      }),

    generate: (input, csrfToken) =>
      request("/articles/generate", {
        method: "POST",
        body: input,
        csrfToken,
      }),

    getArticle: (id) =>
      request(`/articles/${encodeURIComponent(id)}`),

    downloadDocx: (id) =>
      request(`/articles/${encodeURIComponent(id)}/docx`, {
        responseType: "blob",
      }),

    listArticles: () => request("/articles"),

    getGenerationStatus: (id) =>
      request(`/articles/${encodeURIComponent(id)}/status`),

    getValidationReport: (id) =>
      request(`/articles/${encodeURIComponent(id)}/validation`),

    getConversation: (id) =>
      request(`/conversations/${encodeURIComponent(id)}`),

    listConversations: () => request("/conversations"),

    adminConfiguration: () =>
      request("/admin/configuration"),

    activatePrompt: (promptId, promptVersionId, csrfToken) =>
      request(
        `/admin/prompts/${encodeURIComponent(promptId)}/activate`,
        {
          method: "POST",
          body: { promptVersionId },
          csrfToken,
        },
      ),

    setDefaultWorkflow: (defaultWorkflowId, csrfToken) =>
      request("/admin/defaults", {
        method: "PUT",
        body: { defaultWorkflowId },
        csrfToken,
      }),

    updateProvider: (providerId, configuration, csrfToken) =>
      request(
        `/admin/providers/${encodeURIComponent(providerId)}`,
        {
          method: "PUT",
          body: configuration,
          csrfToken,
        },
      ),

    // New Stage 1 Research API methods
    createResearchWorkflow: (keyword, idempotencyKey, csrfToken) =>
      request("/workflows", {
        method: "POST",
        body: { keyword },
        csrfToken,
        headers: {
          "idempotency-key": idempotencyKey,
        },
      }),

    getResearchWorkflow: (workflowId) =>
      request(`/workflows/${encodeURIComponent(workflowId)}`),

    generateStage1Research: (workflowId, sourceText, csrfToken) =>
      request(
        `/workflows/${encodeURIComponent(workflowId)}/research/generate`,
        {
          method: "POST",
          body: { sourceText },
          csrfToken,
        },
      ),

    reviseStage1Research: (workflowId, revisionInstruction, csrfToken) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/research/revise`, {
        method: "POST",
        body: { revisionInstruction },
        csrfToken,
      }),

    recoverStage1Research: (workflowId, generationStopped, csrfToken) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/research/recover`, {
        method: "POST",
        body: { generationStopped },
        csrfToken,
      }),

    getStage1Research: (workflowId) =>
      request(
        `/workflows/${encodeURIComponent(workflowId)}/research`,
      ),

    approveStage1Research: (
      workflowId,
      researchVersion,
      researchHash,
      csrfToken,
    ) =>
      request(
        `/workflows/${encodeURIComponent(workflowId)}/research-approval`,
        {
          method: "POST",
          body: {
            researchVersion,
            researchHash,
          },
          csrfToken,
        },
      ),

    getStage2Evidence: (workflowId) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/evidence`),

    saveStage2Evidence: (workflowId, evidence, csrfToken, idempotencyKey) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/evidence`, {
        method: "POST",
        body: evidence,
        csrfToken,
        headers: { "idempotency-key": idempotencyKey },
      }),

    approveStage2Evidence: (workflowId, evidenceVersion, evidenceHash, csrfToken) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/evidence/approval`, {
        method: "POST",
        body: { evidenceVersion, evidenceHash },
        csrfToken,
      }),

    getStage3Outline: (workflowId) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/outline`),

    generateStage3Outline: (workflowId, input, csrfToken, idempotencyKey) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/outline/generate`, {
        method: "POST", body: input, csrfToken,
        headers: { "idempotency-key": idempotencyKey },
      }),

    saveStage3Outline: (workflowId, input, csrfToken, idempotencyKey) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/outline`, {
        method: "POST", body: input, csrfToken,
        headers: { "idempotency-key": idempotencyKey },
      }),

    recoverStage3Outline: (workflowId, generationStopped, csrfToken) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/outline/recover`, {
        method: "POST", body: { generationStopped }, csrfToken,
      }),

    approveStage3Outline: (workflowId, outlineVersion, outlineHash, csrfToken) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/outline/approval`, {
        method: "POST", body: { outlineVersion, outlineHash }, csrfToken,
      }),

    getStage4Draft: (workflowId) => request(`/workflows/${encodeURIComponent(workflowId)}/draft`),
    generateStage4Draft: (workflowId, input, csrfToken, idempotencyKey) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/draft/generate`, { method: "POST", body: input, csrfToken, headers: { "idempotency-key": idempotencyKey } }),
    saveStage4Draft: (workflowId, input, csrfToken, idempotencyKey) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/draft`, { method: "POST", body: input, csrfToken, headers: { "idempotency-key": idempotencyKey } }),
    recoverStage4Draft: (workflowId, generationStopped, csrfToken) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/draft/recover`, { method: "POST", body: { generationStopped }, csrfToken }),
    approveStage4Draft: (workflowId, draftVersion, draftHash, csrfToken) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/draft/approval`, { method: "POST", body: { draftVersion, draftHash }, csrfToken }),

    getStage5Validation: (workflowId) => request(`/workflows/${encodeURIComponent(workflowId)}/validation`),
    runStage5Validation: (workflowId, csrfToken, idempotencyKey) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/validation/run`, { method: "POST", body: {}, csrfToken, headers: { "idempotency-key": idempotencyKey } }),
    recoverStage5Validation: (workflowId, validationStopped, csrfToken) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/validation/recover`, { method: "POST", body: { validationStopped }, csrfToken }),
    decideStage5Validation: (workflowId, reportVersion, reportHash, csrfToken) =>
      request(`/workflows/${encodeURIComponent(workflowId)}/validation/decision`, { method: "POST", body: { reportVersion, reportHash }, csrfToken }),
  };
}

export const articleApi = createArticleApi();

export function getApiErrorMessage(error) {
  return error instanceof Error
    ? error.message
    : "The request could not be completed.";
}
