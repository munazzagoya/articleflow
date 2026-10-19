-- CreateTable
CREATE TABLE `DocumentExportSettings` (
    `id` VARCHAR(32) NOT NULL DEFAULT 'singleton',
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `active_configuration_id` VARCHAR(191) NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `DocumentExportSettings_active_configuration_id_key`(`active_configuration_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Create the initial editable formatting preset. Export remains disabled until an administrator
-- explicitly approves the optional Word-copy exception in the database-backed admin setting.
INSERT INTO `DocumentConfigurations`
    (`id`, `name`, `is_active`, `current_version_id`, `created_at`, `updated_at`)
VALUES
    ('articleflow-word-default', 'ArticleFlow Word default', true, NULL, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3));

INSERT INTO `DocumentConfigurationVersions`
    (`id`, `configuration_id`, `version`, `formatting`, `created_at`)
VALUES
    (
        'articleflow-word-default-v1',
        'articleflow-word-default',
        1,
        JSON_OBJECT(
            'pageSize', 'LETTER',
            'marginsInches', JSON_OBJECT('top', 1, 'bottom', 1, 'left', 1, 'right', 1),
            'fontFamily', 'Arial',
            'headingFontFamily', 'Arial',
            'bodyFontSizePt', 11,
            'headingSizesPt', JSON_OBJECT('1', 20, '2', 16, '3', 14, '4', 12, '5', 11, '6', 11),
            'paragraphSpacingAfterPt', 8,
            'lineSpacing', 1.15
        ),
        CURRENT_TIMESTAMP(3)
    );

UPDATE `DocumentConfigurations`
SET `current_version_id` = 'articleflow-word-default-v1'
WHERE `id` = 'articleflow-word-default';

INSERT INTO `DocumentExportSettings`
    (`id`, `enabled`, `active_configuration_id`, `updated_at`)
VALUES
    ('singleton', false, 'articleflow-word-default', CURRENT_TIMESTAMP(3));

-- AddForeignKey
ALTER TABLE `DocumentExportSettings`
    ADD CONSTRAINT `DocumentExportSettings_active_configuration_id_fkey`
    FOREIGN KEY (`active_configuration_id`) REFERENCES `DocumentConfigurations`(`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;
