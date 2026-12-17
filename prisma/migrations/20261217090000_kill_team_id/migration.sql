-- 同队击杀：记录本局击杀者/受害者队伍（2026-12-17）
--
-- 来自遥测 LogPlayerKillV2 的 killer.teamId / victim.teamId（实测两者都有）。
-- 这是**单场临时队伍**，与长期战队无关；用于区分「击杀队友」与「击杀敌人」。
-- 老数据为 NULL（无法判断），需要重解析该场才能回填。
ALTER TABLE "kill_events" ADD COLUMN "killer_team_id" INTEGER;
ALTER TABLE "kill_events" ADD COLUMN "victim_team_id" INTEGER;
