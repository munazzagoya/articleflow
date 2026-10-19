-- CreateTable
CREATE TABLE `ArticleWorkflowResearchArtifacts` (
    `id` VARCHAR(191) NOT NULL,
    `workflow_run_id` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `content` LONGTEXT NOT NULL,
    `content_sha256` CHAR(64) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ArticleWorkflowResearchArtifacts_workflow_run_id_idx`(`workflow_run_id`),
    UNIQUE INDEX `ArticleWorkflowResearchArtifacts_workflow_run_id_version_key`(`workflow_run_id`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ArticleWorkflowResearchArtifacts` ADD CONSTRAINT `ArticleWorkflowResearchArtifacts_workflow_run_id_fkey` FOREIGN KEY (`workflow_run_id`) REFERENCES `ArticleWorkflowRuns`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
