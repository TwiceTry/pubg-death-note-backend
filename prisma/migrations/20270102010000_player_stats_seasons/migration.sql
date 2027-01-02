-- 赛季快照改为按玩家 + 赛季多行存储（支持历史赛季按需缓存）
DROP INDEX "player_season_stats_pubg_id_key";
CREATE UNIQUE INDEX "player_season_stats_pubg_id_season_id_key" ON "player_season_stats"("pubg_id", "season_id");
CREATE INDEX "player_season_stats_pubg_id_idx" ON "player_season_stats"("pubg_id");
