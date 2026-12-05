-- 定时任务支持「跑某个插件」（stage_run）。
--
-- 语义是「补漏」：rebuild=none，已分析过的场次会被快筛跳过，
-- 只处理之前失败/漏掉的。清空重算仍走管理端手动操作。
ALTER TABLE "scheduled_task_configs" ADD COLUMN "stage" TEXT;
