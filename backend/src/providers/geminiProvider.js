import { GoogleGenAI } from "@google/genai";
import { GenerationError, normalizeProviderError } from "../services/generationErrors.js";

export function createGeminiProvider({
  apiKey = process.env.GEMINI_API_KEY,
  clientFactory = (key) => new GoogleGenAI({ apiKey: key }),
} = {}) {
  return {
    async generate({ model, systemInstruction, contents, maxOutputTokens, temperature, timeoutMs }) {
      if (typeof apiKey !== "string" || !apiKey.trim()) {
        throw new GenerationError(
          "API_KEY_MISSING",
          "GEMINI_API_KEY is not configured in the backend environment.",
          { httpStatus: 503 },
        );
      }
      if (typeof model !== "string" || !model.trim()) {
        throw new GenerationError(
          "MODEL_NOT_CONFIGURED",
          "The selected Gemini model is not configured in MySQL.",
          { httpStatus: 503 },
        );
      }

      try {
        const client = clientFactory(apiKey);
        const response = await client.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction,
            maxOutputTokens,
            ...(typeof temperature === "number" ? { temperature } : {}),
            ...(Number.isInteger(timeoutMs) && timeoutMs > 0
              ? { abortSignal: AbortSignal.timeout(timeoutMs) }
              : {}),
          },
        });
        const candidate = response.candidates?.[0];
        return {
          text: typeof response.text === "string" ? response.text : "",
          finishReason: candidate?.finishReason ?? null,
          usage: response.usageMetadata ?? null,
          responseId: response.responseId ?? null,
        };
      } catch (error) {
        if (error instanceof GenerationError) {
          throw error;
        }
        throw normalizeProviderError(error);
      }
    },
  };
}
