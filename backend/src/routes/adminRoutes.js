import { Router } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAdministrator,
  requireCsrf,
  requireTrustedOrigin,
  requireUser,
} from "../middleware/userSession.js";
import { activatePromptVersion } from "../services/promptService.js";
import {
  appendDocumentConfigurationVersion,
  createDocumentConfigurationWithVersion,
} from "../services/documentConfigurationService.js";
import { validateDocumentFormatting } from "../services/docxExportService.js";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function createAdminRouter({
  client = prisma,
  sessionSecret = process.env.AUTH_SESSION_SECRET ?? "",
  allowedOrigins = (process.env.CORS_ORIGIN ?? "http://localhost:5173")
    .split(",").map((origin) => origin.trim()).filter(Boolean),
} = {}) {
  const router = Router();
  router.use(requireUser, requireAdministrator);

  router.get("/configuration", async (_request, response) => {
    const [settings, prompts, workflows, providers] = await Promise.all([
      client.applicationSettings.findUnique({
        where: { id: "singleton" },
        select: { activePromptId: true, defaultWorkflowId: true, defaultModel: true, updatedAt: true },
      }),
      client.prompt.findMany({
        include: { versions: { select: { id: true, version: true, createdAt: true } } },
        orderBy: { name: "asc" },
      }),
      client.generationWorkflow.findMany({
        select: {
          id: true,
          name: true,
          researchEnabled: true,
          settings: true,
          generationLimits: true,
          aiProvider: { select: { id: true, identifier: true, enabled: true, providerType: true } },
          researchProvider: { select: { id: true, identifier: true, enabled: true, integrationType: true } },
        },
        orderBy: { name: "asc" },
      }),
      client.aIProvider.findMany({
        select: { id: true, identifier: true, displayName: true, enabled: true, providerType: true },
        orderBy: { identifier: "asc" },
      }),
    ]);
    response.json({ settings, prompts, workflows, providers });
  });

  router.get("/documents", async (_request, response) => {
    const [exportSettings, configurations] = await Promise.all([
      client.documentExportSettings.findUnique({
        where: { id: "singleton" },
        include: {
          activeConfiguration: { include: { currentVersion: true } },
        },
      }),
      client.documentConfiguration.findMany({
        include: { currentVersion: true },
        orderBy: { name: "asc" },
      }),
    ]);
    response.json({ exportSettings, configurations });
  });

  router.post(
    "/documents/configurations",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    async (request, response) => {
      const { name, formatting } = request.body ?? {};
      if (typeof name !== "string" || !name.trim() || name.trim().length > 191) {
        response.status(400).json({
          status: "error",
          error: { code: "INVALID_DOCUMENT_CONFIGURATION", message: "A configuration name of 1-191 characters is required." },
        });
        return;
      }
      try {
        validateDocumentFormatting(formatting);
        const configuration = await createDocumentConfigurationWithVersion({
          name: name.trim(),
          formatting,
        }, client);
        response.status(201).json(configuration);
      } catch (error) {
        if (error?.code === "DOCUMENT_FORMATTING_INVALID") {
          response.status(400).json({
            status: "error",
            error: { code: error.code, message: error.message },
          });
          return;
        }
        throw error;
      }
    },
  );

  router.post(
    "/documents/configurations/:configurationId/versions",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    async (request, response) => {
      const { formatting, activate = true } = request.body ?? {};
      if (typeof activate !== "boolean") {
        response.status(400).json({
          status: "error",
          error: { code: "INVALID_DOCUMENT_CONFIGURATION", message: "activate must be a boolean." },
        });
        return;
      }
      try {
        validateDocumentFormatting(formatting);
        const configuration = await appendDocumentConfigurationVersion({
          configurationId: request.params.configurationId,
          formatting,
          activate,
        }, client);
        response.status(201).json(configuration);
      } catch (error) {
        if (error?.code === "DOCUMENT_FORMATTING_INVALID") {
          response.status(400).json({
            status: "error",
            error: { code: error.code, message: error.message },
          });
          return;
        }
        if (error instanceof Error && error.message.startsWith("Document configuration ")) {
          response.status(404).json({
            status: "error",
            error: { code: "DOCUMENT_CONFIGURATION_NOT_FOUND", message: "The document configuration was not found." },
          });
          return;
        }
        throw error;
      }
    },
  );

  router.put(
    "/documents/export",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    async (request, response) => {
      const { enabled, configurationId, approveMarkdownCanonicalException } = request.body ?? {};
      if (
        typeof enabled !== "boolean" ||
        typeof configurationId !== "string" ||
        !configurationId.trim() ||
        (enabled && approveMarkdownCanonicalException !== true)
      ) {
        response.status(400).json({
          status: "error",
          error: {
            code: "INVALID_DOCX_EXPORT_SETTING",
            message: "A configurationId and enabled flag are required; enabling also requires explicit Markdown-canonical exception approval.",
          },
        });
        return;
      }
      const configuration = await client.documentConfiguration.findUnique({
        where: { id: configurationId.trim() },
        select: { id: true, currentVersionId: true },
      });
      if (!configuration?.currentVersionId) {
        response.status(404).json({
          status: "error",
          error: { code: "DOCUMENT_CONFIGURATION_NOT_FOUND", message: "A versioned document configuration was not found." },
        });
        return;
      }
      const update = async (transaction) => {
        await transaction.documentConfiguration.updateMany({
          where: { isActive: true },
          data: { isActive: false },
        });
        await transaction.documentConfiguration.update({
          where: { id: configuration.id },
          data: { isActive: true },
        });
        return transaction.documentExportSettings.upsert({
          where: { id: "singleton" },
          create: {
            id: "singleton",
            enabled,
            activeConfigurationId: configuration.id,
          },
          update: {
            enabled,
            activeConfigurationId: configuration.id,
          },
          include: { activeConfiguration: { include: { currentVersion: true } } },
        });
      };
      const settings = typeof client.$transaction === "function"
        ? await client.$transaction(update)
        : await update(client);
      response.json(settings);
    },
  );

  router.post(
    "/prompts/:promptId/activate",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    async (request, response) => {
      const promptVersionId = request.body?.promptVersionId;
      if (typeof promptVersionId !== "string" || !promptVersionId.trim()) {
        response.status(400).json({
          status: "error",
          error: { code: "INVALID_PROMPT_VERSION", message: "A promptVersionId is required." },
        });
        return;
      }
      try {
        const prompt = await activatePromptVersion({
          promptId: request.params.promptId,
          promptVersionId,
        }, client);
        response.json({
          id: prompt.id,
          name: prompt.name,
          status: prompt.status,
          currentActiveVersionId: prompt.currentActiveVersionId,
        });
      } catch (error) {
        if (error instanceof Error && error.message === "Prompt version does not belong to the specified prompt.") {
          response.status(404).json({
            status: "error",
            error: { code: "PROMPT_VERSION_NOT_FOUND", message: "The prompt version was not found." },
          });
          return;
        }
        throw error;
      }
    },
  );

  router.put(
    "/defaults",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    async (request, response) => {
      const workflowId = request.body?.defaultWorkflowId;
      if (typeof workflowId !== "string" || !workflowId.trim()) {
        response.status(400).json({
          status: "error",
          error: { code: "INVALID_DEFAULT_WORKFLOW", message: "A defaultWorkflowId is required." },
        });
        return;
      }
      const workflow = await client.generationWorkflow.findUnique({
        where: { id: workflowId },
        include: { aiProvider: true },
      });
      if (!workflow) {
        response.status(404).json({
          status: "error",
          error: { code: "WORKFLOW_NOT_FOUND", message: "The generation workflow was not found." },
        });
        return;
      }
      const modelId = workflow.aiProvider.modelConfigurationMetadata?.modelId;
      const settings = await client.applicationSettings.upsert({
        where: { id: "singleton" },
        create: {
          id: "singleton",
          defaultWorkflowId: workflow.id,
          defaultModel: typeof modelId === "string" ? modelId : null,
        },
        update: {
          defaultWorkflowId: workflow.id,
          defaultModel: typeof modelId === "string" ? modelId : null,
        },
        select: { defaultWorkflowId: true, defaultModel: true, updatedAt: true },
      });
      response.json(settings);
    },
  );

  router.put(
    "/providers/:providerId",
    requireTrustedOrigin(allowedOrigins),
    requireCsrf(sessionSecret),
    async (request, response) => {
      const { enabled, modelId } = request.body ?? {};
      if (
        typeof enabled !== "boolean" ||
        (modelId !== undefined && (
          typeof modelId !== "string" ||
          !modelId.trim() ||
          modelId.length > 191
        ))
      ) {
        response.status(400).json({
          status: "error",
          error: { code: "INVALID_PROVIDER_CONFIGURATION", message: "A boolean enabled value and optional modelId are required." },
        });
        return;
      }
      const updateProvider = async (transaction) => {
        const provider = await transaction.aIProvider.findUnique({
          where: { id: request.params.providerId },
        });
        if (!provider) return null;
        const metadata = isPlainObject(provider.modelConfigurationMetadata)
          ? provider.modelConfigurationMetadata
          : {};
        const updated = await transaction.aIProvider.update({
          where: { id: provider.id },
          data: {
            enabled,
            ...(modelId === undefined
              ? {}
              : { modelConfigurationMetadata: { ...metadata, modelId: modelId.trim() } }),
          },
          select: { id: true, identifier: true, displayName: true, enabled: true, providerType: true },
        });
        if (modelId !== undefined) {
          const settings = await transaction.applicationSettings.findUnique({
            where: { id: "singleton" },
            select: { defaultWorkflowId: true },
          });
          if (settings?.defaultWorkflowId) {
            const workflow = await transaction.generationWorkflow.findUnique({
              where: { id: settings.defaultWorkflowId },
              select: { aiProviderId: true },
            });
            if (workflow?.aiProviderId === provider.id) {
              await transaction.applicationSettings.update({
                where: { id: "singleton" },
                data: { defaultModel: modelId.trim() },
              });
            }
          }
        }
        return updated;
      };
      const updated = typeof client.$transaction === "function"
        ? await client.$transaction(updateProvider)
        : await updateProvider(client);
      if (!updated) {
        response.status(404).json({
          status: "error",
          error: { code: "PROVIDER_NOT_FOUND", message: "The AI provider was not found." },
        });
        return;
      }
      response.json(updated);
    },
  );

  return router;
}
