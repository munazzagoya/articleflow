CREATE TABLE `ArticleWorkflowOutlineArtifacts` (
  `id` VARCHAR(191) NOT NULL,
  `workflow_run_id` VARCHAR(191) NOT NULL,
  `version` INTEGER NOT NULL,
  `input_research_version` INTEGER NOT NULL,
  `input_research_hash` CHAR(64) NOT NULL,
  `input_evidence_version` INTEGER NOT NULL,
  `input_evidence_hash` CHAR(64) NOT NULL,
  `prompt_version_id` VARCHAR(191) NOT NULL,
  `idempotency_key` VARCHAR(128) NOT NULL,
  `request_hash` CHAR(64) NOT NULL,
  `outline` JSON NOT NULL,
  `content_sha256` CHAR(64) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `ArticleWorkflowOutlineArtifacts_workflow_run_id_version_key` (`workflow_run_id`, `version`),
  UNIQUE INDEX `OutlineArtifacts_run_idempotency_key` (`workflow_run_id`, `idempotency_key`),
  INDEX `ArticleWorkflowOutlineArtifacts_workflow_run_id_created_at_idx` (`workflow_run_id`, `created_at`),
  PRIMARY KEY (`id`),
  CONSTRAINT `ArticleWorkflowOutlineArtifacts_workflow_run_id_fkey` FOREIGN KEY (`workflow_run_id`) REFERENCES `ArticleWorkflowRuns` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `ArticleWorkflowOutlineArtifacts_prompt_version_id_fkey` FOREIGN KEY (`prompt_version_id`) REFERENCES `PromptVersions` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `WorkflowOutlineApprovals` (
  `id` VARCHAR(191) NOT NULL,
  `workflow_run_id` VARCHAR(191) NOT NULL,
  `outline_artifact_id` VARCHAR(191) NOT NULL,
  `approver_id` VARCHAR(191) NOT NULL,
  `outline_version` INTEGER NOT NULL,
  `outline_hash` CHAR(64) NOT NULL,
  `approved_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `OutlineApprovals_run_version_hash_key` (`workflow_run_id`, `outline_version`, `outline_hash`),
  INDEX `WorkflowOutlineApprovals_approver_id_approved_at_idx` (`approver_id`, `approved_at`),
  PRIMARY KEY (`id`),
  CONSTRAINT `WorkflowOutlineApprovals_workflow_run_id_fkey` FOREIGN KEY (`workflow_run_id`) REFERENCES `ArticleWorkflowRuns` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `WorkflowOutlineApprovals_outline_artifact_id_fkey` FOREIGN KEY (`outline_artifact_id`) REFERENCES `ArticleWorkflowOutlineArtifacts` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `WorkflowOutlineApprovals_approver_id_fkey` FOREIGN KEY (`approver_id`) REFERENCES `Users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
