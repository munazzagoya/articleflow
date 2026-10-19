export class GenerationError extends Error {
  constructor(code, message, { httpStatus = 502, details } = {}) {
    super(message);
    this.name = "GenerationError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export function normalizeProviderError(error) {
  const status =
    typeof error?.status === "number"
      ? error.status
      : typeof error?.statusCode === "number"
        ? error.statusCode
        : undefined;
  const providerCode = String(error?.code ?? error?.error?.status ?? "");
  const name = String(error?.name ?? "");

  if (
    name === "TimeoutError" ||
    name === "AbortError" ||
    providerCode === "ETIMEDOUT" ||
    status === 408
  ) {
    return new GenerationError(
      "GENERATION_TIMEOUT",
      "The AI provider request timed out. Try again with the same configuration.",
      { httpStatus: 504 },
    );
  }

  if (status === 429 || providerCode.includes("RESOURCE_EXHAUSTED")) {
    return new GenerationError(
      "QUOTA_EXHAUSTED",
      "The configured Gemini quota or rate limit was reached. No alternate provider was used.",
      { httpStatus: 429 },
    );
  }

  if (status === 404 || providerCode.includes("NOT_FOUND")) {
    return new GenerationError(
      "MODEL_UNAVAILABLE",
      "The configured Gemini model is unavailable to this account.",
      { httpStatus: 503 },
    );
  }

  if (status === 401 || status === 403) {
    return new GenerationError(
      "PROVIDER_AUTHENTICATION_FAILED",
      "Gemini rejected the configured credentials or model access.",
      { httpStatus: 502 },
    );
  }

  return new GenerationError(
    "PROVIDER_FAILURE",
    "Gemini could not complete the generation request.",
    { httpStatus: 502 },
  );
}
