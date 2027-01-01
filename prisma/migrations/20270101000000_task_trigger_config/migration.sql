-- 任务归属：记录触发来源（trigger）与定时配置 id（config_id）
--
-- 2027-01-01：任务页要能区分「手动 / 定时 / 自动 / 续跑」，并支持从定时页
-- 按配置 id 反查最近一次执行。历史任务全部归为 manual（当时没有来源字段）。
ALTER TABLE "tasks" ADD COLUMN "trigger" TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE "tasks" ADD COLUMN "config_id" TEXT;

CREATE INDEX "tasks_trigger_idx" ON "tasks"("trigger");
CREATE INDEX "tasks_config_id_idx" ON "tasks"("config_id");
