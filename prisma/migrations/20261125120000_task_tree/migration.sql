-- 任务分层：把「一件事」和「它的执行单元」分开。
--
-- parentId    null = 顶层任务
-- childCount  子任务总数（冗余，避免递归查询）
-- childDone   已完成的子任务数
-- childFailed 失败的子任务数
--
-- 历史任务 parentId 全为 NULL，行为完全不变。
ALTER TABLE "tasks" ADD COLUMN "parentId" TEXT REFERENCES "tasks"("id") ON DELETE CASCADE;
ALTER TABLE "tasks" ADD COLUMN "childCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "tasks" ADD COLUMN "childDone" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "tasks" ADD COLUMN "childFailed" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "tasks_parentId_idx" ON "tasks"("parentId");
