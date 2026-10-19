-- CreateTable
CREATE TABLE `Prompts` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `description` TEXT NULL,
    `status` ENUM('DRAFT', 'ACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `current_active_version_id` VARCHAR(191) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Prompts_current_active_version_id_key`(`current_active_version_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PromptVersions` (
    `id` VARCHAR(191) NOT NULL,
    `prompt_id` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `original_instructions` LONGTEXT NOT NULL,
    `generation_settings` JSON NOT NULL,
    `source_document_metadata` JSON NOT NULL,
    `source_document_sha256` CHAR(64) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `PromptVersions_prompt_id_created_at_idx`(`prompt_id`, `created_at`),
    UNIQUE INDEX `PromptVersions_prompt_id_version_key`(`prompt_id`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `DocumentConfigurations` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT false,
    `current_version_id` VARCHAR(191) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `DocumentConfigurations_current_version_id_key`(`current_version_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `DocumentConfigurationVersions` (
    `id` VARCHAR(191) NOT NULL,
    `configuration_id` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `formatting` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `DocumentConfigurationVersions_configuration_id_created_at_idx`(`configuration_id`, `created_at`),
    UNIQUE INDEX `DocumentConfigurationVersions_configuration_id_version_key`(`configuration_id`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AIProviders` (
    `id` VARCHAR(191) NOT NULL,
    `identifier` VARCHAR(191) NOT NULL,
    `display_name` VARCHAR(191) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `provider_type` VARCHAR(64) NOT NULL,
    `model_configuration_metadata` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AIProviders_identifier_key`(`identifier`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ResearchProviders` (
    `id` VARCHAR(191) NOT NULL,
    `identifier` VARCHAR(191) NOT NULL,
    `integration_type` ENUM('REST_API', 'MCP') NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `configuration_metadata` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ResearchProviders_identifier_key`(`identifier`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `GenerationWorkflows` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `ai_provider_id` VARCHAR(191) NOT NULL,
    `research_provider_id` VARCHAR(191) NULL,
    `research_enabled` BOOLEAN NOT NULL DEFAULT false,
    `settings` JSON NOT NULL,
    `generation_limits` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Articles` (
    `id` VARCHAR(191) NOT NULL,
    `keyword` TEXT NOT NULL,
    `generated_response` LONGTEXT NULL,
    `structured_content` JSON NULL,
    `prompt_id` VARCHAR(191) NOT NULL,
    `prompt_version_id` VARCHAR(191) NOT NULL,
    `workflow_id` VARCHAR(191) NOT NULL,
    `ai_provider_identifier` VARCHAR(191) NULL,
    `model_metadata` JSON NULL,
    `status` ENUM('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `error_metadata` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `Articles_prompt_id_created_at_idx`(`prompt_id`, `created_at`),
    INDEX `Articles_prompt_version_id_idx`(`prompt_version_id`),
    INDEX `Articles_workflow_id_created_at_idx`(`workflow_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Conversations` (
    `id` VARCHAR(191) NOT NULL,
    `owner_id` VARCHAR(191) NULL,
    `title` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `Conversations_owner_id_updated_at_idx`(`owner_id`, `updated_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Messages` (
    `id` VARCHAR(191) NOT NULL,
    `conversation_id` VARCHAR(191) NOT NULL,
    `role` VARCHAR(32) NOT NULL,
    `content` LONGTEXT NOT NULL,
    `linked_article_id` VARCHAR(191) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Messages_conversation_id_created_at_idx`(`conversation_id`, `created_at`),
    INDEX `Messages_linked_article_id_idx`(`linked_article_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ResearchSources` (
    `id` VARCHAR(191) NOT NULL,
    `article_id` VARCHAR(191) NOT NULL,
    `source_url` TEXT NOT NULL,
    `title` TEXT NULL,
    `provider_identifier` VARCHAR(191) NOT NULL,
    `retrieval_metadata` JSON NULL,
    `verification_status` VARCHAR(64) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ResearchSources_article_id_idx`(`article_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `GeneratedDocuments` (
    `id` VARCHAR(191) NOT NULL,
    `article_id` VARCHAR(191) NOT NULL,
    `configuration_id` VARCHAR(191) NOT NULL,
    `configuration_version_id` VARCHAR(191) NOT NULL,
    `filename` VARCHAR(255) NOT NULL,
    `mime_type` VARCHAR(191) NOT NULL,
    `file_size_bytes` BIGINT NOT NULL,
    `checksum` CHAR(64) NOT NULL,
    `storage_reference` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `GeneratedDocuments_article_id_created_at_idx`(`article_id`, `created_at`),
    INDEX `GeneratedDocuments_configuration_version_id_idx`(`configuration_version_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ApplicationSettings` (
    `id` VARCHAR(32) NOT NULL DEFAULT 'singleton',
    `active_prompt_id` VARCHAR(191) NULL,
    `default_workflow_id` VARCHAR(191) NULL,
    `default_model` VARCHAR(191) NULL,
    `usage_limits` JSON NULL,
    `settings` JSON NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Prompts` ADD CONSTRAINT `Prompts_current_active_version_id_fkey` FOREIGN KEY (`current_active_version_id`) REFERENCES `PromptVersions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PromptVersions` ADD CONSTRAINT `PromptVersions_prompt_id_fkey` FOREIGN KEY (`prompt_id`) REFERENCES `Prompts`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `DocumentConfigurations` ADD CONSTRAINT `DocumentConfigurations_current_version_id_fkey` FOREIGN KEY (`current_version_id`) REFERENCES `DocumentConfigurationVersions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `DocumentConfigurationVersions` ADD CONSTRAINT `DocumentConfigurationVersions_configuration_id_fkey` FOREIGN KEY (`configuration_id`) REFERENCES `DocumentConfigurations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GenerationWorkflows` ADD CONSTRAINT `GenerationWorkflows_ai_provider_id_fkey` FOREIGN KEY (`ai_provider_id`) REFERENCES `AIProviders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GenerationWorkflows` ADD CONSTRAINT `GenerationWorkflows_research_provider_id_fkey` FOREIGN KEY (`research_provider_id`) REFERENCES `ResearchProviders`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Articles` ADD CONSTRAINT `Articles_prompt_id_fkey` FOREIGN KEY (`prompt_id`) REFERENCES `Prompts`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Articles` ADD CONSTRAINT `Articles_prompt_version_id_fkey` FOREIGN KEY (`prompt_version_id`) REFERENCES `PromptVersions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Articles` ADD CONSTRAINT `Articles_workflow_id_fkey` FOREIGN KEY (`workflow_id`) REFERENCES `GenerationWorkflows`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Messages` ADD CONSTRAINT `Messages_conversation_id_fkey` FOREIGN KEY (`conversation_id`) REFERENCES `Conversations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Messages` ADD CONSTRAINT `Messages_linked_article_id_fkey` FOREIGN KEY (`linked_article_id`) REFERENCES `Articles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ResearchSources` ADD CONSTRAINT `ResearchSources_article_id_fkey` FOREIGN KEY (`article_id`) REFERENCES `Articles`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GeneratedDocuments` ADD CONSTRAINT `GeneratedDocuments_article_id_fkey` FOREIGN KEY (`article_id`) REFERENCES `Articles`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GeneratedDocuments` ADD CONSTRAINT `GeneratedDocuments_configuration_id_fkey` FOREIGN KEY (`configuration_id`) REFERENCES `DocumentConfigurations`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GeneratedDocuments` ADD CONSTRAINT `GeneratedDocuments_configuration_version_id_fkey` FOREIGN KEY (`configuration_version_id`) REFERENCES `DocumentConfigurationVersions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ApplicationSettings` ADD CONSTRAINT `ApplicationSettings_active_prompt_id_fkey` FOREIGN KEY (`active_prompt_id`) REFERENCES `Prompts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ApplicationSettings` ADD CONSTRAINT `ApplicationSettings_default_workflow_id_fkey` FOREIGN KEY (`default_workflow_id`) REFERENCES `GenerationWorkflows`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- Prevent changes to historical prompt and document-configuration versions.
CREATE TRIGGER `PromptVersions_prevent_update`
BEFORE UPDATE ON `PromptVersions`
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Prompt versions are immutable';

CREATE TRIGGER `PromptVersions_prevent_delete`
BEFORE DELETE ON `PromptVersions`
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Prompt versions are immutable';

CREATE TRIGGER `DocumentConfigurationVersions_prevent_update`
BEFORE UPDATE ON `DocumentConfigurationVersions`
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Document configuration versions are immutable';

CREATE TRIGGER `DocumentConfigurationVersions_prevent_delete`
BEFORE DELETE ON `DocumentConfigurationVersions`
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Document configuration versions are immutable';
