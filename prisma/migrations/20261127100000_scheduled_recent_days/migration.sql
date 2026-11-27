-- user 级阶段任务的时间窗（null = 全部对局）。
--
-- 一个 3661 场的玩家全量跑一次要几分钟，限定「最近 30 天」通常只要几十秒。
-- 这是使用者的意图，不是插件能推断的 —— 所以放在配置上。
ALTER TABLE "scheduled_task_configs" ADD COLUMN "recentDays" INTEGER;
