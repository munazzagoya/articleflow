CREATE TABLE `ArticleWorkflowDraftArtifacts` (
  `id` VARCHAR(191) NOT NULL,
  `workflow_run_id` VARCHAR(191) NOT NULL,
  `version` INTEGER NOT NULL,
  `input_research_version` INTEGER NOT NULL,
  `input_research_hash` CHAR(64) NOT NULL,
  `input_evidence_version` INTEGER NOT NULL,
  `input_evidence_hash` CHAR(64) NOT NULL,
  `input_outline_version` INTEGER NOT NULL,
  `input_outline_hash` CHAR(64) NOT NULL,
  `prompt_version_id` VARCHAR(191) NOT NULL,
  `idempotency_key` VARCHAR(128) NOT NULL,
  `request_hash` CHAR(64) NOT NULL,
  `markdown` LONGTEXT NOT NULL,
  `metadata` JSON NOT NULL,
  `content_sha256` CHAR(64) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `ArticleWorkflowDraftArtifacts_workflow_run_id_created_at_idx` (`workflow_run_id`, `created_at`),
  UNIQUE INDEX `ArticleWorkflowDraftArtifacts_workflow_run_id_version_key` (`workflow_run_id`, `version`),
  UNIQUE INDEX `DraftArtifacts_run_idempotency_key` (`workflow_run_id`, `idempotency_key`),
  PRIMARY KEY (`id`),
  CONSTRAINT `ArticleWorkflowDraftArtifacts_workflow_run_id_fkey` FOREIGN KEY (`workflow_run_id`) REFERENCES `ArticleWorkflowRuns` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `ArticleWorkflowDraftArtifacts_prompt_version_id_fkey` FOREIGN KEY (`prompt_version_id`) REFERENCES `PromptVersions` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ArticleWorkflowDraftSources` (
  `id` VARCHAR(191) NOT NULL,
  `draft_artifact_id` VARCHAR(191) NOT NULL,
  `evidence_source_id` VARCHAR(191) NOT NULL,
  `citation_count` INTEGER NOT NULL DEFAULT 0,
  INDEX `ArticleWorkflowDraftSources_evidence_source_id_idx` (`evidence_source_id`),
  UNIQUE INDEX `DraftSources_artifact_source_key` (`draft_artifact_id`, `evidence_source_id`),
  PRIMARY KEY (`id`),
  CONSTRAINT `ArticleWorkflowDraftSources_draft_artifact_id_fkey` FOREIGN KEY (`draft_artifact_id`) REFERENCES `ArticleWorkflowDraftArtifacts` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `ArticleWorkflowDraftSources_evidence_source_id_fkey` FOREIGN KEY (`evidence_source_id`) REFERENCES `ArticleWorkflowEvidenceSources` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `WorkflowDraftApprovals` (
  `id` VARCHAR(191) NOT NULL,
  `workflow_run_id` VARCHAR(191) NOT NULL,
  `draft_artifact_id` VARCHAR(191) NOT NULL,
  `approver_id` VARCHAR(191) NOT NULL,
  `draft_version` INTEGER NOT NULL,
  `draft_hash` CHAR(64) NOT NULL,
  `approved_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `WorkflowDraftApprovals_approver_id_approved_at_idx` (`approver_id`, `approved_at`),
  UNIQUE INDEX `DraftApprovals_run_version_hash_key` (`workflow_run_id`, `draft_version`, `draft_hash`),
  PRIMARY KEY (`id`),
  CONSTRAINT `WorkflowDraftApprovals_workflow_run_id_fkey` FOREIGN KEY (`workflow_run_id`) REFERENCES `ArticleWorkflowRuns` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `WorkflowDraftApprovals_draft_artifact_id_fkey` FOREIGN KEY (`draft_artifact_id`) REFERENCES `ArticleWorkflowDraftArtifacts` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `WorkflowDraftApprovals_approver_id_fkey` FOREIGN KEY (`approver_id`) REFERENCES `Users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
