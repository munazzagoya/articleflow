CREATE TABLE `ArticleWorkflowEvidenceArtifacts` (
    `id` VARCHAR(191) NOT NULL,
    `workflow_run_id` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `input_research_version` INTEGER NOT NULL,
    `input_research_hash` CHAR(64) NOT NULL,
    `claims` JSON NOT NULL,
    `content_sha256` CHAR(64) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ArticleWorkflowEvidenceArtifacts_run_version_key`(`workflow_run_id`, `version`),
    INDEX `ArticleWorkflowEvidenceArtifacts_run_created_idx`(`workflow_run_id`, `created_at`),
    PRIMARY KEY (`id`),
    CONSTRAINT `ArticleWorkflowEvidenceArtifacts_workflow_run_id_fkey`
        FOREIGN KEY (`workflow_run_id`) REFERENCES `ArticleWorkflowRuns`(`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ArticleWorkflowEvidenceSources` (
    `id` VARCHAR(191) NOT NULL,
    `workflow_run_id` VARCHAR(191) NOT NULL,
    `evidence_artifact_id` VARCHAR(191) NOT NULL,
    `source_key` VARCHAR(64) NOT NULL,
    `source_url` TEXT NULL,
    `title` VARCHAR(512) NULL,
    `content` LONGTEXT NOT NULL,
    `content_sha256` CHAR(64) NOT NULL,
    `retrieval_status` VARCHAR(32) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ArticleWorkflowEvidenceSources_artifact_source_key_key`(`evidence_artifact_id`, `source_key`),
    INDEX `ArticleWorkflowEvidenceSources_run_created_idx`(`workflow_run_id`, `created_at`),
    PRIMARY KEY (`id`),
    CONSTRAINT `ArticleWorkflowEvidenceSources_workflow_run_id_fkey`
        FOREIGN KEY (`workflow_run_id`) REFERENCES `ArticleWorkflowRuns`(`id`)
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `ArticleWorkflowEvidenceSources_evidence_artifact_id_fkey`
        FOREIGN KEY (`evidence_artifact_id`) REFERENCES `ArticleWorkflowEvidenceArtifacts`(`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `WorkflowEvidenceApprovals` (
    `id` VARCHAR(191) NOT NULL,
    `workflow_run_id` VARCHAR(191) NOT NULL,
    `evidence_artifact_id` VARCHAR(191) NOT NULL,
    `approver_id` VARCHAR(191) NOT NULL,
    `evidence_version` INTEGER NOT NULL,
    `evidence_hash` CHAR(64) NOT NULL,
    `approved_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `WorkflowEvidenceApprovals_run_version_hash_key`(`workflow_run_id`, `evidence_version`, `evidence_hash`),
    INDEX `WorkflowEvidenceApprovals_approver_approved_at_idx`(`approver_id`, `approved_at`),
    PRIMARY KEY (`id`),
    CONSTRAINT `WorkflowEvidenceApprovals_workflow_run_id_fkey`
        FOREIGN KEY (`workflow_run_id`) REFERENCES `ArticleWorkflowRuns`(`id`)
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `WorkflowEvidenceApprovals_evidence_artifact_id_fkey`
        FOREIGN KEY (`evidence_artifact_id`) REFERENCES `ArticleWorkflowEvidenceArtifacts`(`id`)
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `WorkflowEvidenceApprovals_approver_id_fkey`
        FOREIGN KEY (`approver_id`) REFERENCES `Users`(`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
