import { timingSafeEqual } from "node:crypto";

export function createArticleApiAuth({ token = process.env.ARTICLEFLOW_API_TOKEN } = {}) {
  return function requireArticleApiToken(request, response, next) {
    if (typeof token !== "string" || !token.trim()) {
      response.status(503).json({
        status: "error",
        error: {
          code: "ARTICLE_API_AUTH_NOT_CONFIGURED",
          message: "Configure ARTICLEFLOW_API_TOKEN in the backend environment.",
        },
      });
      return;
    }

    const authorization = request.get("authorization") ?? "";
    const suppliedToken = authorization.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";
    const expected = Buffer.from(token);
    const supplied = Buffer.from(suppliedToken);
    const valid =
      supplied.length === expected.length && timingSafeEqual(supplied, expected);
    if (!valid) {
      response.status(401).json({
        status: "error",
        error: {
          code: "ARTICLE_API_UNAUTHORIZED",
          message: "A valid bearer token is required for article API access.",
        },
      });
      return;
    }
    next();
  };
}
