import "dotenv/config";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { checkDatabaseHealth } from "./db/prisma.js";
import { createAdminRouter } from "./routes/adminRoutes.js";
import { createArticleRouter } from "./routes/articleRoutes.js";
import { createArticleWorkflowRouter } from "./routes/articleWorkflowRoutes.js";
import { createAuthRouter } from "./routes/authRoutes.js";
import { createStatusRouter } from "./routes/statusRoutes.js";
import { createUserSessionMiddleware } from "./middleware/userSession.js";
import { createOneShotGenerationTestGate } from "./services/oneShotGenerationTest.js";

const app = express();
const oneShotGenerationTestGate = createOneShotGenerationTestGate();
if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}
app.use(helmet({
  strictTransportSecurity: process.env.NODE_ENV === "production" ? undefined : false,
}));
const allowedOrigins = (process.env.CORS_ORIGIN ?? "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(cors({ origin: allowedOrigins, credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use("/api", createUserSessionMiddleware());
app.use("/api/auth", createAuthRouter({ allowedOrigins }));
app.use("/api", createStatusRouter({ oneShotGenerationTestGate }));
app.use("/api/admin", createAdminRouter({ allowedOrigins }));
app.use(
  "/api",
  createArticleWorkflowRouter({
    enabled: process.env.ARTICLE_STAGED_WORKFLOW_ENABLED === "true",
    sessionSecret: process.env.AUTH_SESSION_SECRET ?? "",
    allowedOrigins,
  }),
);
app.use("/api", createArticleRouter({ oneShotGenerationTestGate }));

app.get("/api/health", (_request, response) => {
  response.status(200).json({
    status: "ok",
    service: "article-generator-api",
  });
});

app.get("/api/health/database", async (_request, response) => {
  try {
    await checkDatabaseHealth();
    response.status(200).json({
      status: "ok",
      service: "article-generator-database",
    });
  } catch (error) {
    const errorCode =
      error && typeof error === "object" && "code" in error
        ? error.code
        : undefined;
    console.error("Database health check failed.", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      ...(typeof errorCode === "string" ? { errorCode } : {}),
    });
    response.status(503).json({
      status: "error",
      service: "article-generator-database",
    });
  }
});

app.use((error, _request, response, _next) => {
  const isBadRequest = error?.status === 400;
  if (!isBadRequest) {
    console.error("API request failed.", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
  response.status(isBadRequest ? 400 : 500).json({
    status: "error",
    error: {
      code: isBadRequest ? "INVALID_REQUEST_BODY" : "INTERNAL_ERROR",
      message: isBadRequest
        ? "The request body is not valid JSON."
        : "The request could not be completed.",
    },
  });
});

export default app;
