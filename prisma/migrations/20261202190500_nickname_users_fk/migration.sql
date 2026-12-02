-- 1) nickname_history 去掉 is_current：当前昵称的唯一来源改成 users.nickname
--    （历史表只负责「某个名字在什么时间出现过」，不再裁决谁是 current）
DROP INDEX IF EXISTS "nickname_history_isCurrent_pubgId_idx";
ALTER TABLE "nickname_history" DROP COLUMN "is_current";

-- 2) death_note_generations.user_id → users.pubg_id（Cascade）
--    顺带修一个命名漏网：disabledStages → disabled_stages
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_death_note_generations" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "user_id" TEXT NOT NULL,
    "is_generated" BOOLEAN NOT NULL DEFAULT false,
    "daily_incremental_enabled" BOOLEAN NOT NULL DEFAULT true,
    "disabled_stages" TEXT,
    "featured" BOOLEAN NOT NULL DEFAULT false,
    "featured_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "death_note_generations_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users" ("pubg_id")
      ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_death_note_generations"
  ("id","user_id","is_generated","daily_incremental_enabled","disabled_stages","featured","featured_order","created_at","updated_at")
SELECT
  "id","user_id","is_generated","daily_incremental_enabled","disabledStages","featured","featured_order","created_at","updated_at"
FROM "death_note_generations";
DROP TABLE "death_note_generations";
ALTER TABLE "new_death_note_generations" RENAME TO "death_note_generations";
CREATE UNIQUE INDEX "death_note_generations_user_id_key" ON "death_note_generations"("user_id");

-- 3) tasks.user_id → users.pubg_id（SetNull：删玩家后任务记录保留）
CREATE TABLE "new_tasks" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "user_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "heartbeat" DATETIME,
    "result" TEXT,
    "error" TEXT,
    "started_at" DATETIME,
    "completed_at" DATETIME,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "params" TEXT,
    "parent_id" TEXT,
    "child_count" INTEGER NOT NULL DEFAULT 0,
    "child_done" INTEGER NOT NULL DEFAULT 0,
    "child_failed" INTEGER NOT NULL DEFAULT 0,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "tasks_parent_id_fkey"
      FOREIGN KEY ("parent_id") REFERENCES "tasks" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tasks_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users" ("pubg_id")
      ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_tasks"
  ("id","type","user_id","status","progress","heartbeat","result","error","started_at","completed_at","paused","created_at","updated_at","params","parent_id","child_count","child_done","child_failed","archived")
SELECT
  "id","type","user_id","status","progress","heartbeat","result","error","started_at","completed_at","paused","created_at","updated_at","params","parent_id","child_count","child_done","child_failed","archived"
FROM "tasks";
DROP TABLE "tasks";
ALTER TABLE "new_tasks" RENAME TO "tasks";
CREATE INDEX "tasks_status_idx" ON "tasks"("status");
CREATE INDEX "tasks_type_idx" ON "tasks"("type");
CREATE INDEX "tasks_userId_idx" ON "tasks"("user_id");
CREATE INDEX "tasks_parentId_idx" ON "tasks"("parent_id");
CREATE INDEX "tasks_archived_idx" ON "tasks"("archived");

PRAGMA foreign_keys=ON;
