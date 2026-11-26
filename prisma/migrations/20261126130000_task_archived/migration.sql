-- 任务归档：不删数据，只是不显示在默认列表里。
--
-- 生命周期：
--   按类型限量（trimByType）→ 超出部分 archived = true
--   30 天后（purgeOldTasks）→ 真删
--
-- 历史任务 archived 全为 false，行为不变。
ALTER TABLE "tasks" ADD COLUMN "archived" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "tasks_archived_idx" ON "tasks"("archived");
