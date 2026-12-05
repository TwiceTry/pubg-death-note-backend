-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_scheduled_task_configs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "cron" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "scopeType" TEXT NOT NULL DEFAULT 'all',
    "scopeUsers" TEXT,
    "lastRun" DATETIME,
    "nextRun" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_scheduled_task_configs" ("createdAt", "cron", "enabled", "id", "lastRun", "nextRun", "type", "updatedAt") SELECT "createdAt", "cron", "enabled", "id", "lastRun", "nextRun", "type", "updatedAt" FROM "scheduled_task_configs";
DROP TABLE "scheduled_task_configs";
ALTER TABLE "new_scheduled_task_configs" RENAME TO "scheduled_task_configs";
CREATE UNIQUE INDEX "scheduled_task_configs_type_key" ON "scheduled_task_configs"("type");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
