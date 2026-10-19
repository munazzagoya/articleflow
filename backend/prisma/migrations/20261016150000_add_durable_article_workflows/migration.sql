CREATE TABLE `ArticleWorkflowRuns` (
    `id` VARCHAR(191) NOT NULL,
    `owner_id` VARCHAR(191) NOT NULL,
    `keyword` VARCHAR(200) NOT NULL,
    `idempotency_key` VARCHAR(128) NOT NULL,
    `status` ENUM('ACTIVE', 'COMPLETED', 'FAILED', 'CANCELLED') NOT NULL DEFAULT 'ACTIVE',
    `current_stage` ENUM('RESEARCH', 'RESEARCH_APPROVAL', 'EVIDENCE', 'OUTLINE', 'DRAFT', 'VALIDATION', 'REVISION', 'FINALIZATION') NOT NULL DEFAULT 'RESEARCH',
    `prompt_version_id` VARCHAR(191) NOT NULL,
    `workflow_id` VARCHAR(191) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ArticleWorkflowRuns_owner_id_idempotency_key_key`(`owner_id`, `idempotency_key`),
    INDEX `ArticleWorkflowRuns_owner_id_updated_at_idx`(`owner_id`, `updated_at`),
    INDEX `ArticleWorkflowRuns_status_updated_at_idx`(`status`, `updated_at`),
    PRIMARY KEY (`id`),
    CONSTRAINT `ArticleWorkflowRuns_owner_id_fkey`
        FOREIGN KEY (`owner_id`) REFERENCES `Users`(`id`)
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `ArticleWorkflowRuns_prompt_version_id_fkey`
        FOREIGN KEY (`prompt_version_id`) REFERENCES `PromptVersions`(`id`)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT `ArticleWorkflowRuns_workflow_id_fkey`
        FOREIGN KEY (`workflow_id`) REFERENCES `GenerationWorkflows`(`id`)
        ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ArticleWorkflowStages` (
    `id` VARCHAR(191) NOT NULL,
    `workflow_run_id` VARCHAR(191) NOT NULL,
    `stage` ENUM('RESEARCH', 'RESEARCH_APPROVAL', 'EVIDENCE', 'OUTLINE', 'DRAFT', 'VALIDATION', 'REVISION', 'FINALIZATION') NOT NULL,
    `status` ENUM('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED') NOT NULL DEFAULT 'PENDING',
    `started_at` DATETIME(3) NULL,
    `completed_at` DATETIME(3) NULL,
    `input_version` INTEGER NULL,
    `output_version` INTEGER NULL,
    `artifact_hash` CHAR(64) NULL,
    `checkpoint_metadata` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ArticleWorkflowStages_workflow_run_id_stage_key`(`workflow_run_id`, `stage`),
    INDEX `ArticleWorkflowStages_stage_status_updated_at_idx`(`stage`, `status`, `updated_at`),
    PRIMARY KEY (`id`),
    CONSTRAINT `ArticleWorkflowStages_workflow_run_id_fkey`
        FOREIGN KEY (`workflow_run_id`) REFERENCES `ArticleWorkflowRuns`(`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `WorkflowResearchApprovals` (
    `id` VARCHAR(191) NOT NULL,
    `workflow_run_id` VARCHAR(191) NOT NULL,
    `approver_id` VARCHAR(191) NOT NULL,
    `research_version` INTEGER NOT NULL,
    `research_hash` CHAR(64) NOT NULL,
    `approved_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `WorkflowResearchApprovals_run_version_hash_key`(`workflow_run_id`, `research_version`, `research_hash`),
    INDEX `WorkflowResearchApprovals_approver_id_approved_at_idx`(`approver_id`, `approved_at`),
    PRIMARY KEY (`id`),
    CONSTRAINT `WorkflowResearchApprovals_workflow_run_id_fkey`
        FOREIGN KEY (`workflow_run_id`) REFERENCES `ArticleWorkflowRuns`(`id`)
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `WorkflowResearchApprovals_approver_id_fkey`
        FOREIGN KEY (`approver_id`) REFERENCES `Users`(`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
