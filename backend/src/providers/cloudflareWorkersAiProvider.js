import { GenerationError } from "../services/generationErrors.js";

function normalizeCloudflareError(error) {
  if (
    error?.name === "TimeoutError" ||
    error?.name === "AbortError" ||
    error?.code === "ETIMEDOUT"
  ) {
    return new GenerationError(
      "GENERATION_TIMEOUT",
      "The Cloudflare Workers AI request timed out. Try again with the same configuration.",
      { httpStatus: 504 },
    );
  }

  if (error?.status === 429) {
    return new GenerationError(
      "QUOTA_EXHAUSTED",
      "The Cloudflare Workers AI rate limit or daily Neurons allowance was reached. No alternate provider was used.",
      { httpStatus: 429 },
    );
  }

  if (error?.status === 404) {
    return new GenerationError(
      "MODEL_UNAVAILABLE",
      "The configured Cloudflare Workers AI model is unavailable.",
      { httpStatus: 503 },
    );
  }

  if (error?.status === 401 || error?.status === 403) {
    return new GenerationError(
      "PROVIDER_AUTHENTICATION_FAILED",
      "Cloudflare Workers AI rejected the configured credentials or account access.",
      { httpStatus: 502 },
    );
  }

  if (error?.code === "INVALID_RESPONSE") {
    return new GenerationError(
      "PROVIDER_INVALID_RESPONSE",
      "Cloudflare Workers AI returned an invalid response.",
      { httpStatus: 502 },
    );
  }

  return new GenerationError(
    "PROVIDER_FAILURE",
    "Cloudflare Workers AI could not complete the generation request.",
    { httpStatus: 502 },
  );
}

export function createCloudflareWorkersAiProvider({
  accountId = process.env.CLOUDFLARE_ACCOUNT_ID,
  apiToken = process.env.CLOUDFLARE_API_TOKEN,
  fetchImplementation = globalThis.fetch,
} = {}) {
  return {
    async generate({
      model,
      systemInstruction,
      contents,
      maxOutputTokens,
      temperature,
      timeoutMs,
    }) {
      if (typeof accountId !== "string" || !accountId.trim()) {
        throw new GenerationError(
          "API_KEY_MISSING",
          "CLOUDFLARE_ACCOUNT_ID is not configured in the backend environment.",
          { httpStatus: 503 },
        );
      }
      if (typeof apiToken !== "string" || !apiToken.trim()) {
        throw new GenerationError(
          "API_KEY_MISSING",
          "CLOUDFLARE_API_TOKEN is not configured in the backend environment.",
          { httpStatus: 503 },
        );
      }
      if (
        typeof model !== "string" ||
        !/^@cf\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(model)
      ) {
        throw new GenerationError(
          "MODEL_NOT_CONFIGURED",
          "Select a valid Cloudflare Workers AI model in MySQL before generating articles.",
          { httpStatus: 503 },
        );
      }

      const encodedModelPath = model
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/");
      const endpoint =
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}` +
        `/ai/run/${encodedModelPath}`;

      try {
        const response = await fetchImplementation(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messages: [
              { role: "system", content: systemInstruction },
              { role: "user", content: contents },
            ],
            max_tokens: maxOutputTokens,
            ...(typeof temperature === "number" ? { temperature } : {}),
          }),
          ...(Number.isInteger(timeoutMs) && timeoutMs > 0
            ? { signal: AbortSignal.timeout(timeoutMs) }
            : {}),
        });

        if (!response.ok) {
          throw { status: response.status };
        }

        let payload;
        try {
          payload = await response.json();
        } catch {
          throw { code: "INVALID_RESPONSE", status: response.status };
        }
        if (payload?.success === false) {
          throw { status: response.status };
        }

        const result = payload?.result;
        if (typeof result?.response !== "string") {
          throw { code: "INVALID_RESPONSE", status: response.status };
        }

        return {
          text: result.response,
          finishReason: result.finish_reason ?? result.finishReason ?? null,
          usage: result.usage ?? null,
          responseId: payload?.result?.response_id ?? null,
        };
      } catch (error) {
        if (error instanceof GenerationError) {
          throw error;
        }
        throw normalizeCloudflareError(error);
      }
    },
  };
}
