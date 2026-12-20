-- 定时任务作用范围：按类别从单选（scope_category）改成多选（scope_categories，JSON 数组）
--
-- 2026-12-20：用户要求「按类别」可以勾多个类别，目标玩家取所选类别成员的并集
-- （每次执行时现查，仍是「整体定义」不存固定名单）。
ALTER TABLE "scheduled_task_configs" ADD COLUMN "scope_categories" TEXT;

UPDATE "scheduled_task_configs"
SET "scope_categories" = '["' || "scope_category" || '"]'
WHERE "scope_category" IS NOT NULL AND "scope_category" <> '';

ALTER TABLE "scheduled_task_configs" DROP COLUMN "scope_category";
