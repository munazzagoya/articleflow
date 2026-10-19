-- CreateTable
CREATE TABLE `ArticleInventory` (
    `id` VARCHAR(191) NOT NULL,
    `title` VARCHAR(512) NOT NULL,
    `slug` VARCHAR(191) NOT NULL,
    `url` TEXT NOT NULL,
    `status` VARCHAR(32) NOT NULL,
    `snapshot_date` DATE NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ArticleInventory_slug_key`(`slug`),
    INDEX `ArticleInventory_status_slug_idx`(`status`, `slug`),
    INDEX `ArticleInventory_snapshot_date_idx`(`snapshot_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
