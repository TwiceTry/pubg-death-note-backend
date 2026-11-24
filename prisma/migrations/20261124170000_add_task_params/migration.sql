-- 管线任务的参数（scope / stages / rebuild / force 等）。
-- 只有 pipeline_analyze 类型会写，其它类型为 NULL。
ALTER TABLE "tasks" ADD COLUMN "params" TEXT;
