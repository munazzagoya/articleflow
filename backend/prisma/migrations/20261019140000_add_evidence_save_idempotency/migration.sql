ALTER TABLE `ArticleWorkflowEvidenceArtifacts`
    ADD COLUMN `idempotency_key` VARCHAR(128) NULL,
    ADD COLUMN `idempotency_request_hash` CHAR(64) NULL,
    ADD UNIQUE INDEX `ArticleWorkflowEvidenceArtifacts_run_idempotency_key_key`(`workflow_run_id`, `idempotency_key`);
