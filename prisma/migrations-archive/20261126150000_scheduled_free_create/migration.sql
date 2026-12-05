-- 定时任务支持自由新建：
--   1. id 改成 cuid 主键（原来 id 等于 type，隐含「每类只能一条」）
--   2. type 去掉 UNIQUE（同类型可以多条，差异在作用范围）
--   3. 加 name（自定义名称）
--   4. 删 scopeUsers（不再支持「绑定具体用户名单」）
--
-- SQLite 不支持 DROP CONSTRAINT / ALTER COLUMN，按官方建议重建表。

PRAGMA foreign_keys=OFF;

CREATE TABLE "new_scheduled_task_configs" (
    "id"            TEXT     NOT NULL PRIMARY KEY,
    "type"          TEXT     NOT NULL,
    "name"          TEXT,
    "cron"          TEXT     NOT NULL,
    "enabled"       BOOLEAN  NOT NULL DEFAULT true,
    "scopeType"     TEXT     NOT NULL DEFAULT 'all',
    "scopeCategory" TEXT,
    "lastRun"       DATETIME,
    "createdAt"     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"     DATETIME NOT NULL
);

INSERT INTO "new_scheduled_task_configs"
  ("id","type","cron","enabled","scopeType","scopeCategory","lastRun","createdAt","updatedAt")
SELECT
  "id","type","cron","enabled","scopeType","scopeCategory","lastRun","createdAt","updatedAt"
FROM "scheduled_task_configs";

-- 存量里如果有「固定用户名单」的配置，退回「全部」——
-- 名单本身被删了，保留 scopeType='selected' 会变成一个查不到任何人的死配置。
UPDATE "new_scheduled_task_configs" SET "scopeType" = 'all' WHERE "scopeType" = 'selected';

DROP TABLE "scheduled_task_configs";
ALTER TABLE "new_scheduled_task_configs" RENAME TO "scheduled_task_configs";

CREATE INDEX "scheduled_task_configs_type_idx" ON "scheduled_task_configs"("type");

PRAGMA foreign_keys=ON;
